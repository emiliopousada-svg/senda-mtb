'use strict';

let groupDuelRosterCache = null;
let groupDuelRosterKey = '';
let groupDuelRosterPromise = null;

function groupDuelContextKey() {
    return `${Cloud.server}|${Cloud.uid}|${Cloud.groupCode}`;
}

async function groupDuelLoadRoster() {
    if (!Cloud.loggedIn() || !Cloud.groupCode) return [];
    const key = groupDuelContextKey();
    if (groupDuelRosterKey !== key) groupDuelRosterCache = null;
    if (groupDuelRosterCache && groupDuelRosterKey === key) return groupDuelRosterCache;
    if (groupDuelRosterPromise && groupDuelRosterKey === key) return groupDuelRosterPromise;
    groupDuelRosterKey = key;
    const server = Cloud.server;
    const uid = Cloud.uid;
    const groupCode = Cloud.groupCode;
    const promise = cloudApi('/api/mtb/groups/duels', 'GET', null, { server })
        .then(result => {
            if (!Cloud.loggedIn() || Cloud.server !== server || Cloud.uid !== uid
                || Cloud.groupCode !== groupCode) return [];
            groupDuelRosterCache = Array.isArray(result.members) ? result.members : [];
            return groupDuelRosterCache;
        })
        .finally(() => {
            if (groupDuelRosterPromise === promise) groupDuelRosterPromise = null;
        });
    groupDuelRosterPromise = promise;
    return promise;
}

function communityRenderGroupDuelControls(card, segment, members) {
    if (!Cloud.loggedIn() || !Cloud.groupCode || !Array.isArray(members) || !members.length) return;
    const controls = document.createElement('div');
    controls.className = 'community-duel-controls';
    const select = document.createElement('select');
    select.setAttribute('aria-label', `Elige un rival para ${segment.title || 'este segmento'}`);
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Elige un miembro del grupo';
    select.appendChild(placeholder);
    members.forEach(member => {
        const option = document.createElement('option');
        option.value = member.userId;
        option.textContent = member.nickname || 'Miembro';
        select.appendChild(option);
    });
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn-small secondary';
    button.textContent = 'Retar';
    button.disabled = true;
    select.addEventListener('change', () => { button.disabled = !select.value; });
    button.addEventListener('click', async () => {
        if (!select.value) return;
        const rival = members.find(member => member.userId === select.value);
        const confirmed = await modal({
            message: `¿Retar a ${rival ? rival.nickname : 'este miembro'} en «${segment.title || 'este segmento'}»? Si acepta, ambos tendréis siete días para mejorar el tiempo. Los tiempos se calculan en el servidor a partir de rutas sincronizadas; esto no acredita por sí solo la autenticidad del GPS.`,
            ok: 'Enviar reto'
        });
        if (!confirmed) return;
        button.disabled = true;
        try {
            await cloudApi('/api/mtb/groups/duels', 'POST', {
                segmentId: segment.id,
                opponentId: select.value
            });
            toast('Reto enviado; el miembro debe aceptarlo para iniciar los siete días.');
            await loadGroupDuels();
        } catch (error) {
            console.warn('No se pudo crear el duelo:', error);
            toast(`No se pudo enviar el reto: ${error.message || 'error de conexión'}`, 6000);
        } finally {
            button.disabled = !select.value;
        }
    });
    controls.append(select, button);
    card.appendChild(controls);
}

function groupDuelRender(items) {
    const container = $('group-duels-list');
    container.replaceChildren();
    if (!items.length) {
        const empty = document.createElement('p');
        empty.className = 'hint';
        empty.textContent = 'Aún no hay duelos. Reta a un miembro desde la tarjeta de un segmento comunitario.';
        container.appendChild(empty);
        return;
    }
    items.forEach(item => {
        const card = document.createElement('article');
        card.className = 'group-duel-item';
        const title = document.createElement('strong');
        title.textContent = `${item.challengerName} vs. ${item.opponentName}`;
        const segment = document.createElement('p');
        segment.textContent = item.segmentTitle || 'Segmento comunitario';
        const detail = document.createElement('p');
        const challengerTime = item.challengerTime ? fmtDur(item.challengerTime) : 'sin marca';
        const opponentTime = item.opponentTime ? fmtDur(item.opponentTime) : 'sin marca';
        detail.textContent = `${challengerTime} · ${opponentTime}`;
        const verification = document.createElement('p');
        verification.textContent = 'Tiempos calculados desde GPX; no acreditan el rendimiento.';
        const status = document.createElement('p');
        if (item.status === 'pending') status.textContent = item.opponentId === Cloud.uid
            ? 'Te han retado; acepta para iniciar el plazo de siete días.'
            : 'Esperando la respuesta del rival.';
        else if (item.status === 'active') {
            status.textContent = `Activo hasta ${new Date(item.endsAt).toLocaleString('es-ES')}.`;
        } else if (item.status === 'completed') {
            status.textContent = 'Plazo finalizado; no hay un ganador verificado.';
        } else status.textContent = 'Reto rechazado.';
        card.append(title, segment, detail, verification, status);
        if (item.status === 'pending' && item.opponentId === Cloud.uid) {
            const actions = document.createElement('div');
            actions.className = 'group-duel-actions';
            [['accept', 'Aceptar'], ['decline', 'Rechazar']].forEach(([decision, label]) => {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'btn-small secondary';
                button.textContent = label;
                button.addEventListener('click', () => groupDuelRespond(item.id, decision, button));
                actions.appendChild(button);
            });
            card.appendChild(actions);
        }
        container.appendChild(card);
    });
}

async function groupDuelRespond(duelId, decision, button) {
    button.disabled = true;
    try {
        await cloudApi('/api/mtb/groups/duels/respond', 'POST', { duelId, decision });
        toast(decision === 'accept' ? 'Duelo aceptado: ya está en marcha durante siete días.' : 'Reto rechazado.');
        await loadGroupDuels();
    } catch (error) {
        console.warn('No se pudo responder al duelo:', error);
        toast(`No se pudo responder al reto: ${error.message || 'error de conexión'}`, 6000);
    } finally {
        button.disabled = false;
    }
}

async function loadGroupDuels() {
    const status = $('group-duels-status');
    const list = $('group-duels-list');
    if (!status || !list) return;
    if (!Cloud.loggedIn() || !Cloud.groupCode) {
        status.textContent = 'Únete a un grupo para retar a un miembro en un segmento comunitario.';
        list.replaceChildren();
        groupDuelRosterCache = null;
        groupDuelRosterKey = '';
        return;
    }
    const server = Cloud.server;
    const uid = Cloud.uid;
    const groupCode = Cloud.groupCode;
    status.textContent = 'Cargando duelos…';
    status.classList.remove('error');
    try {
        const result = await cloudApi('/api/mtb/groups/duels', 'GET', null, { server });
        if (!Cloud.loggedIn() || Cloud.server !== server || Cloud.uid !== uid
            || Cloud.groupCode !== groupCode) return;
        groupDuelRosterCache = Array.isArray(result.members) ? result.members : [];
        groupDuelRosterKey = groupDuelContextKey();
        groupDuelRender(Array.isArray(result.duels) ? result.duels : []);
        status.textContent = `${result.group && result.group.name ? result.group.name : 'Grupo'} · duelos de siete días`;
    } catch (error) {
        if (Cloud.server !== server || Cloud.uid !== uid || Cloud.groupCode !== groupCode) return;
        console.warn('No se pudieron cargar los duelos del grupo:', error);
        status.textContent = `No se pudieron cargar los duelos: ${error.message || 'error de conexión'}`;
        status.classList.add('error');
    }
}
