// Prepara la carpeta www/ que empaqueta Capacitor dentro del APK.
// Copia la app y sus dependencias locales para que no dependa de CDN.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  resolveBuildEnvironment,
  applyBuildEnvironment,
  applyServiceWorkerServers,
  applyContentSecurityPolicy
} = require('./app-environment');

const root = path.join(__dirname, '..');
const www = path.join(root, 'www');
const nm = path.join(root, 'node_modules');
const appVersion = require(path.join(root, 'package.json')).version;
const buildNumber = process.env.GITHUB_RUN_NUMBER || '';
if (buildNumber && !/^\d+$/.test(buildNumber)) {
  throw new Error(`Número de build no válido en GITHUB_RUN_NUMBER: ${buildNumber}`);
}
const appBuild = buildNumber || 'local';
const appEnvironment = resolveBuildEnvironment(process.env);

if (!/^\d+\.\d+\.\d+$/.test(appVersion)) {
  throw new Error(`Versión de aplicación no válida en package.json: ${appVersion}`);
}

fs.rmSync(www, { recursive: true, force: true });
fs.mkdirSync(path.join(www, 'lib', 'leaflet'), { recursive: true });

for (const f of ['index.html', 'manifest.json']) {
  fs.copyFileSync(path.join(root, f), path.join(www, f));
}
for (const f of ['icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'estrella-galicia.svg']) {
  const source = path.join(root, f);
  if (fs.existsSync(source)) fs.copyFileSync(source, path.join(www, f));
}
fs.mkdirSync(path.join(www, '.well-known'), { recursive: true });
fs.copyFileSync(path.join(root, 'assetlinks.json'), path.join(www, '.well-known', 'assetlinks.json'));
const appReadme = path.join(root, 'app', 'README.md');
fs.cpSync(path.join(root, 'app'), path.join(www, 'app'), {
  recursive: true,
  filter: source => path.resolve(source) !== appReadme
});

// La preparación indoor vive en una página separada y no modifica las pantallas GPS.
const indoorSource = path.join(root, 'prototypes', 'virtual-training-cockpit');
const indoorTarget = path.join(www, 'prototypes', 'virtual-training-cockpit');
fs.mkdirSync(indoorTarget, { recursive: true });
for (const file of ['device-setup.html', 'statistics.html', 'virtual-route-engine.js', 'virtual-route-store.js', 'ftms-session.js', 'indoor-training-store.js', 'indoor-workout-recorder.js']) {
  fs.copyFileSync(path.join(indoorSource, file), path.join(indoorTarget, file));
}
const appConfig = path.join(www, 'app', 'config.js');
const configText = fs.readFileSync(appConfig, 'utf8');
if (!/const APP_VERSION = '[^']*';/.test(configText)) {
  throw new Error('No se pudo encontrar APP_VERSION en app/config.js');
}
if (!/const APP_BUILD = '[^']*';/.test(configText)) {
  throw new Error('No se pudo encontrar APP_BUILD en app/config.js');
}
const versionedConfig = configText.replace(
  /const APP_VERSION = '[^']*';/,
  `const APP_VERSION = '${appVersion}';`
).replace(
  /const APP_BUILD = '[^']*';/,
  `const APP_BUILD = '${appBuild}';`
);
fs.writeFileSync(appConfig, applyBuildEnvironment(versionedConfig, appEnvironment));
fs.copyFileSync(path.join(nm, 'leaflet/dist/leaflet.css'), path.join(www, 'lib/leaflet/leaflet.css'));
fs.copyFileSync(path.join(nm, 'leaflet/dist/leaflet.js'), path.join(www, 'lib/leaflet/leaflet.js'));
for (const file of ['leaflet.markercluster.js', 'MarkerCluster.css', 'MarkerCluster.Default.css']) {
  fs.copyFileSync(path.join(nm, 'leaflet.markercluster/dist', file), path.join(www, 'lib/leaflet', file));
}
fs.copyFileSync(path.join(root, 'vendor/leaflet-rotate.umd.min.js'), path.join(www, 'lib/leaflet/leaflet-rotate.umd.min.js'));
fs.cpSync(path.join(nm, 'leaflet/dist/images'), path.join(www, 'lib/leaflet/images'), { recursive: true });
fs.copyFileSync(path.join(nm, 'chart.js/dist/chart.umd.js'), path.join(www, 'lib/chart.umd.js'));
for (const file of ['worker.js', 'valhalla-browser.wasm']) {
  fs.copyFileSync(
    path.join(nm, 'valhalla-browser/dist', file),
    path.join(www, 'lib', file)
  );
}
fs.cpSync(
  path.join(nm, 'valhalla-browser/dist/licenses'),
  path.join(www, 'lib/valhalla-browser/licenses'),
  { recursive: true }
);
for (const file of ['LICENSE', 'NOTICE.md']) {
  fs.copyFileSync(
    path.join(nm, 'valhalla-browser', file),
    path.join(www, 'lib/valhalla-browser', file)
  );
}
fs.copyFileSync(path.join(nm, 'maplibre-gl/dist/maplibre-gl.css'), path.join(www, 'lib/maplibre-gl.css'));
fs.copyFileSync(
  path.join(nm, 'maplibre-gl/dist/maplibre-gl-worker.mjs'),
  path.join(www, 'lib/maplibre-gl-worker.mjs')
);

