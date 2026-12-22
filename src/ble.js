// Adaptador Bluetooth LE de SENDA para la aplicación Android (Capacitor).
// Se empaqueta con esbuild (scripts/prepare-web.js) en www/lib/ble.js y expone window.MtbBle.
import { BleClient } from '@capacitor-community/bluetooth-le';

const HR_SERVICE = '0000180d-0000-1000-8000-00805f9b34fb';
const HR_CHAR = '00002a37-0000-1000-8000-00805f9b34fb';
const CSC_SERVICE = '00001816-0000-1000-8000-00805f9b34fb';
const CSC_CHAR = '00002a5b-0000-1000-8000-00805f9b34fb';
const CYCLING_POWER_SERVICE = '00001818-0000-1000-8000-00805f9b34fb';
const CYCLING_POWER_CHAR = '00002a63-0000-1000-8000-00805f9b34fb';
const deviceSessions = new Map();
let activeScanQueue = Promise.resolve();

function channelKey(service, characteristic) {
  return `${service}|${characteristic}`;
}

function notifyDisconnected(deviceId, session) {
  session.connected = false;
  session.connecting = null;
  for (const channel of session.channels.values()) {
    channel.started = false;
    channel.starting = null;
    for (const subscription of channel.subscriptions) {
      if (!subscription.active) continue;
      subscription.active = false;
      subscription.onDisconnect && subscription.onDisconnect(deviceId);
    }
    channel.subscriptions.clear();
  }
  if (deviceSessions.get(deviceId) === session) deviceSessions.delete(deviceId);
}

// Formato estándar "Heart Rate Measurement": el bit 0 de las flags indica si el valor es de 8 o 16 bits
function parseHr(value) {
  if (!value || value.byteLength < 1) return null;
  const flags = value.getUint8(0);
  const is16Bit = (flags & 0x01) !== 0;
  const valueBytes = is16Bit ? 2 : 1;
  if (value.byteLength < 1 + valueBytes) return null;
  // Si el sensor declara que mide el contacto, descarta latidos sin contacto confirmado.
  if ((flags & 0x04) !== 0 && (flags & 0x02) === 0) return null;
  const bpm = is16Bit ? value.getUint16(1, true) : value.getUint8(1);
  return Number.isInteger(bpm) && bpm > 0 ? bpm : null;
}

function parseCsc(value) {
  if (!value || value.byteLength < 1) return {};
  const flags = value.getUint8(0);
  let offset = 1;
  const reading = {};
  if (flags & 0x01) {
    if (value.byteLength < offset + 6) return reading;
    reading.wheelRevolutions = value.getUint32(offset, true);
    reading.wheelEventTime = value.getUint16(offset + 4, true);
    offset += 6;
  }
  if (flags & 0x02) {
    if (value.byteLength < offset + 4) return reading;
    reading.crankRevolutions = value.getUint16(offset, true);
    reading.crankEventTime = value.getUint16(offset + 2, true);
  }
  return reading;
}

function parsePower(value) {
  if (!value || value.byteLength < 4) return null;
  return value.getInt16(2, true);
}

