'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { REGION_BOUNDS } = require('../app/offline-maps.js');
const { offlinePoiCategory, offlinePoiCanonicalId } = require('../app/offline-pois.js');

const OSM_ATTRIBUTION = '© OpenStreetMap contributors, ODbL 1.0.';
const MAX_POI_PACKAGE_BYTES = 16 * 1024 * 1024;
const MAX_POI_POINTS = 100000;
const OSM_FILTERS = [
    'nwr/amenity=drinking_water,fountain,bar,cafe,restaurant,fast_food,hospital,clinic,pharmacy,place_of_worship,shelter',
    'nwr/tourism=viewpoint,alpine_hut,hostel,guest_house',
    'nwr/shop=bicycle'
];

function isWithinAreas(lat, lng, areas) {
    return areas.some(area => lat >= area.south && lat <= area.north
        && lng >= area.west && lng <= area.east);
}

function representativePosition(geometry) {
    if (!geometry || !geometry.coordinates) return null;
    if (geometry.type === 'Point') {
        const [lng, lat] = geometry.coordinates;
        return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
    }

    const bounds = { minLat: Infinity, maxLat: -Infinity, minLng: Infinity, maxLng: -Infinity };
    const visit = coordinates => {
        if (!Array.isArray(coordinates)) return;
        if (coordinates.length >= 2 && Number.isFinite(coordinates[0]) && Number.isFinite(coordinates[1])) {
            bounds.minLng = Math.min(bounds.minLng, coordinates[0]);
            bounds.maxLng = Math.max(bounds.maxLng, coordinates[0]);
            bounds.minLat = Math.min(bounds.minLat, coordinates[1]);
            bounds.maxLat = Math.max(bounds.maxLat, coordinates[1]);
            return;
        }
        coordinates.forEach(visit);
    };
    visit(geometry.coordinates);
    if (!Number.isFinite(bounds.minLat) || !Number.isFinite(bounds.minLng)) return null;
    return {
        lat: (bounds.minLat + bounds.maxLat) / 2,
        lng: (bounds.minLng + bounds.maxLng) / 2
    };
}

function osmFeatureId(feature) {
    const rawId = feature && feature.id;
    if (typeof rawId === 'string') {
        if (/^[nwar]-?\d+$/.test(rawId)) return offlinePoiCanonicalId(`osm:${rawId}`);
    }
    const osmId = feature && feature.properties && feature.properties['@id'];
    const match = typeof osmId === 'string' && /^(node|way|relation)\/(\d+)$/.exec(osmId);
    if (!match) return '';
    const type = { node: 'n', way: 'w', relation: 'r' }[match[1]];
    return `osm:${type}${match[2]}`;
}

function waterNote(tags) {
    if (tags.drinking_water === 'no') return 'Agua no potable.';
    if (tags.amenity === 'fountain' && tags.drinking_water !== 'yes') return 'Potabilidad no verificada.';
    return '';
}

function buildPoiPackageFromFeatures(features, metadata) {
    const areas = REGION_BOUNDS[metadata.region];
    if (!Array.isArray(areas) || !areas.length) throw new Error(`Región no admitida: ${metadata.region}`);
    const points = new Map();
    for (const feature of features) {
        const tags = feature && feature.properties;
        const category = offlinePoiCategory(tags);
        if (!category) continue;
        const position = representativePosition(feature.geometry);
        const id = osmFeatureId(feature);
        if (!position || !id || !isWithinAreas(position.lat, position.lng, areas)) continue;
        points.set(id, {
            id,
            category,
            name: String(tags.name || '').slice(0, 100),
            lat: position.lat,
            lng: position.lng,
            waterNote: waterNote(tags)
        });
    }

    const sortedPoints = [...points.values()].sort((first, second) => first.id.localeCompare(second.id));
    if (sortedPoints.length > MAX_POI_POINTS) {
        throw new Error(`El paquete supera el límite de ${MAX_POI_POINTS} puntos.`);
    }
    return {
        schema: 1,
        region: metadata.region,
        release: metadata.release,
        coverage: metadata.coverage,
        count: sortedPoints.length,
        source: {
            kind: 'openstreetmap',
            license: 'ODbL 1.0',
            attribution: OSM_ATTRIBUTION,
            sha256: metadata.sourceSha256,
            sourceDateEpoch: metadata.sourceDateEpoch
        },
        points: sortedPoints
    };
}

