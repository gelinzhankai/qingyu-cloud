CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    role TEXT NOT NULL CHECK (role IN ('user', 'admin')),
    password_hash BLOB NOT NULL CHECK (length(password_hash) = 49),
    recovery_hash BLOB,
    totp_secret TEXT NOT NULL DEFAULT '',
    totp_step INTEGER NOT NULL DEFAULT -1,
    created_at INTEGER NOT NULL,
    CHECK ((role = 'user' AND recovery_hash IS NOT NULL AND length(recovery_hash) = 32 AND totp_secret = '')
        OR (role = 'admin' AND recovery_hash IS NULL AND totp_secret <> ''))
) STRICT;

CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash BLOB NOT NULL UNIQUE CHECK (length(token_hash) = 32),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
    device TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
