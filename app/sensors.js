'use strict';

//  PULSÓMETRO BLUETOOTH
// ============================================================
let bleDevice = null, bleManual = false, webHrGeneration = 0;
let webHrConnectingGeneration = null, webHrReconnecting = false;
const hrToggle = $('sensor-hr-enabled');

function onHrChange(e) {
    const bpm = parseHeartRateMeasurement(e.target && e.target.value);
    if (bpm === null) {
        clearTimeout(sensorStates.hr.readingTimer);
        sensorStates.hr.readingTimer = null;
        currentHr = null;
        sensorStates.hr.lastReadingAt = 0;
        $('m-hr').textContent = '--';
        if (typeof recordingPanelUpdateHeartRateZone === 'function') recordingPanelUpdateHeartRateZone();
        setHrConnectionState(true, true, 'Conectado · sin lectura válida, revisa el sensor');
        if (typeof appStateUpdate === 'function') appStateUpdate({ sensorMetricsUpdatedAt: Date.now() });
        return;
    }
    currentHr = bpm;
    sensorStates.hr.lastReadingAt = Date.now();
    scheduleSensorReadingExpiry('hr');
    renderSensorUiValue('hr');
}

// En 0x2A37 el bit 0 selecciona uint8/uint16 y los bits 1-2 informan del contacto
// cuando el sensor lo soporta. Una lectura sin contacto no se muestra ni se graba.
function parseHeartRateMeasurement(value) {
    if (!value || value.byteLength < 1) return null;
    const flags = value.getUint8(0);
    const is16Bit = (flags & 0x01) !== 0;
    const valueBytes = is16Bit ? 2 : 1;
    if (value.byteLength < 1 + valueBytes) return null;
    if ((flags & 0x04) !== 0 && (flags & 0x02) === 0) return null;
    const bpm = is16Bit ? value.getUint16(1, true) : value.getUint8(1);
    return Number.isInteger(bpm) && bpm > 0 ? bpm : null;
}

async function connectHr(device) {
    const server = await device.gatt.connect();
    const service = await server.getPrimaryService('heart_rate');
    const ch = await service.getCharacteristic('heart_rate_measurement');
    ch.addEventListener('characteristicvaluechanged', onHrChange);
    await ch.startNotifications();
}

async function reconnectHr(device, generation) {
    for (let i = 0; i < 5; i++) {
        await new Promise(r => setTimeout(r, 3000));
        if (bleManual || !hrToggle.checked || generation !== webHrGeneration || bleDevice !== device) return;
        try {
            await connectHr(device);
            if (bleManual || !hrToggle.checked || generation !== webHrGeneration) {
                device.gatt.disconnect();
                return;
            }
            setHrConnectionState(true, true);
            toast('❤️ Pulsómetro reconectado');
            return;
        } catch (e) {
            if (bleManual || !hrToggle.checked || generation !== webHrGeneration) {
                if (device.gatt.connected) device.gatt.disconnect();
                return;
            }
        }
    }
    if (bleManual || !hrToggle.checked || generation !== webHrGeneration || bleDevice !== device) return;
    bleManual = true;
    bleDevice = null;
    setHrConnected(false);
    toast('⚠️ Pulsómetro desconectado', 4000);
}

function onBleDisconnected(e) {
    if (bleDevice !== e.target) return;
    if (bleManual || !hrToggle.checked) {
        bleDevice = null;
        setHrConnected(false);
        return;
    }
    setHrConnectionState(false, true, 'Desconectado, reconectando…');
    toast('⚠️ Pulsómetro desconectado, reconectando…');
    if (webHrReconnecting) return;
    webHrReconnecting = true;
    const generation = webHrGeneration;
    reconnectHr(e.target, generation).finally(() => {
        webHrReconnecting = false;
        if (generation !== webHrGeneration && hrToggle.checked && !bleManual
            && !(bleDevice && bleDevice.gatt.connected)) toggleWebHr(true);
    });
}

// ---- Sensores Bluetooth nativos (solo dentro del APK) ----
// Cada sensor conectado queda registrado. Al abrir la app se hace un intento; los reintentos
// automáticos posteriores solo se permiten mientras hay una actividad en curso.
const isNativeApp = () => !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
const SENSOR_REGISTRY_KEY = 'mtb_pro_ble_sensors_v1';
const SENSOR_LEGACY_HR_KEY = 'mtb_pro_hr_device';
const SENSOR_TYPES = ['hr', 'cadence', 'power', 'speed'];
const SENSOR_RECONNECT_MIN_MS = 5000;
const SENSOR_RECONNECT_MAX_MS = 30000;
const SENSOR_CONNECT_TIMEOUT_MS = 10000;
const SENSOR_SCAN_TIMEOUT_MS = 4000;
const SENSOR_UI_UPDATE_INTERVAL_MS = 250;
const CSC_EVENT_TICKS_PER_WRAP = 65536;
const CSC_EVENT_TICKS_PER_SECOND = 1024;
let nativeBleLoading = null;
let nativeBleInitialization = null;
let sensorUiTimer = null;
const pendingSensorUiTypes = new Set();
const sensorStates = Object.fromEntries(SENSOR_TYPES.map(type => [type, {
    connected: false, connecting: false, generation: 0, deviceId: null, deviceName: '',
    subscription: null, lastReadingAt: 0, lastCadenceAt: 0, previous: null, previousReceivedAt: 0, timer: null, readingTimer: null, attempt: 0, alerted: false,
    connectingGeneration: null, pendingReconnect: false
}]));
const sensorConfigs = {
    hr: { service: '0000180d-0000-1000-8000-00805f9b34fb', characteristic: '00002a37-0000-1000-8000-00805f9b34fb', name: 'Pulsómetro', connect: 'connect' },
    cadence: { service: '00001816-0000-1000-8000-00805f9b34fb', characteristic: '00002a5b-0000-1000-8000-00805f9b34fb', name: 'Cadencia', connect: 'connectCsc' },
    speed: { service: '00001816-0000-1000-8000-00805f9b34fb', characteristic: '00002a5b-0000-1000-8000-00805f9b34fb', name: 'Velocímetro', connect: 'connectCsc' },
    power: { service: '00001818-0000-1000-8000-00805f9b34fb', characteristic: '00002a63-0000-1000-8000-00805f9b34fb', name: 'Potenciómetro', connect: 'connectPower' }
};

