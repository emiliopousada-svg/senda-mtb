'use strict';

//  EXPORTAR GPX / TCX E IMPORTAR GPX, KML, GEOJSON Y FIT
// ============================================================
const MAX_IMPORTED_TRACK_POINTS = 100000;

function isValidRoutePointGeo(point) {
    if (!Array.isArray(point) || point.length < 2) return false;
    if (point[0] === null || point[1] === null
        || (typeof point[0] === 'string' && !point[0].trim())
        || (typeof point[1] === 'string' && !point[1].trim())) return false;
    const lat = typeof point[0] === 'string' ? Number(point[0].trim()) : point[0];
    const lon = typeof point[1] === 'string' ? Number(point[1].trim()) : point[1];
    if (!Number.isFinite(lat) || !Number.isFinite(lon)
        || lat < -90 || lat > 90 || lon < -180 || lon > 180) return false;
    return true;
}

function routeToGpx(r) {
    const route = r && typeof r === 'object' ? r : {};
    const title = String(route.name ?? 'Ruta');
    const points = Array.isArray(route.points) ? route.points : [];
    const out = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<gpx version="1.1" creator="senda-mtb" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">',
        `<metadata><name>${xmlEsc(title)}</name></metadata>`,
        `<trk><name>${xmlEsc(title)}</name>`
    ];
    let segmentOpen = false;
    points.forEach(p => {
        if (p === null) {
            if (segmentOpen) out.push('</trkseg>');
            segmentOpen = false;
            return;
        }
        if (!isValidRoutePointGeo(p)) {
            throw new Error('La ruta contiene coordenadas o altitudes no válidas y no puede exportarse a GPX.');
        }
        if (!segmentOpen || p[5] === 1) {
            if (segmentOpen) out.push('</trkseg>');
            out.push('<trkseg>');
            segmentOpen = true;
        }
        const lat = Number(p[0].toString().trim());
        const lon = Number(p[1].toString().trim());
        let s = `<trkpt lat="${lat}" lon="${lon}">`;
        if (p[2] != null) {
            const altitude = Number(p[2]);
            if (Number.isFinite(altitude) && altitude >= -500 && altitude <= 9000) {
                s += `<ele>${altitude}</ele>`;
            }
        }
        if (Number.isFinite(p[3])) s += `<time>${new Date(p[3]).toISOString()}</time>`;
        const extensionFields = [];
        if (Number.isFinite(p[4]) && p[4] >= 1 && p[4] <= 250) {
            extensionFields.push(`<gpxtpx:hr>${Math.round(p[4])}</gpxtpx:hr>`);
        }
        if (Number.isFinite(p[7]) && p[7] >= 0 && p[7] <= 250) {
            extensionFields.push(`<gpxtpx:cad>${Math.round(p[7])}</gpxtpx:cad>`);
        }
        if (Number.isFinite(p[8]) && p[8] >= 0 && p[8] <= 3000) {
            extensionFields.push(`<gpxtpx:watts>${Math.round(p[8])}</gpxtpx:watts>`);
        }
        if (extensionFields.length) {
            s += `<extensions><gpxtpx:TrackPointExtension>${extensionFields.join('')}</gpxtpx:TrackPointExtension></extensions>`;
        }
        out.push(s + '</trkpt>');
    });
    if (segmentOpen) out.push('</trkseg>');
    out.push('</trk>', '</gpx>');
    return out.join('\n');
}

function routesToGpx(routes) {
    const tracks = (Array.isArray(routes) ? routes : []).map(route => {
        const gpx = routeToGpx(route);
        const start = gpx.indexOf('<trk>');
        const end = gpx.lastIndexOf('</trk>') + '</trk>'.length;
        return start >= 0 && end > start ? gpx.slice(start, end) : '';
    }).filter(Boolean);
    return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<gpx version="1.1" creator="senda-mtb" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">',
        ...tracks,
        '</gpx>'
    ].join('\n');
}

