cronAdd("limpiar_navigation_rate_limit_events", "*/5 * * * *", () => {
    $app.db()
        .newQuery(`
            DELETE FROM mtb_navigation_rate_limit_events
            WHERE timestamp_ms <= {:cutoff}
        `)
        .bind({ cutoff: Date.now() - 60 * 1000 })
        .execute()
})
