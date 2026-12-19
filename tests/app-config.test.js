'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const {
    resolveBuildEnvironment,
    applyBuildEnvironment,
    applyServiceWorkerServers,
    applyContentSecurityPolicy
} = require('../scripts/app-environment');

const root = path.join(__dirname, '..');
const configSource = fs.readFileSync(path.join(root, 'app', 'config.js'), 'utf8');
const cloudSource = fs.readFileSync(path.join(root, 'app', 'cloud.js'), 'utf8');
const cloudApiSource = fs.readFileSync(path.join(root, 'app', 'cloud-api.js'), 'utf8');

// Carga config.js y normalizeServer() como lo haría el navegador.
function loadRuntime(configText) {
    const normalizeServer = cloudApiSource.match(/function normalizeServer\(v\) \{[\s\S]*?\n\}/);
    assert.ok(normalizeServer, 'normalizeServer() debe existir en app/cloud-api.js');
    const context = vm.createContext({ URL });
    vm.runInContext(`${configText}\n${normalizeServer[0]}\n;globalThis.out = { APP_CONFIG, DEFAULT_CLOUD_SERVER, ACCOUNT_DELETION_WEB_URL, normalizeServer };`, context);
    return context.out;
}

function buildConfig(env) {
    return applyBuildEnvironment(configSource, resolveBuildEnvironment(env, configSource));
}

function getIndentedBlock(lines, headerIndex) {
    const headerIndent = lines[headerIndex].match(/^[ \t]*/)[0].length;
    let end = headerIndex + 1;
    while (end < lines.length) {
        const line = lines[end];
        const indent = line.match(/^[ \t]*/)[0].length;
        if (line.trim() && indent <= headerIndent) break;
        end++;
    }
    return lines.slice(headerIndex, end);
}

test('sin compilar, la app usa producción y el servidor mtbpro.ddns.net', () => {
    const { APP_CONFIG, DEFAULT_CLOUD_SERVER, ACCOUNT_DELETION_WEB_URL } = loadRuntime(configSource);
    assert.equal(APP_CONFIG.env, 'production');
    assert.equal(APP_CONFIG.isProduction, true);
    assert.equal(APP_CONFIG.allowLocalHttpServer, false);
    assert.equal(DEFAULT_CLOUD_SERVER, 'https://mtbpro.ddns.net');
    assert.equal(APP_CONFIG.graphServer, 'https://mtbpro.ddns.net');
    assert.equal(ACCOUNT_DELETION_WEB_URL, 'https://www.senda-mtb.es/eliminar-cuenta.html');
});

test('la solicitud web de eliminación usa producción y sigue aislada por entorno', () => {
    const production = loadRuntime(configSource);
    const development = loadRuntime(buildConfig({ MTB_APP_ENV: 'development' }));
    const staging = loadRuntime(buildConfig({
        MTB_APP_ENV: 'staging',
        MTB_CLOUD_SERVER: 'https://pruebas.example.com/'
    }));

    assert.equal(production.ACCOUNT_DELETION_WEB_URL, 'https://www.senda-mtb.es/eliminar-cuenta.html');
    assert.equal(development.ACCOUNT_DELETION_WEB_URL, 'http://127.0.0.1:8090/delete-account.html');
    assert.equal(staging.ACCOUNT_DELETION_WEB_URL, 'https://pruebas.example.com/delete-account.html');

    const indexHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const deleteLinkMarkup = indexHtml.match(/<a\b[^>]*id="acc-delete-web-link"[^>]*>/);
    assert.ok(deleteLinkMarkup, 'debe existir el enlace web de eliminación');
    assert.match(deleteLinkMarkup[0], /\shidden(?:\s|>)/);
    assert.doesNotMatch(deleteLinkMarkup[0], /\shref=/, 'no debe incluir un destino de producción en el HTML inicial');
    assert.match(cloudSource, /deleteWebLink\.href = ACCOUNT_DELETION_WEB_URL;[\s\S]*deleteWebLink\.hidden = false;/);
});

test('la compilación por defecto (releases) deja producción sin cambios', () => {
    const env = resolveBuildEnvironment({ GITHUB_REF: 'refs/tags/v9.9.9' }, configSource);
    assert.deepEqual(env, {
        name: 'production',
        serverOverride: '',
        cloudServer: 'https://mtbpro.ddns.net',
        graphServerOverride: '',
        graphServer: 'https://mtbpro.ddns.net',
        label: 'Producción'
    });
    assert.equal(applyBuildEnvironment(configSource, env), configSource);
});

