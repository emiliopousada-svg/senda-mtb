'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function makeElement(tag = '') {
    const listeners = new Map();
    return {
        tag,
        children: [],
        dataset: {},
        value: '',
        textContent: '',
        className: '',
        append(...items) { this.children.push(...items); },
        appendChild(item) { this.children.push(item); return item; },
        replaceChildren(...items) { this.children = items; },
        addEventListener(name, callback) { listeners.set(name, callback); },
        setAttribute() {},
        async trigger(name) { return listeners.get(name)?.({ target: this }); }
    };
}

test('community comments submit with the account nickname as their public alias', async () => {
    const elements = new Map();
    const calls = [];
    const context = vm.createContext({
        Cloud: { loggedIn: () => true, uid: 'user-1', nickname: 'Rider' },
        navigator: { onLine: true },
        document: { createElement: tag => makeElement(tag) },
        $: id => {
            if (!elements.has(id)) elements.set(id, makeElement(id));
            return elements.get(id);
        },
        async cloudApi(path, method = 'GET', body) {
            calls.push({ path, method, body });
            if (method === 'POST') return { id: 'comment-1' };
            return { items: [] };
        },
        console: { warn() {} },
        toast() {}
    });
    const sourcePath = path.join(__dirname, '..', 'app', 'community-social.js');
    vm.runInContext(fs.readFileSync(sourcePath, 'utf8'), context, { filename: sourcePath });
    const comments = makeElement('comments');
    const form = makeElement('form');

    await context.communityLoadComments({ id: 'route-1' }, comments, form, () => true);
    const input = form.children[0];
    const submit = form.children[1];
    input.value = 'Buen recorrido';
    await submit.trigger('click');

    const post = calls.find(call => call.method === 'POST');
    assert.deepEqual(post && JSON.parse(JSON.stringify(post.body)), {
        owner: 'user-1',
        route: 'route-1',
        alias: 'Rider',
        comment: 'Buen recorrido'
    });
});

test('community comments are gated with profile guidance when the account nickname is missing', async () => {
    const calls = [];
    const context = vm.createContext({
        Cloud: { loggedIn: () => true, uid: 'user-1', nickname: '' },
        navigator: { onLine: true },
        document: { createElement: tag => makeElement(tag) },
        $: id => makeElement(id),
        async cloudApi(path, method = 'GET') { calls.push({ path, method }); return { items: [] }; },
        console: { warn() {} },
        toast() {}
    });
    const sourcePath = path.join(__dirname, '..', 'app', 'community-social.js');
    vm.runInContext(fs.readFileSync(sourcePath, 'utf8'), context, { filename: sourcePath });
    const form = makeElement('form');

    await context.communityLoadComments({ id: 'route-1' }, makeElement('comments'), form, () => true);

    assert.equal(form.children.length, 0);
    assert.match(form.textContent, /apodo/i);
    assert.equal(calls.filter(call => call.method === 'POST').length, 0);
});

test('community ratings are gated with profile guidance when the account nickname is missing', async () => {
    const context = vm.createContext({
        Cloud: { loggedIn: () => true, uid: 'user-1', nickname: '' },
        navigator: { onLine: true },
        document: { createElement: tag => makeElement(tag) },
        Option: class Option { constructor(text, value) { this.text = text; this.value = value; } },
        $: id => makeElement(id),
        async cloudApi() { return { items: [] }; },
        console: { warn() {} },
        toast() {}
    });
    const sourcePath = path.join(__dirname, '..', 'app', 'community-social.js');
    vm.runInContext(fs.readFileSync(sourcePath, 'utf8'), context, { filename: sourcePath });
    const form = makeElement('form');

    await context.communityLoadRatings({ id: 'route-1' }, makeElement('summary'), form, () => true);

    assert.equal(form.children.length, 0);
    assert.match(form.textContent, /apodo/i);
});
