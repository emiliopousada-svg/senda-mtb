migrate((app) => {
    const users = app.findCollectionByNameOrId("users")
    const avatar = users.fields.getByName("avatar")
    if (!avatar || avatar.type() !== "file") {
        throw new Error("users.avatar must be a file field before it can be protected")
    }

    let changed = false
    if (avatar.protected !== true) {
        avatar.protected = true
        changed = true
    }

    let avatarPublic = users.fields.getByName("avatarPublic")
    if (!avatarPublic) {
        avatarPublic = new BoolField({ name: "avatarPublic" })
        users.fields.add(avatarPublic)
        changed = true
    } else if (avatarPublic.type() !== "bool") {
        throw new Error("users.avatarPublic must be a boolean field")
    }

    let publicAvatar = users.fields.getByName("publicAvatar")
    if (!publicAvatar) {
        publicAvatar = new FileField({
            name: "publicAvatar",
            maxSelect: 1,
            maxSize: 262144,
            mimeTypes: ["image/jpeg"],
            thumbs: ["96x96", "256x256"],
        })
        publicAvatar.protected = false
        users.fields.add(publicAvatar)
        changed = true
    } else if (publicAvatar.type() !== "file"
        || publicAvatar.maxSelect !== 1
        || publicAvatar.maxSize !== 262144
        || JSON.stringify(publicAvatar.mimeTypes) !== JSON.stringify(["image/jpeg"])
        || JSON.stringify(publicAvatar.thumbs) !== JSON.stringify(["96x96", "256x256"])) {
        throw new Error("users.publicAvatar must be a public JPEG file field with the expected limits")
    } else if (publicAvatar.protected !== false) {
        publicAvatar.protected = false
        changed = true
    }

    if (changed) app.save(users)
}, () => {})
