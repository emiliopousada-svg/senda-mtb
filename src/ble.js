// Adaptador Bluetooth LE de SENDA para la aplicación Android (Capacitor).
// Se empaqueta con esbuild (scripts/prepare-web.js) en www/lib/ble.js y expone window.MtbBle.
import { BleClient } from '@capacitor-community/bluetooth-le';
import '../prototypes/virtual-training-cockpit/sensor-protocols.js';

const IndoorProtocols = globalThis.SendaIndoorProtocols;
const FTMS = IndoorProtocols.UUIDS;

const HR_SERVICE = '0000180d-0000-1000-8000-00805f9b34fb';
const HR_CHAR = '00002a37-0000-1000-8000-00805f9b34fb';
const CSC_SERVICE = '00001816-0000-1000-8000-00805f9b34fb';
const CSC_CHAR = '00002a5b-0000-1000-8000-00805f9b34fb';
const CYCLING_POWER_SERVICE = '00001818-0000-1000-8000-00805f9b34fb';
const CYCLING_POWER_CHAR = '00002a63-0000-1000-8000-00805f9b34fb';
const deviceSessions = new Map();
const fitnessMachineSessions = new Map();
const indoorSensorSessions = new Map();
const INDOOR_SENSOR_CONFIG = Object.freeze({
  heartRate: { service: HR_SERVICE, characteristic: HR_CHAR, profile: 'heart-rate', metric: 'heartRateBpm' },
  speedCadence: { service: CSC_SERVICE, characteristic: '00002a5b-0000-1000-8000-00805f9b34fb', profile: 'cycling-speed-cadence' },
  power: { service: CYCLING_POWER_SERVICE, characteristic: '00002a63-0000-1000-8000-00805f9b34fb', profile: 'cycling-power', metric: 'powerWatts' }
});

function canonicalUuid(value) {
  const uuid = String(value || '').toLowerCase().replace(/^0x/, '');
  if (/^[0-9a-f]{4}$/.test(uuid)) return `0000${uuid}-0000-1000-8000-00805f9b34fb`;
  return uuid;
}

function getService(services, uuid) {
  const expected = canonicalUuid(uuid);
  return (services || []).find(service => canonicalUuid(service.uuid) === expected) || null;
}

function getCharacteristic(service, uuid) {
  const expected = canonicalUuid(uuid);
  return service && Array.isArray(service.characteristics)
    ? service.characteristics.find(characteristic => canonicalUuid(characteristic.uuid) === expected) || null
    : null;
}

function ftmsResultMessage(code) {
  return ({
    0x02: 'El rodillo no admite esta operación.',
    0x03: 'El nivel de resistencia está fuera de los parámetros aceptados.',
    0x04: 'El rodillo no ha podido aplicar el cambio.',
    0x05: 'El control del rodillo no está permitido en este momento.'
  })[code] || `El rodillo ha rechazado el comando FTMS (código ${code}).`;
}

function rejectPendingFitnessMachine(state, error) {
  if (!state || !state.pending) return;
  const pending = state.pending;
  state.pending = null;
  clearTimeout(pending.timer);
  pending.reject(error);
}

function onFitnessMachineControlValue(state, value) {
  if (!state.pending || state.disconnected) return;
  let response;
  try {
    response = IndoorProtocols.decodeFitnessMachineControlPointResponse(value);
  } catch (error) {
    state.controlFaulted = true;
    if (typeof state.onProtocolError === 'function') state.onProtocolError(error);
    rejectPendingFitnessMachine(state, new Error('Respuesta FTMS no válida; reconecta el rodillo antes de volver a controlarlo.'));
    return;
  }
  if (response.requestOpcode !== state.pending.opcode) {
    state.controlFaulted = true;
    rejectPendingFitnessMachine(state, new Error('La respuesta FTMS no corresponde al último comando; reconecta el rodillo.'));
    return;
  }
  const pending = state.pending;
  state.pending = null;
  clearTimeout(pending.timer);
  pending.resolve(response);
}

