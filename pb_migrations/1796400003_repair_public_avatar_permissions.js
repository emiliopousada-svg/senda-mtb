migrate((app) => {
    const users = app.findCollectionByNameOrId("users")
    const avatar = users.fields.getByName("avatar")
    const publicAvatar = users.fields.getByName("publicAvatar")

    if (!avatar || avatar.type() !== "file") {
        throw new Error("users.avatar must be a file field before its permissions can be repaired")
    }
    if (!publicAvatar || publicAvatar.type() !== "file") {
        throw new Error("users.publicAvatar must be a file field before its permissions can be repaired")
    }

    let changed = false
    if (avatar.protected !== true) {
        avatar.protected = true
        changed = true
    }
    if (publicAvatar.protected !== false) {
        publicAvatar.protected = false
        changed = true
    }

    if (changed) app.save(users)
}, () => {})
