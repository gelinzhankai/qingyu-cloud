package cloud

import (
	"path/filepath"
	"testing"
	"time"
)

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
