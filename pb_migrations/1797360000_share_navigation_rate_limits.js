migrate((app) => {
    app.db().newQuery(`
        CREATE TABLE IF NOT EXISTS mtb_navigation_rate_limit_events (
            id TEXT PRIMARY KEY NOT NULL,
            client_ip TEXT NOT NULL,
            timestamp_ms INTEGER NOT NULL,
            work_units INTEGER NOT NULL CHECK (work_units BETWEEN 0 AND 120)
        )
    `).execute()
    app.db().newQuery(`
        CREATE INDEX IF NOT EXISTS idx_mtb_navigation_rate_limit_client_time
        ON mtb_navigation_rate_limit_events (client_ip, timestamp_ms)
    `).execute()
    app.db().newQuery(`
        CREATE INDEX IF NOT EXISTS idx_mtb_navigation_rate_limit_time
        ON mtb_navigation_rate_limit_events (timestamp_ms)
    `).execute()
    app.db().newQuery(`
        CREATE TABLE IF NOT EXISTS mtb_navigation_rate_limit_lock (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            revision INTEGER NOT NULL
        )
    `).execute()
    app.db().newQuery(`
        INSERT OR IGNORE INTO mtb_navigation_rate_limit_lock (id, revision) VALUES (1, 0)
    `).execute()
}, (app) => {
    app.db().newQuery("DROP TABLE IF EXISTS mtb_navigation_rate_limit_lock").execute()
    app.db().newQuery("DROP TABLE IF EXISTS mtb_navigation_rate_limit_events").execute()
})