function routeToTcx(r) {
    const route = r && typeof r === 'object' ? r : {};
    const title = String(route.name ?? 'Ruta');
    const points = Array.isArray(route.points) ? route.points : [];
    const out = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2 http://www.garmin.com/xmlschemas/TrainingCenterDatabasev2.xsd">',
        '<Courses>',
        `<Course><Name>${xmlEsc(title)}</Name>`
    ];
    let segmentOpen = false;
    let validPointCount = 0;
    if (!points.some(isValidRoutePointGeo)) {
        throw new Error('La ruta no contiene puntos GPS válidos para exportar a TCX.');
    }
    const closeTrack = () => {
        if (!segmentOpen) return;
        out.push('</Track>');
        segmentOpen = false;
    };
    points.forEach(point => {
        if (point === null) {
            closeTrack();
            return;
        }
        if (!isValidRoutePointGeo(point)) {
            throw new Error('La ruta contiene coordenadas o altitudes no válidas y no puede exportarse a TCX.');
        }
        if (!segmentOpen || point[5] === 1) {
            closeTrack();
            out.push('<Track>');
            segmentOpen = true;
        }
        validPointCount++;
        const time = Number.isFinite(point[3]) ? new Date(point[3]) : null;
        if (!time || !Number.isFinite(time.getTime()) || time.getUTCFullYear() < 1 || time.getUTCFullYear() > 9999) {
            const error = new Error('Esta ruta no tiene tiempos válidos en todos sus puntos. Expórtala como GPX.');
            error.code = 'TCX_MISSING_TIME';
            throw error;
        }
        out.push('<Trackpoint>', `<Time>${time.toISOString()}</Time>`);
        out.push('<Position>', `<LatitudeDegrees>${Number(point[0])}</LatitudeDegrees>`,
            `<LongitudeDegrees>${Number(point[1])}</LongitudeDegrees>`, '</Position>');
        if (point[2] != null) {
            const altitude = Number(point[2]);
            if (Number.isFinite(altitude) && altitude >= -500 && altitude <= 9000) {
                out.push(`<AltitudeMeters>${altitude}</AltitudeMeters>`);
            }
        }
        if (Number.isFinite(point[4]) && point[4] >= 1 && point[4] <= 250) {
            out.push(`<HeartRateBpm><Value>${Math.round(point[4])}</Value></HeartRateBpm>`);
        }
        if (Number.isFinite(point[7]) && point[7] >= 0 && point[7] <= 250) {
            out.push(`<Cadence>${Math.round(point[7])}</Cadence>`);
        }
        out.push('</Trackpoint>');
    });
    closeTrack();
    if (!validPointCount) throw new Error('La ruta no contiene puntos GPS para exportar a TCX.');
    out.push('</Course>', '</Courses>', '</TrainingCenterDatabase>');
    return out.join('\n');
}

function xmlLocalName(element) {
    return String(element.localName || element.nodeName || '').split(':').pop().toLowerCase();
}

function xmlElementsByLocalName(root, name) {
    const elements = typeof root.getElementsByTagNameNS === 'function'
        ? root.getElementsByTagNameNS('*', '*')
        : root.getElementsByTagName('*');
    return Array.from(elements)
        .filter(element => xmlLocalName(element) === name);
}

function xmlDirectChildByLocalName(root, name) {
    for (const child of root.children || []) {
        if (xmlLocalName(child) === name) return child;
    }
    return null;
}

