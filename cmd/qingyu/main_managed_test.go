package main

import (
	"bytes"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestLocalManagedDelivery(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("QY_DATA", dir)
	t.Setenv("QY_KEY_FILE", filepath.Join(dir, "store.key"))
	t.Setenv("QY_ORIGIN", "https://store.example")
	t.Setenv("QY_DELIVERY_HOST", "")
	call := func(cmd, body string, ok bool) {
		t.Helper()
		var out bytes.Buffer
		err := command([]string{cmd}, strings.NewReader(body), &out)
		if (err == nil) != ok || (ok && strings.TrimSpace(out.String()) != `{"ok":true}`) || (!ok && out.Len() != 0) {
			t.Fatalf("unexpected %s result or secret output", cmd)
		}
	}
	call("init", "", true)
	db, err := sql.Open("sqlite", filepath.Join(dir, "store.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`INSERT INTO users(id,email,role,password_hash,recovery_hash,created_at) VALUES('sample','sample@example.test','user',zeroblob(49),zeroblob(32),1);
		INSERT INTO billing_orders (id,user_id,request_id,plan_id,plan_name,gb,price_fen,plan_version,kind,status,created_at,updated_at)
		VALUES('sample-order','sample','sample-request','light','轻享',100,2900,1,'new','approved',1,2)`); err != nil {
		t.Fatal(err)
	}
	var preview bytes.Buffer
	if err := command([]string{"preview"}, strings.NewReader(`{"orderId":"sample-order"}`), &preview); err != nil {
		t.Fatal(err)
	}
	var terms struct{ EndAt int64 }
	if json.Unmarshal(preview.Bytes(), &terms) != nil || terms.EndAt <= time.Now().Unix() {
		t.Fatal("missing initial expiry")
	}
	const profile = "qy-aabbccdd00112233"
	raw := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte("a"), 20*1024))
	clash := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte("b"), 20*1024))
	request := func(first, second string) string {
		payload, _ := json.Marshal(map[string]any{"orderId": "sample-order", "profileId": profile, "gb": 100, "expiresAt": terms.EndAt, "rawBase64": first, "clashBase64": second})
		return string(payload)
	}
	valid := request(raw, clash)
	call("deliver-managed", request("", ""), false)
	call("deliver-managed", request("bad base64", clash), false)
	call("deliver-managed", request(raw, "bad base64"), false)
	call("deliver-managed", request(raw, base64.StdEncoding.EncodeToString(make([]byte, 20*1024+1))), false)
	call("deliver-managed", request(raw[:8]+"\n"+raw[8:], clash), false)
	call("deliver-managed", strings.TrimSuffix(valid, "}")+`,"url":"https://other.example/"}`, false)
	call("deliver-managed", valid+strings.Repeat(" ", 65537), false)
	call("deliver-managed", valid, true)
	call("deliver-managed", valid, false)
	call("disable-managed", `{"profileId":"old"}`, false)
	call("disable-managed", `{"profileId":"`+profile+`"}`, true)
	call("disable-managed", `{"profileId":"`+profile+`"}`, true)
}