function isValidCoverage(coverage) {
    return Array.isArray(coverage) && coverage.length === 4 && coverage.every(Number.isFinite)
        && coverage[0] < coverage[2] && coverage[1] < coverage[3];
}

function coverageContainsRegion(coverage, areas) {
    return isValidCoverage(coverage) && areas.every(area =>
        coverage[0] <= area.west && coverage[1] <= area.south
        && coverage[2] >= area.east && coverage[3] >= area.north
    );
}

function runOsmium(osmiumPath, command, args) {
    const result = spawnSync(osmiumPath, [command, ...args], { stdio: 'inherit' });
    if (result.error) {
        throw new Error(`No se pudo ejecutar osmium. Instala osmium-tool o indica --osmium: ${result.error.message}`);
    }
    if (result.status !== 0) throw new Error(`osmium ${command} terminó con código ${result.status}.`);
}

function sha256File(filePath) {
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash('sha256');
        const stream = fs.createReadStream(filePath);
        stream.on('error', reject);
        stream.on('data', chunk => hash.update(chunk));
        stream.on('end', () => resolve(hash.digest('hex')));
    });
}

function parseArgs(argv) {
    const options = {};
    for (let index = 0; index < argv.length; index++) {
        const argument = argv[index];
        if (argument === '--help') return { help: true };
        if (!['--input', '--region', '--release-dir', '--osmium'].includes(argument)
            || !argv[index + 1]) {
            throw new Error(`Argumento no válido: ${argument}`);
        }
        options[argument.slice(2)] = argv[++index];
    }
    for (const required of ['input', 'region', 'release-dir']) {
        if (!options[required]) throw new Error(`Falta el argumento --${required}.`);
    }
    return options;
}

