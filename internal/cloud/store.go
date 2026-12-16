package cloud

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"embed"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	_ "modernc.org/sqlite"
)

//go:embed schema/*.sql
var schema embed.FS

type openMode uint8

const (
	openOrCreate openMode = iota
	requireExisting
	requireNew
)

// Opening an authenticated store applies pending migrations, including when
// the caller only intends to check, preview or back up data. The release
// procedure takes its pre-upgrade snapshot with the previous binary.
func openDatabase(path string, key [32]byte, mode openMode) (*sql.DB, error) {
	path, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	created := false
	if mode != requireExisting {
		// Only the caller that won exclusive creation can initialize a store.
		file, e := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		switch {
		case e == nil:
			if err = file.Close(); err != nil {
				return nil, err
			}
			created = true
		case mode == requireNew || !errors.Is(e, os.ErrExist):
			return nil, e
		}
	}
	if !created {
		// A read-only probe rejects foreign databases before journal changes
		// or migration. It observes committed WAL frames from a live service.
		probe, e := connectStore(path, true)
		if e != nil {
			return nil, e
		}
		if e = verifyKey(probe, key); e != nil {
			probe.Close()
			return nil, e
		}
		if e = probe.Close(); e != nil {
			return nil, e
		}
	}
	db, err := connectStore(path, false)
	if err != nil {
		return nil, err
	}
	if err = migrate(db, key, created); err == nil {
		_, err = db.Exec("PRAGMA journal_mode=WAL")
	}
	if err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}

// Never let the driver create a file on a reconnect. Journal mode is set
// separately, once the store has been authenticated.
func connectStore(path string, readOnly bool) (*sql.DB, error) {
	p := filepath.ToSlash(path)
	if runtime.GOOS == "windows" {
		p = "/" + p
	}
	u := url.URL{Scheme: "file", Path: p}
	mode := "rw"
	if readOnly {
		mode = "ro"
	}
	db, err := sql.Open("sqlite", u.String()+"?mode="+mode+"&_txlock=immediate&_pragma=busy_timeout(5000)&_pragma=foreign_keys(1)&_pragma=synchronous(FULL)&_pragma=trusted_schema(OFF)")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	return db, nil
}

type storeReader interface {
	QueryRow(string, ...any) *sql.Row
}

type migration struct {
	file, ddl, digest string
}

// The migration runner and backup validation use the same digest checks.
// Computing a plan never changes a database.
func pendingMigrations(db storeReader) ([]migration, error) {
	files, err := schema.ReadDir("schema")
	if err != nil {
		return nil, err
	}
	var pending []migration
	for _, f := range files {
		raw, e := schema.ReadFile("schema/" + f.Name())
		if e != nil {
			return nil, e
		}
		// Git checkouts on Windows may have CRLF newlines.
		ddl := strings.ReplaceAll(string(raw), "\r\n", "\n")
		digest := fmt.Sprintf("%x", sha256.Sum256([]byte(ddl)))
		var saved string
		e = db.QueryRow("SELECT digest FROM schema_log WHERE file=?", f.Name()).Scan(&saved)
		if e == nil {
			if saved != digest {
				return nil, fmt.Errorf("migration changed: %s", f.Name())
			}
			continue
		}
		if !errors.Is(e, sql.ErrNoRows) {
			return nil, e
		}
		pending = append(pending, migration{f.Name(), ddl, digest})
	}
	return pending, nil
}

func migrate(db *sql.DB, key [32]byte, created bool) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if created {
		var count int
		if err = tx.QueryRow("SELECT count(*) FROM sqlite_schema").Scan(&count); err != nil {
			return err
		}
		if count != 0 {
			return errors.New("new store is not empty")
		}
		if _, err = tx.Exec("CREATE TABLE schema_log(file TEXT PRIMARY KEY,digest TEXT NOT NULL) STRICT"); err != nil {
			return err
		}
	} else if err = verifyKey(tx, key); err != nil {
		// Recheck under the write lock in case the file changed after probing.
		return err
	}
	pending, err := pendingMigrations(tx)
	if err != nil {
		return err
	}
	for _, entry := range pending {
		if _, err = tx.Exec(entry.ddl); err != nil {
			return fmt.Errorf("%s: %w", entry.file, err)
		}
		if _, err = tx.Exec("INSERT INTO schema_log VALUES(?,?)", entry.file, entry.digest); err != nil {
			return err
		}
	}
	if created {
		proof, e := seal(key, storeIdentity, storeIdentity)
		if e != nil {
			return e
		}
		if _, e = tx.Exec("INSERT INTO key_check(singleton, proof) VALUES(1,?)", proof); e != nil {
			return e
		}
	}
	return tx.Commit()
}

func audit(tx *sql.Tx, at int64, actor, action, target string) error {
	res, err := tx.Exec("INSERT INTO audit_log(at,actor,action,target) VALUES(?,?,?,?)", at, actor, action, target)
	if err != nil {
		return err
	}
	n, e := res.RowsAffected()
	if e != nil {
		return e
	}
	if n != 1 {
		return errors.New("audit entry not recorded")
	}
	return nil
}

func newID() string {
	var token [16]byte
	rand.Read(token[:])
	return hex.EncodeToString(token[:])
}

func seal(key [32]byte, plaintext, aad string) (string, error) {
	block, e := aes.NewCipher(key[:])
	if e != nil {
		return "", e
	}
	aead, e := cipher.NewGCMWithRandomNonce(block)
	if e != nil {
		return "", e
	}
	return base64.RawURLEncoding.EncodeToString(aead.Seal(nil, nil, []byte(plaintext), []byte(aad))), nil
}

func unseal(key [32]byte, encoded, aad string) (string, error) {
	sealed, e := base64.RawURLEncoding.DecodeString(encoded)
	if e != nil {
		return "", e
	}
	block, e := aes.NewCipher(key[:])
	if e != nil {
		return "", e
	}
	aead, e := cipher.NewGCMWithRandomNonce(block)
	if e != nil {
		return "", e
	}
	plain, e := aead.Open(nil, nil, sealed, []byte(aad))
	if e != nil {
		return "", e
	}
	return string(plain), nil
}
