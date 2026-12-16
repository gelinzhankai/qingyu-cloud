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
	"path/filepath"
	"runtime"
	"strings"

	_ "modernc.org/sqlite"
)

//go:embed schema/*.sql
var schema embed.FS

// A single connection serializes writes. Keep network I/O outside transactions.
func openDatabase(path string) (*sql.DB, error) {
	p, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	p = filepath.ToSlash(p)
	if runtime.GOOS == "windows" {
		p = "/" + p
	}
	u := url.URL{Scheme: "file", Path: p}
	db, err := sql.Open("sqlite", u.String()+"?_txlock=immediate&_pragma=busy_timeout(5000)&_pragma=foreign_keys(1)&_pragma=journal_mode(WAL)&_pragma=synchronous(FULL)&_pragma=trusted_schema(OFF)")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	if err = migrate(db); err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}

func migrate(db *sql.DB) error {
	files, err := schema.ReadDir("schema")
	if err != nil {
		return err
	}
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.Exec("CREATE TABLE IF NOT EXISTS schema_log(file TEXT PRIMARY KEY,digest TEXT NOT NULL) STRICT"); err != nil {
		return err
	}
	for _, f := range files {
		raw, e := schema.ReadFile("schema/" + f.Name())
		if e != nil {
			return e
		}
		// Git checkouts on Windows may have CRLF newlines.
		ddl := strings.ReplaceAll(string(raw), "\r\n", "\n")
		digest := fmt.Sprintf("%x", sha256.Sum256([]byte(ddl)))
		var saved string
		e = tx.QueryRow("SELECT digest FROM schema_log WHERE file=?", f.Name()).Scan(&saved)
		if e == nil {
			if saved != digest {
				return fmt.Errorf("migration changed: %s", f.Name())
			}
			continue
		}
		if !errors.Is(e, sql.ErrNoRows) {
			return e
		}
		if _, err = tx.Exec(ddl); err != nil {
			return fmt.Errorf("%s: %w", f.Name(), err)
		}
		if _, err = tx.Exec("INSERT INTO schema_log VALUES(?,?)", f.Name(), digest); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func audit(tx *sql.Tx, at int64, actor, action, target string) error {
	_, err := tx.Exec("INSERT INTO audit_log(at,actor,action,target) VALUES(?,?,?,?)", at, actor, action, target)
	return err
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
