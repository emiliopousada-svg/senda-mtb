'use strict';

importScripts('route-files.js');

self.addEventListener('message', event => {
    const request = event.data || {};
    if (typeof DOMParser === 'undefined' && !/\.(?:json|geojson)$/i.test(request.fname || '')) {
        self.postMessage({ fallback: true });
        return;
    }

    try {
        self.postMessage({ parsed: parseTrack(request.text, request.fname) });
    } catch (error) {
        self.postMessage({
            error: { message: String(error && error.message || error) }
        });
    }
});
