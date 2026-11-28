migrate((app) => {
    const users = app.findCollectionByNameOrId("users")
    let bikePhoto = users.fields.getByName("bikePhoto")

    if (!bikePhoto) {
        bikePhoto = new FileField({
            name: "bikePhoto",
            maxSelect: 1,
            maxSize: 460800,
            mimeTypes: ["image/jpeg"],
        })
        bikePhoto.protected = true
        users.fields.add(bikePhoto)
        app.save(users)
        return
    }

    if (bikePhoto.type() !== "file") {
        throw new Error("users.bikePhoto must be a file field")
    }
    if (bikePhoto.maxSelect !== 1
        || bikePhoto.maxSize !== 460800
        || JSON.stringify(bikePhoto.mimeTypes) !== JSON.stringify(["image/jpeg"])
        || bikePhoto.protected !== true) {
        bikePhoto.maxSelect = 1
        bikePhoto.maxSize = 460800
        bikePhoto.mimeTypes = ["image/jpeg"]
        bikePhoto.protected = true
        app.save(users)
    }
}, (app) => {
    const users = app.findCollectionByNameOrId("users")
    const bikePhoto = users.fields.getByName("bikePhoto")
    if (bikePhoto) {
        users.fields.removeById(bikePhoto.id)
        app.save(users)
    }
})
