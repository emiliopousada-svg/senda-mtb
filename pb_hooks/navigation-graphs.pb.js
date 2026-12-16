routerAdd("GET", "/api/mtb/navigation/graphs/{path...}", (e) => {
    function readRoutingGraphManifest(path) {
        const data = $os.readFile(path)
        if (typeof data === "string") return JSON.parse(data)
        if (!data || typeof data.length !== "number") {
            throw new Error("el archivo no contiene datos legibles")
        }

        let encoded = ""
        for (let index = 0; index < data.length; index++) {
            encoded += "%" + (Number(data[index]) & 255).toString(16).padStart(2, "0")
        }
        return JSON.parse(decodeURIComponent(encoded))
    }

    function normalizeRoutingGraphTileSizes(manifest) {
        if (!manifest || !manifest.tiles || typeof manifest.tiles !== "object"
            || Array.isArray(manifest.tiles)) {
            throw new Error("el manifiesto no contiene teselas")
        }
        Object.keys(manifest.tiles).forEach(tileId => {
            const tile = manifest.tiles[tileId]
            if (!tile || typeof tile !== "object" || Array.isArray(tile)) {
                throw new Error("la entrada de tesela " + tileId + " no es válida")
            }
            if (typeof tile.size === "number" && Number.isSafeInteger(tile.size) && tile.size > 0) {
                tile.size = String(tile.size)
            } else if (typeof tile.size !== "string" || !/^(0|[1-9][0-9]*)$/.test(tile.size)) {
                throw new Error("el tamaño de la tesela " + tileId + " no es válido")
            }
        })
        return manifest
    }

    const relativePath = e.request.pathValue("path")
    if (typeof relativePath !== "string" || relativePath.length > 320) {
        return e.json(404, { message: "No se encontró el archivo del grafo." })
    }

    const parts = relativePath.split("/")
    if (parts.some(part => !part || part === "." || part === ".." || !/^[a-z0-9._-]+$/i.test(part))) {
        return e.json(404, { message: "No se encontró el archivo del grafo." })
    }

    let isArchive = false
    let isTile = false
    let tilePath = ""

    if (relativePath !== "catalog.json") {
        if (parts.length < 3 || !/^[a-z0-9-]{2,40}$/i.test(parts[0])
            || !/^[a-z0-9][a-z0-9._-]{0,80}$/i.test(parts[1])) {
            return e.json(404, { message: "No se encontró el archivo del grafo." })
        }

        const datasetPath = parts.slice(2)
        const isManifest = datasetPath.length === 1 && datasetPath[0] === "manifest.json"
        const isConfig = datasetPath.length === 1
            && ["config.json", "valhalla.json"].includes(datasetPath[0].toLowerCase())
        const isPoiPackage = datasetPath.length === 1 && datasetPath[0] === "pois.json"
        isArchive = datasetPath.length === 1 && datasetPath[0] === "graph.tar"
        isTile = datasetPath.length >= 4 && datasetPath[0] === "tiles"
            && datasetPath.slice(1, -1).every(part => /^\d+$/.test(part))
            && /^\d+\.gph$/i.test(datasetPath[datasetPath.length - 1])

        if (!isManifest && !isConfig && !isArchive && !isPoiPackage && !isTile) {
            return e.json(404, { message: "No se encontró el archivo del grafo." })
        }
        if (isTile) tilePath = datasetPath.slice(1).join("/")
    }

    const routingGraphsRoot = $os.dirFS(`${__hooks}/../pb_public/routing-graphs`)

    if (parts[parts.length - 1] === "manifest.json") {
        try {
            const manifestPath = `${__hooks}/../pb_public/routing-graphs/${relativePath}`
            const manifest = normalizeRoutingGraphTileSizes(readRoutingGraphManifest(manifestPath))
            return e.json(200, manifest)
        } catch (error) {
            console.error("[grafos offline] No se pudo servir el manifiesto:", relativePath, error)
            return e.json(500, { message: "El manifiesto del grafo no es válido." })
        }
    }

    if (isTile || isArchive) {
        try {
            const manifestPath = `${__hooks}/../pb_public/routing-graphs/${parts[0]}/${parts[1]}/manifest.json`
            const manifest = normalizeRoutingGraphTileSizes(readRoutingGraphManifest(manifestPath))
            let etag = ""

            if (isArchive) {
                etag = manifest.archive && manifest.archive.etag || ""
            } else {
                let tile = null
                Object.keys(manifest.tiles).some(tileId => {
                    const candidate = manifest.tiles[tileId]
                    if (candidate.path !== tilePath) return false
                    tile = candidate
                    return true
                })
                if (!tile) return e.json(404, { message: "No se encontró el archivo del grafo." })
                etag = tile.etag || (tile.sha256 ? `"${tile.sha256}"` : "")
            }

            if (typeof etag !== "string" || !/^"[^"\r\n]+"$/.test(etag)) {
                throw new Error("el manifiesto no contiene un validador fuerte para el archivo")
            }
            e.response.header().set("ETag", etag)
            e.response.header().set("Access-Control-Expose-Headers", "ETag, Content-Length, Content-Range, Content-Encoding, Last-Modified")
        } catch (error) {
            console.error("[grafos offline] No se pudo validar el archivo:", relativePath, error)
            return e.json(500, { message: "El archivo del grafo no tiene un validador válido." })
        }
    }

    return e.fileFS(routingGraphsRoot, relativePath)
})