test('el CSP de producción excluye HTTP local y solo desarrollo lo habilita', () => {
    const sourceHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const productionHtml = applyContentSecurityPolicy(sourceHtml, { name: 'production' });
    const developmentHtml = applyContentSecurityPolicy(sourceHtml, { name: 'development' });

    assert.match(productionHtml, /connect-src 'self' https:;/);
    assert.doesNotMatch(productionHtml, /http:\/\/(?:localhost|127\.0\.0\.1):\*/);
    assert.match(developmentHtml, /http:\/\/localhost:\* http:\/\/127\.0\.0\.1:\*/);
});

test('desarrollo apunta al PocketBase local y admite http solo en loopback', () => {
    const { APP_CONFIG, DEFAULT_CLOUD_SERVER, normalizeServer } = loadRuntime(buildConfig({ MTB_APP_ENV: 'development' }));
    assert.equal(APP_CONFIG.env, 'development');
    assert.equal(DEFAULT_CLOUD_SERVER, 'http://127.0.0.1:8090');
    assert.equal(normalizeServer('http://127.0.0.1:8090/'), 'http://127.0.0.1:8090');
    assert.equal(normalizeServer('http://localhost:8090'), 'http://localhost:8090');
    // Un host remoto con http se sigue forzando a HTTPS.
    assert.equal(normalizeServer('http://mtbpro.ddns.net'), 'https://mtbpro.ddns.net');
    assert.equal(normalizeServer('http://localhost.evil.example'), 'https://localhost.evil.example');
});

test('producción nunca acepta un servidor http local', () => {
    const { normalizeServer } = loadRuntime(configSource);
    assert.equal(normalizeServer('http://127.0.0.1:8090'), 'https://127.0.0.1:8090');
    assert.equal(normalizeServer('mtbpro.ddns.net/'), 'https://mtbpro.ddns.net');
    assert.throws(() => normalizeServer('ftp://mtbpro.ddns.net'), /HTTPS/);
});

test('pruebas exige MTB_CLOUD_SERVER con HTTPS', () => {
    assert.throws(() => resolveBuildEnvironment({ MTB_APP_ENV: 'staging' }, configSource), /MTB_CLOUD_SERVER/);
    assert.throws(() => resolveBuildEnvironment({ MTB_APP_ENV: 'staging', MTB_CLOUD_SERVER: 'http://127.0.0.1:8090' }, configSource), /HTTPS/);
    const { APP_CONFIG, DEFAULT_CLOUD_SERVER } = loadRuntime(buildConfig({ MTB_APP_ENV: 'staging', MTB_CLOUD_SERVER: 'https://pruebas.example.com/' }));
    assert.equal(APP_CONFIG.env, 'staging');
    assert.equal(APP_CONFIG.label, 'Pruebas');
    assert.equal(DEFAULT_CLOUD_SERVER, 'https://pruebas.example.com');
    assert.equal(APP_CONFIG.graphServer, 'https://pruebas.example.com');
    for (const server of ['https://mtbpro.ddns.net', 'https://MTBPRO.ddns.net.:8443']) {
        assert.throws(() => resolveBuildEnvironment({ MTB_APP_ENV: 'staging', MTB_CLOUD_SERVER: server }, configSource), /producción/);
    }
});

test('el servidor de grafos separado conserva su prefijo y solo cambia el proxy de grafos', () => {
    const { APP_CONFIG, DEFAULT_CLOUD_SERVER } = loadRuntime(buildConfig({
        MTB_GRAPH_SERVER: 'https://mtbpro.ddns.net/graphs/'
    }));
    assert.equal(DEFAULT_CLOUD_SERVER, 'https://mtbpro.ddns.net');
    assert.equal(APP_CONFIG.graphServer, 'https://mtbpro.ddns.net/graphs');

    const staging = resolveBuildEnvironment({
        MTB_APP_ENV: 'staging',
        MTB_CLOUD_SERVER: 'https://staging.example.com',
        MTB_GRAPH_SERVER: 'https://graphs.staging.example.com/graphs'
    }, configSource);
    assert.equal(staging.cloudServer, 'https://staging.example.com');
    assert.equal(staging.graphServer, 'https://graphs.staging.example.com/graphs');
});

