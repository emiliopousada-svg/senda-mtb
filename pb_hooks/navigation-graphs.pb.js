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
        const isPoiPackage = datasetPath.length === 1 && datasetPath[0] === "pois.json"
        const isTile = datasetPath.length >= 4 && datasetPath[0] === "tiles"
            && datasetPath.slice(1, -1).every(part => /^\d+$/.test(part))
            && /^\d+\.gph$/i.test(datasetPath[datasetPath.length - 1])
        if (!isManifest && !isConfig && !isArchive && !isPoiPackage && !isTile) {
            return e.json(404, { message: "No se encontró el archivo del grafo." })
        }
    }

    const routingGraphsRoot = $os.dirFS(`${__hooks}/../pb_public/routing-graphs`)
    return e.fileFS(routingGraphsRoot, relativePath)
})
