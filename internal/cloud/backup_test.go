package cloud

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestStoreExclusiveInitialization(t *testing.T) {
	cfg := Config{Database: filepath.Join(t.TempDir(), "store.db"), Key: [32]byte{1}, Origin: "http://localhost"}
	if a, err := OpenExisting(cfg); err == nil {
		a.Close()
		t.Fatal("opened a nonexistent store")
	}
	if _, err := os.Stat(cfg.Database); !os.IsNotExist(err) {
		t.Fatal("opening a missing store created a file")
	}
	created, err := Create(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if err = created.Close(); err != nil {
		t.Fatal(err)
	}
	if a, err := Create(cfg); err == nil {
		a.Close()
		t.Fatal("repeated create accepted an existing store")
	}
}

func TestStoreAcceptsLegacyProofAndLiveWAL(t *testing.T) {
	cfg := Config{Database: filepath.Join(t.TempDir(), "store.db"), Key: [32]byte{1}, Origin: "http://127.0.0.1:7480"}
	// Build an independent version-one fixture using the previous proof
	// context. Keep the writer open, just like a running preview service.
	legacy, err := sql.Open("sqlite", cfg.Database)
	if err != nil {
		t.Fatal(err)
	}
	defer legacy.Close()
	if _, err = legacy.Exec("PRAGMA journal_mode=WAL; CREATE TABLE schema_log(file TEXT PRIMARY KEY,digest TEXT NOT NULL) STRICT"); err != nil {
		t.Fatal(err)
	}
	raw, err := schema.ReadFile("schema/00_core.sql")
	if err != nil {
		t.Fatal(err)
	}
	ddl := strings.ReplaceAll(string(raw), "\r\n", "\n")
	if _, err = legacy.Exec(ddl); err != nil {
		t.Fatal(err)
	}
	if _, err = legacy.Exec("INSERT INTO schema_log VALUES('00_core.sql',?)", fmt.Sprintf("%x", sha256.Sum256([]byte(ddl)))); err != nil {
		t.Fatal(err)
	}
	proof, err := seal(cfg.Key, "qingyu.store.v1", "qingyu.store.v1")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = legacy.Exec("INSERT INTO key_check VALUES(1,?)", proof); err != nil {
		t.Fatal(err)
	}
	if _, err = legacy.Exec("INSERT INTO audit_log(at,actor,action,target) VALUES(1,'legacy','fixture','v1')"); err != nil {
		t.Fatal(err)
	}
	app, err := OpenExisting(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer app.Close()
	if err = app.Check(); err != nil {
		t.Fatal(err)
	}
	var original string
	if err = app.db.QueryRow("SELECT proof FROM key_check WHERE singleton=1").Scan(&original); err != nil || original != proof {
		t.Fatal("existing proof changed")
	}
	var n int
	if err = app.db.QueryRow("SELECT count(*) FROM audit_log WHERE actor='legacy'").Scan(&n); err != nil || n != 1 {
		t.Fatal("live committed record lost")
	}
	if err = app.db.QueryRow("SELECT count(*) FROM billing_plans").Scan(&n); err != nil || n != 3 {
		t.Fatal("pending migrations were not applied")
	}
}

func TestStoreCannotInitializeExistingEmptyFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "preexisting.db")
	if err := os.WriteFile(path, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if a, err := Open(Config{Database: path, Key: [32]byte{1}, Origin: "http://localhost"}); err == nil {
		a.Close()
		t.Error("existing empty file must not be initialized")
	}
	info, err := os.Stat(path)
	if err != nil || info.Size() != 0 {
		t.Fatal("existing empty file changed")
	}
}

func TestStoreWrongKeyCannotApplyMigration(t *testing.T) {
	path := filepath.Join(t.TempDir(), "migration.db")
	cfg := Config{Database: path, Key: [32]byte{1}, Origin: "http://localhost"}
	a, err := Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	// This idempotent migration would normally insert a new migration record.
	if _, err = a.db.Exec("DELETE FROM schema_log WHERE file='02_billing.sql'"); err != nil {
		t.Fatal(err)
	}
	if err = a.Close(); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	cfg.Key = [32]byte{2}
	if other, err := Open(cfg); err == nil {
		other.Close()
		t.Fatal("wrong encryption key accepted")
	}
	after, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("migration ran before key verification")
	}
}

