package main

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/gelinzhankai/qingyu-cloud/internal/cloud"
)

func TestLocalMeterLoop(t *testing.T) {
	if runtime.GOOS == "linux" && os.Geteuid() != 0 {
		t.Skip("root-owned handoff required")
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "store.db")
	app, err := cloud.Create(cloud.Config{Database: path, Origin: "http://localhost", Key: [32]byte{1}})
	if err != nil {
		t.Fatal(err)
	}
	defer app.Close()
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`INSERT INTO users(id,email,role,password_hash,recovery_hash,created_at) VALUES('sample','sample@example.test','user',zeroblob(49),zeroblob(32),1);
		INSERT INTO billing_orders (id,user_id,request_id,plan_id,plan_name,gb,price_fen,plan_version,kind,status,created_at,updated_at)
		VALUES('sample-order','sample','sample-request','light','轻享',100,2900,1,'new','approved',1,2)`); err != nil {
		t.Fatal(err)
	}
	const profile = "qy-aabbccdd00112233"
	preview, err := app.DeliveryPreview("sample-order")
	if err != nil {
		t.Fatal(err)
	}
	if err := app.DeliverManaged("sample-order", profile, 100, preview.EndAt, []byte("fixture-raw"), []byte("fixture-clash")); err != nil {
		t.Fatal(err)
	}
	start, _, err := app.CurrentPeriod(profile)
	if err != nil {
		t.Fatal(err)
	}
	meter := filepath.Join(dir, "readings.json")
	write := func(data string) {
		t.Helper()
		if err := os.WriteFile(meter, []byte(data), 0640); err != nil {
			t.Fatal(err)
		}
	}
	wait := func(table string) {
		t.Helper()
		deadline := time.Now().Add(3 * time.Second)
		for time.Now().Before(deadline) {
			var n int
			err := db.QueryRow("SELECT COUNT(*) FROM " + table).Scan(&n)
			if err == nil && n == 1 {
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatal("meter did not advance")
	}
	stopped := func(done <-chan struct{}) {
		t.Helper()
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			t.Fatal("meter worker did not exit")
		}
	}
	const data = `{"samples":[{"profileId":"%s","startAt":%d,"observedAt":%d,"usedBytes":99,"disabled":%t}]}`
	write(fmt.Sprintf(data, profile, start, start, false))
	t.Setenv("QY_METER_FILE", "")
	stopped(startMeter(t.Context(), app, 15*time.Second))
	t.Setenv("QY_METER_FILE", meter)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	done := startMeter(ctx, app, time.Hour)
	wait("billing_usage WHERE used_bytes=99")
	cancel()
	stopped(done)

	write("malformed")
	second, stop := context.WithCancel(t.Context())
	defer stop()
	done = startMeter(second, app, 20*time.Millisecond)
	for time.Now().Unix() <= start {
		time.Sleep(5 * time.Millisecond)
	}
	write(fmt.Sprintf(data, profile, start, time.Now().Unix(), true))
	wait("billing_managed_profiles WHERE disabled_at IS NOT NULL")
	stop()
	stopped(done)
	wait("audit_log WHERE action='subscription.disable'")
}
