import { createRouter } from 'valhalla-browser';

window.MTBRouteEngine = Object.freeze({ createRouter });
window.dispatchEvent(new Event('mtb-route-engine-ready'));
