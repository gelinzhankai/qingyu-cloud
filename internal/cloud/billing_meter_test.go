package cloud

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func meterRow(alias string, from, at, used int64, disabled bool) string {
	return fmt.Sprintf(`{"profileId":%q,"startAt":%d,"observedAt":%d,"usedBytes":%d,"disabled":%t}`, alias, from, at, used, disabled)
}

func meterBatch(rows ...string) string { return `{"samples":[` + strings.Join(rows, ",") + `]}` }

func TestBillingMeterOnlyAppliesFreshCurrentManagedReadings(t *testing.T) {
	guest := billingFixture(t)
	alice, bob := guest.signedIn(t, "register", "alice"), guest.signedIn(t, "register", "bob")
	admin := guest.signedIn(t, "admin", "operator")
	a := guest.app
	start, end, after := billingAt("2027-01-31"), billingAt("2027-02-28"), billingAt("2027-03-31")
	first := alice.approved(t, admin, "light", "new", 1)
	if err := a.DeliverManaged(first, billingAlias, 100, end, []byte(managedRawFirst), []byte(managedClashFirst)); err != nil {
		t.Fatal(err)
	}
	second := alice.approved(t, admin, "plus", "change", 2)
	if err := a.DeliverManaged(second, billingAliasB, 200, after, []byte(managedRawNext), []byte(managedClashNext)); err != nil {
		t.Fatal(err)
	}
	legacy := bob.approved(t, admin, "light", "new", 1)
	if err := a.Deliver(legacy, managedThirdAlias, billingPrimary, "", 100, end); err != nil {
		t.Fatal(err)
	}
	apply := func(rows ...string) {
		t.Helper()
		if err := a.importMeter(t.Context(), strings.NewReader(meterBatch(rows...))); err != nil {
			t.Fatal(err)
		}
	}
	now := start + 1000
	guest.at(now)
	apply(meterRow(billingAlias, start, now-300, 5, false),
		meterRow(billingAliasB, end, now, 0, true), meterRow(managedThirdAlias, start, now, 0, false))
	if sub := alice.subscription(t, "active"); sub.SyncedAt != now-300 || *sub.UsedBytes != 5 {
		t.Fatal("eligible sample lost to unrelated invalid profiles")
	}
	bob.subscription(t, "pending_sync")
	for _, row := range []string{
		meterRow(billingAlias, start, now-300, 5, true),
		meterRow(billingAlias, start, now-299, 4, true),
		meterRow(billingAlias, start, now+1, 9, true),
		meterRow(billingAlias, start+1, now, 9, true),
		meterRow(billingAlias, start, now-1, -1, false),
		meterRow(billingAlias, start, now-300, 9, false),
	} {
		apply(row)
	}
	apply(meterRow(billingAlias, start, now, 10, true), meterRow(billingAlias, start, now, 10, false))
	if sub := alice.subscription(t, "active"); sub.SyncedAt != now-300 || *sub.UsedBytes != 5 {
		t.Fatal("invalid or ambiguous reading changed service")
	}
	guest.at(now + 400)
	apply(meterRow(billingAlias, start, now+99, 9, true))
	apply(meterRow(billingAlias, start, now+99, 9, false))
	if sub := alice.subscription(t, "pending_sync"); sub.SyncedAt != now-300 {
		t.Fatal("stale file revived the service")
	}
	apply(meterRow(billingAlias, start, now+400, 11, false))
	alice.subscription(t, "active")
	// A newer interactive update must beat a stale disable event in the file.
	guest.at(now + 402)
	if err := a.SyncUsage(billingAlias, start, 100, now+402); err != nil {
		t.Fatal(err)
	}
	apply(meterRow(billingAlias, start, now+401, 150, true))
	alice.subscription(t, "active")
	guest.at(now + 403)
	for range 3 {
		apply(meterRow(billingAlias, start, now+403, 150, true))
	}
	if s := alice.subscription(t, "pending_sync"); s.UsedBytes == nil || *s.UsedBytes != 150 || s.SyncedAt != now+403 {
		t.Fatal("stopped profile lost the final reading")
	}
	guest.at(now + 404)
	if err := a.SyncUsage(billingAlias, start, 151, now+404); err == nil {
		t.Fatal("meter stop was not persistent")
	}
	for _, action := range []string{"usage.sync", "subscription.disable"} {
		var n int
		if err := a.db.QueryRow("SELECT count(*) FROM audit_log WHERE action=? AND target=?", action, first).Scan(&n); err != nil || n != 1 {
			t.Fatal("replay duplicated audit events")
		}
	}
	guest.at(end + 10)
	alice = guest.signedIn(t, "login", "alice")
	apply(meterRow(billingAlias, start, end+10, 15, true), meterRow(billingAliasB, end, end+10, 0, false))
	if sub := alice.subscription(t, "active"); sub.Current.OrderID != second || *sub.UsedBytes != 0 {
		t.Fatal("new term did not receive its own measured zero")
	}
}