// Registro guardado: { tipo: { id, name, enabled } }. Acepta el pulsómetro guardado por versiones anteriores.
function normalizeSensorRegistry(value, legacyHr) {
    const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const registry = {};
    SENSOR_TYPES.forEach(type => {
        const entry = source[type];
        if (!entry || typeof entry.id !== 'string' || !entry.id.trim()) return;
        registry[type] = {
            id: entry.id.trim(),
            name: typeof entry.name === 'string' ? entry.name.trim().slice(0, 60) : '',
            enabled: entry.enabled !== false
        };
    });
    if (!registry.hr && legacyHr && typeof legacyHr.id === 'string' && legacyHr.id.trim()) {
        registry.hr = { id: legacyHr.id.trim(), name: typeof legacyHr.name === 'string' ? legacyHr.name.trim().slice(0, 60) : '', enabled: true };
    }
    return registry;
}

// Espera entre intentos de reconexión: 5 s, 10 s, 20 s y después cada 30 s mientras siga activado.
function sensorReconnectDelay(attempt) {
    const step = Math.max(0, Math.floor(Number(attempt) || 0));
    return Math.min(SENSOR_RECONNECT_MAX_MS, SENSOR_RECONNECT_MIN_MS * 2 ** Math.min(step, 10));
}

function sensorReadJson(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch (error) { return null; }
}

let sensorRegistry = typeof localStorage !== 'undefined'
    ? normalizeSensorRegistry(sensorReadJson(SENSOR_REGISTRY_KEY), sensorReadJson(SENSOR_LEGACY_HR_KEY))
    : {};

function saveSensorRegistry() {
    try {
        localStorage.setItem(SENSOR_REGISTRY_KEY, JSON.stringify(sensorRegistry));
        localStorage.removeItem(SENSOR_LEGACY_HR_KEY);
    } catch (error) {
        console.warn('No se pudo guardar la lista de sensores:', error);
    }
    renderRegisteredSensors();
}

function sensorLabel(type) {
    const entry = sensorRegistry[type];
    return (entry && entry.name) || sensorConfigs[type].name;
}

function setSensorStatus(type, connected, detail) {
    const state = sensorStates[type];
    state.connected = connected;
    if (connected && (type === 'hr' || type === 'power') && !state.lastReadingAt) {
        state.lastReadingAt = Date.now();
        scheduleSensorReadingExpiry(type);
    } else if (!connected && (type === 'hr' || type === 'power')) {
        clearTimeout(state.readingTimer);
        state.readingTimer = null;
        state.lastReadingAt = 0;
    }
    const entry = sensorRegistry[type];
    // El interruptor refleja si el sensor está activado (se conecta solo), no solo si está conectado ahora.
    $(`sensor-${type}-enabled`).checked = connected || Boolean(entry && entry.enabled);
    $(`sensor-${type}-status`).textContent = detail || (connected ? 'Conectado' : 'Desconectado');
    if (typeof applyRecordingPanelPreferences === 'function') applyRecordingPanelPreferences();
    if (typeof appStateUpdate === 'function') {
        appStateUpdate({ sensorConnections: Object.fromEntries(
            Object.entries(sensorStates).map(([name, sensor]) => [name, Boolean(sensor.connected)])
        ) });
    }
}

function clearSensorReading(type) {
    const state = sensorStates[type];
    clearTimeout(state.readingTimer);
    state.readingTimer = null;
    state.lastReadingAt = 0;
    if (type === 'cadence') state.lastCadenceAt = 0;
    state.previous = null;
    state.previousReceivedAt = 0;
    if (type === 'hr') {
        currentHr = null;
        $('m-hr').textContent = '--';
        if (typeof recordingPanelUpdateHeartRateZone === 'function') recordingPanelUpdateHeartRateZone();
    }
    if (type === 'cadence') updateCadence(null);
    if (type === 'power') updatePower(null);
    if (type === 'speed') {
        currentBleSpeed = null;
        currentBleSpeedAt = 0;
        if (typeof recordingObserveSpeed === 'function') recordingObserveSpeed('wheel', null);
        if (typeof updateSpeedDisplay === 'function') updateSpeedDisplay();
    }
}

