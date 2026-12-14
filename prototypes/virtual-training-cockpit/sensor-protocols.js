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
            [0x0010, 4, 'wheelRevolutions'],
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
            if (mask === 0x0020) {
                result.cumulativeCrankRevolutions = v.getUint16(offset, true);
                result.lastCrankEventTime = v.getUint16(offset + 2, true);
            }
            offset += actualLength;
        }
        if (offset !== v.byteLength) throw new RangeError('La trama de potencia contiene bytes no interpretados.');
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
        capabilitiesFromServices
    });
});
