// Parsers BLE compartidos por Android/Capacitor y Web Bluetooth.
export function parseHr(value) {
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

export function parseCsc(value) {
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

export function parsePower(value) {
  if (!value || value.byteLength < 4) return null;
  return value.getInt16(2, true);
}
