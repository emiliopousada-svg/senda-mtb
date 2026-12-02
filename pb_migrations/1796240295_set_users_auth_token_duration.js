migrate((app) => {
    const users = app.findCollectionByNameOrId("users")
    if (users.authToken.duration !== 43200) {
        users.authToken.duration = 43200
        app.save(users)
    }
}, (app) => {
    const users = app.findCollectionByNameOrId("users")
    if (users.authToken.duration !== 432000) {
        users.authToken.duration = 432000
        app.save(users)
    }
})
