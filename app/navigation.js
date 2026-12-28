'use strict';

//  NAVEGACIÓN ENTRE PÁGINAS
// ============================================================
let currentPage = 5;
const pageHistory = [currentPage];
const appDomainPromises = new Map();
const appDomainsLoaded = new Set();
const appDomainScripts = Object.freeze({
    community: 'app/community.bundle.js',
    tools: 'app/tools.bundle.js'
});
const appLibraryAssets = Object.freeze({
    fit: { script: 'lib/fit.js' },
    maplibre: {
        script: 'lib/maplibre-gl.js',
        stylesheet: 'lib/maplibre-gl.css',
        worker: 'lib/maplibre-gl-worker.mjs'
    }
});
const appLibraryPromises = new Map();
const swiper = $('swiper');
const navBtns = document.querySelectorAll('.nav-btn');
const carouselPageOrder = [5, 3, 0, 2, 1, 4, 6, 7];
const mainMenuPageOrder = Array.from(navBtns, button => Number(button.dataset.page));
const mapPage = document.getElementById('page-map');
let mapNavHideTimer = null;

function hideMapNavigation() {
    document.body.classList.remove('map-nav-visible');
    clearTimeout(mapNavHideTimer);
    mapNavHideTimer = null;
}

function showMapNavigation() {
    if (currentPage !== 0 || !window.matchMedia('(orientation: landscape) and (max-width: 1280px)').matches) return;
    document.body.classList.add('map-nav-visible');
    clearTimeout(mapNavHideTimer);
    mapNavHideTimer = setTimeout(hideMapNavigation, 4000);
}

function appLibraryIsLoaded(name) {
    if (name === 'fit') return typeof MTBFit !== 'undefined' && typeof MTBFit.parseFitFile === 'function';
    if (name === 'maplibre') return typeof window.maplibregl !== 'undefined';
    return false;
}

function appLibraryConfigure(name, asset) {
    if (name !== 'maplibre') return;
    if (typeof window.maplibregl.setWorkerUrl !== 'function') {
        throw new Error('MapLibre no expone la configuración de su worker.');
    }
    window.maplibregl.setWorkerUrl(new URL(asset.worker, document.baseURI).href);
}

function loadAppLibraryStylesheet(name, href) {
    const selector = `link[data-app-library="${name}"]`;
    const existing = document.querySelector(selector);
    if (existing && existing.dataset.loaded === 'true') return Promise.resolve();

    return new Promise((resolve, reject) => {
        const link = existing || document.createElement('link');
        const onLoad = () => {
            link.dataset.loaded = 'true';
            resolve();
        };
        const onError = () => {
            link.remove();
            reject(new Error(`No se pudo cargar la hoja de estilos de "${name}".`));
        };
        link.addEventListener('load', onLoad, { once: true });
        link.addEventListener('error', onError, { once: true });
        if (!existing) {
            link.rel = 'stylesheet';
            link.href = href;
            link.setAttribute('data-app-library', name);
            document.head.appendChild(link);
        }
    });
}

function loadAppLibrary(name) {
    if (!Object.prototype.hasOwnProperty.call(appLibraryAssets, name)) {
        return Promise.reject(new Error(`Biblioteca de aplicación desconocida: ${name}`));
    }
    const asset = appLibraryAssets[name];
    if (appLibraryIsLoaded(name)) {
        try {
            appLibraryConfigure(name, asset);
            return Promise.resolve();
        } catch (error) {
            return Promise.reject(error);
        }
    }
    if (appLibraryPromises.has(name)) return appLibraryPromises.get(name);

    const loading = (async () => {
        if (asset.stylesheet) await loadAppLibraryStylesheet(name, asset.stylesheet);
        await new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = asset.script;
            script.async = true;
            script.addEventListener('load', () => {
                if (!appLibraryIsLoaded(name)) {
                    script.remove();
                    reject(new Error(`La biblioteca "${name}" se cargó sin inicializarse.`));
                    return;
                }
                try {
                    appLibraryConfigure(name, asset);
                    resolve();
                } catch (error) {
                    script.remove();
                    reject(error);
                }
            }, { once: true });
            script.addEventListener('error', () => {
                script.remove();
                reject(new Error(`No se pudo cargar la biblioteca "${name}".`));
            }, { once: true });
            document.head.appendChild(script);
        });
    })();
    appLibraryPromises.set(name, loading);
    loading.then(
        () => {},
        () => {
            if (appLibraryPromises.get(name) === loading) appLibraryPromises.delete(name);
        }
    );
    return loading;
}