function cscEventTicksSince(previousEventTime, currentEventTime, previousReceivedAt, now) {
    let ticks = (currentEventTime - previousEventTime + CSC_EVENT_TICKS_PER_WRAP) % CSC_EVENT_TICKS_PER_WRAP;
    const receivedTicks = previousReceivedAt > 0 && now >= previousReceivedAt
        ? (now - previousReceivedAt) * CSC_EVENT_TICKS_PER_SECOND / 1000
        : null;
    if (receivedTicks !== null) {
        const wraps = Math.max(0, Math.round((receivedTicks - ticks) / CSC_EVENT_TICKS_PER_WRAP));
        ticks += wraps * CSC_EVENT_TICKS_PER_WRAP;
    }
    return ticks;
}

function expireSensorReading(type, readingAt) {
    const state = sensorStates[type];
    if (type === 'cadence') {
        if (state.lastCadenceAt !== readingAt || Date.now() - readingAt < 5000) return;
        state.readingTimer = null;
        if (state.connected) updateCadence(0);
        return;
    }
    const currentReadingAt = type === 'speed' ? currentBleSpeedAt : state.lastReadingAt;
    if (currentReadingAt !== readingAt || Date.now() - readingAt < 5000) return;
    state.readingTimer = null;
    if (type === 'hr' && state.connected) {
        currentHr = null;
        renderSensorUiValue('hr');
        return;
    }
    if (type === 'power' && state.connected) {
        updatePower(null);
        return;
    }
    if (type === 'speed' && state.connected && currentBleSpeed !== null
        && Date.now() - currentBleSpeedAt >= 5000) {
        currentBleSpeed = null;
        currentBleSpeedAt = 0;
        if (typeof updateSpeedDisplay === 'function') updateSpeedDisplay();
    }
}

function scheduleSensorReadingExpiry(type) {
    const state = sensorStates[type];
    clearTimeout(state.readingTimer);
    const readingAt = type === 'cadence' ? state.lastCadenceAt
        : type === 'speed' ? currentBleSpeedAt
            : state.lastReadingAt;
    if (!readingAt) return;
    const remainingMs = Math.max(0, readingAt + 5000 - Date.now());
    state.readingTimer = setTimeout(() => expireSensorReading(type, readingAt), remainingMs + 1);
}

function resetSensorRecordingBaselines() {
    SENSOR_TYPES.forEach(type => {
        sensorStates[type].previous = null;
        sensorStates[type].previousReceivedAt = 0;
    });
    sensorStates.cadence.lastCadenceAt = 0;
    if (sensorStates.cadence.connected) updateCadence(0);
}

function onSensorValue(type, value) {
    const state = sensorStates[type];
    if (type === 'hr' && value === null) {
        clearTimeout(state.readingTimer);
        state.readingTimer = null;
        state.lastReadingAt = 0;
        currentHr = null;
        scheduleSensorUiUpdate('hr');
        setSensorStatus('hr', true, `Conectado: ${state.deviceName || sensorLabel('hr')} · sin lectura válida, revisa el sensor`);
        return;
    }
    state.lastReadingAt = Date.now();
    if (type === 'hr') {
        currentHr = value;
        scheduleSensorUiUpdate('hr');
        if ($('sensor-hr-status').textContent.includes('sin lectura válida')) {
            setSensorStatus('hr', true, `Conectado: ${state.deviceName || sensorLabel('hr')}`);
        }
    }
    else if (type === 'power') updatePower(value, true);
    else applyCscReading(type, value);
    if (typeof recordingCaptureSensorSample === 'function') recordingCaptureSensorSample();
    if (type === 'hr' || type === 'power' || type === 'speed') scheduleSensorReadingExpiry(type);
}

function scheduleSensorUiUpdate(type) {
    pendingSensorUiTypes.add(type);
    if (sensorUiTimer !== null) return;
    sensorUiTimer = setTimeout(() => {
        sensorUiTimer = null;
        const types = [...pendingSensorUiTypes];
        pendingSensorUiTypes.clear();
        types.forEach(renderSensorUiValue);
    }, SENSOR_UI_UPDATE_INTERVAL_MS);
}

