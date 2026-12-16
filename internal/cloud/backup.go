package cloud

import (
	"database/sql"
	"errors"
	"os"
	"path/filepath"
)

// A restore must provide the same key, even when no profile has been issued.
func verifyKey(db *sql.DB, key [32]byte) error {
	tx, e := db.Begin()
	if e != nil {
		return e
	}
	defer tx.Rollback()
	const context = "qingyu.store.v1"
	var value string
	err := tx.QueryRow("SELECT proof FROM key_check WHERE singleton=1").Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		proof, e := seal(key, context, context)
		if e != nil {
			return e
		}
		if _, e = tx.Exec("INSERT INTO key_check VALUES(1,?)", proof); e != nil {
			return e
		}
	} else if err != nil {
		return err
	} else if text, e := unseal(key, value, context); e != nil || text != context {
		return errors.New("store key mismatch")
	}
	return tx.Commit()
}

func (a *App) Check() error {
	var status string
	if e := a.db.QueryRow("PRAGMA quick_check").Scan(&status); e != nil {
		return e
	}
	if status != "ok" {
		return errors.New("store integrity check failed")
	}
	var failures int64
	if e := a.db.QueryRow("SELECT count(*) FROM pragma_foreign_key_check").Scan(&failures); e != nil {
		return e
	}
	if failures != 0 {
		return errors.New("foreign key check failed")
	}
	return verifyKey(a.db, a.key)
}

// VACUUM INTO includes committed WAL frames without copying a live DB file.
func (a *App) Snapshot(dest string) error {
	path, e := filepath.Abs(dest)
	if e != nil {
		return e
	}
	file, e := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if e != nil {
		return e
	}
	if e = file.Close(); e != nil {
		return e
	}
	if _, e = a.db.Exec("VACUUM INTO ?", path); e != nil {
		return e
	}
	f, e := os.OpenFile(path, os.O_RDWR, 0600)
	if e != nil {
		return e
	}
	defer f.Close()
	return f.Sync()
}
