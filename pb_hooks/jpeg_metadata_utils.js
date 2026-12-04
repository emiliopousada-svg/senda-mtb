function validateJpegWithoutMetadata(file, maxBytes, label) {
    const invalidMessage = `${label} debe ser un JPEG válido de hasta ${Math.ceil(maxBytes / 1024)} KB.`
    const size = Number(file && file.size)
    if (!Number.isSafeInteger(size) || size < 4 || size > maxBytes
        || !file.reader || typeof file.reader.open !== "function") {
        const error = new Error(invalidMessage)
        error.clientMessage = invalidMessage
        error.status = 400
        throw error
    }

    const reader = file.reader.open()
    const bytes = new Uint8Array(size)
    let offset = 0
    try {
        while (offset < size) {
            const chunk = new Uint8Array(Math.min(8192, size - offset))
            const count = reader.read(chunk)
            if (!Number.isInteger(count) || count <= 0 || count > chunk.length) {
                const error = new Error(`No se pudo verificar ${label.toLowerCase()}.`)
                error.clientMessage = error.message
                error.status = 400
                throw error
            }
            bytes.set(chunk.subarray(0, count), offset)
            offset += count
        }
    } finally {
        reader.close()
    }

    const failInvalid = () => {
        const error = new Error(invalidMessage)
        error.clientMessage = invalidMessage
        error.status = 400
        throw error
    }
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) failInvalid()

    let position = 2
    while (position < bytes.length) {
        if (bytes[position] !== 0xff) failInvalid()
        while (position < bytes.length && bytes[position] === 0xff) position++
        if (position >= bytes.length) failInvalid()

        const marker = bytes[position++]
        if (marker === 0xd9) {
            if (position !== bytes.length) failInvalid()
            return true
        }
        if (marker === 0xda) {
            if (position + 2 > bytes.length) failInvalid()
            const scanLength = bytes[position] * 256 + bytes[position + 1]
            if (scanLength < 2 || position + scanLength > bytes.length) failInvalid()
            position += scanLength
            let nextMarkerFound = false
            while (position < bytes.length) {
                if (bytes[position] !== 0xff) { position++; continue }
                const markerStart = position
                position++
                while (position < bytes.length && bytes[position] === 0xff) position++
                if (position >= bytes.length) failInvalid()
                const scanMarker = bytes[position]
                if (scanMarker === 0x00 || (scanMarker >= 0xd0 && scanMarker <= 0xd7)) {
                    position++
                    continue
                }
                position = markerStart
                nextMarkerFound = true
                break
            }
            if (!nextMarkerFound) failInvalid()
            continue
        }
        if (marker === 0x01) continue
        if (marker === 0x00 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) failInvalid()
        if (position + 2 > bytes.length) failInvalid()

        const segmentLength = bytes[position] * 256 + bytes[position + 1]
        if (segmentLength < 2 || position + segmentLength > bytes.length) failInvalid()
        if (marker === 0xe1 || marker === 0xed || marker === 0xfe) {
            const message = `${label} contiene metadatos; vuelve a exportarla sin EXIF.`
            const error = new Error(message)
            error.clientMessage = message
            error.status = 400
            throw error
        }
        position += segmentLength
    }

    failInvalid()
}

module.exports = { validateJpegWithoutMetadata }