function renderSensorUiValue(type) {
    if (type === 'hr') {
        $('m-hr').textContent = currentHr === null ? '--' : String(currentHr);
        if (sensorStates.hr.connected) {
            const name = sensorStates.hr.deviceName || (bleDevice && bleDevice.name) || sensorLabel('hr');
            $('sensor-hr-status').textContent = currentHr === null
                ? `Conectado: ${name} · sin lectura reciente`
                : `${currentHr} lpm`;
        }
        if (typeof recordingPanelUpdateHeartRateZone === 'function') recordingPanelUpdateHeartRateZone();
    } else if (type === 'cadence') {
        $('m-cadence').textContent = currentCadence === null ? '--' : String(currentCadence);
        if (sensorStates.cadence.connected) {
            const name = sensorStates.cadence.deviceName || sensorLabel('cadence');
            $('sensor-cadence-status').textContent = currentCadence === null || currentCadence === 0
                ? `Conectado: ${name} · sin lectura reciente`
                : `${currentCadence} rpm`;
        }
    } else if (type === 'power') {
        $('m-power').textContent = currentPower === null ? '--' : String(currentPower);
        if (sensorStates.power.connected) {
            const name = sensorStates.power.deviceName || sensorLabel('power');
            $('sensor-power-status').textContent = currentPower === null
                ? `Conectado: ${name} · sin lectura reciente`
                : `${currentPower} W`;
        }
    } else if (type === 'speed') {
        $('sensor-speed-status').textContent = Number.isFinite(currentBleSpeed)
            ? `${currentBleSpeed.toFixed(1)} km/h`
            : sensorStates.speed.connected
                ? `Conectado: ${sensorStates.speed.deviceName || sensorLabel('speed')} · sin lectura reciente`
                : 'Desconectado';
        if (typeof updateSpeedDisplay === 'function') updateSpeedDisplay();
    }
    if (typeof appStateUpdate === 'function') appStateUpdate({ sensorMetricsUpdatedAt: Date.now() });
}

function clearSensorTimer(type) {
    const state = sensorStates[type];
    if (state.timer !== null) clearTimeout(state.timer);
    state.timer = null;
}

// Cada operación de conexión (automática o pedida por el usuario) se identifica con la generación del sensor;
// solo la más reciente puede marcar el sensor como conectado o liberar el indicador de "conectando".
function beginSensorConnection(type, generation) {
    const state = sensorStates[type];
    state.connecting = true;
    state.connectingGeneration = generation;
}

function endSensorConnection(type, generation) {
    const state = sensorStates[type];
    if (state.connectingGeneration !== generation) return;
    state.connecting = false;
    state.connectingGeneration = null;
    // Si el usuario lo reactivó o inició una actividad mientras otra operación terminaba, se vuelve a intentar.
    const entry = sensorRegistry[type];
    if (entry && entry.enabled && !state.connected && state.timer === null
        && isRideActive() && (generation !== state.generation || state.pendingReconnect)) {
        state.pendingReconnect = false;
        scheduleSensorReconnect(type, 0, 300);
    }
}

function ensureNativeBleInitialized(ble) {
    if (!nativeBleInitialization) {
        nativeBleInitialization = Promise.resolve()
            .then(() => ble.init())
            .catch(error => {
                nativeBleInitialization = null;
                throw error;
            });
    }
    return nativeBleInitialization;
}

function isRideActive() {
    return typeof isRecording !== 'undefined' && isRecording;
}

async function connectSensorDevice(type, device, generation, options = {}) {
    const state = sensorStates[type], config = sensorConfigs[type];
    const deviceId = device.deviceId || device.id;
    const ble = await loadNativeBle();
    if (generation !== state.generation) return false;
    const subscription = await ble[config.connect](
        deviceId,
        // Las lecturas de una conexión ya sustituida no se publican.
        value => { if (generation === state.generation && state.deviceId === deviceId) onSensorValue(type, value); },
        () => onSensorDisconnected(type, deviceId, generation),
        options
    );
    if (generation !== state.generation) {
        await ble.disconnectCharacteristic(deviceId, config.service, config.characteristic, subscription);
        return false;
    }
    // Si quedaba otra suscripción activa de este tipo, se cierra antes de sustituirla.
    const previousId = state.deviceId, previousSubscription = state.subscription;
    if (previousSubscription && (previousId !== deviceId || previousSubscription !== subscription)) {
        try { await ble.disconnectCharacteristic(previousId, config.service, config.characteristic, previousSubscription); }
        catch (error) { console.warn(`No se pudo cerrar la conexión anterior de ${config.name}:`, error); }
        if (generation !== state.generation) {
            await ble.disconnectCharacteristic(deviceId, config.service, config.characteristic, subscription);
            return false;
        }
    }
    state.deviceId = deviceId;
    state.subscription = subscription;
    state.deviceName = device.name || sensorLabel(type);
    state.lastReadingAt = Date.now();
    state.previous = null;
    state.previousReceivedAt = 0;
    state.attempt = 0;
    state.alerted = false;
    state.pendingReconnect = false;
    sensorRegistry[type] = { id: deviceId, name: device.name || (sensorRegistry[type] && sensorRegistry[type].name) || '', enabled: true };
    saveSensorRegistry();
    setSensorStatus(type, true, `Conectado: ${state.deviceName}`);
    return true;
}

function onSensorDisconnected(type, deviceId, generation) {
    const state = sensorStates[type];
    if (generation !== state.generation || state.deviceId !== deviceId) return;
    state.connected = false;
    state.deviceId = null;
    state.subscription = null;
    clearSensorReading(type);
    const entry = sensorRegistry[type];
    if (!entry || !entry.enabled) {
        setSensorStatus(type, false, 'Desconectado');
        return;
    }
    if (!isRideActive()) {
        setSensorStatus(type, false, 'Desconectado; se reconectará al iniciar una actividad');
        return;
    }
    setSensorStatus(type, false, `Esperando a ${sensorLabel(type)}…`);
    if (!state.alerted) {
        state.alerted = true;
        toast(`⚠️ ${sensorConfigs[type].name} desconectado. ${
            isRideActive() ? 'Se reconectará cuando esté disponible.' : 'Se reconectará al iniciar una actividad.'
        }`);
    }
    scheduleSensorReconnect(type, 0);
}