// Devuelve { name, segs: [ [ [lat, lon, alt|null, tMs|null], ... ], ... ] }
function parseTrack(text, fname) {
    let name = fname.replace(/\.[^.]+$/, '');
    const segs = [];
    const trimmed = text.trim();
    const extension = (fname.match(/\.([^.]+)$/) || [null, ''])[1].toLowerCase();
    let pointCount = 0;
    const addSegment = segment => {
        pointCount += segment.length;
        if (pointCount > MAX_IMPORTED_TRACK_POINTS) {
            throw new Error(`el track supera el límite de ${MAX_IMPORTED_TRACK_POINTS.toLocaleString('es-ES')} puntos`);
        }
        segs.push(segment);
    };

    const isGeoJson = extension === 'geojson' || extension === 'json'
        || (!extension && trimmed.startsWith('{'));
    if (isGeoJson) { // GeoJSON
        if (!trimmed.startsWith('{')) throw new Error('El archivo GeoJSON no contiene un objeto válido.');
        const geoms = [];
        (function walk(o, depth = 0) {
            if (depth > 32) throw new Error('El archivo GeoJSON supera la profundidad máxima permitida.');
            if (!o || typeof o !== 'object') return;
            if (o.type === 'FeatureCollection' && Array.isArray(o.features)) {
                o.features.forEach(f => walk(f, depth + 1));
            } else if (o.type === 'Feature') {
                if (o.properties && o.properties.name && !geoms.length) name = String(o.properties.name);
                walk(o.geometry, depth + 1);
            } else if (o.type === 'GeometryCollection' && Array.isArray(o.geometries)) {
                o.geometries.forEach(g => walk(g, depth + 1));
            } else {
                geoms.push(o);
            }
        })(JSON.parse(trimmed));
        const conv = line => {
            if (!Array.isArray(line)) return [];
            if (pointCount + line.length > MAX_IMPORTED_TRACK_POINTS) {
                throw new Error(`el track supera el límite de ${MAX_IMPORTED_TRACK_POINTS.toLocaleString('es-ES')} puntos`);
            }
            return line.map(c => {
                if (!Array.isArray(c) || c.length < 2
                    || typeof c[0] !== 'number' || typeof c[1] !== 'number') {
                    throw new Error('El archivo GeoJSON contiene una coordenada geográfica no válida.');
                }
                const lon = c[0], lat = c[1];
                if (!Number.isFinite(lat) || !Number.isFinite(lon)
                    || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
                    throw new Error('El archivo GeoJSON contiene una coordenada geográfica no válida.');
                }
                const alt = c.length > 2 && c[2] != null ? Number(c[2]) : null;
                return [lat, lon, Number.isFinite(alt) ? alt : null, null];
            });
        };
        geoms.forEach(g => {
            if (g.type === 'LineString' && Array.isArray(g.coordinates)) addSegment(conv(g.coordinates));
            else if (g.type === 'MultiLineString' && Array.isArray(g.coordinates)) {
                g.coordinates.forEach(l => addSegment(conv(l)));
            }
        });
    } else {
        const doc = new DOMParser().parseFromString(trimmed, 'application/xml');
        if (doc.getElementsByTagName('parsererror').length) throw new Error('el archivo no es un XML válido');

        const expectedRoot = extension === 'gpx' ? 'gpx' : extension === 'kml' ? 'kml' : null;
        if (!expectedRoot) throw new Error('El XML debe ser un archivo GPX o KML.');
        const rootName = doc.documentElement ? xmlLocalName(doc.documentElement) : '';
        if (rootName !== expectedRoot) {
            throw new Error(`El archivo .${extension} debe tener una raíz <${expectedRoot}>.`);
        }

        if (expectedRoot === 'kml') { // KML
            const n = xmlElementsByLocalName(doc, 'name')[0];
            if (n && n.textContent.trim()) name = n.textContent.trim();
            xmlElementsByLocalName(doc, 'linestring').forEach(ls => {
                const co = xmlElementsByLocalName(ls, 'coordinates')[0];
                if (!co) return;
                const coordinates = [];
                for (const match of co.textContent.matchAll(/\S+/g)) {
                    if (pointCount + coordinates.length >= MAX_IMPORTED_TRACK_POINTS) {
                        throw new Error(`el track supera el límite de ${MAX_IMPORTED_TRACK_POINTS.toLocaleString('es-ES')} puntos`);
                    }
                    const values = match[0].split(',');
                    if (values.length < 2 || values.length > 3 || !values[0].trim() || !values[1].trim()) {
                        throw new Error('El archivo KML contiene una coordenada geográfica no válida.');
                    }
                    const lon = Number(values[0]), lat = Number(values[1]);
                    if (!Number.isFinite(lat) || !Number.isFinite(lon)
                        || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
                        throw new Error('El archivo KML contiene una coordenada geográfica no válida.');
                    }
                    const alt = values.length === 3 && values[2].trim() ? Number(values[2]) : null;
                    coordinates.push([lat, lon, Number.isFinite(alt) ? alt : null, null]);
                }
                addSegment(coordinates);
            });
        } else { // GPX
            const tracks = xmlElementsByLocalName(doc, 'trk');
            const n = tracks.length
                ? xmlElementsByLocalName(tracks[0], 'name')[0]
                : xmlElementsByLocalName(doc, 'name')[0];
            if (n && n.textContent.trim()) name = n.textContent.trim();
            const readPt = e => {
                const latText = e.getAttribute('lat');
                const lonText = e.getAttribute('lon');
                const lat = Number(latText), lon = Number(lonText);
                if (latText == null || !latText.trim() || lonText == null || !lonText.trim()
                    || !Number.isFinite(lat) || !Number.isFinite(lon)
                    || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
                    throw new Error('El archivo GPX contiene una coordenada geográfica no válida.');
                }
                const ele = xmlDirectChildByLocalName(e, 'ele');
                const tm = xmlDirectChildByLocalName(e, 'time');
                const hrElement = xmlElementsByLocalName(e, 'hr')[0];
                const cadenceElement = xmlElementsByLocalName(e, 'cad')[0];
                const powerElement = xmlElementsByLocalName(e, 'watts')[0]
                    || xmlElementsByLocalName(e, 'power')[0];
                const parseExtensionNumber = element => {
                    if (!element) return null;
                    const text = String(element.textContent || '').trim();
                    return text ? Number(text) : null;
                };
                const hr = parseExtensionNumber(hrElement);
                const cadence = parseExtensionNumber(cadenceElement);
                const power = parseExtensionNumber(powerElement);
                return [
                    lat, lon,
                    ele ? parseFloat(ele.textContent) : null,
                    tm ? Date.parse(tm.textContent) : null,
                    Number.isFinite(hr) && hr >= 1 && hr <= 250 ? hr : null,
                    null,
                    null,
                    Number.isFinite(cadence) && cadence >= 0 && cadence <= 250 ? cadence : null,
                    Number.isFinite(power) && power >= 0 && power <= 3000 ? power : null
                ];
            };
            const trksegs = xmlElementsByLocalName(doc, 'trkseg');
            const trackPointCount = xmlElementsByLocalName(doc, 'trkpt').length;
            const routePointCount = xmlElementsByLocalName(doc, 'rtept').length;
            const usedPointCount = trksegs.length ? trackPointCount : routePointCount;
            if (usedPointCount > MAX_IMPORTED_TRACK_POINTS) {
                throw new Error(`el track supera el límite de ${MAX_IMPORTED_TRACK_POINTS.toLocaleString('es-ES')} puntos`);
            }
            if (trksegs.length) {
                trksegs.forEach(s => addSegment(xmlElementsByLocalName(s, 'trkpt').map(readPt)));
            } else {
                xmlElementsByLocalName(doc, 'rte').forEach(r =>
                    addSegment(xmlElementsByLocalName(r, 'rtept').map(readPt)));
            }
        }
        if (pointCount === 0) throw new Error(`El archivo ${expectedRoot.toUpperCase()} no contiene puntos de ruta.`);
    }
    return { name, segs };
}