function loadAppDomain(domain) {
    if (!Object.prototype.hasOwnProperty.call(appDomainScripts, domain)) {
        return Promise.reject(new Error(`Dominio de aplicación desconocido: ${domain}`));
    }
    if (appDomainsLoaded.has(domain)) return Promise.resolve();
    if (appDomainPromises.has(domain)) return appDomainPromises.get(domain);

    const script = document.createElement('script');
    script.src = appDomainScripts[domain];
    script.async = true;
    const loading = new Promise((resolve, reject) => {
        script.addEventListener('load', () => {
            appDomainsLoaded.add(domain);
            resolve();
        }, { once: true });
        script.addEventListener('error', () => {
            appDomainPromises.delete(domain);
            reject(new Error(`No se pudo cargar el dominio de aplicación "${domain}".`));
        }, { once: true });
    });
    appDomainPromises.set(domain, loading);
    document.head.appendChild(script);
    return loading;
}

function loadAppDomainForPage(domain, page) {
    if (appDomainsLoaded.has(domain)) {
        if (domain === 'community' && currentPage === page && typeof loadGroupRankings === 'function') {
            loadGroupRankings();
        }
        return;
    }
    if (appDomainPromises.has(domain)) return;
    loadAppDomain(domain).then(() => {
        if (domain === 'community') {
            if (currentPage === page && typeof loadGroupRankings === 'function') loadGroupRankings();
            if (typeof communityScheduleAutomaticSegmentEffortScan === 'function') {
                communityScheduleAutomaticSegmentEffortScan();
            }
        }
    }).catch(error => {
        console.error(error);
        toast(`No se pudo cargar ${domain === 'community' ? 'la comunidad' : 'las herramientas'}. Comprueba la conexión e inténtalo de nuevo.`);
    });
}

mapPage?.addEventListener('click', showMapNavigation);

document.querySelector('.brand-lockup')?.addEventListener('click', event => {
    event.preventDefault();
    goToPage(5);
});

function goToAdjacentPage(direction) {
    const position = carouselPageOrder.indexOf(currentPage);
    const nextPage = carouselPageOrder[position + direction];
    if (nextPage !== undefined) goToPage(nextPage);
}

function setSwiperPosition(index, immediate = false) {
    const targetPage = swiper.children[index];
    if (!targetPage) {
        console.error(`No existe la página ${index} dentro del carrusel.`);
        swiper.style.transform = 'translate3d(0,0,0)';
        return;
    }

    const pageOffset = targetPage.getBoundingClientRect().left - swiper.getBoundingClientRect().left;
    if (immediate) swiper.style.transition = 'none';
    swiper.style.transform = `translate3d(-${pageOffset}px,0,0)`;
    if (immediate) requestAnimationFrame(() => { swiper.style.transition = ''; });
}

document.addEventListener('DOMContentLoaded', () => {
    document.body.dataset.currentPage = String(currentPage);
    navBtns.forEach(btn => {
        const active = Number(btn.dataset.page) === currentPage;
        btn.classList.toggle('active', active);
        if (active && typeof btn.setAttribute === 'function') btn.setAttribute('aria-current', 'page');
        else if (typeof btn.removeAttribute === 'function') btn.removeAttribute('aria-current');
    });
    setSwiperPosition(currentPage, true);
    requestAnimationFrame(() => setSwiperPosition(currentPage, true));
    dashboardUpdateNav?.(currentPage);
});