// El módulo BLE usa imports de npm: se empaqueta como script clásico para Capacitor.
require('esbuild').buildSync({
  entryPoints: [path.join(nm, 'maplibre-gl/dist/maplibre-gl.mjs')],
  bundle: true,
  minify: true,
  format: 'iife',
  globalName: 'maplibregl',
  target: 'es2019',
  outfile: path.join(www, 'lib/maplibre-gl.js')
});

require('esbuild').buildSync({
  entryPoints: [path.join(root, 'src', 'route-engine.mjs')],
  bundle: true,
  minify: true,
  format: 'esm',
  target: 'es2022',
  outfile: path.join(www, 'lib/route-engine.js')
});

require('esbuild').buildSync({
  entryPoints: [path.join(root, 'src', 'ble.js')],
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'es2019',
  outfile: path.join(www, 'lib/ble.js')
});

require('esbuild').buildSync({
  entryPoints: [path.join(root, 'src', 'fit-parser.mjs')],
  bundle: true,
  minify: true,
  format: 'iife',
  globalName: 'MTBFit',
  target: 'es2019',
  outfile: path.join(www, 'lib/fit.js')
});

require('esbuild').buildSync({
  entryPoints: [path.join(root, 'src', 'native-app.mjs')],
  bundle: true,
  minify: true,
  format: 'iife',
  globalName: 'MTBNativeApp',
  target: 'es2019',
  outfile: path.join(www, 'lib/native-app.js')
});

require('esbuild').buildSync({
  entryPoints: [path.join(root, 'src', 'native-gps-diagnostic.mjs')],
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'es2019',
  outfile: path.join(www, 'lib/native-gps-diagnostic.js')
});

require('esbuild').buildSync({
  entryPoints: [path.join(root, 'src', 'app-state.mjs')],
  bundle: true,
  format: 'iife',
  globalName: 'MTBAppState',
  target: 'es2019',
  outfile: path.join(www, 'lib/app-state.js')
});

require('esbuild').buildSync({
  entryPoints: [path.join(root, 'src', 'sync-outbox.mjs')],
  bundle: true,
  format: 'iife',
  globalName: 'MTBSyncOutbox',
  target: 'es2019',
  outfile: path.join(www, 'lib/sync-outbox.js')
});

function writeIsolatedScriptBundle(name, script, globals) {
  const sourcePath = path.join(www, script);
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`No se puede aislar el script inexistente ${script} en ${name}`);
  }
  const source = fs.readFileSync(sourcePath, 'utf8');
  const assignments = globals.map(globalName =>
    `globalThis.${globalName} = ${globalName};`
  ).join('\n');
  require('esbuild').buildSync({
    stdin: {
      contents: `${source}\n${assignments}`,
      resolveDir: path.dirname(sourcePath),
      sourcefile: path.basename(sourcePath)
    },
    bundle: true,
    format: 'iife',
    target: 'es2019',
    outfile: path.join(www, 'lib', name)
  });
}

writeIsolatedScriptBundle('cloud.js', 'app/cloud.js', [
  'Cloud',
  'renderAccount',
  'requireSignedIn',
  'clearCloudSyncRetryTimer',
  'scheduleCloudSyncRetry',
  'resetCloudSyncRetryDelay',
  'getCloudSyncRetryGeneration',
  'ROUTE_NICKNAME_LIMIT',
  'renderProfileManualSyncButton'
]);