function scheduleSensorReconnect(type, attempt, delay = sensorReconnectDelay(attempt), allowWhileIdle = false) {
    const state = sensorStates[type];
    clearSensorTimer(type);
    state.attempt = attempt;
    state.timer = setTimeout(() => {
        state.timer = null;
        attemptSensorReconnect(type, allowWhileIdle);
    }, delay);
}

async function attemptSensorReconnect(type, allowWhileIdle = false) {
    const state = sensorStates[type];
    const entry = sensorRegistry[type];
    if (!isNativeApp() || !entry || !entry.enabled || state.connected || state.connecting) return;
    if (!allowWhileIdle && !isRideActive()) return;
    if (typeof document !== 'undefined' && document.hidden && !isRideActive()) return;
    state.pendingReconnect = false;
    const generation = state.generation;
    beginSensorConnection(type, generation);
    try {
        const ble = await loadNativeBle();
        await ensureNativeBleInitialized(ble);
        let enabled;
        try {
            enabled = await ble.isEnabled();
        } catch (error) {
            nativeBleInitialization = null;
            throw error;
        }
        if (!enabled) {
            if (generation === state.generation) {
                setSensorStatus(type, false, isRideActive()
                    ? 'Bluetooth apagado; se reintentará durante la actividad'
                    : 'Bluetooth apagado; se reintentará al iniciar una actividad');
            }
            if (isRideActive()) scheduleSensorReconnect(type, state.attempt + 1);
            return;
        }
        if (generation !== state.generation) return;
        setSensorStatus(type, false, `Buscando ${sensorLabel(type)}…`);
        const target = { deviceId: entry.id, name: entry.name };
        let directError = null;
        try {
            if (await connectSensorDevice(type, target, generation, {
                timeout: SENSOR_CONNECT_TIMEOUT_MS
            })) {
                toast(`✅ ${sensorConfigs[type].name} conectado: ${sensorLabel(type)}`);
                return;
            }
            return;
        } catch (error) {
            directError = error;
        }
        // En Android, connectGatt directo tras reiniciar la app puede fallar sin escaneo BLE previo.
        if (generation !== state.generation || !sensorRegistry[type] || !sensorRegistry[type].enabled
            || typeof ble.findDevice !== 'function' || (!isRideActive() && !allowWhileIdle)) {
            throw directError;
        }
        let stillEnabled = false;
        try { stillEnabled = await ble.isEnabled(); } catch (error) { stillEnabled = false; }
        if (!stillEnabled) throw directError;
        const found = await ble.findDevice(sensorConfigs[type].service, entry.id, SENSOR_SCAN_TIMEOUT_MS);
        if (generation !== state.generation || !sensorRegistry[type] || !sensorRegistry[type].enabled) return;
        if (!found) throw directError;
        if (await connectSensorDevice(type, { deviceId: found.deviceId || entry.id, name: found.name || entry.name }, generation, {
            timeout: SENSOR_CONNECT_TIMEOUT_MS
        })) {
            toast(`✅ ${sensorConfigs[type].name} conectado: ${sensorLabel(type)}`);
            return;
        }
    } catch (error) {
        console.warn(`${sensorConfigs[type].name} no disponible todavía:`, error);
    } finally {
        endSensorConnection(type, generation);
    }
    if (generation !== state.generation || state.connected
        || state.timer !== null
        || !sensorRegistry[type] || !sensorRegistry[type].enabled) return;
    if (!isRideActive()) {
        setSensorStatus(type, false, `Esperando a ${sensorLabel(type)}; se reintentará al iniciar una actividad`);
        return;
    }
    setSensorStatus(type, false, `Esperando a ${sensorLabel(type)}…`);
    scheduleSensorReconnect(type, allowWhileIdle ? 0 : state.attempt + 1);
}

// Reintenta los sensores activados que estén esperando cuando comienza o se reanuda una actividad.
function sensorsReconnectNow() {
    if (!isNativeApp() || !isRideActive()) return;
    SENSOR_TYPES.forEach(type => {
        const state = sensorStates[type];
        const entry = sensorRegistry[type];
        if (!entry || !entry.enabled || state.connected) return;
        if (state.connecting) {
            state.pendingReconnect = true;
            state.attempt = 0;
            return;
        }
        state.pendingReconnect = false;
        scheduleSensorReconnect(type, 0, 300);
    });
}