function renderPage(index) {
    const previousPage = currentPage;
    if (index !== 0) hideMapNavigation();
    if (index !== 7 && typeof toolsCloseWorkspaces === 'function') toolsCloseWorkspaces();
    if (previousPage === 3 && index !== 3 && typeof routesDisposePageResources === 'function') {
        routesDisposePageResources();
    }
    if (previousPage === 5 && index !== 5 && typeof dashboardDisposeMapPreview === 'function') {
        dashboardDisposeMapPreview();
    }
    if (previousPage === 4 && index !== 4 && typeof accountAvatarDisposePreview === 'function') {
        accountAvatarDisposePreview();
    }
    currentPage = index;
    if (typeof appStateUpdate === 'function') appStateUpdate({ currentPage: index });
    setSwiperPosition(index);
    const navPage = index === 6 ? 0 : index;
    navBtns.forEach(btn => {
        const active = Number(btn.dataset.page) === navPage;
        btn.classList.toggle('active', active);
        if (active && typeof btn.setAttribute === 'function') btn.setAttribute('aria-current', 'page');
        else if (typeof btn.removeAttribute === 'function') btn.removeAttribute('aria-current');
    });
    document.body.dataset.currentPage = String(index);
    if (typeof cockpitUpdateOledSaver === 'function') cockpitUpdateOledSaver();
    if (typeof screenScheduleDim === 'function') screenScheduleDim();
    if (typeof dashboardUpdateNav === 'function') dashboardUpdateNav(index);
    if (index === 6 && typeof cockpitRender === 'function') cockpitRender();
    if (index === 1 && typeof statsLoadAdvanced === 'function') {
        const refreshAfterLoad = statsNeedsRefresh || !statsAdvancedChartsInitialized;
        void statsLoadAdvanced().then(() => {
            if (currentPage === 1 && refreshAfterLoad) refreshStats();
        }).catch(error => {
            console.error(error);
            toast('No se pudieron cargar las estadísticas avanzadas.');
        });
    } else if (index === 1 && statsNeedsRefresh) {
        requestAnimationFrame(refreshStats);
    }
    if (index === 2) loadAppDomainForPage('community', index);
    if (index === 7) loadAppDomainForPage('tools', index);
    if (index === 3 && previousPage !== 3 && typeof renderSavedRoutes === 'function') renderSavedRoutes();
    if (index === 3 && typeof routingGraphRenderInstalled === 'function') void routingGraphRenderInstalled();
    if (index === 0 && map) setTimeout(() => map.invalidateSize(), 150);
    if (index === 0 && typeof syncSharedPois === 'function') syncSharedPois();
    if ((index === 0 || index === 2) && typeof refreshFriends === 'function') refreshFriends();
    if (index === 5) {
        if (statsNeedsRefresh) requestAnimationFrame(refreshStats);
        if (typeof dashboardRender === 'function') dashboardRender();
    }
    if (index === 4) {
        if (typeof accountAvatarRestorePreview === 'function') accountAvatarRestorePreview();
        if (typeof renderAccount === 'function') renderAccount();
        if (typeof profileRender === 'function') profileRender();
        if (typeof profileOpenEditorOnFirstVisit === 'function') profileOpenEditorOnFirstVisit();
    }
}

function goToPage(index, { resetScroll = false } = {}) {
    if (!Number.isInteger(index) || index < 0 || index >= swiper.children.length) {
        console.warn('Se ignoró una navegación a una pantalla no válida:', index);
        return;
    }
    if (index !== currentPage) {
        pageHistory.push(currentPage);
        if (pageHistory.length > 20) pageHistory.shift();
    }
    renderPage(index);
    if (resetScroll) swiper.children[index].scrollTop = 0;
}