window.MtbBle = {
  services: {
    heartRate: HR_SERVICE,
    cyclingSpeedCadence: CSC_SERVICE,
    cyclingPower: CYCLING_POWER_SERVICE
  },

  // Inicializa BLE; consulta el estado de la radio por separado.
  async init() {
    await BleClient.initialize({ androidNeverForLocation: true });
  },

  isEnabled() {
    return BleClient.isEnabled();
  },

  // Solicita al sistema Android que active Bluetooth; solo se llama desde un toque del usuario.
  requestEnable() {
    if (typeof BleClient.requestEnable !== 'function') {
      throw new Error('La activación de Bluetooth desde SENDA solo está disponible en Android.');
    }
    return BleClient.requestEnable();
  },

  // Muestra el selector Bluetooth para un sensor BLE estándar.
  pick(services = [HR_SERVICE]) {
    return BleClient.requestDevice({ services });
  },

  // Escaneo silencioso serializado para redescubrir un sensor ya registrado por su deviceId exacto.
  // Ayuda en Android cuando connectGatt directo falla en frío sin escaneo previo.
  findDevice(service, deviceId, timeoutMs = 4000) {
    const targetId = typeof deviceId === 'string' ? deviceId.trim().toLowerCase() : '';
    if (!service || !targetId || typeof BleClient.requestLEScan !== 'function') {
      return Promise.resolve(null);
    }
    const duration = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 4000;
    const runScan = () => new Promise(resolve => {
      let settled = false;
      let timer = null;
      const finish = device => {
        if (settled) return;
        settled = true;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        Promise.resolve()
          .then(() => typeof BleClient.stopLEScan === 'function' ? BleClient.stopLEScan() : undefined)
          .catch(() => {})
          .finally(() => resolve(device));
      };
      timer = setTimeout(() => finish(null), duration);
      Promise.resolve()
        .then(() => BleClient.requestLEScan({ services: [service], allowDuplicates: false }, result => {
          const found = result && result.device;
          const foundId = found && typeof found.deviceId === 'string' ? found.deviceId.trim().toLowerCase() : '';
          if (foundId && foundId === targetId) finish(found);
        }))
        .catch(() => finish(null));
    });
    const scanPromise = activeScanQueue.then(runScan, runScan);
    activeScanQueue = scanPromise.then(() => {}, () => {});
    return scanPromise;
  },

  async connectCharacteristic(deviceId, service, characteristic, onValue, onDisconnect, options = {}) {
    let session = deviceSessions.get(deviceId);
    if (!session) {
      session = { connected: false, connecting: null, channels: new Map() };
      deviceSessions.set(deviceId, session);
    }
    const key = channelKey(service, characteristic);
    let channel = session.channels.get(key);
    if (!channel) {
      channel = { service, characteristic, started: false, starting: null, stopping: null, subscriptions: new Set() };
      session.channels.set(key, channel);
    }
    const subscription = { active: true, onValue, onDisconnect };
    channel.subscriptions.add(subscription);
    const ensureConnected = () => {
      if (!subscription.active || !session.connected || deviceSessions.get(deviceId) !== session) {
        throw new Error('El sensor se desconectó durante la conexión.');
      }
    };
    try {
      if (!session.connected) {
        if (!session.connecting) {
          session.connecting = BleClient.connect(
            deviceId,
            id => notifyDisconnected(id, session),
            { timeout: Number.isFinite(options.timeout) ? options.timeout : 8000 }
          )
            .then(() => { session.connected = true; })
            .finally(() => { session.connecting = null; });
        }
        await session.connecting;
      }
      ensureConnected();
      if (channel.stopping) await channel.stopping;
      ensureConnected();
      if (!channel.started) {
        if (!channel.starting) {
          channel.starting = BleClient.startNotifications(deviceId, service, characteristic, value => {
            for (const listener of channel.subscriptions) {
              if (listener.active) listener.onValue(value);
            }
          }).then(() => { channel.started = true; })
            .finally(() => { channel.starting = null; });
        }
        await channel.starting;
      }
      ensureConnected();
      return subscription;
    } catch (e) {
      subscription.active = false;
      channel.subscriptions.delete(subscription);
      if (!channel.subscriptions.size) session.channels.delete(key);
      if (!session.channels.size && deviceSessions.get(deviceId) === session) {
        deviceSessions.delete(deviceId);
        try { await BleClient.disconnect(deviceId); } catch (e2) {}
      }
      throw e;
    }
  },

  connect(deviceId, onHr, onDisconnect, options) {
    return this.connectCharacteristic(deviceId, HR_SERVICE, HR_CHAR, v => onHr(parseHr(v)), onDisconnect, options);
  },

  connectCsc(deviceId, onReading, onDisconnect, options) {
    return this.connectCharacteristic(deviceId, CSC_SERVICE, CSC_CHAR, v => onReading(parseCsc(v)), onDisconnect, options);
  },

  connectPower(deviceId, onPower, onDisconnect, options) {
    return this.connectCharacteristic(deviceId, CYCLING_POWER_SERVICE, CYCLING_POWER_CHAR, v => onPower(parsePower(v)), onDisconnect, options);
  },

  async disconnect(deviceId) {
    try { await BleClient.stopNotifications(deviceId, HR_SERVICE, HR_CHAR); } catch (e) {}
    const session = deviceSessions.get(deviceId);
    if (session) notifyDisconnected(deviceId, session);
    await BleClient.disconnect(deviceId);
  },

  async disconnectCharacteristic(deviceId, service, characteristic, subscription) {
    const session = deviceSessions.get(deviceId);
    const key = channelKey(service, characteristic);
    const channel = session && session.channels.get(key);
    if (!session || !channel) return;

    if (subscription) {
      subscription.active = false;
      channel.subscriptions.delete(subscription);
    } else {
      for (const listener of channel.subscriptions) listener.active = false;
      channel.subscriptions.clear();
    }
    if (channel.subscriptions.size) return;

    if (channel.starting) {
      try { await channel.starting; } catch (e) {}
      if (channel.subscriptions.size) return;
    }
    if (channel.started) {
      if (!channel.stopping) {
        channel.stopping = BleClient.stopNotifications(deviceId, service, characteristic)
          .catch(() => {})
          .then(() => { channel.started = false; })
          .finally(() => { channel.stopping = null; });
      }
      await channel.stopping;
      if (channel.subscriptions.size) return;
    }
    session.channels.delete(key);
    if (!session.channels.size && deviceSessions.get(deviceId) === session) {
      deviceSessions.delete(deviceId);
      try { await BleClient.disconnect(deviceId); } catch (e) {}
    }
  }
};