func TestBillingMeterStopAndFinalReadingAreAtomic(t *testing.T) {
	g := billingFixture(t)
	alice, bob, admin := g.signedIn(t, "register", "alice"), g.signedIn(t, "register", "bob"), g.signedIn(t, "admin", "operator")
	a := g.app
	start, end := billingAt("2027-01-31"), billingAt("2027-02-28")
	id := alice.approved(t, admin, "light", "new", 1)
	if err := a.DeliverManaged(id, billingAlias, 100, end, []byte(managedRawFirst), []byte(managedClashFirst)); err != nil {
		t.Fatal(err)
	}
	if err := a.DeliverManaged(bob.approved(t, admin, "light", "new", 1), billingAliasB, 100, end, []byte(managedRawNext), []byte(managedClashNext)); err != nil {
		t.Fatal(err)
	}
	if err := a.SyncUsage(billingAlias, start, 100, start); err != nil {
		t.Fatal(err)
	}
	g.at(start + 1)
	row := meterRow(billingAlias, start, start+1, 150, true)
	for _, failure := range []string{
		"BEFORE UPDATE ON billing_usage BEGIN SELECT RAISE(IGNORE); END",
		"BEFORE UPDATE ON billing_managed_profiles BEGIN SELECT RAISE(IGNORE); END",
		"BEFORE INSERT ON audit_log WHEN NEW.action='subscription.disable' BEGIN SELECT RAISE(ABORT,'interrupted'); END",
	} {
		if _, err := a.db.Exec("CREATE TEMP TRIGGER stop_failure " + failure); err != nil {
			t.Fatal(err)
		}
		if err := a.importMeter(t.Context(), strings.NewReader(meterBatch(row))); err == nil {
			t.Fatal("incomplete stop was acknowledged")
		}
		if _, err := a.db.Exec("DROP TRIGGER stop_failure"); err != nil {
			t.Fatal(err)
		}
		if s := alice.subscription(t, "active"); s.UsedBytes == nil || *s.UsedBytes != 100 || s.SyncedAt != start {
			t.Fatal("incomplete stop left partial accounting")
		}
	}
	if err := a.importMeter(t.Context(), strings.NewReader(meterBatch(row, meterRow(billingAliasB, start, start+1, 0, true)))); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		client billingClient
		want   int64
	}{{alice, 150}, {bob, 0}} {
		s := tc.client.subscription(t, "pending_sync")
		if s.UsedBytes == nil || *s.UsedBytes != tc.want || s.SyncedAt != start+1 {
			t.Fatal("final sample was not saved atomically")
		}
	}
}