const CORE_BUNDLE_SCRIPTS = [
  'app/geo-distance.js',
  'app/config.js',
  'app/global-error-handler.js',
  'app/statistics-engine.js',
  'app/elevation-correction.js',
  'app/community-route-geometry.js',
  'app/storage.js',
  'app/navigation.js',
  'lib/app-state.js',
  'app/state.js',
  'lib/sync-outbox.js',
  'app/sync-outbox.js',
  'app/offline-maps.js',
  'app/offline-pois.js',
  'app/offline-route-graphs.js',
  'app/map.js',
  'app/recording-panel.js',
  'app/native-gps.js',
  'app/route-photos.js',
  'app/account-avatar.js',
  'app/gps.js',
  'app/gps-background.js',
  'app/recording.js',
  'app/cockpit.js',
  'app/route-following.js',
  'app/route-planner.js',
  'app/routes.js',
  'app/route-files.js',
  'app/community-performance.js',
  'app/stats.js',
  'app/route-relief.js',
  'app/dashboard.js',
  'app/sensors.js',
  'app/pois.js',
  'app/group-rankings.js',
  'app/group-duels.js',
  'app/groups.js',
  'app/safety.js',
  'app/garage.js',
  'app/ui.js',
  'app/cloud-api.js',
  'app/cloud-routes-sync.js',
  'app/cloud-preferences.js',
  'lib/cloud.js',
  'app/profile.js',
  'app/community-routes.js',
  'app/screen-activity.js',
  'app/back-button.js'
];
const COMMUNITY_BUNDLE_SCRIPTS = [
  'app/community-social.js',
  'app/community-performance-ui.js',
  'app/community-segments.js',
  'app/community-league.js',
  'app/community-hub.js'
];
const TOOLS_BUNDLE_SCRIPTS = [
  'app/tools.js'
];
const CORE_BUNDLE_GLOBALS = [
  '$',
  'CommunityRouteGeometry',
  'cloudApi',
  'dashboardUpdateNetworkStatus',
  'communityDetailLines',
  'communityDetailRecord',
  'communityPreviewMap',
  'communityRenderGroupDuelControls',
  'communitySegmentDraftLayer',
  'communitySegmentGeometry',
  'communitySegmentMarkers',
  'communitySegmentSelecting',
  'communitySegmentStart',
  'communitySetStatus',
  'currentPage',
  'fmtDur',
  'garageOpenWorkspace',
  'groupDuelLoadRoster',
  'groupJoined',
  'groupName',
  'lastLat',
  'lastLon',
  'loadGroupRankings',
  'map',
  'modal',
  'openCommunitySegmentMap',
  'openOfflineMaps',
  'points',
  'renderCommunityCompetitionStatus',
  'requestCurrentGpsFix',
  'routesHandleAccountStateChange',
  'routesReloadForCurrentAccount',
  'routesUpdateImportAccess',
  'safetyOpenWorkspace',
  'savedRoutes',
  'syncRoutes',
  'toast'
];
const COMMUNITY_BUNDLE_GLOBALS = [
  'clearCommunityLeagueForGroupChange',
  'communityBeginSegmentCreation',
  'communityCancelSegmentCreation',
  'communityLoadSegments',
  'communityLoadSocial',
  'communityPickSegmentPoint',
  'communityScheduleAutomaticSegmentEffortScan',
  'communitySetSection',
  'communitySocialError',
  'communitySubmitSegment',
  'refreshCommunityLeague'
];
const TOOLS_BUNDLE_GLOBALS = [
  'toolsCloseWorkspaces',
  'toolsHandleBackButton',
  'toolsOpenWorkspace',
  'toolsScrollToTop'
];

function writeScriptBundle(name, scripts, globals, mutableGlobals = []) {
  const contents = `'use strict';\n${scripts.map(script => {
    const sourcePath = path.join(www, script);
    if (!fs.existsSync(sourcePath)) {
      throw new Error(`No se puede incluir el script inexistente ${script} en ${name}`);
    }
    return `\n;\n${fs.readFileSync(sourcePath, 'utf8')}\n`;
  }).join('')}`;
  const assignments = globals.map(globalName =>
    `globalThis.${globalName} = ${globalName};`
  ).join('\n');
  const mutableAssignments = mutableGlobals.map(globalName =>
    `Object.defineProperty(globalThis, '${globalName}', { configurable: true, enumerable: true, get: () => ${globalName}, set: value => { ${globalName} = value; } });`
  ).join('\n');
  const result = require('esbuild').buildSync({
    stdin: {
      contents: `${contents}\n${assignments}\n${mutableAssignments}`,
      resolveDir: www,
      sourcefile: name
    },
    bundle: false,
    minify: true,
    format: 'iife',
    target: 'es2019',
    write: false
  });
  fs.writeFileSync(path.join(www, 'app', name), result.outputFiles[0].text);
}

