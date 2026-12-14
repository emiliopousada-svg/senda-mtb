'use strict';

/*
 * SENDA MTB · Standard BLE cycling profile decoders.
 * Manufacturer-neutral, side-effect-free parsing helpers.
 * BLE discovery/connection remains in the platform adapter.
 */
(function (root, factory) {
    const api = factory();
    root.SendaIndoorProtocols = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    const UUIDS = Object.freeze({
        HEART_RATE: '0000180d-0000-1000-8000-00805f9b34fb',
        HEART_RATE_MEASUREMENT: '00002a37-0000-1000-8000-00805f9b34fb',
        CYCLING_SPEED_CADENCE: '00001816-0000-1000-8000-00805f9b34fb',
        CSC_MEASUREMENT: '00002a5b-0000-1000-8000-00805f9b34fb',
        CYCLING_POWER: '00001818-0000-1000-8000-00805f9b34fb',
        POWER_MEASUREMENT: '00002a63-0000-1000-8000-00805f9b34fb',
        FITNESS_MACHINE: '00001826-0000-1000-8000-00805f9b34fb',
        INDOOR_BIKE_DATA: '00002ad2-0000-1000-8000-00805f9b34fb',
        FITNESS_MACHINE_FEATURE: '00002acc-0000-1000-8000-00805f9b34fb',
        SUPPORTED_RESISTANCE_LEVEL_RANGE: '00002ad6-0000-1000-8000-00805f9b34fb',
        FITNESS_MACHINE_CONTROL_POINT: '00002ad9-0000-1000-8000-00805f9b34fb',
        FITNESS_MACHINE_STATUS: '00002ada-0000-1000-8000-00805f9b34fb',
        BATTERY: '0000180f-0000-1000-8000-00805f9b34fb'
    });

    function viewOf(input) {
        if (input instanceof DataView) return input;
        if (input instanceof ArrayBuffer) return new DataView(input);
        if (ArrayBuffer.isView(input)) return new DataView(input.buffer, input.byteOffset, input.byteLength);
        throw new TypeError('Se esperaba un DataView o buffer BLE.');
    }
    function requireBytes(view, offset, count, label) {
        if (offset < 0 || count < 0 || offset + count > view.byteLength) {
            throw new RangeError('Trama BLE incompleta: ' + label + '.');
        }
    }

    function decodeHeartRate(input) {
        const v = viewOf(input);
        requireBytes(v, 0, 2, 'Heart Rate Measurement');
        const flags = v.getUint8(0);
        const is16Bit = (flags & 0x01) !== 0;
        const heartRateBpm = is16Bit ? v.getUint16(1, true) : v.getUint8(1);
        let offset = is16Bit ? 3 : 2;
        if (is16Bit) requireBytes(v, 1, 2, 'frecuencia cardíaca de 16 bits');
        let energyExpendedKj = null;
        if (flags & 0x08) {
            requireBytes(v, offset, 2, 'Energy Expended');
            energyExpendedKj = v.getUint16(offset, true);
            offset += 2;
        }
        const rrIntervalsSec = [];
        if (flags & 0x10) {
            while (offset + 1 < v.byteLength) {
                rrIntervalsSec.push(v.getUint16(offset, true) / 1024);
                offset += 2;
            }
        }
        return { heartRateBpm, energyExpendedKj, rrIntervalsSec };
    }

    function decodeCyclingSpeedCadence(input, previous = {}) {
        const v = viewOf(input);
        requireBytes(v, 0, 1, 'CSC Measurement flags');
        const flags = v.getUint8(0);
        let offset = 1;
        const result = {};
        if (flags & 0x01) {
            requireBytes(v, offset, 6, 'datos de rueda CSC');
            const revolutions = v.getUint32(offset, true);
            const eventTime = v.getUint16(offset + 4, true);
            offset += 6;
            if (Number.isInteger(previous.wheelRevolutions) && Number.isInteger(previous.wheelEventTime)) {
                const revDelta = (revolutions - previous.wheelRevolutions + 0x100000000) % 0x100000000;
                const timeDelta = (eventTime - previous.wheelEventTime + 0x10000) % 0x10000;
                if (timeDelta > 0) result.wheelRpm = revDelta * 60 * 1024 / timeDelta;
            }
            result.wheelRevolutions = revolutions;
            result.wheelEventTime = eventTime;
        }
        if (flags & 0x02) {
            requireBytes(v, offset, 4, 'datos de biela CSC');
            const revolutions = v.getUint16(offset, true);
            const eventTime = v.getUint16(offset + 2, true);
            offset += 4;
            if (Number.isInteger(previous.crankRevolutions) && Number.isInteger(previous.crankEventTime)) {
                const revDelta = (revolutions - previous.crankRevolutions + 0x10000) % 0x10000;
                const timeDelta = (eventTime - previous.crankEventTime + 0x10000) % 0x10000;
                if (timeDelta > 0) result.cadenceRpm = revDelta * 60 * 1024 / timeDelta;
            }
            result.crankRevolutions = revolutions;
            result.crankEventTime = eventTime;
        }
        if (offset !== v.byteLength) throw new RangeError('La trama CSC contiene bytes no interpretados.');
        return result;
    }

    function decodeCyclingPower(input) {
        const v = viewOf(input);
        requireBytes(v, 0, 4, 'Cycling Power Measurement');
        const flags = v.getUint16(0, true);
        const result = { powerWatts: v.getInt16(2, true) };
        let offset = 4;
        // Optional fields follow the exact bit order defined by the Bluetooth profile.
        const fields = [
            [0x0001, 1, 'pedalPowerBalance'],
            [0x0004, 2, 'accumulatedTorque'],
            [0x0010, 6, 'wheelRevolutions'],
            [0x0020, 4, 'crankRevolutions'],
            [0x0040, 1, 'extremeForceMagnitudes'],
            [0x0080, 1, 'extremeTorqueMagnitudes'],
            [0x0100, 3, 'extremeAngles'],
            [0x0200, 2, 'top dead spot angles'],
            [0x0400, 2, 'bottom dead spot angles'],
            [0x0800, 2, 'accumulatedEnergy']
        ];
        for (const [mask, length, name] of fields) {
            if (!(flags & mask)) continue;
            const actualLength = (mask === 0x0040 || mask === 0x0080) ? 4 :
                (mask === 0x0100 ? 3 : length);
            requireBytes(v, offset, actualLength, name);
            if (mask === 0x0010) {
                result.cumulativeWheelRevolutions = v.getUint32(offset, true);
                result.lastWheelEventTime = v.getUint16(offset + 4, true);
            } else if (mask === 0x0020) {
                result.cumulativeCrankRevolutions = v.getUint16(offset, true);
                result.lastCrankEventTime = v.getUint16(offset + 2, true);
            }
            offset += actualLength;
        }
        if (offset !== v.byteLength) throw new RangeError('La trama de potencia contiene bytes no interpretados.');
        return result;
    }

    // FTMS Indoor Bike Data (0x2AD2). Units and field order follow the
    // Fitness Machine Service profile. The "More Data" flag suppresses speed.
    function decodeIndoorBikeData(input) {
        const v = viewOf(input);
        requireBytes(v, 0, 2, 'FTMS Indoor Bike Data flags');
        const flags = v.getUint16(0, true);
        let offset = 2;
        const result = {};
        const read = (size, label, getter) => {
            requireBytes(v, offset, size, label);
            const value = getter(v, offset);
            offset += size;
            return value;
        };
        if (!(flags & 0x0001)) result.speedKmh = read(2, 'velocidad FTMS', (d, o) => d.getUint16(o, true) / 100);
        if (flags & 0x0002) result.averageSpeedKmh = read(2, 'velocidad media FTMS', (d, o) => d.getUint16(o, true) / 100);
        if (flags & 0x0004) result.cadenceRpm = read(2, 'cadencia FTMS', (d, o) => d.getUint16(o, true) / 2);
        if (flags & 0x0008) result.averageCadenceRpm = read(2, 'cadencia media FTMS', (d, o) => d.getUint16(o, true) / 2);
        if (flags & 0x0010) result.totalDistanceM = read(3, 'distancia FTMS', (d, o) => d.getUint8(o) | (d.getUint8(o + 1) << 8) | (d.getUint8(o + 2) << 16));
        if (flags & 0x0020) result.resistanceLevel = read(1, 'resistencia FTMS', (d, o) => d.getUint8(o));
        if (flags & 0x0040) result.powerWatts = read(2, 'potencia FTMS', (d, o) => d.getInt16(o, true));
        if (flags & 0x0080) result.averagePowerWatts = read(2, 'potencia media FTMS', (d, o) => d.getInt16(o, true));
        if (flags & 0x0100) {
            requireBytes(v, offset, 5, 'energía FTMS');
            result.energy = {
                totalKcal: v.getUint16(offset, true),
                perHourKcal: v.getUint16(offset + 2, true),
                perMinuteKcal: v.getUint8(offset + 4)
            };
            offset += 5;
        }
        if (flags & 0x0200) result.heartRateBpm = read(1, 'frecuencia cardíaca FTMS', (d, o) => d.getUint8(o));
        if (flags & 0x0400) result.metabolicEquivalent = read(1, 'equivalente metabólico FTMS', (d, o) => d.getUint8(o) / 10);
        if (flags & 0x0800) result.elapsedTimeSec = read(2, 'tiempo transcurrido FTMS', (d, o) => d.getUint16(o, true));
        if (flags & 0x1000) result.remainingTimeSec = read(2, 'tiempo restante FTMS', (d, o) => d.getUint16(o, true));
        if (offset !== v.byteLength) throw new RangeError('La trama FTMS contiene bytes no interpretados.');
        return result;
    }

    function decodeFitnessMachineFeature(input) {
        const v = viewOf(input);
        requireBytes(v, 0, 8, 'Fitness Machine Feature');
        const machineFeatures = v.getUint32(0, true);
        const targetSettingFeatures = v.getUint32(4, true);
        return {
            machineFeatures,
            targetSettingFeatures,
            resistanceTargetSettingSupported: (targetSettingFeatures & (1 << 2)) !== 0,
            powerTargetSettingSupported: (targetSettingFeatures & (1 << 3)) !== 0,
            heartRateTargetSettingSupported: (targetSettingFeatures & (1 << 4)) !== 0,
            indoorBikeSimulationSupported: (targetSettingFeatures & (1 << 13)) !== 0
        };
    }

    function decodeSupportedResistanceRange(input) {
        const v = viewOf(input);
        requireBytes(v, 0, 3, 'Supported Resistance Level Range');
        if (v.byteLength !== 3) throw new RangeError('El rango de resistencia FTMS tiene una longitud no válida.');
        const min = v.getUint8(0);
        const max = v.getUint8(1);
        const increment = v.getUint8(2);
        if (min > max || increment <= 0) {
            throw new RangeError('El rango de resistencia FTMS no es válido.');
        }
        return { min, max, increment };
    }

    function encodeSetIndoorBikeSimulationParameters(parameters = {}) {
        if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) {
            throw new TypeError('Los parámetros de simulación FTMS no son válidos.');
        }
        const windSpeedMps = parameters.windSpeedMps == null ? 0 : parameters.windSpeedMps;
        const gradePercent = parameters.gradePercent == null ? 0 : parameters.gradePercent;
        const rollingResistanceCoefficient = parameters.rollingResistanceCoefficient == null
            ? 0.004 : parameters.rollingResistanceCoefficient;
        const windResistanceCoefficient = parameters.windResistanceCoefficient == null
            ? 0.51 : parameters.windResistanceCoefficient;
        for (const [name, value] of Object.entries({
            windSpeedMps,
            gradePercent,
            rollingResistanceCoefficient,
            windResistanceCoefficient
        })) {
            if (typeof value !== 'number' || !Number.isFinite(value)) {
                throw new TypeError(name + ' debe ser un número finito.');
            }
        }
        const windRaw = Math.round(windSpeedMps * 1000);
        const gradeRaw = Math.round(gradePercent * 100);
        const rollingRaw = Math.round(rollingResistanceCoefficient * 10000);
        const windResistanceRaw = Math.round(windResistanceCoefficient * 100);
        if (windRaw < -32768 || windRaw > 32767) {
            throw new RangeError('La velocidad del viento queda fuera del rango FTMS.');
        }
        if (gradeRaw < -32768 || gradeRaw > 32767) {
            throw new RangeError('La pendiente queda fuera del rango FTMS.');
        }
        if (rollingRaw < 0 || rollingRaw > 255) {
            throw new RangeError('El coeficiente de rodadura queda fuera del rango FTMS.');
        }
        if (windResistanceRaw < 0 || windResistanceRaw > 255) {
            throw new RangeError('El coeficiente aerodinámico queda fuera del rango FTMS.');
        }
        const buffer = new ArrayBuffer(7);
        const view = new DataView(buffer);
        view.setUint8(0, 0x11);
        view.setInt16(1, windRaw, true);
        view.setInt16(3, gradeRaw, true);
        view.setUint8(5, rollingRaw);
        view.setUint8(6, windResistanceRaw);
        return view;
    }

    function decodeFitnessMachineStatus(input) {
        const v = viewOf(input);
        requireBytes(v, 0, 1, 'Fitness Machine Status');
        return {
            opcode: v.getUint8(0),
            parameters: Array.from({ length: v.byteLength - 1 }, (_, index) => v.getUint8(index + 1)),
            controlPermissionLost: v.getUint8(0) === 0xff
        };
    }

    function decodeFitnessMachineControlPointResponse(input) {
        const v = viewOf(input);
        requireBytes(v, 0, 3, 'Fitness Machine Control Point Response');
        const responseCode = v.getUint8(0);
        if (responseCode !== 0x80) throw new RangeError('Respuesta FTMS no reconocida.');
        return {
            responseCode,
            requestOpcode: v.getUint8(1),
            resultCode: v.getUint8(2),
            responseParameters: Array.from(
                { length: v.byteLength - 3 },
                (_, index) => v.getUint8(index + 3)
            )
        };
    }

    function encodeFitnessMachineControlPoint(opcode, parameters = []) {
        if (!Number.isInteger(opcode) || opcode < 0 || opcode > 0xff
            || !Array.isArray(parameters)
            || parameters.some(value => !Number.isInteger(value) || value < 0 || value > 0xff)) {
            throw new TypeError('Comando FTMS no válido.');
        }
        return new DataView(Uint8Array.from([opcode, ...parameters]).buffer);
    }

    function encodeSetTargetResistanceLevel(level) {
        if (typeof level !== 'number' || !Number.isFinite(level)) {
            throw new TypeError('La resistencia debe ser un número finito.');
        }
        const scaled = level * 10;
        if (Math.abs(scaled - Math.round(scaled)) > 1e-8) {
            throw new RangeError('La resistencia debe expresarse en pasos de 0,1.');
        }
        const raw = Math.round(scaled);
        if (raw < 0 || raw > 0xff) throw new RangeError('Resistencia fuera del rango FTMS.');
        const bytes = new ArrayBuffer(2);
        const view = new DataView(bytes);
        view.setUint8(0, 0x04);
        view.setUint8(1, raw);
        return view;
    }

    function decodeFitnessMachineFeature(input) {
        const v = viewOf(input);
        requireBytes(v, 0, 8, 'Fitness Machine Feature');
        if (v.byteLength !== 8) throw new RangeError('Fitness Machine Feature debe contener exactamente 8 bytes.');
        const machineFeatures = v.getUint32(0, true);
        const targetSettingFeatures = v.getUint32(4, true);
        const machine = bit => (machineFeatures & (1 << bit)) !== 0;
        const target = bit => (targetSettingFeatures & (1 << bit)) !== 0;
        return {
            machineFeatures,
            targetSettingFeatures,
            averageSpeedSupported: machine(0),
            cadenceSupported: machine(1),
            totalDistanceSupported: machine(2),
            inclinationSupported: machine(3),
            elevationGainSupported: machine(4),
            paceSupported: machine(5),
            stepCountSupported: machine(6),
            resistanceLevelSupported: machine(7),
            strideCountSupported: machine(8),
            expendedEnergySupported: machine(9),
            heartRateMeasurementSupported: machine(10),
            metabolicEquivalentSupported: machine(11),
            elapsedTimeSupported: machine(12),
            remainingTimeSupported: machine(13),
            powerMeasurementSupported: machine(14),
            forceOnBeltAndPowerOutputSupported: machine(15),
            userDataRetentionSupported: machine(16),
            speedTargetSettingSupported: target(0),
            inclinationTargetSettingSupported: target(1),
            resistanceTargetSettingSupported: target(2),
            powerTargetSettingSupported: target(3),
            heartRateTargetSettingSupported: target(4),
            targetedExpendedEnergyConfigurationSupported: target(5),
            targetedStepNumberConfigurationSupported: target(6),
            targetedStrideNumberConfigurationSupported: target(7),
            targetedDistanceConfigurationSupported: target(8),
            targetedTrainingTimeConfigurationSupported: target(9),
            targetedTimeInTwoHeartRateZonesConfigurationSupported: target(10),
            targetedTimeInThreeHeartRateZonesConfigurationSupported: target(11),
            targetedTimeInFiveHeartRateZonesConfigurationSupported: target(12),
            indoorBikeSimulationSupported: target(13),
            wheelCircumferenceConfigurationSupported: target(14),
            spinDownControlSupported: target(15),
            targetedCadenceConfigurationSupported: target(16)
        };
    }

    // FTMS resistance range uses SINT16/SINT16/UINT16, all at 0.1 resolution.
    function decodeSupportedResistanceRange(input) {
        const v = viewOf(input);
        requireBytes(v, 0, 6, 'Supported Resistance Level Range');
        if (v.byteLength !== 6) throw new RangeError('Supported Resistance Level Range debe contener exactamente 6 bytes.');
        const min = v.getInt16(0, true) / 10;
        const max = v.getInt16(2, true) / 10;
        const increment = v.getUint16(4, true) / 10;
        if (min > max || increment <= 0) {
            throw new RangeError('El rango de resistencia FTMS no es válido.');
        }
        return { min, max, increment };
    }

    function decodeFitnessMachineControlPointResponse(input) {
        const v = viewOf(input);
        requireBytes(v, 0, 3, 'Fitness Machine Control Point Response');
        const responseCode = v.getUint8(0);
        if (responseCode !== 0x80) throw new RangeError('La respuesta FTMS no contiene el código 0x80.');
        return {
            responseCode,
            requestOpcode: v.getUint8(1),
            resultCode: v.getUint8(2),
            responseParameters: Array.from({ length: Math.max(0, v.byteLength - 3) }, (_, i) => v.getUint8(i + 3))
        };
    }

    function encodeFitnessMachineControlPoint(opcode, parameters = []) {
        if (!Number.isInteger(opcode) || opcode < 0 || opcode > 0xFF) {
            throw new TypeError('El opcode FTMS debe ser un entero entre 0 y 255.');
        }
        if (!Array.isArray(parameters) || parameters.some(value =>
            !Number.isInteger(value) || value < 0 || value > 0xFF)) {
            throw new TypeError('Los parámetros FTMS deben ser una lista de bytes.');
        }
        const buffer = new ArrayBuffer(1 + parameters.length);
        const view = new DataView(buffer);
        view.setUint8(0, opcode);
        parameters.forEach((value, index) => view.setUint8(index + 1, value));
        return view;
    }

    function encodeSetTargetResistanceLevel(level) {
        if (typeof level !== 'number' || !Number.isFinite(level)) {
            throw new TypeError('El nivel de resistencia debe ser un número finito.');
        }
        const scaled = Math.round(level * 10);
        if (Math.abs(level * 10 - scaled) > 1e-7 || scaled < -32768 || scaled > 32767) {
            throw new RangeError('El nivel de resistencia debe caber en FTMS con resolución de 0,1.');
        }
        const buffer = new ArrayBuffer(3);
        const view = new DataView(buffer);
        view.setUint8(0, 0x04);
        view.setInt16(1, scaled, true);
        return view;
    }

    function encodeSetIndoorBikeSimulationParameters(parameters = {}) {
        const values = [
            ['windSpeedMps', 0, 1000, -32768, 32767],
            ['gradePercent', undefined, 100, -32768, 32767],
            ['crr', 0.004, 10000, 0, 255],
            ['cw', 0.51, 100, 0, 255]
        ];
        const scaled = values.map(([key, fallback, factor, min, max]) => {
            const value = parameters[key] == null ? fallback : parameters[key];
            if (typeof value !== 'number' || !Number.isFinite(value)) {
                throw new TypeError('Falta un parámetro FTMS válido: ' + key + '.');
            }
            const encoded = Math.round(value * factor);
            if (encoded < min || encoded > max) {
                throw new RangeError('El parámetro FTMS está fuera de rango: ' + key + '.');
            }
            return encoded;
        });
        const buffer = new ArrayBuffer(7);
        const view = new DataView(buffer);
        view.setUint8(0, 0x11);
        view.setInt16(1, scaled[0], true);
        view.setInt16(3, scaled[1], true);
        view.setUint8(5, scaled[2]);
        view.setUint8(6, scaled[3]);
        return view;
    }

    function decodeFitnessMachineStatus(input) {
        const v = viewOf(input);
        requireBytes(v, 0, 1, 'Fitness Machine Status');
        const opcode = v.getUint8(0);
        const result = {
            opcode,
            controlPermissionLost: opcode === 0xFF,
            parameters: Array.from({ length: v.byteLength - 1 }, (_, i) => v.getUint8(i + 1))
        };
        if (opcode === 0x02) {
            requireBytes(v, 1, 1, 'Control Information FTMS');
            result.controlInformation = v.getUint8(1);
            result.action = result.controlInformation === 0x01 ? 'stopped' :
                result.controlInformation === 0x02 ? 'paused' : 'unknown';
        } else if (opcode === 0x03) {
            result.action = 'stopped-by-safety-key';
        } else if (opcode === 0x04) {
            result.action = 'started-or-resumed';
        } else if (opcode === 0x05) {
            requireBytes(v, 1, 2, 'nuevo objetivo de velocidad FTMS');
            result.targetSpeedKmh = v.getUint16(1, true) / 100;
        } else if (opcode === 0x06) {
            requireBytes(v, 1, 2, 'nuevo objetivo de inclinación FTMS');
            result.targetInclinationPercent = v.getInt16(1, true) / 10;
        } else if (opcode === 0x07) {
            requireBytes(v, 1, 2, 'nuevo objetivo de resistencia FTMS');
            result.targetResistanceLevel = v.getInt16(1, true) / 10;
        } else if (opcode === 0x08) {
            requireBytes(v, 1, 2, 'nuevo objetivo de potencia FTMS');
            result.targetPowerWatts = v.getInt16(1, true);
        } else if (opcode === 0x09) {
            requireBytes(v, 1, 1, 'nuevo objetivo de pulso FTMS');
            result.targetHeartRateBpm = v.getUint8(1);
        } else if (opcode === 0x12) {
            requireBytes(v, 1, 6, 'parámetros de simulación FTMS');
            result.simulation = {
                windSpeedMps: v.getInt16(1, true) / 1000,
                gradePercent: v.getInt16(3, true) / 100,
                crr: v.getUint8(5) / 10000,
                cw: v.getUint8(6) / 100
            };
        }
        return result;
    }

    function capabilitiesFromServices(services) {
        const set = new Set((services || []).map(value => String(value).toLowerCase()));
        const has = short => set.has(short) || set.has(UUIDS[short]);
        const capabilities = [];
        if (has('HEART_RATE')) capabilities.push('heartRateBpm');
        if (has('CYCLING_SPEED_CADENCE')) capabilities.push('speedKmh', 'cadenceRpm');
        if (has('CYCLING_POWER')) capabilities.push('powerWatts');
        if (has('FITNESS_MACHINE')) capabilities.push('indoorBikeData');
        return [...new Set(capabilities)];
    }

    return Object.freeze({
        UUIDS,
        decodeHeartRate,
        decodeCyclingSpeedCadence,
        decodeCyclingPower,
        decodeIndoorBikeData,
        decodeFitnessMachineFeature,
        decodeSupportedResistanceRange,
        decodeFitnessMachineControlPointResponse,
        decodeFitnessMachineStatus,
        encodeFitnessMachineControlPoint,
        encodeSetTargetResistanceLevel,
        encodeSetIndoorBikeSimulationParameters,
        capabilitiesFromServices
    });
});