function previousMainMenuPage(index) {
    if (index === 6 || index === 7) return mainMenuPageOrder[0];
    const position = mainMenuPageOrder.indexOf(index);
    return position > 0 ? mainMenuPageOrder[position - 1] : null;
}

function goBackPage() {
    if (pageHistory.length <= 1) return false;
    pageHistory.pop();
    renderPage(pageHistory[pageHistory.length - 1]);
    return true;
}

// Android delega aquí el botón Atrás para navegar por las páginas antes de salir.
// Devolver true significa que la pulsación quedó atendida por la aplicación.
window.mtbHandleHardwareBack = function () {
    if (typeof handleAppBack === 'function') {
        if (handleAppBack()) return true;
        if (typeof window.mtbRequestAppExit === 'function') {
            window.mtbRequestAppExit();
            return true;
        }
        return false;
    }
    const modalDialog = $('modal');
    if (modalDialog && modalDialog.classList && modalDialog.classList.contains('show')) {
        $('modal-cancel').click();
        return true;
    }
    const avatarDialog = $('home-avatar-dialog');
    if (avatarDialog && avatarDialog.open) {
        avatarDialog.close();
        return true;
    }
    if (currentPage === 7 && typeof toolsHandleBackButton === 'function' && toolsHandleBackButton()) {
        return true;
    }
    if (typeof handleCommunityBackButton === 'function' && handleCommunityBackButton()) return true;
    const previousPage = previousMainMenuPage(currentPage);
    if (previousPage !== null) {
        goToPage(previousPage);
        return true;
    }
    if (typeof window.mtbRequestAppExit === 'function') {
        window.mtbRequestAppExit();
        return true;
    }
    return false;
};

// Deslizamiento táctil horizontal (no actúa sobre el mapa, gráficas ni diálogos)
let touchStartX = 0, touchStartY = 0, swipeBlocked = false, statsSwipeStart = false;

document.addEventListener('touchstart', e => {
    const t = e.target;
    statsSwipeStart = !!(t.closest && t.closest('#stats-carousel'));
    swipeBlocked = statsSwipeStart
        ? !!(t.closest && t.closest('button, input, select, canvas, .leaflet-container'))
        : !!(t.closest && t.closest('#map, .leaflet-container, canvas, input, select, #modal'));
    touchStartX = e.changedTouches[0].screenX;
    touchStartY = e.changedTouches[0].screenY;
}, { passive: true });

document.addEventListener('touchend', e => {
    if (swipeBlocked) return;
    const diffX = touchStartX - e.changedTouches[0].screenX;
    const diffY = touchStartY - e.changedTouches[0].screenY;
    if (Math.abs(diffX) > 70 && Math.abs(diffY) < 60) {
        if (statsSwipeStart && currentPage === 1) {
            const lastStatsSlide = document.querySelectorAll('[data-stats-slide]').length - 1;
            if (diffX > 0 && activeStatsSlide < lastStatsSlide) setStatsSlide(activeStatsSlide + 1);
            else if (diffX < 0 && activeStatsSlide > 0) setStatsSlide(activeStatsSlide - 1);
            return;
        }
        if (diffX > 0) goToAdjacentPage(1);
        else if (diffX < 0) goToAdjacentPage(-1);
    }
}, { passive: true });

const refreshSwiperPosition = () => requestAnimationFrame(() => setSwiperPosition(currentPage, true));
window.addEventListener('resize', refreshSwiperPosition, { passive: true });
window.addEventListener('orientationchange', refreshSwiperPosition, { passive: true });
window.visualViewport?.addEventListener('resize', refreshSwiperPosition, { passive: true });
if (typeof ResizeObserver !== 'undefined' && swiper.children[0]) {
    new ResizeObserver(refreshSwiperPosition).observe(swiper.children[0]);
}

window.addEventListener('pageshow', refreshSwiperPosition, { passive: true });

// ============================================================
