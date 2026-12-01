migrate((app) => {
    for (const collection of ["community_route_efforts", "community_segment_efforts"]) {
        app.db().newQuery(
            `UPDATE ${collection} SET verified = 0 WHERE verified = 1`
        ).execute()
    }
}, () => {})