async function buildFromOsmExtract(options, dependencies = {}) {
    const inputPath = path.resolve(options.input);
    const releaseDir = path.resolve(options['release-dir']);
    const manifestPath = path.join(releaseDir, 'manifest.json');
    const poiPath = path.join(releaseDir, 'pois.json');
    if (!fs.statSync(inputPath).isFile()) throw new Error('El extracto OSM indicado no es un archivo.');
    if (!fs.statSync(releaseDir).isDirectory()) throw new Error('No existe el directorio de release del grafo.');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const catalogPath = path.resolve(releaseDir, '..', '..', 'catalog.json');
    const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
    const regionGraph = catalog.regions && catalog.regions[options.region];
    if (!regionGraph || regionGraph.release !== manifest.release
        || path.basename(releaseDir) !== manifest.release) {
        throw new Error('El catálogo, el directorio y el manifiesto no identifican la misma release.');
    }
    if (!Array.isArray(REGION_BOUNDS[options.region]) || !REGION_BOUNDS[options.region].length) {
        throw new Error(`Región no admitida: ${options.region}`);
    }
    if (!coverageContainsRegion(manifest.coverage, REGION_BOUNDS[options.region])) {
        throw new Error('La cobertura del grafo no incluye toda el área POI seleccionada.');
    }
    if (!manifest.source || !/^[a-f0-9]{64}$/i.test(manifest.source.sha256 || '')
        || !manifest.build || !Number.isSafeInteger(manifest.build.sourceDateEpoch)
        || manifest.build.sourceDateEpoch < 0) {
        throw new Error('El manifiesto del grafo no identifica el extracto OSM y su fecha de origen.');
    }
    if (manifest.pois || fs.existsSync(poiPath)) {
        throw new Error('Esta release ya contiene un paquete POI. Genera el paquete antes de publicar la release.');
    }

    const inputHash = await (dependencies.sha256File || sha256File)(inputPath);
    if (inputHash.toLowerCase() !== manifest.source.sha256.toLowerCase()) {
        throw new Error('El SHA-256 del extracto no coincide con la fuente registrada en el manifiesto del grafo.');
    }

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'senda-mtb-pois-'));
    const filteredPath = path.join(tempDir, 'filtered.osm.pbf');
    const geoJsonPath = path.join(tempDir, 'pois.geojson');
    const osmiumPath = options.osmium || 'osmium';
    try {
        const executeOsmium = dependencies.runOsmium || runOsmium;
        executeOsmium(osmiumPath, 'tags-filter', [
            '--output', filteredPath, '--overwrite', inputPath, ...OSM_FILTERS
        ]);
        executeOsmium(osmiumPath, 'export', [
            '--output', geoJsonPath, '--overwrite', '--add-unique-id=type_id',
            '--stop-on-error', filteredPath
        ]);
        const geoJson = JSON.parse(fs.readFileSync(geoJsonPath, 'utf8'));
        if (!geoJson || geoJson.type !== 'FeatureCollection' || !Array.isArray(geoJson.features)) {
            throw new Error('osmium export no produjo una colección GeoJSON válida.');
        }

        const poiPackage = buildPoiPackageFromFeatures(geoJson.features, {
            region: options.region,
            release: manifest.release,
            coverage: manifest.coverage,
            sourceSha256: inputHash,
            sourceDateEpoch: manifest.build.sourceDateEpoch
        });
        const packageBytes = Buffer.from(JSON.stringify(poiPackage));
        if (packageBytes.length > MAX_POI_PACKAGE_BYTES) {
            throw new Error(`El paquete POI supera el límite de ${MAX_POI_PACKAGE_BYTES} bytes.`);
        }
        const descriptor = {
            schema: 1,
            file: 'pois.json',
            sha256: crypto.createHash('sha256').update(packageBytes).digest('hex'),
            size: packageBytes.length,
            count: poiPackage.count,
            sourceSha256: inputHash,
            sourceDateEpoch: manifest.build.sourceDateEpoch
        };
        const nextManifest = { ...manifest, pois: descriptor };
        const suffix = `.tmp-${process.pid}`;
        const poiTempPath = poiPath + suffix;
        const manifestTempPath = manifestPath + suffix;
        let packagePublished = false;
        try {
            fs.writeFileSync(poiTempPath, packageBytes, { flag: 'wx' });
            fs.writeFileSync(manifestTempPath, JSON.stringify(nextManifest), { flag: 'wx' });
            fs.renameSync(poiTempPath, poiPath);
            packagePublished = true;
            fs.renameSync(manifestTempPath, manifestPath);
        } catch (error) {
            if (packagePublished) fs.unlinkSync(poiPath);
            throw error;
        } finally {
            for (const tempPath of [poiTempPath, manifestTempPath]) {
                if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
            }
        }
        return descriptor;
    } finally {
        for (const tempPath of [filteredPath, geoJsonPath]) {
            if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
        }
        fs.rmdirSync(tempDir);
    }
}

async function main() {
    try {
        const options = parseArgs(process.argv.slice(2));
        if (options.help) {
            console.log('Uso: node scripts/build-offline-pois.js --input <extracto.osm.pbf> --region <region> --release-dir <routing-graphs/region/release> [--osmium <binario>]');
            return;
        }
        const descriptor = await buildFromOsmExtract(options);
        console.log(`Paquete POI listo: ${descriptor.count} puntos, ${descriptor.size} bytes, SHA-256 ${descriptor.sha256}`);
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}

if (require.main === module) void main();

module.exports = {
    buildFromOsmExtract,
    buildPoiPackageFromFeatures,
    coverageContainsRegion,
    representativePosition
};
