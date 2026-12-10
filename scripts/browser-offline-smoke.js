'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { createDevServer } = require('./dev-server');

async function run() {
    const www = path.join(__dirname, '..', 'www');
    if (!fs.existsSync(path.join(www, 'index.html'))) {
        throw new Error('No existe www/index.html. Ejecuta npm run prepare-web antes del smoke test.');
    }

    const server = createDevServer(www);
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });

    let browser;
    try {
        const address = server.address();
        const origin = `http://127.0.0.1:${address.port}`;
        browser = await chromium.launch({ headless: true });
        const context = await browser.newContext({ serviceWorkers: 'block' });
        await context.route('**/*', route => {
            if (new URL(route.request().url()).origin === origin) return route.continue();
            return route.abort();
        });

        const page = await context.newPage();
        const consoleErrors = [];
        const pageErrors = [];
        page.on('console', message => {
            if (message.type() === 'error') consoleErrors.push(message.text());
        });
        page.on('pageerror', error => pageErrors.push(error.stack || error.message));
        await page.addInitScript(() => {
            window.__sendaUnhandledRejections = [];
            Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
            const exp = Math.floor(Date.now() / 1000) + 3600;
            const payload = btoa(JSON.stringify({ exp })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
            sessionStorage.setItem('mtb_pro_token', `header.${payload}.signature`);
            sessionStorage.setItem('mtb_pro_session_server', 'https://mtbpro.ddns.net');
            sessionStorage.setItem('mtb_pro_uid', 'offline-user');
            sessionStorage.setItem('mtb_pro_email', 'offline@example.com');
            sessionStorage.setItem('mtb_pro_nickname', 'Offline rider');
            sessionStorage.setItem('mtb_pro_group_code', 'offline-group');
            localStorage.setItem('mtb_pro_server', 'https://mtbpro.ddns.net');
            document.addEventListener('senda:app-ready', () => {
                window.__sendaAppReady = true;
            }, { once: true });
            window.addEventListener('unhandledrejection', event => {
                window.__sendaUnhandledRejections.push(String(event.reason));
            });
        });

        await page.goto(origin, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.__sendaAppReady === true, null, { timeout: 30000 });
        await page.waitForFunction(() => {
            const accountForm = document.getElementById('acc-form');
            const accountPanel = document.getElementById('acc-logged');
            return accountForm?.style.display === 'none' && accountPanel?.style.display === 'block';
        }, null, { timeout: 10000 });
        const isolatedCloudResult = await page.evaluate(async () => {
            Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
            Cloud.setSession({
                id: 'offline-user',
                email: 'offline@example.com',
                nickname: 'Offline rider'
            }, 'header.payload.signature');
            const sharedGlobals = {
                clearCloudSyncRetryTimer: typeof globalThis.clearCloudSyncRetryTimer,
                scheduleCloudSyncRetry: typeof globalThis.scheduleCloudSyncRetry,
                resetCloudSyncRetryDelay: typeof globalThis.resetCloudSyncRetryDelay,
                getCloudSyncRetryGeneration: typeof globalThis.getCloudSyncRetryGeneration,
                ROUTE_NICKNAME_LIMIT: typeof globalThis.ROUTE_NICKNAME_LIMIT,
                renderProfileManualSyncButton: typeof globalThis.renderProfileManualSyncButton
            };
            try {
                dashboardUpdateNetworkStatus();
                await syncRoutes(true);
                return { sharedGlobals, error: '' };
            } catch (error) {
                return {
                    sharedGlobals,
                    error: `${error.name}: ${error.message}`
                };
            }
        });
        if (Object.values(isolatedCloudResult.sharedGlobals).some(type => type !== 'function'
            && type !== 'number')) {
            throw new Error(`El bundle aislado no expuso los símbolos compartidos: ${JSON.stringify(isolatedCloudResult.sharedGlobals)}`);
        }
        if (isolatedCloudResult.error) {
            throw new Error(`El bundle aislado falló al sincronizar rutas: ${isolatedCloudResult.error}`);
        }
        await page.waitForTimeout(1000);

        const unhandledRejections = await page.evaluate(() => window.__sendaUnhandledRejections);
        const failures = [
            ...consoleErrors
                .filter(message => message !== 'Failed to load resource: net::ERR_FAILED')
                .map(message => `console.error: ${message}`),
            ...pageErrors.map(message => `uncaught exception: ${message}`),
            ...unhandledRejections.map(message => `unhandledrejection: ${message}`)
        ];
        if (failures.length) {
            throw new Error(`El inicio offline produjo errores:\n${failures.join('\n')}`);
        }

        console.log('Offline browser smoke passed: app initialization completed without browser errors.');
        await context.close();
    } finally {
        if (browser) await browser.close();
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
}

run().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
