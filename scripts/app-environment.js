'use strict';

// Selección del entorno de compilación para app/config.js.
//   MTB_APP_ENV       production (por defecto) | staging | development
//   MTB_CLOUD_SERVER  servidor PocketBase alternativo (obligatorio en staging)
//   MTB_GRAPH_SERVER  servidor de grafos alternativo (opcional; por defecto usa MTB_CLOUD_SERVER)
//   MTB_POI_OVERPASS_URL  endpoint HTTPS de Overpass para POI offline (opcional)
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const CONFIG_PATH = path.join(__dirname, '..', 'app', 'config.js');
const LOCAL_HTTP_SERVER = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?(?:\/.*)?$/i;

// Lee la tabla de entornos de app/config.js para no duplicarla aquí.
function loadEnvironments(configText = fs.readFileSync(CONFIG_PATH, 'utf8')) {
    const context = vm.createContext({});
    vm.runInContext(`${configText}\n;globalThis.__envs = APP_ENVIRONMENTS; globalThis.__default = APP_DEFAULT_ENV;`, context);
    return { environments: context.__envs, defaultEnv: context.__default };
}

function validateServer(server, allowLocalHttp, variableName = 'MTB_CLOUD_SERVER') {
    let url;
    try { url = new URL(server); }
    catch (error) { throw new Error(`${variableName} no es una URL válida.`); }
    if (url.username || url.password || url.search || url.hash) {
        throw new Error(`${variableName} no puede llevar credenciales, parámetros ni fragmento.`);
    }
    const localHttp = url.protocol === 'http:' && LOCAL_HTTP_SERVER.test(server);
    if (url.protocol !== 'https:' && !(allowLocalHttp && localHttp)) {
        throw new Error(allowLocalHttp
            ? `${variableName} debe usar HTTPS o ser un servidor local http://localhost / 127.0.0.1.`
            : `${variableName} debe usar HTTPS en este entorno.`);
    }
    const normalized = `${url.origin}${url.pathname}`.replace(/\/+$/, '');
    // Se escribe dentro de una cadena JS de config.js: no se admiten comillas ni barras invertidas.
    if (/['"`\\\s]/.test(normalized)) throw new Error(`${variableName} contiene caracteres no permitidos.`);
    return normalized;
}

function resolveBuildEnvironment(env = process.env, configText) {
    const { environments, defaultEnv } = loadEnvironments(configText);
    const name = String(env.MTB_APP_ENV || defaultEnv).trim().toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(environments, name)) {
        throw new Error(`MTB_APP_ENV no válido: "${name}". Usa uno de: ${Object.keys(environments).join(', ')}.`);
    }
    const settings = environments[name];
    const rawServer = String(env.MTB_CLOUD_SERVER || '').trim();
    const serverOverride = rawServer ? validateServer(rawServer, settings.allowLocalHttpServer) : '';
    const rawGraphServer = String(env.MTB_GRAPH_SERVER || '').trim();
    const graphServerOverride = rawGraphServer
        ? validateServer(rawGraphServer, settings.allowLocalHttpServer, 'MTB_GRAPH_SERVER')
        : '';
    const rawPoiOverpassUrl = String(env.MTB_POI_OVERPASS_URL || '').trim();
    const poiOverpassUrl = rawPoiOverpassUrl
        ? validateServer(rawPoiOverpassUrl, false, 'MTB_POI_OVERPASS_URL')
        : 'https://mtbpro.ddns.net/api/mtb/overpass/interpreter';
    if (name === 'staging' && serverOverride) {
        const host = new URL(serverOverride).hostname.replace(/\.+$/, '');
        const productionHost = new URL(environments.production.cloudServer).hostname.replace(/\.+$/, '');
        if (host === productionHost) throw new Error('MTB_CLOUD_SERVER de staging no puede apuntar a producción.');
    }
    if (name === 'staging' && graphServerOverride) {
        const host = new URL(graphServerOverride).hostname.replace(/\.+$/, '');
        const productionHost = new URL(environments.production.cloudServer).hostname.replace(/\.+$/, '');
        if (host === productionHost) throw new Error('MTB_GRAPH_SERVER de staging no puede apuntar a producción.');
    }
    if (!serverOverride && !settings.cloudServer) {
        throw new Error(`El entorno ${name} no tiene servidor predeterminado: indica MTB_CLOUD_SERVER.`);
    }
    // Las etiquetas vX.Y.Z publican el APK firmado: solo pueden salir de producción.
    const ref = String(env.GITHUB_REF || '');
    if (ref.startsWith('refs/tags/v') && name !== 'production') {
        throw new Error(`Las releases (${ref}) deben compilarse con MTB_APP_ENV=production, no ${name}.`);
    }
    if (ref.startsWith('refs/tags/v') && serverOverride) {
        throw new Error(`Las releases (${ref}) usan el servidor de producción: quita MTB_CLOUD_SERVER.`);
    }
    const cloudServer = serverOverride || settings.cloudServer;
    return {
        name,
        serverOverride,
        cloudServer,
        graphServerOverride,
        graphServer: graphServerOverride || settings.graphServer || cloudServer,
        poiOverpassUrl,
        label: settings.label
    };
}

function applyBuildEnvironment(configText, { name, serverOverride, graphServerOverride = '', poiOverpassUrl = '' }) {
    const envLine = /const APP_ENV = '[^']*';/;
    const serverLine = /const APP_CLOUD_SERVER_OVERRIDE = '[^']*';/;
    const graphServerLine = /const APP_GRAPH_SERVER_OVERRIDE = '[^']*';/;
    const poiOverpassLine = /const APP_POI_OVERPASS_URL = '[^']*';/;
    if (!envLine.test(configText)) throw new Error('No se pudo encontrar APP_ENV en app/config.js');
    if (!serverLine.test(configText)) throw new Error('No se pudo encontrar APP_CLOUD_SERVER_OVERRIDE en app/config.js');
    if (!graphServerLine.test(configText)) throw new Error('No se pudo encontrar APP_GRAPH_SERVER_OVERRIDE en app/config.js');
    if (!poiOverpassLine.test(configText)) throw new Error('No se pudo encontrar APP_POI_OVERPASS_URL en app/config.js');
    // Funciones de reemplazo: así `$&`, `$$`… de la URL se copian literalmente.
    return configText
        .replace(envLine, () => `const APP_ENV = '${name}';`)
        .replace(serverLine, () => `const APP_CLOUD_SERVER_OVERRIDE = '${serverOverride}';`)
        .replace(graphServerLine, () => `const APP_GRAPH_SERVER_OVERRIDE = '${graphServerOverride}';`)
        .replace(poiOverpassLine, () => `const APP_POI_OVERPASS_URL = '${poiOverpassUrl}';`);
}