func TestBillingMeterConcurrentMeasuredStop(t *testing.T) {
	g := billingFixture(t)
	alice, admin := g.signedIn(t, "register", "alice"), g.signedIn(t, "admin", "operator")
	start, end := billingAt("2027-01-31"), billingAt("2027-02-28")
	id := alice.approved(t, admin, "light", "new", 1)
	if err := g.app.DeliverManaged(id, billingAlias, 100, end, []byte(managedRawFirst), []byte(managedClashFirst)); err != nil {
		t.Fatal(err)
	}
	// Use a separate SQLite connection like a live CLI process.
	var path string
	if err := g.app.db.QueryRow("SELECT file FROM pragma_database_list WHERE name='main'").Scan(&path); err != nil {
		t.Fatal(err)
	}
	cli, err := OpenExisting(Config{Database: path, Origin: g.app.origin, Key: g.app.key})
	if err != nil {
		t.Fatal(err)
	}
	defer cli.Close()
	cli.now = g.app.now
	batch := meterBatch(meterRow(billingAlias, start, start, 150, true))
	done := make(chan error, 1)
	go func() { done <- g.app.importMeter(t.Context(), strings.NewReader(batch)) }()
	manual := cli.DisableManagedWithUsage(billingAlias, start, 150, start)
	if file := <-done; file != nil || manual != nil {
		t.Fatalf("concurrent stop failed: file=%v manual=%v", file, manual)
	}
	if s := alice.subscription(t, "pending_sync"); s.UsedBytes == nil || *s.UsedBytes != 150 || s.SyncedAt != start {
		t.Fatal("lost final reading")
	}
	var count int
	if err := g.app.db.QueryRow("SELECT count(*) FROM audit_log WHERE action='subscription.disable' AND target=?", id).Scan(&count); err != nil || count != 1 {
		t.Fatal("expected one stop audit")
	}
}

