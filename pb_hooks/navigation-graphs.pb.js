routerAdd("GET", "/api/mtb/navigation/graphs/{path...}", (e) => {
    const relativePath = e.request.pathValue("path")
    if (typeof relativePath !== "string" || relativePath.length > 320) {
        return e.json(404, { message: "No se encontró el archivo del grafo." })
    }

    const parts = relativePath.split("/")
    if (parts.some(part => !part || part === "." || part === ".." || !/^[a-z0-9._-]+$/i.test(part))) {
        return e.json(404, { message: "No se encontró el archivo del grafo." })
    }

    if (relativePath !== "catalog.json") {
        if (parts.length < 3 || !/^[a-z0-9-]{2,40}$/i.test(parts[0])
            || !/^[a-z0-9][a-z0-9._-]{0,80}$/i.test(parts[1])) {
            return e.json(404, { message: "No se encontró el archivo del grafo." })
        }
        const datasetPath = parts.slice(2)
        const isManifest = datasetPath.length === 1 && datasetPath[0] === "manifest.json"
        const isConfig = datasetPath.length === 1
            && ["config.json", "valhalla.json"].includes(datasetPath[0].toLowerCase())
        const isArchive = datasetPath.length === 1 && datasetPath[0] === "graph.tar"
        const isTile = datasetPath.length >= 4 && datasetPath[0] === "tiles"
            && datasetPath.slice(1, -1).every(part => /^\d+$/.test(part))
            && /^\d+\.gph$/i.test(datasetPath[datasetPath.length - 1])
        if (!isManifest && !isConfig && !isArchive && !isTile) {
            return e.json(404, { message: "No se encontró el archivo del grafo." })
        }
    }

    const configuredDir = String($os.getenv("MTB_GRAPHS_DIR") || "").trim()
    const routingGraphsRoot = $os.dirFS(configuredDir || `${__hooks}/../pb_graphs`)
    const responseHeaders = e.response.header()
    if (relativePath === "catalog.json" || parts[parts.length - 1] === "manifest.json") {
        responseHeaders.set("Cache-Control", "no-cache")
    } else {
        responseHeaders.set("Cache-Control", "public, max-age=31536000, immutable")
    }
    return e.fileFS(routingGraphsRoot, relativePath)
})
