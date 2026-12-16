package cloud

import (
	"database/sql"
	"errors"
	"os"
	"path/filepath"
)

const storeIdentity = "qingyu.store.v1"

// Verification is read-only. The initial migration creates the one proof.
func verifyKey(db storeReader, key [32]byte) error {
	var value string
	err := db.QueryRow(`SELECT proof FROM key_check WHERE singleton=1
		AND EXISTS (SELECT 1 FROM schema_log WHERE file='00_core.sql')`).Scan(&value)
	if err != nil {
		return err
	}
	if text, e := unseal(key, value, storeIdentity); e != nil || text != storeIdentity {
		return errors.New("store key mismatch")
	}
	return nil
}

func (a *App) Check() error {
	return checkStore(a.db, a.key)
}

func checkStore(db *sql.DB, key [32]byte) error {
	if err := verifyKey(db, key); err != nil {
		return err
	}
	pending, err := pendingMigrations(db)
	if err != nil {
		return err
	}
	if len(pending) > 0 {
		return errors.New("store missing migrations")
	}
	var status string
	if e := db.QueryRow("PRAGMA quick_check").Scan(&status); e != nil {
		return e
	}
	if status != "ok" {
		return errors.New("store integrity check failed")
	}
	var failures int64
	if e := db.QueryRow("SELECT count(*) FROM pragma_foreign_key_check").Scan(&failures); e != nil {
		return e
	}
	if failures != 0 {
		return errors.New("foreign key check failed")
	}
	return nil
}

// VACUUM INTO includes committed WAL frames without copying a live DB file.
func (a *App) Snapshot(dest string) error {
	path, e := filepath.Abs(dest)
	if e != nil {
		return e
	}
	if _, e = os.Lstat(path); e == nil {
		return os.ErrExist
	} else if !errors.Is(e, os.ErrNotExist) {
		return e
	}
	file, e := os.CreateTemp(filepath.Dir(path), ".qingyu-backup-*")
	if e != nil {
		return e
	}
	temp := file.Name()
	defer os.Remove(temp)
	if e = file.Close(); e != nil {
		return e
	}
	if _, e = a.db.Exec("VACUUM INTO ?", temp); e != nil {
		return e
	}
	// Validate the actual snapshot without migrating it or touching the source.
	copyDB, e := connectStore(temp, true)
	if e != nil {
		return e
	}
	if e = checkStore(copyDB, a.key); e != nil {
		copyDB.Close()
		return e
	}
	if e = copyDB.Close(); e != nil {
		return e
	}
	f, e := os.OpenFile(temp, os.O_RDWR, 0600)
	if e != nil {
		return e
	}
	if e = f.Sync(); e != nil {
		f.Close()
		return e
	}
	if e = f.Close(); e != nil {
		return e
	}
	// Linking a complete same-directory file is atomic and never replaces an
	// existing destination, including one published by a concurrent backup.
	return os.Link(temp, path)
}
