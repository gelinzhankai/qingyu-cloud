-- A continuous purchase chain retains a pair of opaque client URLs. Hashes
-- locate the owner while the recoverable bearer values remain encrypted.
CREATE TABLE billing_managed_feeds (
    user_id TEXT NOT NULL REFERENCES users(id),
    anchor_at INTEGER NOT NULL,
    raw_hash BLOB NOT NULL UNIQUE CHECK (length(raw_hash) = 32),
    clash_hash BLOB NOT NULL UNIQUE CHECK (length(clash_hash) = 32),
    sealed_tokens TEXT NOT NULL,
    CHECK (raw_hash <> clash_hash),
    PRIMARY KEY (user_id, anchor_at)
) STRICT;

-- Unlike a manually linked profile, each managed profile belongs to exactly
-- one period. Revocation affects only this profile, never an adjacent term.
CREATE TABLE billing_managed_profiles (
    profile_id TEXT PRIMARY KEY REFERENCES billing_profiles(profile_id),
    order_id TEXT NOT NULL UNIQUE REFERENCES billing_periods(order_id),
    disabled_at INTEGER
) STRICT;

CREATE TRIGGER billing_managed_profile_lock BEFORE UPDATE ON billing_managed_profiles
WHEN OLD.profile_id<>NEW.profile_id OR OLD.order_id<>NEW.order_id
    OR OLD.disabled_at IS NOT NULL OR NEW.disabled_at IS NULL
BEGIN
    SELECT RAISE(ABORT, 'invalid managed profile change');
END;