function parseTrackInWorker(text, fname) {
    if (typeof Worker === 'undefined' || typeof document === 'undefined') {
        return Promise.resolve().then(() => parseTrack(text, fname));
    }

    let worker;
    try {
        worker = new Worker(new URL('app/route-files-worker.js', document.baseURI));
    } catch (error) {
        console.warn('No se pudo iniciar el trabajador de importación; se usará el modo compatible:', error);
        return Promise.resolve().then(() => parseTrack(text, fname));
    }

    return new Promise((resolve, reject) => {
        let settled = false;
        const finish = (callback, value) => {
            if (settled) return;
            settled = true;
            worker.terminate();
            callback(value);
        };
        const fallback = error => {
            if (error) console.warn('Falló el trabajador de importación; se usará el modo compatible:', error);
            try { finish(resolve, parseTrack(text, fname)); }
            catch (parseError) { finish(reject, parseError); }
        };
        worker.onmessage = event => {
            const result = event.data || {};
            if (result.fallback) {
                fallback();
            } else if (result.error) {
                finish(reject, new Error(result.error.message || 'No se pudo procesar el archivo.'));
            } else if (result.parsed) {
                finish(resolve, result.parsed);
            } else {
                finish(reject, new Error('El trabajador devolvió un resultado de importación no válido.'));
            }
        };
        worker.onerror = event => {
            fallback(new Error(event.message || 'Falló el trabajador de importación.'));
        };
        worker.onmessageerror = () => {
            fallback(new Error('No se pudo recibir el resultado de la importación.'));
        };
        try {
            worker.postMessage({ text, fname });
        } catch (error) {
            fallback(error);
        }
    });
}