writeScriptBundle('core.bundle.js', CORE_BUNDLE_SCRIPTS, CORE_BUNDLE_GLOBALS, [
  'communityDetailLines',
  'communityDetailRecord',
  'communityPreviewMap',
  'communitySegmentDraftLayer',
  'communitySegmentGeometry',
  'communitySegmentMarkers',
  'communitySegmentSelecting',
  'communitySegmentStart',
  'currentPage',
  'groupJoined',
  'lastLat',
  'lastLon',
  'map',
  'points',
  'savedRoutes'
]);
writeScriptBundle('community.bundle.js', COMMUNITY_BUNDLE_SCRIPTS, COMMUNITY_BUNDLE_GLOBALS);
writeScriptBundle('tools.bundle.js', TOOLS_BUNDLE_SCRIPTS, TOOLS_BUNDLE_GLOBALS);

for (const cssName of ['styles.css', 'dashboard.css']) {
  const cssPath = path.join(www, 'app', cssName);
  const result = require('esbuild').transformSync(fs.readFileSync(cssPath, 'utf8'), {
    loader: 'css',
    minify: true
  });
  fs.writeFileSync(cssPath, result.code);
}

for (const fileName of fs.readdirSync(path.join(www, 'app'))) {
  if (!fileName.endsWith('.js') || fileName === 'route-files-worker.js'
    || fileName === 'core.bundle.js' || fileName === 'community.bundle.js'
    || fileName === 'tools.bundle.js' || fileName === 'route-files.js') continue;
  fs.rmSync(path.join(www, 'app', fileName), { force: true });
}

const file = path.join(www, 'index.html');
let html = fs.readFileSync(file, 'utf8');
const versionLabel = /(<strong id="app-version">)v\d+\.\d+\.\d+ \(build [^)]+\)(<\/strong>)/;
if (!versionLabel.test(html)) {
  throw new Error('No se pudo encontrar la etiqueta de versión en index.html');
}
html = html.replace(versionLabel, `$1v${appVersion} (build ${appBuild})$2`);
html = applyContentSecurityPolicy(html, appEnvironment);
fs.writeFileSync(file, html);

// Comprueba que el HTML que se empaquetará no referencia scripts o CSS locales ausentes.
const localAssets = [
  ...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi),
  ...html.matchAll(/<link\b[^>]*\bhref=["']([^"']+)["'][^>]*>/gi)
].map(match => match[1]);
for (const asset of localAssets) {
  if (/^(?:[a-z]+:|\/\/|#|data:)/i.test(asset)) continue;
  const assetPath = decodeURIComponent(asset.split(/[?#]/, 1)[0]);
  if (!fs.existsSync(path.join(www, assetPath))) {
    throw new Error(`index.html referencia un recurso local que no existe en www/: ${asset}`);
  }
}

const swSource = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
// Every build gets a distinct shell cache, including same-version app updates.
const swHash = crypto.randomBytes(8).toString('hex');
for (const marker of ['__APP_VERSION__', '__SW_HASH__']) {
  if (!swSource.includes(marker)) {
    throw new Error(`No se encontró el marcador ${marker} en sw.js`);
  }
}
const builtSw = swSource
  .replace('__APP_VERSION__', appVersion)
  .replace('__SW_HASH__', swHash);
const configuredSw = applyServiceWorkerServers(builtSw, appEnvironment);
if (configuredSw.includes('__APP_VERSION__') || configuredSw.includes('__SW_HASH__')
  || configuredSw.includes('__CLOUD_SERVER__') || configuredSw.includes('__GRAPH_SERVER__')) {
  throw new Error('Quedaron marcadores sin sustituir en el service worker generado');
}
fs.writeFileSync(
  path.join(www, 'sw.js'),
  configuredSw
);
console.log(`www listo (service worker ${appVersion}, entorno ${appEnvironment.name}, servidor ${appEnvironment.cloudServer}, grafos ${appEnvironment.graphServer})`);
