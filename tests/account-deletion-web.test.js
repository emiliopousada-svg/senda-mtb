'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { accountDeletionRequest } = require('../app/account-deletion-web.js');

test('web account deletion authenticates and uses the returned token only for the delete request', async () => {
    const calls = [];
    const result = await accountDeletionRequest({
        email: 'rider@example.test',
        password: 'secret',
        confirmed: true,
        fetchImpl: async (url, options) => {
            calls.push({ url, options });
            return {
                ok: true,
                status: 200,
                async json() {
                    return url.includes('auth-with-password')
                        ? { token: 'ephemeral-token' }
                        : { ok: true };
                }
            };
        }
    });

    assert.deepEqual(result, { ok: true });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, '/api/collections/users/auth-with-password');
    assert.equal(calls[0].options.cache, 'no-store');
    assert.equal(calls[0].options.credentials, 'same-origin');
    assert.equal(calls[1].url, '/api/mtb/account/delete');
    assert.equal(calls[1].options.headers.Authorization, 'ephemeral-token');
    assert.equal(calls[1].options.body, JSON.stringify({ password: 'secret' }));
});

test('web account deletion requires explicit confirmation before contacting the server', async () => {
    let requestCount = 0;
    await assert.rejects(accountDeletionRequest({
        email: 'rider@example.test',
        password: 'secret',
        confirmed: false,
        fetchImpl: async () => { requestCount++; }
    }), /permanente/);
    assert.equal(requestCount, 0);
});

test('web account deletion does not call the delete endpoint after authentication fails', async () => {
    const calls = [];
    await assert.rejects(accountDeletionRequest({
        email: 'rider@example.test',
        password: 'wrong',
        confirmed: true,
        fetchImpl: async url => {
            calls.push(url);
            return {
                ok: false,
                status: 400,
                async json() { return { message: 'No se pudo autenticar.' }; }
            };
        }
    }), /No se pudo autenticar/);
    assert.deepEqual(calls, ['/api/collections/users/auth-with-password']);
});

test('web account deletion reports a server refusal instead of success', async () => {
    const calls = [];
    await assert.rejects(accountDeletionRequest({
        email: 'rider@example.test',
        password: 'secret',
        confirmed: true,
        fetchImpl: async url => {
            calls.push(url);
            return {
                ok: !url.includes('/api/mtb/account/delete'),
                status: url.includes('/api/mtb/account/delete') ? 409 : 200,
                async json() {
                    return url.includes('/api/mtb/account/delete')
                        ? { message: 'Transfiere la administración o elimina tus grupos antes de borrar la cuenta.' }
                        : { token: 'ephemeral-token' };
                }
            };
        }
    }), /Transfiere la administración/);
    assert.equal(calls.length, 2);
});
