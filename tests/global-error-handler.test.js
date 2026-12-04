'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(
    path.join(__dirname, '..', 'app', 'global-error-handler.js'),
    'utf8'
);

function errorHandlerContext() {
    const listeners = new Map();
    const logs = [];
    const notices = [];
    let now = 100000;
    const window = {
        addEventListener(name, callback) { listeners.set(name, callback); }
    };
    const context = vm.createContext({
        window,
        Date: { now: () => now },
        console: { error: (...args) => logs.push(args) },
        toast: (...args) => notices.push(args)
    });
    vm.runInContext(source, context);
    return {
        listeners,
        logs,
        notices,
        context,
        window,
        advance(ms) { now += ms; }
    };
}

test('global error handler logs uncaught errors and rate-limits generic user notices', () => {
    const fixture = errorHandlerContext();
    let prevented = false;
    fixture.listeners.get('error')({
        target: fixture.window,
        error: new Error('test failure'),
        preventDefault() { prevented = true; }
    });

    assert.equal(fixture.logs.length, 1);
    assert.equal(fixture.notices.length, 1);
    assert.equal(prevented, false);

    fixture.advance(1000);
    fixture.listeners.get('unhandledrejection')({ reason: new Error('async failure') });
    assert.equal(fixture.logs.length, 2);
    assert.equal(fixture.notices.length, 1);

    fixture.advance(30000);
    fixture.listeners.get('unhandledrejection')({ reason: 'late failure' });
    assert.equal(fixture.notices.length, 2);
});

test('global error handler ignores resource loading errors', () => {
    const fixture = errorHandlerContext();
    fixture.listeners.get('error')({
        target: {},
        message: 'image failed'
    });

    assert.equal(fixture.logs.length, 0);
    assert.equal(fixture.notices.length, 0);
});

test('global error handler does not consume the notice cooldown before toast is available', () => {
    const fixture = errorHandlerContext();
    delete fixture.context.toast;
    fixture.listeners.get('error')({
        target: fixture.window,
        error: new Error('early failure')
    });

    fixture.context.toast = (...args) => fixture.notices.push(args);
    fixture.listeners.get('unhandledrejection')({ reason: 'later failure' });

    assert.equal(fixture.notices.length, 1);
});

test('core bundle registers the handler immediately after configuration', () => {
    const prepareWeb = fs.readFileSync(
        path.join(__dirname, '..', 'scripts', 'prepare-web.js'),
        'utf8'
    );
    const configIndex = prepareWeb.indexOf("'app/config.js'");
    const handlerIndex = prepareWeb.indexOf("'app/global-error-handler.js'");
    const statisticsIndex = prepareWeb.indexOf("'app/statistics-engine.js'");

    assert.ok(configIndex >= 0);
    assert.ok(handlerIndex > configIndex);
    assert.ok(statisticsIndex > handlerIndex);
});