async function enableSensor(type) {
    if (!isNativeApp()) {
        if (type === 'hr') { toggleWebHr(true); return; }
        toast('La conexión de sensores está disponible en la app Android.', 5000);
        $(`sensor-${type}-enabled`).checked = false;
        return;
    }
    const state = sensorStates[type], config = sensorConfigs[type];
    // La intención del usuario se guarda antes de nada, aunque haya otra conexión en curso.
    const saved = sensorRegistry[type];
    if (saved && !saved.enabled) { saved.enabled = true; saveSensorRegistry(); }
    if (state.connected) return;
    clearSensorTimer(type);
    state.pendingReconnect = false;
    // Sustituye cualquier intento automático en curso: esta operación pasa a ser la única activa.
    const generation = ++state.generation;
    beginSensorConnection(type, generation);
    const toggle = $(`sensor-${type}-enabled`);
    toggle.disabled = true;
    try {
        const ble = await loadNativeBle();
        await ensureNativeBleInitialized(ble); // pide los permisos de Bluetooth la primera vez
        if (generation !== state.generation) return;
        if (!(await ble.isEnabled())) throw new Error('Activa el Bluetooth del móvil.');
        // 1) el sensor registrado, si está cerca
        if (saved) {
            setSensorStatus(type, false, `Conectando con ${sensorLabel(type)}…`);
            try {
                if (await connectSensorDevice(type, { deviceId: saved.id, name: saved.name }, generation)) {
                    toast(`✅ ${config.name} conectado: ${sensorLabel(type)}`);
                    return;
                }
                return;
            } catch (error) {
                if (generation !== state.generation) return;
                console.warn(`${config.name} registrado no disponible:`, error);
            }
        }
        // 2) elegir de la lista de dispositivos cercanos
        const device = await ble.pick([config.service]);
        if (generation !== state.generation) return;
        if (await connectSensorDevice(type, device, generation)) {
            toast(`✅ ${config.name} conectado: ${device.name || config.name}`);
        }
    } catch (error) {
        if (generation !== state.generation) return;
        const message = String((error && (error.message || error)) || '');
        console.warn(`No se pudo conectar ${config.name}:`, error);
        if (!/cancel|no device|not found|notfound/i.test(message)) toast(`No se pudo conectar ${config.name}: ${message}`, 6000);
        if (sensorRegistry[type] && sensorRegistry[type].enabled) {
            setSensorStatus(type, false, `Esperando a ${sensorLabel(type)}…`);
            if (isRideActive()) scheduleSensorReconnect(type, 0);
        } else {
            setSensorStatus(type, false, 'Desconectado');
        }
    } finally {
        toggle.disabled = false;
        endSensorConnection(type, generation);
    }
}

async function sensorsDisconnectForIdle() {
    if (!isNativeApp()) return;
    const failures = [];
    for (const type of SENSOR_TYPES) {
        const state = sensorStates[type], config = sensorConfigs[type];
        state.generation++;
        clearSensorTimer(type);
        state.connecting = false;
        state.connectingGeneration = null;
        state.pendingReconnect = false;
        state.deviceName = '';
        const deviceId = state.deviceId, subscription = state.subscription;
        state.deviceId = null;
        state.subscription = null;
        state.alerted = false;
        state.connected = false;
        clearSensorReading(type);
        setSensorStatus(type, false, sensorRegistry[type] && sensorRegistry[type].enabled
            ? 'Desconectado; se conectará al iniciar una actividad'
            : 'Desconectado');
        if (!deviceId || !subscription) continue;
        try {
            const ble = await loadNativeBle();
            await ble.disconnectCharacteristic(deviceId, config.service, config.characteristic, subscription);
        } catch (error) {
            console.warn(`No se pudo desconectar ${config.name}:`, error);
            failures.push(config.name);
        }
    }
    if (failures.length) throw new Error(`No se pudieron desconectar los sensores: ${failures.join(', ')}`);
}

async function sensorsClearDeletedAccountData() {
    const failures = [];
    for (const type of SENSOR_TYPES) {
        const state = sensorStates[type], config = sensorConfigs[type];
        state.generation++;
        clearSensorTimer(type);
        state.connecting = false;
        state.connectingGeneration = null;
        state.pendingReconnect = false;
        state.deviceName = '';
        const deviceId = state.deviceId, subscription = state.subscription;
        let disconnected = true;
        if (deviceId && subscription && isNativeApp()) {
            try {
                const ble = await loadNativeBle();
                await ble.disconnectCharacteristic(deviceId, config.service, config.characteristic, subscription);
            } catch (error) {
                console.warn(`No se pudo desconectar ${config.name} al eliminar la cuenta:`, error);
                failures.push(config.name);
                disconnected = false;
            }
        }
        if (disconnected) {
            state.deviceId = null;
            state.subscription = null;
            state.alerted = false;
            state.connected = false;
            clearSensorReading(type);
            setSensorStatus(type, false, 'Desconectado');
        }
    }
    if (typeof toggleWebHr === 'function') await toggleWebHr(false);
    if (failures.length) throw new Error(`No se pudieron desconectar los sensores: ${failures.join(', ')}`);
    localStorage.removeItem(SENSOR_REGISTRY_KEY);
    localStorage.removeItem(SENSOR_LEGACY_HR_KEY);
    sensorRegistry = {};
    for (const type of SENSOR_TYPES) setSensorStatus(type, false, 'Desconectado');
    renderRegisteredSensors();
    return true;
}