function applyServiceWorkerServers(serviceWorkerText, { cloudServer, graphServer }) {
    const cloudMarker = "'__CLOUD_SERVER__'";
    const graphMarker = "'__GRAPH_SERVER__'";
    if (!serviceWorkerText.includes(cloudMarker)) throw new Error('No se encontró el marcador CLOUD_SERVER en sw.js');
    if (!serviceWorkerText.includes(graphMarker)) throw new Error('No se encontró el marcador GRAPH_SERVER en sw.js');
    return serviceWorkerText
        .replace(cloudMarker, () => JSON.stringify(cloudServer))
        .replace(graphMarker, () => JSON.stringify(graphServer));
}

function applyContentSecurityPolicy(html, { name }) {
    const connectSource = name === 'development'
        ? "connect-src 'self' https: http://localhost:* http://127.0.0.1:*;"
        : "connect-src 'self' https:;";
    const connectDirective = /connect-src\s+[^;]+;/g;
    const matches = html.match(connectDirective) || [];
    if (matches.length !== 1) {
        throw new Error('index.html debe contener exactamente una directiva connect-src en su CSP.');
    }
    return html.replace(connectDirective, connectSource);
}

module.exports = {
    loadEnvironments,
    resolveBuildEnvironment,
    applyBuildEnvironment,
    applyServiceWorkerServers,
    applyContentSecurityPolicy
};