test('rechaza entornos desconocidos, releases fuera de producción y URLs peligrosas', () => {
    assert.throws(() => resolveBuildEnvironment({ MTB_APP_ENV: 'qa' }, configSource), /MTB_APP_ENV no válido/);
    assert.throws(() => resolveBuildEnvironment({ MTB_APP_ENV: 'development', GITHUB_REF: 'refs/tags/v1.0.0' }, configSource), /production/);
    assert.throws(() => resolveBuildEnvironment({ MTB_CLOUD_SERVER: 'https://otro.example.com', GITHUB_REF: 'refs/tags/v1.0.0' }, configSource), /producción/);
    assert.throws(() => resolveBuildEnvironment({ MTB_CLOUD_SERVER: "https://a.example.com/x'y" }, configSource), /no permitidos/);
    assert.throws(() => resolveBuildEnvironment({ MTB_CLOUD_SERVER: 'https://user:pass@a.example.com' }, configSource), /credenciales/);
    assert.throws(() => resolveBuildEnvironment({ MTB_CLOUD_SERVER: 'https://user:private-password@a.example.com?token=private-token' }, configSource), error => !error.message.includes('private-password') && !error.message.includes('private-token'));
    assert.throws(() => resolveBuildEnvironment({ MTB_CLOUD_SERVER: 'invalid-private-secret' }, configSource), error => !error.message.includes('invalid-private-secret'));
    for (const graphServer of [
        'http://graphs.example.com',
        'https://user:private-password@graphs.example.com',
        'https://graphs.example.com/?token=private-token',
        'invalid-private-secret'
    ]) {
        assert.throws(() => resolveBuildEnvironment({ MTB_GRAPH_SERVER: graphServer }, configSource), error =>
            !error.message.includes('private-password') && !error.message.includes('private-token')
            && !error.message.includes('invalid-private-secret')
        );
    }
    assert.throws(() => resolveBuildEnvironment({
        MTB_APP_ENV: 'staging',
        MTB_CLOUD_SERVER: 'https://staging.example.com',
        MTB_GRAPH_SERVER: 'https://mtbpro.ddns.net/graphs'
    }, configSource), /MTB_GRAPH_SERVER de staging/);
});

test('un APP_ENV desconocido en tiempo de ejecución vuelve a producción', () => {
    const tampered = configSource.replace(/const APP_ENV = '[^']*';/, "const APP_ENV = 'inventado';");
    const { APP_CONFIG, DEFAULT_CLOUD_SERVER } = loadRuntime(tampered);
    assert.equal(APP_CONFIG.env, 'production');
    assert.equal(DEFAULT_CLOUD_SERVER, 'https://mtbpro.ddns.net');
});

test('la inicialización recupera un servidor de PocketBase guardado no válido', () => {
    const initialization = cloudSource.slice(0, cloudSource.indexOf('function renderAccount()'));
    const values = new Map([
        ['mtb_pro_server', 'not a url'],
        ['mtb_pro_token', 'old-token'],
        ['mtb_pro_uid', 'old-user']
    ]);
    const sessionValues = new Map();
    const context = vm.createContext({
        URL,
        console: { warn() {} },
        localStorage: {
            getItem: key => values.has(key) ? values.get(key) : null,
            setItem: (key, value) => values.set(key, String(value)),
            removeItem: key => values.delete(key)
        },
        sessionStorage: {
            getItem: key => sessionValues.has(key) ? sessionValues.get(key) : null,
            setItem: (key, value) => sessionValues.set(key, String(value)),
            removeItem: key => sessionValues.delete(key)
        }
    });

    vm.runInContext(`${configSource}\n${cloudApiSource}\n${initialization}\nglobalThis.__cloud = Cloud; globalThis.__serverWasReset = cloudServerWasResetOnLoad;`, context);

    assert.equal(values.get('mtb_pro_server'), 'https://mtbpro.ddns.net');
    assert.equal(context.__cloud.loggedIn(), false);
    assert.equal(context.__serverWasReset, true);
});