async function disableSensor(type, { forget = false } = {}) {
    const state = sensorStates[type], config = sensorConfigs[type];
    state.generation++;
    clearSensorTimer(type);
    state.pendingReconnect = false;
    const deviceId = state.deviceId;
    const subscription = state.subscription;
    state.deviceId = null;
    state.subscription = null;
    state.alerted = false;
    if (sensorRegistry[type]) {
        if (forget) delete sensorRegistry[type];
        else sensorRegistry[type].enabled = false;
        saveSensorRegistry();
    }
    clearSensorReading(type);
    setSensorStatus(type, false, 'Desconectado');
    if (type === 'hr' && !isNativeApp()) { toggleWebHr(false); return; }
    // Si aún está conectando, connectSensorDevice hará la limpieza cuando termine.
    if (!deviceId || !subscription) return;
    try {
        const ble = await loadNativeBle();
        await ble.disconnectCharacteristic(deviceId, config.service, config.characteristic, subscription);
    } catch (error) {
        console.warn(`No se pudo desconectar ${config.name}:`, error);
        toast(`No se pudo desconectar ${config.name}.`, 5000);
    }
}

function renderRegisteredSensors() {
    const list = typeof document !== 'undefined' ? $('sensor-registered') : null;
    if (!list) return;
    list.replaceChildren();
    const types = SENSOR_TYPES.filter(type => sensorRegistry[type]);
    list.hidden = types.length === 0;
    types.forEach(type => {
        const item = document.createElement('li');
        const label = document.createElement('span');
        label.textContent = `${sensorConfigs[type].name}: ${sensorLabel(type)}`;
        const forget = document.createElement('button');
        forget.type = 'button';
        forget.className = 'sensor-forget';
        forget.dataset.sensorForget = type;
        forget.textContent = 'Olvidar';
        forget.setAttribute('aria-label', `Olvidar ${sensorConfigs[type].name} ${sensorLabel(type)}`);
        item.append(label, forget);
        list.append(item);
    });
}

function updateCadence(value, deferUi = false) {
    currentCadence = Number.isFinite(value) && value >= 0 && value <= 250 ? Math.round(value) : null;
    if (deferUi) scheduleSensorUiUpdate('cadence');
    else renderSensorUiValue('cadence');
}

function updatePower(value, deferUi = false) {
    currentPower = Number.isFinite(value) ? Math.max(0, Math.round(value)) : null;
    if (deferUi) scheduleSensorUiUpdate('power');
    else renderSensorUiValue('power');
}

function applyCscReading(type, reading) {
    const state = sensorStates[type];
    const now = Date.now();
    state.lastReadingAt = now;
    if (type === 'cadence' && Number.isInteger(reading.crankRevolutions) && Number.isInteger(reading.crankEventTime)) {
        if (state.previous && Number.isInteger(state.previous.crankRevolutions) && Number.isInteger(state.previous.crankEventTime)) {
            const revolutions = (reading.crankRevolutions - state.previous.crankRevolutions + 65536) % 65536;
            const ticks = cscEventTicksSince(
                state.previous.crankEventTime,
                reading.crankEventTime,
                state.previousReceivedAt,
                now
            );
            if (ticks > 0) {
                state.lastCadenceAt = now;
                updateCadence(revolutions * 60 * 1024 / ticks, true);
                scheduleSensorReadingExpiry(type);
            }
        }
    }
    if (type === 'speed' && Number.isInteger(reading.wheelRevolutions) && Number.isInteger(reading.wheelEventTime)) {
        if (state.previous && Number.isInteger(state.previous.wheelRevolutions) && Number.isInteger(state.previous.wheelEventTime)) {
            const revolutions = (reading.wheelRevolutions - state.previous.wheelRevolutions) >>> 0;
            const ticks = cscEventTicksSince(
                state.previous.wheelEventTime,
                reading.wheelEventTime,
                state.previousReceivedAt,
                now
            );
            const circumference = Number($('sensor-wheel-circumference').value);
            if (ticks > 0 && Number.isFinite(circumference) && circumference >= 500 && circumference <= 3000) {
                const speedKmh = revolutions * circumference * CSC_EVENT_TICKS_PER_SECOND * 3.6 / (ticks * 1000);
                if (Number.isFinite(speedKmh) && speedKmh >= 0 && speedKmh <= 90) {
                    currentBleSpeed = speedKmh;
                    currentBleSpeedAt = now;
                    if (typeof recordingObserveSpeed === 'function') recordingObserveSpeed('wheel', speedKmh, now);
                    scheduleSensorUiUpdate('speed');
                }
            }
        }
    }
    state.previous = reading;
    state.previousReceivedAt = now;
}


