package main

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestLocalCommandsRejectForeignStoreWithoutWriting(t *testing.T) {
	root := t.TempDir()
	t.Setenv("QY_DATA", root)
	keyFile := filepath.Join(root, "store.key")
	t.Setenv("QY_KEY_FILE", keyFile)
	t.Setenv("QY_ORIGIN", "http://localhost:7490")
	path := filepath.Join(root, "store.db")
	if err := os.WriteFile(keyFile, bytes.Repeat([]byte{1}, 32), 0600); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec("CREATE TABLE unrelated(value TEXT); INSERT INTO unrelated VALUES('keep')"); err != nil {
		t.Fatal(err)
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{{"init"}, {"check"}, {"backup", filepath.Join(root, "copy.db")}} {
		var out bytes.Buffer
		if err = command(args, strings.NewReader(""), &out); err == nil || out.Len() != 0 {
			t.Errorf("%s accepted an unrelated SQLite file", args[0])
		}
		after, err := os.ReadFile(path)
		if err != nil || !bytes.Equal(before, after) {
			t.Fatalf("%s modified the unrelated file", args[0])
		}
	}
}

func TestLocalCheckRejectsMissingProof(t *testing.T) {
	root := t.TempDir()
	t.Setenv("QY_DATA", root)
	t.Setenv("QY_KEY_FILE", filepath.Join(root, "store.key"))
	t.Setenv("QY_ORIGIN", "http://localhost:7490")
	var out bytes.Buffer
	if err := command([]string{"init"}, strings.NewReader(""), &out); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(root, "store.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec("DELETE FROM key_check"); err != nil {
		t.Fatal(err)
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	out.Reset()
	if err = command([]string{"check"}, strings.NewReader(""), &out); err == nil || out.Len() != 0 {
		t.Error("check trusted a store missing its proof")
	}
	after, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("check modified the unsigned store")
	}
}

func TestLocalBootstrapAndBackup(t *testing.T) {
	root := t.TempDir()
	t.Setenv("QY_DATA", root)
	t.Setenv("QY_KEY_FILE", filepath.Join(root, "store.key"))
	t.Setenv("QY_ORIGIN", "http://localhost:7490")
	var stdout bytes.Buffer
	run := func(args []string, in string) error { return command(args, strings.NewReader(in), &stdout) }
	if run([]string{"check"}, "") == nil {
		t.Fatal("check initialized an empty database")
	}
	if err := run([]string{"init"}, ""); err != nil {
		t.Fatal(err)
	}
	if run([]string{"init"}, "") == nil {
		t.Fatal("reinitialization must not overwrite key")
	}
	if err := run([]string{"check"}, ""); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"backup", filepath.Join(root, "copy.db")}, ""); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"admin"}, `{"email":"operator@example.test","password":"do-not-log-this","totpSecret":"GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"}`); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(stdout.String(), "do-not-log") || strings.Contains(stdout.String(), "GEZD") {
		t.Fatal("exposed CLI input")
	}
	if run([]string{"deliver"}, `{"unexpected":1}`) == nil {
		t.Fatal("unknown field accepted")
	}
	if run([]string{"deliver"}, `{}{}`) == nil {
		t.Fatal("multiple JSON objects accepted")
	}
	if err := os.Remove(filepath.Join(root, "store.key")); err != nil {
		t.Fatal(err)
	}
	if run([]string{"init"}, "") == nil {
		t.Fatal("initialized over existing database with lost key")
	}
}

func TestLocalListenerOnly(t *testing.T) {
	for _, addr := range []string{":8271", "0.0.0.0:8271", "public.example:80", "localhost:1234", "[::]:1234"} {
		if localAddress(addr) {
			t.Fatal("external bind accepted")
		}
	}
	if !localAddress("127.0.0.1:18100") {
		t.Fatal("loopback rejected")
	}
}