test('los caracteres $ de la URL se copian literalmente en config.js', () => {
    for (const server of ['https://pruebas.example.com/$&', 'https://pruebas.example.com/a$$b', "https://pruebas.example.com/$'"]) {
        const env = { MTB_APP_ENV: 'staging', MTB_CLOUD_SERVER: server };
        if (server.endsWith("'")) {
            assert.throws(() => resolveBuildEnvironment(env, configSource), /no permitidos/);
            continue;
        }
        const { DEFAULT_CLOUD_SERVER } = loadRuntime(buildConfig(env));
        assert.equal(DEFAULT_CLOUD_SERVER, server);
    }
    const graphServer = 'https://graphs.example.com/$&';
    const { APP_CONFIG } = loadRuntime(buildConfig({ MTB_GRAPH_SERVER: graphServer }));
    assert.equal(APP_CONFIG.graphServer, graphServer);
});

test('el Service Worker recibe URLs de servidor con sustituciones $ literales', () => {
    const template = "const CLOUD_SERVER = '__CLOUD_SERVER__'; const GRAPH_SERVER = '__GRAPH_SERVER__';";
    const configured = applyServiceWorkerServers(template, {
        cloudServer: 'https://cloud.example.com/$&',
        graphServer: 'https://graphs.example.com/$$'
    });

    assert.equal(
        configured,
        'const CLOUD_SERVER = "https://cloud.example.com/$&"; const GRAPH_SERVER = "https://graphs.example.com/$$";'
    );
});

test('el APK debug CI se prepara contra el entorno protegido de staging', () => {
    const workflow = fs.readFileSync(path.join(root, '.github/workflows/senda-mtb-checks.yml'), 'utf8');
    const lines = workflow.split(/\r?\n/);
    const jobIndex = lines.indexOf('  android-debug:');
    assert.notEqual(jobIndex, -1, 'el workflow debe definir el job android-debug');

    const job = getIndentedBlock(lines, jobIndex);
    assert.match(job.join('\n'), /^    environment:\r?\n      name:\s*pocketbase-staging\s*$/m);

    const buildStepIndex = job.indexOf('      - name: Prepare Capacitor Android project');
    assert.notEqual(buildStepIndex, -1, 'el job android-debug debe preparar el proyecto Android');
    const buildStep = getIndentedBlock(job, buildStepIndex).join('\n');
    assert.match(
        buildStep,
        /^        env:\r?\n          MTB_APP_ENV:\s*staging\r?\n          MTB_CLOUD_SERVER:\s*\$\{\{\s*vars\.MTB_STAGING_SERVER\s*\}\}\r?\n        run:\s*npm run build\s*$/m
    );
});

test('el workflow de APK firmado inyecta la variable opcional del servidor de grafos', () => {
    const workflow = fs.readFileSync(path.join(root, '.github/workflows/android.yml'), 'utf8');
    const lines = workflow.split(/\r?\n/);
    const buildStepIndex = lines.indexOf('      - name: Prepare Capacitor Android project');
    assert.notEqual(buildStepIndex, -1, 'el workflow debe preparar el proyecto Android');

    const buildStep = getIndentedBlock(lines, buildStepIndex).join('\n');
    assert.match(
        buildStep,
        /^        env:\r?\n          MTB_GRAPH_SERVER:\s*\$\{\{\s*vars\.MTB_GRAPH_SERVER\s*\}\}\r?\n        run:\s*npm run build\s*$/m
    );
});

test('la fusión automática permanece desactivada hasta configurar checks obligatorios', () => {
    const workflow = fs.readFileSync(path.join(root, '.github/workflows/auto-merge.yml'), 'utf8');
    assert.match(workflow, /^  enable-auto-merge:\r?\n    if: \$\{\{ false \}\}\s*$/m);
});