func TestStoreCheckDoesNotReissueMissingProof(t *testing.T) {
	a := newTestApp(t)
	if _, err := a.db.Exec("DELETE FROM key_check"); err != nil {
		t.Fatal(err)
	}
	if err := a.Check(); err == nil {
		t.Error("missing proof passed integrity check")
	}
	var n int
	if err := a.db.QueryRow("SELECT count(*) FROM key_check").Scan(&n); err != nil || n != 0 {
		t.Fatal("check signed an unverified database")
	}
}

func TestSnapshotFailureLeavesNoArtifactsAndAllowsRetry(t *testing.T) {
	for _, scenario := range []string{"closed", "missing proof", "orphan", "broken migration digest"} {
		t.Run(scenario, func(t *testing.T) {
			a := newTestApp(t)
			var err error
			switch scenario {
			case "closed":
				err = a.Close()
			case "missing proof":
				_, err = a.db.Exec("DELETE FROM key_check")
			case "broken migration digest":
				_, err = a.db.Exec("UPDATE schema_log SET digest='changed' WHERE file='01_identity.sql'")
			case "orphan":
				_, err = a.db.Exec(`PRAGMA foreign_keys=OFF;
					INSERT INTO sessions(id,user_id,token_hash,created_at,expires_at,device)
					VALUES('fixture','missing',zeroblob(32),1,2,'fixture')`)
			}
			if err != nil {
				t.Fatal(err)
			}
			dir := t.TempDir()
			dest := filepath.Join(dir, "backup.db")
			if err = a.Snapshot(dest); err == nil {
				t.Error("invalid snapshot published")
			}
			entries, err := os.ReadDir(dir)
			if err != nil || len(entries) != 0 {
				t.Error("failed backup left files behind")
			}
			good := newTestApp(t)
			if err = good.Snapshot(dest); err != nil {
				t.Fatal("same-path retry failed", err)
			}
			entries, err = os.ReadDir(dir)
			if err != nil || len(entries) != 1 || entries[0].Name() != "backup.db" {
				t.Fatal("unexpected backup artifacts")
			}
		})
	}
}

func TestSnapshotConcurrentNoClobber(t *testing.T) {
	dir := t.TempDir()
	dest := filepath.Join(dir, "snapshot.db")
	start := make(chan struct{})
	done := make(chan error, 2)
	for _, app := range []*App{newTestApp(t), newTestApp(t)} {
		go func() { <-start; done <- app.Snapshot(dest) }()
	}
	close(start)
	first, second := <-done, <-done
	if (first == nil) == (second == nil) {
		t.Fatalf("expected one winner: %v, %v", first, second)
	}
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 1 || entries[0].Name() != "snapshot.db" {
		t.Fatal("snapshot race left temporary files")
	}
	original, err := os.ReadFile(dest)
	if err != nil || len(original) == 0 {
		t.Fatal("missing winning snapshot")
	}
	if err = newTestApp(t).Snapshot(dest); !os.IsExist(err) {
		t.Fatalf("existing backup must win, got %v", err)
	}
	after, err := os.ReadFile(dest)
	if err != nil || !bytes.Equal(original, after) {
		t.Fatal("existing backup was overwritten")
	}
}

func TestRecoverStoreAndRejectWrongKey(t *testing.T) {
	app := newTestApp(t)
	observed := time.Now().Add(-5 * time.Minute).Unix()
	if err := app.RecordChecks([]Observation{{ID: "chatgpt", Status: "routed", CheckedAt: observed, Detail: "网页出口已核对"}}); err != nil {
		t.Fatal(err)
	}
	if err := app.RecordChecks([]Observation{{ID: "chatgpt", Status: "reachable", CheckedAt: observed - 10, Detail: "旧记录"}}); err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "backup with spaces.db")
	if err := app.Snapshot(path); err != nil {
		t.Fatal(err)
	}
	if err := app.Snapshot(path); err == nil {
		t.Fatal("overwrote existing backup")
	}
	cfg := Config{Database: path, Origin: "http://localhost", Key: [32]byte{3}}
	if a, e := Open(cfg); e == nil {
		a.Close()
		t.Fatal("wrong encryption key accepted")
	}
	cfg.Key = app.key
	other, e := Open(cfg)
	if e != nil {
		t.Fatal(e)
	}
	defer other.Close()
	if err := other.Check(); err != nil {
		t.Fatal(err)
	}
	var s string
	if e = other.db.QueryRow("SELECT status FROM service_status WHERE id='chatgpt'").Scan(&s); e != nil || s != "routed" {
		t.Fatal("stale status or bad snapshot")
	}
}
