package main

import (
	"bytes"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func localManagedOrder(t *testing.T) (*sql.DB, func(string, string, bool)) {
	t.Helper()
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
	t.Cleanup(func() { db.Close() })
	if _, err := db.Exec(`INSERT INTO users(id,email,role,password_hash,recovery_hash,created_at) VALUES('sample','sample@example.test','user',zeroblob(49),zeroblob(32),1);
		INSERT INTO billing_orders (id,user_id,request_id,plan_id,plan_name,gb,price_fen,plan_version,kind,status,created_at,updated_at)
		VALUES('sample-order','sample','sample-request','light','轻享',100,2900,1,'new','approved',1,2)`); err != nil {
		t.Fatal(err)
	}
	return db, call
}

func TestLocalManagedDelivery(t *testing.T) {
	_, call := localManagedOrder(t)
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

func TestLocalManagedStopWithFinalReading(t *testing.T) {
	db, call := localManagedOrder(t)
	const profile = "qy-aabbccdd00112233"
	now := time.Now().Unix()
	start := now - 1000
	// Seed an older period so the command's real clock can reject stale data.
	if _, err := db.Exec(`UPDATE billing_orders SET status='delivered' WHERE id='sample-order';
		INSERT INTO billing_profiles(profile_id,user_id,sealed_links) VALUES(:profile, 'sample', 'unused');
		INSERT INTO billing_periods(order_id,user_id,profile_id,anchor_at,start_at,end_at) VALUES('sample-order','sample',:profile,:start,:start,:end);
		INSERT INTO billing_managed_profiles(profile_id,order_id) VALUES(:profile,'sample-order')`,
		sql.Named("profile", profile), sql.Named("start", start), sql.Named("end", now+3600)); err != nil {
		t.Fatal(err)
	}
	sample := func(from, at, used int64) string {
		return fmt.Sprintf(`{"profileId":"%s","startAt":%d,"observedAt":%d,"usedBytes":%d}`, profile, from, at, used)
	}
	call("usage", sample(start, now-500, 100), true)
	valid := sample(start, now-10, 150)
	for _, invalid := range []string{
		sample(start+1, now, 150), sample(start, now+3600, 150), sample(start, now-301, 150), sample(start, now-500, 150), sample(start, now, 99),
		strings.Replace(valid, fmt.Sprintf(`,"startAt":%d`, start), "", 1),
		strings.Replace(valid, fmt.Sprintf(`,"observedAt":%d`, now-10), "", 1),
		strings.Replace(valid, `,"usedBytes":150`, "", 1),
		strings.Replace(valid, `"usedBytes":150`, `"usedBytes":null`, 1),
		strings.Replace(valid, `"usedBytes":150`, `"usedBytes":99,"usedBytes":150`, 1),
		`{"profileId":"` + profile + `","startAt":null,"observedAt":null,"usedBytes":null}`,
		`{"profileId":"` + profile + `","usedBytes":null}`,
	} {
		call("disable-managed", invalid, false)
	}
	call("disable-managed", valid, true)
	call("disable-managed", valid, true)
	call("usage", sample(start, now, 175), false)
	for _, invalid := range []string{
		sample(start, now-10, 151), sample(start, now-11, 175), sample(start, now-9, 149),
		sample(start, now-9, 150), sample(start+1, now, 175), sample(start, now-301, 175),
	} {
		call("disable-managed", invalid, false)
	}
	call("disable-managed", sample(start, now, 175), true)
	call("disable-managed", sample(start, now, 175), true)
	call("disable-managed", valid, false)
	var used, at, audits int64
	err := db.QueryRow(`SELECT u.used_bytes,u.observed_at,(SELECT count(*) FROM audit_log WHERE action='subscription.disable')
		FROM billing_usage u JOIN billing_managed_profiles m ON m.order_id=u.order_id WHERE m.disabled_at IS NOT NULL`).Scan(&used, &at, &audits)
	if err != nil || used != 175 || at != now || audits != 1 {
		t.Fatal("measured disable lost a reading or duplicated the audit", err)
	}
}