function initSensorConnections() {
    const circumference = $('sensor-wheel-circumference');
    const savedCircumference = Number(localStorage.getItem('mtb_pro_wheel_circumference'));
    if (savedCircumference >= 500 && savedCircumference <= 3000) circumference.value = String(savedCircumference);
    circumference.addEventListener('change', () => {
        const value = Number(circumference.value);
        if (!Number.isFinite(value) || value < 500 || value > 3000) {
            circumference.value = '2100';
            toast('La circunferencia debe estar entre 500 y 3000 mm.');
            return;
        }
        localStorage.setItem('mtb_pro_wheel_circumference', String(value));
        if (typeof queueCloudPreferencesSync === 'function') queueCloudPreferencesSync();
    });
    for (const type of SENSOR_TYPES) {
        $(`sensor-${type}-enabled`).addEventListener('change', event => {
            if (event.target.checked) enableSensor(type);
            else disableSensor(type);
        });
    }
    $('sensor-registered')?.addEventListener('click', event => {
        const button = event.target.closest('[data-sensor-forget]');
        if (!button) return;
        const type = button.dataset.sensorForget;
        if (!SENSOR_TYPES.includes(type)) return;
        disableSensor(type, { forget: true });
        toast(`${sensorConfigs[type].name} olvidado. Actívalo para elegir otro dispositivo.`);
    });
    renderRegisteredSensors();
    if (!isNativeApp()) return;
    // Al abrir la app se intenta una vez; el ciclo de reintentos se activa al iniciar una actividad.
    SENSOR_TYPES.forEach((type, index) => {
        const entry = sensorRegistry[type];
        if (!entry || !entry.enabled) return;
        setSensorStatus(type, false, `Intentando conectar con ${sensorLabel(type)}…`);
        scheduleSensorReconnect(type, 0, 1500 + index * 700, true);
    });
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden && isRideActive()) sensorsReconnectNow();
    });
}

function loadNativeBle() {
    if (window.MtbBle) return Promise.resolve(window.MtbBle);
    if (!nativeBleLoading) {
        nativeBleLoading = new Promise((res, rej) => {
            const sc = document.createElement('script');
            sc.src = 'lib/ble.js';
            sc.onload = () => window.MtbBle ? res(window.MtbBle) : rej(new Error('Falta el módulo Bluetooth'));
            sc.onerror = () => { nativeBleLoading = null; rej(new Error('No se pudo cargar el módulo Bluetooth')); };
            document.head.appendChild(sc);
        });
    }
    return nativeBleLoading;
}

function setHrConnected(on) {
    setHrConnectionState(on, on);
}

function setHrConnectionState(connected, desiredConnected, detail = '') {
    const state = sensorStates.hr;
    state.connected = connected;
    hrToggle.checked = desiredConnected;
    $('sensor-hr-status').textContent = detail || (connected ? 'Conectado' : 'Desconectado');
    if (!connected) {
        clearTimeout(state.readingTimer);
        state.readingTimer = null;
        state.lastReadingAt = 0;
        $('m-hr').textContent = '--';
        currentHr = null;
    } else if (!state.lastReadingAt) {
        state.lastReadingAt = Date.now();
        scheduleSensorReadingExpiry('hr');
    }
    if (typeof recordingPanelUpdateHeartRateZone === 'function') recordingPanelUpdateHeartRateZone();
    if (typeof applyRecordingPanelPreferences === 'function') applyRecordingPanelPreferences();
}

async function toggleWebHr(shouldConnect = hrToggle.checked) {
    if (!shouldConnect) {
        webHrGeneration++;
        bleManual = true;
        const device = bleDevice;
        bleDevice = null;
        if (device && device.gatt.connected) device.gatt.disconnect();
        setHrConnected(false);
        return;
    }
    if (webHrConnectingGeneration !== null || webHrReconnecting) {
        bleManual = false;
        webHrGeneration++;
        return;
    }
    if (!navigator.bluetooth) {
        toast('Aquí no hay Web Bluetooth. Para usar el pulsómetro abre la app web en Chrome (Android).', 6000);
        setHrConnected(false);
        return;
    }
    if (bleDevice && bleDevice.gatt.connected) {
        setHrConnectionState(true, true);
        return;
    }
    const generation = ++webHrGeneration;
    webHrConnectingGeneration = generation;
    let device = null;
    try {
        hrToggle.style.opacity = '0.5';
        bleManual = false;
        device = await navigator.bluetooth.requestDevice({ filters: [{ services: ['heart_rate'] }] });
        if (generation !== webHrGeneration || !hrToggle.checked) return;
        bleDevice = device;
        device.addEventListener('gattserverdisconnected', onBleDisconnected);
        await connectHr(device);
        if (generation !== webHrGeneration || !hrToggle.checked) {
            device.gatt.disconnect();
            return;
        }
        setHrConnectionState(true, true);
        toast(`✅ Conectado a: ${device.name || 'Pulsómetro'}`);
    } catch (err) {
        if (generation !== webHrGeneration || bleManual) {
            if (device && device.gatt.connected) device.gatt.disconnect();
            if (bleDevice === device) bleDevice = null;
            return;
        }
        console.warn('Error BLE:', err);
        if (bleDevice && bleDevice.gatt.connected) bleDevice.gatt.disconnect();
        bleDevice = null;
        setHrConnected(false);
        if (err.name !== 'NotFoundError') toast('No se pudo conectar el pulsómetro', 4000);
    } finally {
        if (webHrConnectingGeneration === generation) {
            webHrConnectingGeneration = null;
            hrToggle.style.opacity = '1';
            if (generation !== webHrGeneration && hrToggle.checked && !bleManual) toggleWebHr(true);
        }
    }
}

// ============================================================

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { normalizeSensorRegistry, sensorReconnectDelay };
}