func TestBillingMeterLateStopOnlyAdvancesFinalCounter(t *testing.T) {
	g := billingFixture(t)
	alice, admin := g.signedIn(t, "register", "alice"), g.signedIn(t, "admin", "operator")
	a := g.app
	start, end := billingAt("2027-01-31"), billingAt("2027-02-28")
	id := alice.approved(t, admin, "light", "new", 1)
	if err := a.DeliverManaged(id, billingAlias, 100, end, []byte(managedRawFirst), []byte(managedClashFirst)); err != nil {
		t.Fatal(err)
	}
	if err := a.SyncUsage(billingAlias, start, 100, start); err != nil {
		t.Fatal(err)
	}
	paths := managedPaths(t, alice)
	g.at(start + 1)
	if err := a.DisableManagedWithUsage(billingAlias, start, 150, start+1); err != nil {
		t.Fatal(err)
	}
	g.at(start + 400)
	apply := func(row string) {
		t.Helper()
		if err := a.importMeter(t.Context(), strings.NewReader(meterBatch(row))); err != nil {
			t.Fatal(err)
		}
	}
	for _, invalid := range []string{
		meterRow(billingAlias, start, start+99, 200, true),
		meterRow(billingAlias, start, start+101, 150, true),
		meterRow(billingAlias, start, start+101, 149, true),
		meterRow(billingAlias, start, start+101, 200, false),
		meterRow(billingAlias, start+1, start+101, 200, true),
		meterRow(billingAliasB, start, start+101, 200, true),
		meterRow(billingAlias, start, start+401, 200, true),
	} {
		apply(invalid)
	}
	if s := alice.subscription(t, "pending_sync"); s.UsedBytes == nil || *s.UsedBytes != 150 || s.SyncedAt != start+1 {
		t.Fatal("ineligible terminal sample changed the stopped profile")
	}
	apply(meterRow(billingAlias, start, start+100, 175, true))
	apply(meterRow(billingAlias, start, start+100, 200, true))
	if s := alice.subscription(t, "pending_sync"); s.UsedBytes == nil || *s.UsedBytes != 175 || s.SyncedAt != start+100 {
		t.Fatal("late final sample not recorded exactly once at five-minute boundary")
	}

	// Race the file import with a separate process's SQLite connection.
	var path string
	if err := a.db.QueryRow("SELECT file FROM pragma_database_list WHERE name='main'").Scan(&path); err != nil {
		t.Fatal(err)
	}
	conf := Config{Database: path, Origin: a.origin, Key: a.key}
	cli, err := OpenExisting(conf)
	if err != nil {
		t.Fatal(err)
	}
	defer cli.Close()
	cli.now = a.now
	batch := meterBatch(meterRow(billingAlias, start, start+102, 210, true))
	meter := filepath.Join(t.TempDir(), "readings.json")
	if err := os.WriteFile(meter, []byte(batch), 0600); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		if runtime.GOOS == "linux" && os.Geteuid() != 0 {
			done <- a.importMeter(t.Context(), strings.NewReader(batch))
		} else {
			done <- a.ImportMeterFile(t.Context(), meter)
		}
	}()
	manual := cli.DisableManagedWithUsage(billingAlias, start, 190, start+101)
	if file := <-done; file != nil || manual != nil && manual != errBillingUsage {
		t.Fatalf("concurrent stop correction failed: file=%v manual=%v", file, manual)
	}
	if err := cli.Close(); err != nil {
		t.Fatal(err)
	}
	if err := a.Close(); err != nil {
		t.Fatal(err)
	}
	restarted, err := OpenExisting(conf)
	if err != nil {
		t.Fatal(err)
	}
	defer restarted.Close()
	alice.app = restarted
	alice.at(start + 401)
	if s := alice.subscription(t, "pending_sync"); s.UsedBytes == nil || *s.UsedBytes != 210 || s.SyncedAt != start+102 {
		t.Fatal("newest terminal sample lost after restart")
	}
	assertFeedDenied(t, managedFetch(restarted, "GET", paths.URL))
	assertFeedDenied(t, managedFetch(restarted, "GET", paths.ClashURL))
	if restarted.SyncUsage(billingAlias, start, 250, start+401) == nil {
		t.Fatal("ordinary sample after restart accepted")
	}
	alice.at(end)
	if restarted.DisableManagedWithUsage(billingAlias, start, 300, end-1) == nil {
		t.Fatal("accepted a correction after the end of the period")
	}
	var disabledAt, audits, usageAudits int64
	err = restarted.db.QueryRow(`SELECT disabled_at,
		(SELECT count(*) FROM audit_log WHERE action='subscription.disable' AND target=m.order_id),
		(SELECT count(*) FROM audit_log WHERE action='usage.sync' AND target=m.order_id)
		FROM billing_managed_profiles m WHERE order_id=?`, id).Scan(&disabledAt, &audits, &usageAudits)
	if err != nil || disabledAt != start+1 || audits != 1 || usageAudits != 1 {
		t.Fatal("terminal correction changed the stop time or audit history", err)
	}
}

func TestBillingMeterForcedStopAfterRejectedRegression(t *testing.T) {
	g := billingFixture(t)
	alice, admin := g.signedIn(t, "register", "alice"), g.signedIn(t, "admin", "operator")
	a := g.app
	start, end := billingAt("2027-01-31"), billingAt("2027-02-28")
	id := alice.approved(t, admin, "light", "new", 1)
	if err := a.DeliverManaged(id, billingAlias, 100, end, []byte(managedRawFirst), []byte(managedClashFirst)); err != nil {
		t.Fatal(err)
	}
	if err := a.SyncUsage(billingAlias, start, 150, start); err != nil {
		t.Fatal(err)
	}
	g.at(start + 1)
	if a.DisableManagedWithUsage(billingAlias, start, 149, start+1) == nil {
		t.Fatal("decreased stop counter accepted")
	}
	alice.subscription(t, "active")
	if err := a.DisableManaged(billingAlias); err != nil {
		t.Fatal(err)
	}
	if s := alice.subscription(t, "pending_sync"); s.UsedBytes == nil || *s.UsedBytes != 150 || s.SyncedAt != start {
		t.Fatal("forced stop changed prior reading")
	}
	g.at(start + 2)
	if err := a.DisableManagedWithUsage(billingAlias, start, 175, start+2); err != nil {
		t.Fatal("trusted final reading after forced stop rejected", err)
	}
	if s := alice.subscription(t, "pending_sync"); s.UsedBytes == nil || *s.UsedBytes != 175 {
		t.Fatal("late correction after forced stop lost")
	}
}