async function parseFitTrack(buffer) {
    if (typeof MTBFit === 'undefined' || typeof MTBFit.parseFitFile !== 'function') {
        if (typeof loadAppLibrary !== 'function') {
            throw new Error('no está disponible el lector de archivos FIT');
        }
        await loadAppLibrary('fit');
    }
    if (typeof MTBFit === 'undefined' || typeof MTBFit.parseFitFile !== 'function') {
        throw new Error('no está disponible el lector de archivos FIT');
    }
    return MTBFit.parseFitFile(buffer);
}

function buildImportedRoute(parsed, routeName) {
    const full = [];
    let km = 0;
    let hasElevationData = false;
    const el = makeElevTracker();
    parsed.segs.forEach(seg => {
        let first = true, prev = null;
        let segmentAltitudeCount = 0;
        seg.forEach(c => {
            const [lat, lon, alt, t] = c;
            if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) return;
            const heartRate = Number.isFinite(c[4]) ? c[4] : null;
            const p = [lat, lon, Number.isFinite(alt) ? alt : null, Number.isFinite(t) ? t : null, heartRate];
            if (Number.isFinite(c[7]) && c[7] >= 0 && c[7] <= 250) p[7] = c[7];
            if (Number.isFinite(c[8]) && c[8] >= 0 && c[8] <= 3000) p[8] = c[8];
            if (first && full.length > 0) p.push(1);
            if (prev) km += dist(prev, p) / 1000;
            if (p[5] === 1) {
                el.reset();
                segmentAltitudeCount = 0;
            }
            if (p[2] !== null) segmentAltitudeCount++;
            el.add(p[2]);
            // Keep ascent aligned with retained points when large tracks are reduced.
            p[9] = el.gain;
            full.push(p);
            prev = p;
            first = false;
        });
        if (segmentAltitudeCount >= 2) hasElevationData = true;
    });
    if (full.length < 2) throw new Error('no contiene ningún track válido');

    let stored = full;
    if (full.length > 20000) { // evita guardar tracks gigantes
        const k = Math.ceil(full.length / 20000);
        stored = full.filter((p, i) => i % k === 0 || p[5] === 1 || i === full.length - 1);
    }
    const heartRates = full.map(point => point[4]).filter(value => Number.isFinite(value) && value > 0);
    const trackStartedAt = full.reduce((earliest, point) => {
        const timestamp = point[3];
        if (timestamp == null || !Number.isFinite(timestamp) || timestamp <= 0
            || !Number.isFinite(new Date(timestamp).getTime())) return earliest;
        return earliest === null || timestamp < earliest ? timestamp : earliest;
    }, null);
    return {
        id: Date.now(),
        kind: 'imported',
        name: routeName,
        createdBy: Cloud.nickname || 'Usuario local',
        startedAt: trackStartedAt === null ? null : new Date(trackStartedAt).toISOString(),
        movingTimeSec: 0,
        distanceKm: +km.toFixed(3),
        elevationGain: hasElevationData ? Math.round(el.gain) : null,
        hrAvg: heartRates.length
            ? Math.round(heartRates.reduce((sum, value) => sum + value, 0) / heartRates.length)
            : null,
        description: String(parsed.description || ''),
        points: stored
    };
}

// ============================================================
