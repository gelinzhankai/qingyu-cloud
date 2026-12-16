CREATE TABLE IF NOT EXISTS billing_plans (
    id TEXT PRIMARY KEY NOT NULL CHECK (id IN ('light', 'plus', 'max')),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 24),
    gb INTEGER NOT NULL CHECK (gb BETWEEN 1 AND 100000),
    price_fen INTEGER NOT NULL CHECK (price_fen BETWEEN 0 AND 99999999),
    version INTEGER NOT NULL CHECK (version >= 1),
    active INTEGER NOT NULL CHECK (active IN (0, 1))
) STRICT;

INSERT INTO billing_plans (id, name, gb, price_fen, version, active) VALUES
    ('light', '轻享', 100, 2900, 1, 1),
    ('plus',  '畅享', 200, 4900, 1, 1),
    ('max',   '尽享', 300, 6900, 1, 1)
ON CONFLICT(id) DO NOTHING;

-- Keep agreed terms on the application. Subsequent catalog changes affect only new applications.
CREATE TABLE IF NOT EXISTS billing_orders (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    request_id TEXT NOT NULL,
    plan_id TEXT NOT NULL REFERENCES billing_plans(id),
    plan_name TEXT NOT NULL,
    gb INTEGER NOT NULL CHECK (gb BETWEEN 1 AND 100000),
    price_fen INTEGER NOT NULL CHECK (price_fen BETWEEN 0 AND 99999999),
    plan_version INTEGER NOT NULL CHECK (plan_version > 0),
    kind TEXT NOT NULL CHECK (kind IN ('new', 'renew', 'change')),
    status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'delivered')),
    note TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(user_id, request_id),
    UNIQUE(id, user_id)
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS billing_open_order ON billing_orders(user_id)
    WHERE status IN ('pending', 'approved');
CREATE INDEX IF NOT EXISTS billing_user_orders ON billing_orders(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS billing_all_orders ON billing_orders(created_at DESC);

CREATE TRIGGER IF NOT EXISTS billing_order_terms
BEFORE UPDATE OF id, user_id, request_id, plan_id, plan_name, gb, price_fen, plan_version, kind, created_at
ON billing_orders BEGIN
    SELECT RAISE(ABORT, 'immutable order terms');
END;

CREATE TRIGGER IF NOT EXISTS billing_order_transition
BEFORE UPDATE OF status ON billing_orders
WHEN NOT ((OLD.status='pending' AND NEW.status IN ('approved','rejected','cancelled'))
       OR (OLD.status='approved' AND NEW.status='delivered'))
BEGIN
    SELECT RAISE(ABORT, 'invalid order transition');
END;

CREATE TABLE IF NOT EXISTS billing_profiles (
    profile_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    sealed_links TEXT NOT NULL,
    UNIQUE(profile_id, user_id)
) STRICT;

-- Unique, keyed fingerprints prevent assigning the same private link under a second alias.
CREATE TABLE IF NOT EXISTS billing_link_owners (
    fingerprint BLOB PRIMARY KEY CHECK (length(fingerprint) = 32),
    profile_id TEXT NOT NULL REFERENCES billing_profiles(profile_id)
) STRICT;

CREATE TABLE IF NOT EXISTS billing_periods (
    order_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    profile_id TEXT NOT NULL,
    anchor_at INTEGER NOT NULL,
    start_at INTEGER NOT NULL,
    end_at INTEGER NOT NULL,
    CHECK (anchor_at <= start_at AND start_at < end_at),
    UNIQUE(user_id,start_at),
    FOREIGN KEY (order_id,user_id) REFERENCES billing_orders(id,user_id),
    FOREIGN KEY (profile_id,user_id) REFERENCES billing_profiles(profile_id,user_id)
) STRICT;
CREATE INDEX IF NOT EXISTS billing_period_expiration ON billing_periods(user_id,end_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS billing_profile_period ON billing_periods(profile_id,start_at);

CREATE TRIGGER IF NOT EXISTS billing_period_overlap
BEFORE INSERT ON billing_periods
WHEN EXISTS (SELECT 1 FROM billing_periods
    WHERE user_id=NEW.user_id AND start_at<NEW.end_at AND end_at>NEW.start_at)
BEGIN
    SELECT RAISE(ABORT, 'overlapping periods');
END;
CREATE TRIGGER IF NOT EXISTS billing_period_update
BEFORE UPDATE ON billing_periods BEGIN
    SELECT RAISE(ABORT, 'immutable period');
END;
CREATE TRIGGER IF NOT EXISTS billing_period_delete
BEFORE DELETE ON billing_periods BEGIN
    SELECT RAISE(ABORT, 'immutable period');
END;

CREATE TABLE IF NOT EXISTS billing_usage (
    order_id TEXT PRIMARY KEY REFERENCES billing_periods(order_id),
    used_bytes INTEGER NOT NULL CHECK (used_bytes >= 0),
    observed_at INTEGER NOT NULL
) STRICT;