func TestBillingMeterDuplicateAndBrokenBatches(t *testing.T) {
	g := billingFixture(t)
	alice, bob, admin := g.signedIn(t, "register", "alice"), g.signedIn(t, "register", "bob"), g.signedIn(t, "admin", "operator")
	a := g.app
	from, end := billingAt("2027-01-31"), billingAt("2027-02-28")
	if err := a.DeliverManaged(alice.approved(t, admin, "light", "new", 1), billingAlias, 100, end, []byte(managedRawFirst), []byte(managedClashFirst)); err != nil {
		t.Fatal(err)
	}
	if err := a.DeliverManaged(bob.approved(t, admin, "light", "new", 1), billingAliasB, 100, end, []byte(managedRawNext), []byte(managedClashNext)); err != nil {
		t.Fatal(err)
	}
	one := meterRow(billingAlias, from, from, 12, false)
	other := meterRow(billingAliasB, from, from, 16, false)
	valid := meterBatch(one)
	for _, invalid := range []string{
		valid + strings.Repeat(" ", (2<<20)-len(valid)+1), valid + valid, valid + "!", `{"samples":null}`, `{"samples":[],"samples":[` + one + `]}`,
		strings.TrimSuffix(valid, "}") + `,"unexpected":"private-value"}`,
		meterBatch(one, "{"), strings.Replace(valid, `"disabled":false`, `"disabled":false,"extra":1`, 1),
		strings.Replace(valid, `"disabled":false`, `"disabled":false,"disabled":true`, 1),
		strings.Replace(valid, `,"usedBytes":12`, "", 1), strings.Replace(valid, `,"disabled":false`, "", 1),
		strings.Replace(valid, `"usedBytes":12`, `"usedBytes":null`, 1),
	} {
		if err := a.importMeter(t.Context(), strings.NewReader(invalid)); err != nil && (strings.Contains(err.Error(), "private-value") || strings.Contains(err.Error(), billingAlias)) {
			t.Fatal("meter error leaked input")
		}
		alice.subscription(t, "pending_sync")
	}
	if err := a.importMeter(t.Context(), strings.NewReader(meterBatch(one, other, one))); err != nil {
		t.Fatal(err)
	}
	alice.subscription(t, "pending_sync")
	bob.subscription(t, "active")
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	_ = a.importMeter(ctx, strings.NewReader(valid))
	alice.subscription(t, "pending_sync")
	exact := valid + strings.Repeat(" ", (2<<20)-len(valid))
	for range 2 {
		if err := a.importMeter(t.Context(), strings.NewReader(exact)); err != nil {
			t.Fatal(err)
		}
	}
	if sub := alice.subscription(t, "active"); sub.SyncedAt != from || *sub.UsedBytes != 12 {
		t.Fatal("exact-size batch was not imported")
	}
	if err := a.ImportMeterFile(t.Context(), filepath.Join(t.TempDir(), "missing.json")); err != nil {
		t.Fatal("absent snapshot is normal")
	}
}

func TestBillingMeterDoesNotReadDirectoriesOrLinks(t *testing.T) {
	g := billingFixture(t)
	m := g.app
	dir := t.TempDir()
	file := filepath.Join(dir, "private-name.json")
	if err := os.WriteFile(file, []byte(meterBatch()), 0600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "alias.json")
	if err := m.ImportMeterFile(t.Context(), dir); err == nil {
		t.Fatal("directory accepted as a sample file")
	}
	if err := os.Symlink(file, link); err == nil {
		if err := m.ImportMeterFile(t.Context(), link); err == nil || strings.Contains(err.Error(), link) {
			t.Fatal("symlink trusted or path leaked")
		}
	}
}
