'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');

const CONTENT_TYPES = {
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.wasm': 'application/wasm'
};

function resolveStaticPath(root, requestUrl) {
    let pathname;
    try {
        pathname = decodeURIComponent(new URL(requestUrl, 'http://127.0.0.1').pathname);
    } catch (error) {
        return null;
    }
    if (pathname.includes('\0')) return null;
    if (pathname === '/') pathname = '/index.html';
    const absoluteRoot = path.resolve(root);
    const filePath = path.resolve(absoluteRoot, `.${pathname}`);
    if (!filePath.startsWith(`${absoluteRoot}${path.sep}`)) return null;
    return filePath;
}

function createDevServer(root = path.join(__dirname, '..', 'www')) {
    const absoluteRoot = path.resolve(root);
    return http.createServer((request, response) => {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
            response.writeHead(405, { Allow: 'GET, HEAD' }).end();
            return;
        }
        const filePath = resolveStaticPath(absoluteRoot, request.url || '/');
        if (!filePath) {
            response.writeHead(404).end();
            return;
        }
        fs.stat(filePath, (error, stats) => {
            if (error || !stats.isFile()) {
                response.writeHead(404).end();
                return;
            }
            const headers = {
                'Cache-Control': 'no-store',
                'Content-Length': stats.size,
                'Content-Type': CONTENT_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
                'X-Content-Type-Options': 'nosniff'
            };
            const relativePath = path.relative(absoluteRoot, filePath).split(path.sep).join('/');
            if (relativePath === 'lib/worker.js') {
                headers['Content-Security-Policy'] = "default-src 'self'; base-uri 'none'; object-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'";
            }
            response.writeHead(200, headers);
            if (request.method === 'HEAD') {
                response.end();
                return;
            }
            const stream = fs.createReadStream(filePath);
            stream.on('error', streamError => {
                console.error('No se pudo servir el recurso de desarrollo:', streamError);
                if (!response.headersSent) response.writeHead(500);
                response.end();
            });
            stream.pipe(response);
        });
    });
}

function startDevelopmentServer() {
    if (process.env.MTB_APP_ENV && process.env.MTB_APP_ENV.toLowerCase() !== 'development') {
        throw new Error('npm run dev solo admite MTB_APP_ENV=development.');
    }
    process.env.MTB_APP_ENV = 'development';
    require('./prepare-web');

    const portText = process.env.MTB_DEV_PORT || '4173';
    const port = Number(portText);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(`MTB_DEV_PORT no es válido: ${portText}`);
    }
    const server = createDevServer();
    server.listen(port, '127.0.0.1', () => {
        console.log(`Desarrollo disponible en http://127.0.0.1:${port}`);
    });
    return server;
}

if (require.main === module) startDevelopmentServer();

module.exports = { createDevServer, resolveStaticPath, startDevelopmentServer };