func TestLocalRejectedInputDoesNotMigrateOldStore(t *testing.T) {
	db, call := localManagedOrder(t)
	t.Setenv("QY_ADDR", "0.0.0.0:7480")
	legacy := func() {
		t.Helper()
		if _, err := db.Exec(`DROP TABLE billing_managed_profiles;
			DROP TABLE billing_managed_feeds;
			DELETE FROM schema_log WHERE file='04_managed.sql'`); err != nil {
			t.Fatal(err)
		}
	}
	migrated := func() bool {
		t.Helper()
		var count int
		if err := db.QueryRow(`SELECT count(*) FROM schema_log WHERE file='04_managed.sql'`).Scan(&count); err != nil {
			t.Fatal(err)
		}
		return count != 0
	}
	legacy()
	existing := filepath.Join(os.Getenv("QY_DATA"), "store.db")
	observation := func(status, detail string) string {
		body, err := json.Marshal(map[string]any{"checks": []any{map[string]any{
			"id": "direct", "status": status, "detail": detail, "checkedAt": time.Now().Unix(),
		}}})
		if err != nil {
			t.Fatal(err)
		}
		return string(body)
	}
	for _, tc := range []struct {
		args []string
		body string
	}{
		{[]string{"unknown"}, ""},
		{[]string{"check", "extra"}, ""},
		{[]string{"backup"}, ""},
		{[]string{"backup", ""}, ""},
		{[]string{"backup", existing}, ""},
		{[]string{"backup", filepath.Join(t.TempDir(), "absent", "copy.db")}, ""},
		{[]string{"serve"}, ""},
		{[]string{"admin"}, `{"email":"sample@example.test","password":"example-password","totpSecret":"invalid"}`},
		{[]string{"preview"}, `{}`},
		{[]string{"preview"}, `{"orderId":"   "}`},
		{[]string{"preview"}, `{"orderId":"sample-order","orderID":"sample-order"}`},
		{[]string{"preview"}, `{"orderId":"sample-order"}{}`},
		{[]string{"preview"}, `{"orderId":"sample-order","unknown":true}`},
		{[]string{"preview"}, strings.Repeat(" ", 65537)},
		{[]string{"period"}, `{"profileId":null}`},
		{[]string{"period"}, `{"profileId":"invalid"}`},
		{[]string{"deliver"}, `{"orderId":"sample-order","profileId":"qy-aabbccdd00112233","url":"http://invalid","gb":100,"expiresAt":1}`},
		{[]string{"deliver-managed"}, `{"orderId":"sample-order","profileId":"qy-aabbccdd00112233","gb":100,"expiresAt":1,"rawBase64":"QQ==","clashBase64":"?"}`},
		{[]string{"deliver-managed"}, `{"orderId":"sample-order","profileId":"qy-aabbccdd00112233","gb":100,"expiresAt":1,"rawBase64":"QQ==","clashBase64":""}`},
		{[]string{"disable-managed"}, `{"profileId":"qy-aabbccdd00112233","usedBytes":null}`},
		{[]string{"disable-managed"}, `{"profileId":"qy-aabbccdd00112233","startAt":1}`},
		{[]string{"disable-managed"}, `{"profileId":"qy-aabbccdd00112233","startAt":1,"observedAt":2,"usedBytes":3}`},
		{[]string{"usage"}, `{"profileId":"qy-aabbccdd00112233","startAt":1,"observedAt":2,"usedBytes":-1}`},
		{[]string{"usage"}, `{"profileId":"qy-aabbccdd00112233","startAt":1,"observedAt":2,"usedBytes":null}`},
		{[]string{"observations"}, `{"checks":[]}`},
		{[]string{"observations"}, `{"checks":[{}]}`},
		{[]string{"observations"}, `{"checks":[{"id":"example","status":"ok","checkedAt":1,"detail":"stale"}]}`},
		{[]string{"observations"}, observation("unsupported", "正常")},
		{[]string{"observations"}, observation("ok", strings.Repeat("好", 161))},
		{[]string{"observations"}, observation("ok", "控制\u0001字符")},
	} {
		var out bytes.Buffer
		if err := command(tc.args, strings.NewReader(tc.body), &out); err == nil || out.Len() != 0 {
			t.Errorf("%s accepted invalid input or produced output", tc.args[0])
		}
		if migrated() {
			t.Errorf("invalid %s migrated the old store", tc.args[0])
			legacy()
		}
	}
	call("check", "", true)
	if !migrated() {
		t.Fatal("valid check no longer applied the pending migration")
	}
	call("observations", observation("ok", strings.Repeat("好", 160)), true)
	call("observations", observation("routed", "应用分流不是线路状态"), false)
}