test('Android release mantiene R8 habilitado', () => {
    const gradle = fs.readFileSync(path.join(root, 'android', 'app', 'build.gradle'), 'utf8');
    assert.match(gradle, /release\s*\{[\s\S]*?minifyEnabled true/);
    assert.match(gradle, /getDefaultProguardFile\('proguard-android-optimize\.txt'\)/);
});

test('el bundle principal aísla cloud.js y conserva sus APIs globales', () => {
    const prepareWeb = fs.readFileSync(path.join(root, 'scripts', 'prepare-web.js'), 'utf8');
    const coreScripts = prepareWeb.match(/const CORE_BUNDLE_SCRIPTS = \[([\s\S]*?)\];/);
    assert.ok(coreScripts);
    assert.match(prepareWeb, /writeIsolatedScriptBundle\('cloud\.js', 'app\/cloud\.js'/);
    assert.match(prepareWeb, /'Cloud',\r?\n\s*'renderAccount',\r?\n\s*'requireSignedIn',\r?\n\s*'clearCloudSyncRetryTimer',\r?\n\s*'scheduleCloudSyncRetry',\r?\n\s*'resetCloudSyncRetryDelay',\r?\n\s*'getCloudSyncRetryGeneration',\r?\n\s*'ROUTE_NICKNAME_LIMIT',\r?\n\s*'renderProfileManualSyncButton'/);
    assert.match(prepareWeb, /writeScriptBundle\('core\.bundle\.js', CORE_BUNDLE_SCRIPTS, CORE_BUNDLE_GLOBALS/);
    assert.match(coreScripts[1], /'lib\/cloud\.js'/);
    assert.doesNotMatch(coreScripts[1], /'app\/cloud\.js'/);
    assert.doesNotMatch(coreScripts[1], /'lib\/native-app\.js'/);
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const nativeBridgeScript = html.indexOf('src="lib/native-app.js"');
    const coreBundleScript = html.indexOf('src="app/core.bundle.js"');
    assert.notEqual(nativeBridgeScript, -1);
    assert.ok(coreBundleScript > nativeBridgeScript);
    assert.match(prepareWeb, /mutableGlobals\.map[\s\S]*?Object\.defineProperty/);
    assert.match(prepareWeb, /writeScriptBundle\('core\.bundle\.js', CORE_BUNDLE_SCRIPTS, CORE_BUNDLE_GLOBALS,[\s\S]*?'communityDetailLines',[\s\S]*?'communityDetailRecord',[\s\S]*?'groupJoined',[\s\S]*?'savedRoutes'/);
});

test('el build minifica bundles y CSS y elimina fuentes JS duplicadas', () => {
    const prepareWeb = fs.readFileSync(path.join(root, 'scripts', 'prepare-web.js'), 'utf8');
    assert.match(prepareWeb, /writeScriptBundle[\s\S]*?minify:\s*true/);
    assert.match(prepareWeb, /transformSync[\s\S]*?loader:\s*'css',[\s\S]*?minify:\s*true/);
    assert.match(prepareWeb, /fileName === 'route-files-worker\.js'/);
    assert.match(prepareWeb, /fileName === 'route-files\.js'/);
});

test('Android debug usa un applicationId separado de release', () => {
    const gradle = fs.readFileSync(path.join(root, 'android', 'app', 'build.gradle'), 'utf8');
    assert.match(gradle, /debug\s*\{[\s\S]*?applicationIdSuffix\s+"\.debug"/);
    assert.match(gradle, /debug\s*\{[\s\S]*?versionNameSuffix\s+"-debug"/);
});

test('Android App Links publica la huella del certificado de release', () => {
    const assetLinks = JSON.parse(fs.readFileSync(path.join(root, 'assetlinks.json'), 'utf8'));
    assert.deepEqual(assetLinks[0].target.package_name, 'com.emiliopousada.sendamtb');
    assert.deepEqual(assetLinks[0].target.sha256_cert_fingerprints, [
        'BB:AF:9F:E3:47:67:39:4C:81:F7:51:45:8E:54:1E:2F:FC:C0:38:03:EB:CE:59:3D:4F:98:20:75:9D:C7:81:F2'
    ]);
});

test('IndexedDB reserva una tienda para avatares', () => {
    const storage = fs.readFileSync(path.join(root, 'app', 'storage.js'), 'utf8');
    assert.match(storage, /indexedDB\.open\('mtb_camboya_pro_db', 3\)/);
    assert.match(storage, /objectStoreNames\.contains\('avatars'\)/);
});

test('Android release se bloquea sin configuración de firma', () => {
    const gradle = fs.readFileSync(path.join(root, 'android', 'app', 'build.gradle'), 'utf8');
    assert.match(gradle, /gradle\.taskGraph\.whenReady/);
    assert.match(gradle, /hasReleaseTask\s*&&\s*!useReleaseSigning/);
    assert.match(gradle, /Release builds require complete MTB_SIGNING_\* configuration/);
});
