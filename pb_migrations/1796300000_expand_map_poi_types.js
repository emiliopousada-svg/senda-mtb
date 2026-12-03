migrate((app) => {
    const collection = app.findCollectionByNameOrId('map_pois')
    const field = collection.fields.getByName('type')
    if (!field || (typeof field.type === 'function' ? field.type() : field.type) !== 'select') {
        throw new Error('map_pois.type must be a select field')
    }
    const values = ['fountain', 'bar', 'food', 'repair', 'viewpoint', 'hospital', 'pharmacy', 'church', 'shelter']
    field.values = [...new Set([...field.values, ...values])]
    app.save(collection)
}, () => {})