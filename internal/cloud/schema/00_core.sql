CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS audit_date ON audit_log(at DESC);
CREATE TABLE IF NOT EXISTS key_check (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    proof TEXT NOT NULL
) STRICT;
