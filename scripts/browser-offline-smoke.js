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
            const modal = document.getElementById('modal');
            return modal?.classList.contains('show')
                && document.getElementById('modal-title')?.textContent === 'Uso de la ubicación';
        }, null, { timeout: 10000 });
        await page.locator('#modal-cancel').click();
        await page.waitForFunction(() => {
            const accountForm = document.getElementById('acc-form');
            const accountPanel = document.getElementById('acc-logged');
            return accountForm?.style.display === 'none' && accountPanel?.style.display === 'block';
        }, null, { timeout: 10000 });
        const mapControlColors = await page.evaluate(() => {
            const inspect = (id, activeClass) => {
                const button = document.getElementById(id);
                if (!button) return null;
                const wasActive = button.classList.contains(activeClass);
                const originalStyle = button.getAttribute('style');
                button.style.setProperty('transition', 'none', 'important');
                button.classList.remove(activeClass);
                const inactiveBackground = getComputedStyle(button).backgroundColor;
                button.classList.add(activeClass);
                const activeStyle = getComputedStyle(button);
                const activeBackground = activeStyle.backgroundColor;
                const activeShadow = activeStyle.boxShadow;
                button.classList.toggle(activeClass, wasActive);
                if (originalStyle === null) button.removeAttribute('style');
                else button.setAttribute('style', originalStyle);
                return { inactiveBackground, activeBackground, activeShadow };
            };
            return {
                gpsFollow: inspect('btn-center', 'active'),
                routeOrientation: inspect('btn-map-north', 'route')
            };
        });
        if (!mapControlColors.gpsFollow
            || mapControlColors.gpsFollow.activeBackground === mapControlColors.gpsFollow.inactiveBackground
            || mapControlColors.gpsFollow.activeShadow === 'none'
            || !mapControlColors.routeOrientation
            || mapControlColors.routeOrientation.activeBackground === mapControlColors.routeOrientation.inactiveBackground
            || mapControlColors.routeOrientation.activeShadow === 'none') {
            throw new Error(`Los estados activos de los controles del mapa no se distinguen: ${JSON.stringify(mapControlColors)}.`);
        }
        const originalViewport = page.viewportSize() || { width: 1280, height: 720 };
        await page.locator('button[data-page="4"]').last().dispatchEvent('click');
        await page.locator('#acc-delete-web-link').waitFor({ state: 'visible' });
        await page.setViewportSize({ width: 320, height: 900 });
        const accountDeleteLayout = await page.evaluate(() => {
            const link = document.getElementById('acc-delete-web-link');
            const section = link?.closest('.account-delete-section');
            const nextSection = document.querySelector('#profile-account-details .profile-account-subsection');
            const cleanupStatus = document.getElementById('acc-delete-cleanup-status');
            if (!link || !section || !nextSection || !cleanupStatus) return null;
            const linkRect = link.getBoundingClientRect();
            const sectionRect = section.getBoundingClientRect();
            const nextRect = nextSection.getBoundingClientRect();
            return {
                linkFitsSection: linkRect.left >= sectionRect.left - 1
                    && linkRect.right <= sectionRect.right + 1,
                linkTextFits: link.scrollWidth <= link.clientWidth + 1,
                nextSectionDoesNotOverlap: sectionRect.bottom <= nextRect.top + 1,
                hiddenCleanupStatusStaysHidden: cleanupStatus.hidden
                    && getComputedStyle(cleanupStatus).display === 'none'
            };
        });
        if (!accountDeleteLayout
            || !accountDeleteLayout.linkFitsSection
            || !accountDeleteLayout.linkTextFits
            || !accountDeleteLayout.nextSectionDoesNotOverlap
            || !accountDeleteLayout.hiddenCleanupStatusStaysHidden) {
            throw new Error(`La solicitud web de eliminación se solapa en el perfil: ${JSON.stringify(accountDeleteLayout)}.`);
        }
        await page.setViewportSize(originalViewport);
        await page.locator('button[data-page="3"]:visible').first().click();
        const routePlannerButton = page.locator('#route-planner-open');
        for (const tab of ['done', 'pending', 'trash', 'community']) {
            await page.locator(`[data-routes-tab="${tab}"]`).click();
            const isVisible = await routePlannerButton.isVisible();
            if (isVisible !== (tab === 'done')) {
                throw new Error(`El botón de crear ruta offline tiene visibilidad incorrecta en la pestaña "${tab}".`);
            }
        }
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
            const coreSharedGlobals = {
                '$': typeof globalThis.$,
                CommunityRouteGeometry: typeof globalThis.CommunityRouteGeometry,
                cloudApi: typeof globalThis.cloudApi,
                dashboardUpdateNetworkStatus: typeof globalThis.dashboardUpdateNetworkStatus,
                syncRoutes: typeof globalThis.syncRoutes,
                communityDetailLines: typeof globalThis.communityDetailLines,
                communityDetailRecord: typeof globalThis.communityDetailRecord,
                communityPreviewMap: typeof globalThis.communityPreviewMap,
                communityRenderGroupDuelControls: typeof globalThis.communityRenderGroupDuelControls,
                communitySegmentDraftLayer: typeof globalThis.communitySegmentDraftLayer,
                communitySegmentGeometry: typeof globalThis.communitySegmentGeometry,
                communitySegmentMarkers: typeof globalThis.communitySegmentMarkers,
                communitySegmentSelecting: typeof globalThis.communitySegmentSelecting,
                communitySegmentStart: typeof globalThis.communitySegmentStart,
                communitySetStatus: typeof globalThis.communitySetStatus,
                currentPage: typeof globalThis.currentPage,
                gpsEnsureLocationDisclosure: typeof globalThis.gpsEnsureLocationDisclosure,
                fmtDur: typeof globalThis.fmtDur,
                garageOpenWorkspace: typeof globalThis.garageOpenWorkspace,
                groupDuelLoadRoster: typeof globalThis.groupDuelLoadRoster,
                groupJoined: typeof globalThis.groupJoined,
                groupName: typeof globalThis.groupName,
                lastLat: typeof globalThis.lastLat,
                lastLon: typeof globalThis.lastLon,
                loadGroupRankings: typeof globalThis.loadGroupRankings,
                map: typeof globalThis.map,
                modal: typeof globalThis.modal,
                openCommunitySegmentMap: typeof globalThis.openCommunitySegmentMap,
                openOfflineMaps: typeof globalThis.openOfflineMaps,
                points: typeof globalThis.points,
                renderCommunityCompetitionStatus: typeof globalThis.renderCommunityCompetitionStatus,
                requestCurrentGpsFix: typeof globalThis.requestCurrentGpsFix,
                safetyOpenWorkspace: typeof globalThis.safetyOpenWorkspace,
                savedRoutes: typeof globalThis.savedRoutes,
                toast: typeof globalThis.toast
            };
            const mutableSharedGlobals = {
                communityDetailLines: (() => {
                    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'communityDetailLines');
                    return Boolean(descriptor?.get && descriptor?.set);
                })(),
                communityDetailRecord: (() => {
                    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'communityDetailRecord');
                    return Boolean(descriptor?.get && descriptor?.set);
                })(),
                communityPreviewMap: (() => {
                    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'communityPreviewMap');
                    return Boolean(descriptor?.get && descriptor?.set);
                })(),
                savedRoutes: (() => {
                    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'savedRoutes');
                    return Boolean(descriptor?.get && descriptor?.set);
                })(),
                groupJoined: (() => {
                    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'groupJoined');
                    return Boolean(descriptor?.get && descriptor?.set);
                })(),
                points: (() => {
                    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'points');
                    return Boolean(descriptor?.get && descriptor?.set);
                })()
            };
            const deferredGlobals = {
                clearCommunityLeagueForGroupChange: typeof globalThis.clearCommunityLeagueForGroupChange,
                communityBeginSegmentCreation: typeof globalThis.communityBeginSegmentCreation,
                communityCancelSegmentCreation: typeof globalThis.communityCancelSegmentCreation,
                communityLoadSegments: typeof globalThis.communityLoadSegments,
                communityLoadSocial: typeof globalThis.communityLoadSocial,
                communityPickSegmentPoint: typeof globalThis.communityPickSegmentPoint,
                communityScheduleAutomaticSegmentEffortScan: typeof globalThis.communityScheduleAutomaticSegmentEffortScan,
                communitySetSection: typeof globalThis.communitySetSection,
                communitySocialError: typeof globalThis.communitySocialError,
                communitySubmitSegment: typeof globalThis.communitySubmitSegment,
                refreshCommunityLeague: typeof globalThis.refreshCommunityLeague,
                toolsCloseWorkspaces: typeof globalThis.toolsCloseWorkspaces,
                toolsHandleBackButton: typeof globalThis.toolsHandleBackButton,
                toolsOpenWorkspace: typeof globalThis.toolsOpenWorkspace,
                toolsScrollToTop: typeof globalThis.toolsScrollToTop
            };
            try {
                dashboardUpdateNetworkStatus();
                await syncRoutes(true);
                const loadBundle = source => new Promise((resolve, reject) => {
                    const script = document.createElement('script');
                    script.src = source;
                    script.onload = resolve;
                    script.onerror = () => reject(new Error(`No se pudo cargar el bundle diferido ${source}.`));
                    document.head.appendChild(script);
                });
                await loadBundle('app/community.bundle.js');
                await loadBundle('app/tools.bundle.js');
                Object.assign(deferredGlobals, {
                    clearCommunityLeagueForGroupChange: typeof globalThis.clearCommunityLeagueForGroupChange,
                    communityBeginSegmentCreation: typeof globalThis.communityBeginSegmentCreation,
                    communityCancelSegmentCreation: typeof globalThis.communityCancelSegmentCreation,
                    communityLoadSegments: typeof globalThis.communityLoadSegments,
                    communityLoadSocial: typeof globalThis.communityLoadSocial,
                    communityPickSegmentPoint: typeof globalThis.communityPickSegmentPoint,
                    communityScheduleAutomaticSegmentEffortScan: typeof globalThis.communityScheduleAutomaticSegmentEffortScan,
                    communitySetSection: typeof globalThis.communitySetSection,
                    communitySocialError: typeof globalThis.communitySocialError,
                    communitySubmitSegment: typeof globalThis.communitySubmitSegment,
                    refreshCommunityLeague: typeof globalThis.refreshCommunityLeague,
                    toolsCloseWorkspaces: typeof globalThis.toolsCloseWorkspaces,
                    toolsHandleBackButton: typeof globalThis.toolsHandleBackButton,
                    toolsOpenWorkspace: typeof globalThis.toolsOpenWorkspace,
                    toolsScrollToTop: typeof globalThis.toolsScrollToTop
                });
                return { sharedGlobals, coreSharedGlobals, mutableSharedGlobals, deferredGlobals, error: '' };
            } catch (error) {
                return {
                    sharedGlobals,
                    coreSharedGlobals,
                    mutableSharedGlobals,
                    deferredGlobals,
                    error: `${error.name}: ${error.message}`
                };
            }
        });
        if (isolatedCloudResult.error) {
            throw new Error(`El bundle aislado falló al cargar o sincronizar: ${isolatedCloudResult.error}`);
        }
        if (Object.values(isolatedCloudResult.sharedGlobals).some(type => type !== 'function'
            && type !== 'number')) {
            throw new Error(`El bundle aislado no expuso los símbolos compartidos: ${JSON.stringify(isolatedCloudResult.sharedGlobals)}`);
        }
        if (Object.values(isolatedCloudResult.coreSharedGlobals).some(type => type === 'undefined')) {
            throw new Error(`El core no expuso símbolos compartidos: ${JSON.stringify(isolatedCloudResult.coreSharedGlobals)}`);
        }
        if (Object.values(isolatedCloudResult.mutableSharedGlobals).some(hasAccessors => hasAccessors !== true)) {
            throw new Error(`El core no expuso accesores mutables compartidos: ${JSON.stringify(isolatedCloudResult.mutableSharedGlobals)}`);
        }
        if (Object.values(isolatedCloudResult.deferredGlobals).some(type => type === 'undefined')) {
            throw new Error(`Los bundles diferidos no expusieron sus APIs: ${JSON.stringify(isolatedCloudResult.deferredGlobals)}`);
        }

        const deletionRequests = [];
        const deletionPage = await context.newPage();
        await deletionPage.route('**/api/collections/users/auth-with-password', route =>
            route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ token: 'temporary-test-token' })
            }));
        await deletionPage.route('**/api/mtb/account/delete', route => {
            deletionRequests.push({
                authorization: route.request().headers().authorization,
                body: route.request().postDataJSON()
            });
            return route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ ok: true })
            });
        });
        await deletionPage.goto(`${origin}/delete-account.html`, { waitUntil: 'domcontentloaded' });
        await deletionPage.locator('#account-email').fill('test@example.invalid');
        await deletionPage.locator('#account-password').fill('test-only-password');
        await deletionPage.locator('#account-confirmation').check();
        await deletionPage.locator('#account-deletion-submit').click();
        await deletionPage.waitForFunction(() =>
            document.getElementById('account-deletion-status')?.textContent
                === 'La cuenta y los datos asociados del servidor se han eliminado.',
        null, { timeout: 5000 });
        if (deletionRequests.length !== 1
            || deletionRequests[0].authorization !== 'temporary-test-token'
            || deletionRequests[0].body.password !== 'test-only-password') {
            throw new Error('El flujo web de eliminación no envió la confirmación esperada.');
        }
        if (await deletionPage.evaluate(() => sessionStorage.length !== 0)) {
            throw new Error('El flujo web de eliminación guardó una sesión en el navegador.');
        }
        await deletionPage.close();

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