async function sendFitnessMachineCommand(state, command, opcode, timeoutMs = 7000) {
  if (state.disconnected) throw new Error('El rodillo se ha desconectado.');
  if (state.controlFaulted) throw new Error('La comunicación de control FTMS quedó en estado incierto; desconecta y vuelve a conectar el rodillo.');
  if (state.pending) throw new Error('El rodillo ya está procesando otro comando.');
  const responsePromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (state.pending && state.pending.opcode === opcode) {
        state.pending = null;
        state.controlFaulted = true;
        reject(new Error('El rodillo no ha confirmado el comando FTMS; reconecta antes de volver a controlarlo.'));
      }
    }, timeoutMs);
    state.pending = { opcode, resolve, reject, timer };
  });
  try {
    await BleClient.write(
      state.deviceId,
      FTMS.FITNESS_MACHINE,
      FTMS.FITNESS_MACHINE_CONTROL_POINT,
      command,
      { timeout: timeoutMs }
    );
  } catch (error) {
    state.controlFaulted = true;
    rejectPendingFitnessMachine(state, error);
    throw error;
  }
  const response = await responsePromise;
  if (response.resultCode !== 0x01) throw new Error(ftmsResultMessage(response.resultCode));
  return response;
}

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
    await BleClient.initialize();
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

  // Sensores auxiliares independientes del rodillo, con perfiles GATT estándar.
  pickIndoorSensor(type) {
    const config = INDOOR_SENSOR_CONFIG[type];
    if (!config) throw new TypeError('Tipo de sensor indoor no compatible.');
    return BleClient.requestDevice({ services: [config.service] });
  },

  async connectIndoorSensor(device, type, onData, onDisconnect, options = {}) {
    const config = INDOOR_SENSOR_CONFIG[type];
    if (!config) throw new TypeError('Tipo de sensor indoor no compatible.');
    const deviceId = device && (device.deviceId || device.id);
    if (!deviceId) throw new TypeError('Falta el identificador del sensor.');
    const key = `${deviceId}|${type}`;
    if (indoorSensorSessions.has(key)) throw new Error('Este sensor ya está conectado al entrenamiento virtual.');

    const state = {
      deviceId,
      type,
      deviceName: device.name || type,
      previousCsc: {},
      subscription: null,
      disconnected: false
    };
    indoorSensorSessions.set(key, state);

    const handleDisconnect = () => {
      if (state.disconnected) return;
      state.disconnected = true;
      state.subscription = null;
      if (indoorSensorSessions.get(key) === state) indoorSensorSessions.delete(key);
      if (typeof onDisconnect === 'function') onDisconnect(deviceId, type);
    };

    try {
      state.subscription = await this.connectCharacteristic(
        deviceId,
        config.service,
        config.characteristic,
        value => {
          if (state.disconnected) return;
          try {
            let reading = null;
            if (type === 'heartRate') {
              if (value && value.byteLength > 0) {
                const flags = value.getUint8(0);
                if ((flags & 0x04) !== 0 && (flags & 0x02) === 0) return;
              }
              const decoded = IndoorProtocols.decodeHeartRate(value);
              if (decoded.heartRateBpm > 0 && decoded.heartRateBpm <= 250) {
                reading = { heartRateBpm: decoded.heartRateBpm };
              }
            } else if (type === 'speedCadence') {
              const decoded = IndoorProtocols.decodeCyclingSpeedCadence(value, state.previousCsc);
              state.previousCsc = decoded;
              reading = {};
              if (Number.isFinite(decoded.cadenceRpm) && decoded.cadenceRpm >= 0 && decoded.cadenceRpm <= 250) {
                reading.cadenceRpm = decoded.cadenceRpm;
              }
              const circumference = Number(options.wheelCircumferenceMm);
              if (Number.isFinite(decoded.wheelRpm) && circumference >= 500 && circumference <= 4000) {
                const speedKmh = decoded.wheelRpm * circumference * 60 / 1000000;
                if (Number.isFinite(speedKmh) && speedKmh >= 0 && speedKmh <= 120) {
                  reading.speedKmh = speedKmh;
                }
              }
              if (!Object.keys(reading).length) reading = null;
            } else if (type === 'power') {
              const decoded = IndoorProtocols.decodeCyclingPower(value);
              if (decoded.powerWatts >= 0 && decoded.powerWatts <= 3000) {
                reading = { powerWatts: decoded.powerWatts };
              }
            }
            if (reading && typeof onData === 'function') {
              onData({ ...reading, source: 'measured', deviceName: state.deviceName, sensorType: type });
            }
          } catch (error) {
            if (typeof options.onProtocolError === 'function') options.onProtocolError(error);
          }
        },
        handleDisconnect,
        options
      );
      if (state.disconnected) {
        // notifyDisconnected ya ha limpiado todos los listeners físicos de ese dispositivo.
        throw new Error('El sensor se desconectó durante la conexión.');
      }
      return {
        deviceId,
        deviceName: state.deviceName,
        type,
        profile: config.profile,
        subscription: state.subscription
      };
    } catch (error) {
      indoorSensorSessions.delete(key);
      throw error;
    }
  },

  async disconnectIndoorSensor(deviceId, type) {
    const config = INDOOR_SENSOR_CONFIG[type];
    if (!config) throw new TypeError('Tipo de sensor indoor no compatible.');
    const key = `${deviceId}|${type}`;
    const state = indoorSensorSessions.get(key);
    if (!state) return false;
    state.disconnected = true;
    indoorSensorSessions.delete(key);
    if (state.subscription) {
      await this.disconnectCharacteristic(
        deviceId, config.service, config.characteristic, state.subscription
      );
    }
    return true;
  },

  // Selección y sesión FTMS separada, compartiendo el gestor de conexiones BLE.
  pickFitnessMachine() {
    return BleClient.requestDevice({ services: [FTMS.FITNESS_MACHINE] });
  },

  async connectFitnessMachine(device, onData, onDisconnect, options = {}) {
    const deviceId = device && (device.deviceId || device.id);
    if (!deviceId) throw new TypeError('Falta el identificador del rodillo.');
    if (options.resistanceCommandFormat != null
      && !['sint16', 'uint8'].includes(options.resistanceCommandFormat)) {
      throw new TypeError('Formato de resistencia FTMS no compatible.');
    }
    if (fitnessMachineSessions.has(deviceId)) {
      throw new Error('Este rodillo ya está conectado al entrenamiento virtual.');
    }

    const state = {
      deviceId,
      deviceName: device.name || 'Rodillo indoor',
      dataSubscription: null,
      controlSubscription: null,
      statusSubscription: null,
      resistanceRange: null,
      resistanceCommandFormat: options.resistanceCommandFormat || 'sint16',
      inclinationRange: null,
      inclinationRangeSource: null,
      features: null,
      controlAvailable: false,
      simulationAvailable: false,
      controlRequestAvailable: false,
      controlGranted: false,
      controlPermissionLost: false,
      controlFaulted: false,
      onProtocolError: options.onProtocolError,
      controlReason: 'El rodillo no ha anunciado control de resistencia.',
      pending: null,
      disconnected: false
    };
    fitnessMachineSessions.set(deviceId, state);

    const handleDisconnect = () => {
      if (state.disconnected) return;
      state.disconnected = true;
      state.controlGranted = false;
      rejectPendingFitnessMachine(state, new Error('El rodillo se ha desconectado.'));
      if (fitnessMachineSessions.get(deviceId) === state) fitnessMachineSessions.delete(deviceId);
      if (typeof onDisconnect === 'function') onDisconnect(deviceId);
    };

    try {
      state.dataSubscription = await this.connectCharacteristic(
        deviceId,
        FTMS.FITNESS_MACHINE,
        FTMS.INDOOR_BIKE_DATA,
        value => {
          try {
            const reading = IndoorProtocols.decodeIndoorBikeData(value);
            if (typeof onData === 'function') onData({ ...reading, source: 'measured', deviceName: state.deviceName });
          } catch (error) {
            if (typeof options.onProtocolError === 'function') options.onProtocolError(error);
          }
        },
        handleDisconnect,
        options
      );

      const services = await BleClient.getServices(deviceId);
      if (state.disconnected) throw new Error('El rodillo se ha desconectado durante la detección.');
      const service = getService(services, FTMS.FITNESS_MACHINE);
      if (!service) throw new Error('El dispositivo no expone el servicio FTMS.');
      const dataCharacteristic = getCharacteristic(service, FTMS.INDOOR_BIKE_DATA);
      if (!dataCharacteristic || !(dataCharacteristic.properties?.notify || dataCharacteristic.properties?.indicate)) {
        throw new Error('El rodillo no permite recibir datos Indoor Bike Data.');
      }

      const featureCharacteristic = getCharacteristic(service, FTMS.FITNESS_MACHINE_FEATURE);
      if (featureCharacteristic?.properties?.read) {
        try {
          state.features = IndoorProtocols.decodeFitnessMachineFeature(
            await BleClient.read(deviceId, FTMS.FITNESS_MACHINE, FTMS.FITNESS_MACHINE_FEATURE)
          );
        } catch (error) {
          state.controlReason = 'No se pudieron leer las funciones FTMS del rodillo.';
        }
      } else {
        state.controlReason = 'El rodillo no permite leer Fitness Machine Feature.';
      }

      const rangeCharacteristic = getCharacteristic(service, FTMS.SUPPORTED_RESISTANCE_LEVEL_RANGE);
      if (rangeCharacteristic?.properties?.read) {
        try {
          state.resistanceRange = IndoorProtocols.decodeSupportedResistanceRange(
            await BleClient.read(deviceId, FTMS.FITNESS_MACHINE, FTMS.SUPPORTED_RESISTANCE_LEVEL_RANGE)
          );
        } catch (error) {
          state.controlReason = 'El rango de resistencia no está disponible o no es válido.';
        }
      } else {
        state.controlReason = 'El rodillo no publica un rango de resistencia verificable.';
      }

      const inclinationCharacteristic = getCharacteristic(service, FTMS.SUPPORTED_INCLINATION_RANGE);
      if (inclinationCharacteristic?.properties?.read) {
        try {
          state.inclinationRange = IndoorProtocols.decodeSupportedInclinationRange(
            await BleClient.read(deviceId, FTMS.FITNESS_MACHINE, FTMS.SUPPORTED_INCLINATION_RANGE)
          );
          state.inclinationRangeSource = 'device';
        } catch (error) {
          state.inclinationRange = null;
          state.inclinationRangeSource = null;
        }
      }

      const statusCharacteristic = getCharacteristic(service, FTMS.FITNESS_MACHINE_STATUS);
      const canReceiveStatus = Boolean(statusCharacteristic?.properties?.notify || statusCharacteristic?.properties?.indicate);
      if (canReceiveStatus) {
        try {
          state.statusSubscription = await this.connectCharacteristic(
            deviceId,
            FTMS.FITNESS_MACHINE,
            FTMS.FITNESS_MACHINE_STATUS,
            value => {
              try {
                const status = IndoorProtocols.decodeFitnessMachineStatus(value);
                if (status.controlPermissionLost) {
                  state.controlGranted = false;
                  state.controlPermissionLost = true;
                  rejectPendingFitnessMachine(state, new Error('El rodillo ha retirado el permiso de control.'));
                  if (typeof options.onControlPermissionLost === 'function') options.onControlPermissionLost(status);
                }
                if (typeof options.onStatus === 'function') options.onStatus(status);
              } catch (error) {
                if (typeof options.onProtocolError === 'function') options.onProtocolError(error);
              }
            },
            () => {},
            options
          );
        } catch (error) {
          state.statusSubscription = null;
        }
      }

      const controlCharacteristic = getCharacteristic(service, FTMS.FITNESS_MACHINE_CONTROL_POINT);
      const canWriteControl = Boolean(controlCharacteristic?.properties?.write);
      const canIndicateControl = Boolean(controlCharacteristic?.properties?.indicate);
      if (canWriteControl && canIndicateControl) {
        state.controlSubscription = await this.connectCharacteristic(
          deviceId,
          FTMS.FITNESS_MACHINE,
          FTMS.FITNESS_MACHINE_CONTROL_POINT,
          value => onFitnessMachineControlValue(state, value),
          () => {},
          options
        );
      }

      const controlPointAvailable = Boolean(
        canWriteControl && canIndicateControl
        && state.controlSubscription && state.statusSubscription
      );
      const supportsResistanceTarget = Boolean(state.features?.resistanceTargetSettingSupported);
      const supportsBikeSimulation = Boolean(state.features?.indoorBikeSimulationSupported);
      if (supportsBikeSimulation && controlPointAvailable && !state.inclinationRange) {
        // Supported Inclination Range is optional for indoor bikes. Use a conservative
        // SENDA cap when the trainer does not publish a specific range.
        state.inclinationRange = { min: -10, max: 10, increment: 0.1 };
        state.inclinationRangeSource = 'senda-safe-limit';
      }
      state.controlAvailable = Boolean(
        supportsResistanceTarget && state.resistanceRange && controlPointAvailable
      );
      state.simulationAvailable = Boolean(
        supportsBikeSimulation && state.inclinationRange && controlPointAvailable
      );
      state.controlRequestAvailable = state.controlAvailable || state.simulationAvailable;
      if (state.controlAvailable) {
        state.controlReason = '';
      } else if (state.simulationAvailable) {
        state.controlReason = 'El rodillo admite simulación de pendiente FTMS.';
      } else if (!controlPointAvailable && (supportsResistanceTarget || state.features?.indoorBikeSimulationSupported)) {
        state.controlReason = 'El punto de control FTMS no permite escribir y confirmar con avisos de estado.';
      } else if (!supportsResistanceTarget && !state.features?.indoorBikeSimulationSupported) {
        state.controlReason = 'El rodillo no declara control de resistencia ni simulación de pendiente.';
      } else if (!state.resistanceRange && supportsResistanceTarget) {
        state.controlReason = 'No hay un rango de resistencia válido para limitar los cambios.';
      }

      return {
        deviceId,
        deviceName: state.deviceName,
        services: [service.uuid],
        indoorBikeData: true,
        features: state.features,
        resistanceRange: state.resistanceRange,
        resistanceCommandFormat: state.resistanceCommandFormat,
        inclinationRange: state.inclinationRange,
        inclinationRangeSource: state.inclinationRangeSource,
        controlAvailable: state.controlAvailable,
        simulationAvailable: state.simulationAvailable,
        controlRequestAvailable: state.controlRequestAvailable,
        controlGranted: false,
        controlReason: state.controlReason
      };
    } catch (error) {
      rejectPendingFitnessMachine(state, error);
      if (state.statusSubscription) {
        try {
          await this.disconnectCharacteristic(
            deviceId, FTMS.FITNESS_MACHINE, FTMS.FITNESS_MACHINE_STATUS, state.statusSubscription
          );
        } catch (closeError) {}
      }
      if (state.controlSubscription) {
        try {
          await this.disconnectCharacteristic(
            deviceId, FTMS.FITNESS_MACHINE, FTMS.FITNESS_MACHINE_CONTROL_POINT, state.controlSubscription
          );
        } catch (closeError) {}
      }
      if (state.dataSubscription) {
        try {
          await this.disconnectCharacteristic(
            deviceId, FTMS.FITNESS_MACHINE, FTMS.INDOOR_BIKE_DATA, state.dataSubscription
          );
        } catch (closeError) {}
      }
      if (fitnessMachineSessions.get(deviceId) === state) fitnessMachineSessions.delete(deviceId);
      throw error;
    }
  },

  async requestFitnessMachineControl(deviceId) {
    const state = fitnessMachineSessions.get(deviceId);
    if (!state || state.disconnected) throw new Error('No hay un rodillo FTMS conectado.');
    if (!state.controlRequestAvailable) throw new Error(state.controlReason || 'El control del rodillo no está disponible.');
    if (state.controlGranted) return { controlGranted: true };
    state.controlPermissionLost = false;
    const response = await sendFitnessMachineCommand(
      state,
      IndoorProtocols.encodeFitnessMachineControlPoint(0x00),
      0x00
    );
    if (state.controlPermissionLost || state.disconnected) {
      throw new Error('El rodillo no ha mantenido el permiso de control.');
    }
    state.controlGranted = true;
    return { controlGranted: true, response };
  },

  async setFitnessMachineResistance(deviceId, level) {
    const state = fitnessMachineSessions.get(deviceId);
    if (!state || state.disconnected) throw new Error('No hay un rodillo FTMS conectado.');
    if (!state.controlAvailable) throw new Error(state.controlReason || 'El control de resistencia no está disponible.');
    if (!state.controlGranted) throw new Error('Primero debes solicitar el control del rodillo.');
    if (typeof level !== 'number' || !Number.isFinite(level)) throw new TypeError('Nivel de resistencia no válido.');
    if (Math.abs(level * 10 - Math.round(level * 10)) > 1e-8) {
      throw new RangeError('La resistencia debe expresarse en pasos de 0,1.');
    }

    const range = state.resistanceRange;
    if (level < range.min || level > range.max || range.increment <= 0
      || Math.abs((level - range.min) / range.increment
        - Math.round((level - range.min) / range.increment)) > 1e-8) {
      throw new RangeError(`La resistencia debe estar entre ${range.min} y ${range.max}, en pasos de ${range.increment}.`);
    }
    const response = await sendFitnessMachineCommand(
      state,
      IndoorProtocols.encodeSetTargetResistanceLevel(level, state.resistanceCommandFormat),
      0x04
    );
    return { applied: true, level, response };
  },

  async setFitnessMachineSimulation(deviceId, parameters = {}) {
    const state = fitnessMachineSessions.get(deviceId);
    if (!state || state.disconnected) throw new Error('No hay un rodillo FTMS conectado.');
    if (!state.simulationAvailable) {
      throw new Error('El rodillo no anuncia compatibilidad con simulación de pendiente.');
    }
    if (!state.controlGranted) throw new Error('Primero debes solicitar el control del rodillo.');
    const gradePercent = parameters.gradePercent == null ? 0 : parameters.gradePercent;
    if (typeof gradePercent !== 'number' || !Number.isFinite(gradePercent)) {
      throw new TypeError('La pendiente debe ser un número finito.');
    }
    const range = state.inclinationRange;
    if (!range || gradePercent < range.min || gradePercent > range.max || range.increment <= 0
      || Math.abs((gradePercent - range.min) / range.increment
        - Math.round((gradePercent - range.min) / range.increment)) > 1e-8) {
      throw new RangeError(range
        ? `La pendiente debe estar entre ${range.min} % y ${range.max} %, en pasos de ${range.increment} %.`
        : 'No hay un rango de inclinación seguro para este rodillo.');
    }
    const payload = IndoorProtocols.encodeSetIndoorBikeSimulationParameters(parameters);
    const response = await sendFitnessMachineCommand(state, payload, 0x11);
    return {
      applied: true,
      gradePercent: parameters.gradePercent == null ? 0 : parameters.gradePercent,
      response
    };
  },

  async disconnectFitnessMachine(deviceId) {
    const state = fitnessMachineSessions.get(deviceId);
    if (!state) return false;
    state.disconnected = true;
    state.controlGranted = false;
    rejectPendingFitnessMachine(state, new Error('Sesión FTMS cerrada.'));
    fitnessMachineSessions.delete(deviceId);
    const failures = [];
    if (state.statusSubscription) {
      try {
        await this.disconnectCharacteristic(
          deviceId, FTMS.FITNESS_MACHINE, FTMS.FITNESS_MACHINE_STATUS, state.statusSubscription
        );
      } catch (error) { failures.push(error); }
    }
    if (state.controlSubscription) {
      try {
        await this.disconnectCharacteristic(
          deviceId, FTMS.FITNESS_MACHINE, FTMS.FITNESS_MACHINE_CONTROL_POINT, state.controlSubscription
        );
      } catch (error) { failures.push(error); }
    }
    if (state.dataSubscription) {
      try {
        await this.disconnectCharacteristic(
          deviceId, FTMS.FITNESS_MACHINE, FTMS.INDOOR_BIKE_DATA, state.dataSubscription
        );
      } catch (error) { failures.push(error); }
    }
    if (failures.length) throw failures[0];
    return true;
  },

  // Muestra el selector Bluetooth para un sensor BLE estándar.
  pick(services = [HR_SERVICE]) {
    return BleClient.requestDevice({ services });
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
