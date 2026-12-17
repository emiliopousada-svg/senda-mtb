'use strict';

async function accountDeletionResponsePayload(response) {
    let payload;
    try {
        payload = await response.json();
    } catch (error) {
        throw new Error(`El servidor devolvió una respuesta no válida (${response.status}).`);
    }
    if (!response.ok) {
        const message = payload && typeof payload.message === 'string'
            ? payload.message
            : `La solicitud no se completó (${response.status}).`;
        throw new Error(message);
    }
    return payload;
}

async function accountDeletionRequest({ email, password, confirmed, fetchImpl = fetch }) {
    if (!confirmed) throw new Error('Confirma que entiendes que la eliminación es permanente.');
    const authResponse = await fetchImpl('/api/collections/users/auth-with-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identity: email, password }),
        cache: 'no-store',
        credentials: 'same-origin'
    });
    const auth = await accountDeletionResponsePayload(authResponse);
    if (typeof auth.token !== 'string' || !auth.token) {
        throw new Error('No se pudo autenticar la cuenta. Comprueba los datos e inténtalo de nuevo.');
    }

    const deletionResponse = await fetchImpl('/api/mtb/account/delete', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: auth.token
        },
        body: JSON.stringify({ password }),
        cache: 'no-store',
        credentials: 'same-origin'
    });
    return accountDeletionResponsePayload(deletionResponse);
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { accountDeletionRequest };
}

if (typeof document !== 'undefined') {
    const form = document.getElementById('account-deletion-form');
    if (form) {
        const email = document.getElementById('account-email');
        const password = document.getElementById('account-password');
        const confirmation = document.getElementById('account-confirmation');
        const status = document.getElementById('account-deletion-status');
        const submit = document.getElementById('account-deletion-submit');
        form.addEventListener('submit', async event => {
            event.preventDefault();
            if (!form.reportValidity()) return;
            submit.disabled = true;
            status.textContent = 'Comprobando la cuenta y procesando la eliminación…';
            try {
                await accountDeletionRequest({
                    email: email.value.trim(),
                    password: password.value,
                    confirmed: confirmation.checked
                });
                status.textContent = 'La cuenta y los datos asociados del servidor se han eliminado.';
                form.reset();
            } catch (error) {
                status.textContent = error.message || 'No se pudo completar la solicitud. Inténtalo de nuevo.';
            } finally {
                password.value = '';
                submit.disabled = false;
            }
        });
    }
}
