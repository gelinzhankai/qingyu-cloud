package cloud

import (
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Reapplying the startup schema must preserve edited prices and hidden plans.
func TestBillingCatalogRestart(t *testing.T) {
	file := filepath.Join(t.TempDir(), "billing.db")
	key := [32]byte{1}
	db, err := openDatabase(file, key, requireNew)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`UPDATE billing_plans SET price_fen=3200, active=0, version=2 WHERE id='light'`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = openDatabase(file, key, requireExisting)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var n int
	if err := db.QueryRow(`SELECT COUNT(*) FROM billing_plans WHERE (id,gb,price_fen,active,version) IN
		(('light',100,3200,0,2),('plus',200,4900,1,1),('max',300,6900,1,1))`).Scan(&n); err != nil || n != 3 {
		t.Fatalf("catalog lost its edits on startup: matched=%d error=%v", n, err)
	}
}

func billingAt(day string) int64 {
	ts, err := time.Parse(time.RFC3339, day+"T00:01:07+08:00")
	if err != nil {
		panic(err)
	}
	return ts.Unix()
}

// Near midnight in Beijing, the corresponding UTC calendar date is one day earlier.
func TestBillingCalendar(t *testing.T) {
	for _, tc := range []struct{ anchor, start, want string }{
		{"2027-01-31", "2027-01-31", "2027-02-28"},
		{"2027-01-31", "2027-02-28", "2027-03-31"},
		{"2028-01-31", "2028-01-31", "2028-02-29"},
		{"2028-01-31", "2028-02-29", "2028-03-31"},
		{"2027-11-30", "2027-12-30", "2028-01-30"},
		{"2028-02-29", "2029-02-28", "2029-03-29"},
	} {
		if got := billingMonthEnd(billingAt(tc.anchor), billingAt(tc.start)); got != billingAt(tc.want) {
			t.Errorf("anchor %s, start %s: got %d, want %s", tc.anchor, tc.start, got, tc.want)
		}
	}
}

type billingTestPeriod struct {
	OrderID        string
	Plan           billingTestPlan
	StartAt, EndAt int64
}

type billingTestSubscription struct {
	Status              string
	Current             *billingTestPeriod
	Periods             []billingTestPeriod
	ExpiresAt, SyncedAt int64
	UsedBytes           *int64
	CanAccess           bool
	Disabled            bool
	MeterExpiresAt      int64
}

func (c billingClient) subscription(t *testing.T, status string) billingTestSubscription {
	t.Helper()
	var s billingTestSubscription
	c.call(t, "/subscription", "", 200, &s)
	if s.Status != status || s.CanAccess != (status == "active") || s.Periods == nil {
		t.Fatalf("got subscription=%s, access=%t, want %s with periods", s.Status, s.CanAccess, status)
	}
	if !s.CanAccess {
		c.call(t, "/access", "{}", 403, nil)
	}
	return s
}

func TestBillingApprovalDoesNotDeliver(t *testing.T) {
	guest := billingFixture(t)
	alice, admin := guest.signedIn(t, "register", "alice"), guest.signedIn(t, "admin", "operator")
	alice.subscription(t, "none")
	o := alice.order(t, "/orders", billingRequest("light", 1, 1), "pending")
	alice.subscription(t, "none")
	admin.order(t, "/admin/orders/"+o.ID+"/review", billingApprove, "approved")
	s := alice.subscription(t, "pending_sync")
	if s.Current != nil || len(s.Periods) != 0 || s.ExpiresAt != 0 || s.UsedBytes != nil || s.SyncedAt != 0 {
		t.Fatal("approval fabricated a period or usage data")
	}
}

const (
	billingAlias   = "qy-0123456789abcdef"
	billingAliasB  = "qy-0101010101010101"
	billingPrimary = "https://subscription.example:2096/sample/fixture-primary"
	billingClash   = "https://subscription.example:2096/sample/fixture-clash"
	billingOther   = "https://subscription.example:2096/sample/fixture-other"
)

func (c billingClient) approved(t *testing.T, admin billingClient, plan, kind string, serial int) string {
	t.Helper()
	o := c.order(t, "/orders", billingRequest(plan, 1, serial), "pending")
	if o.Kind != kind {
		t.Fatalf("expected %s, got %s", kind, o.Kind)
	}
	admin.order(t, "/admin/orders/"+o.ID+"/review", billingApprove, "approved")
	return o.ID
}

func (c billingClient) at(ts int64) {
	c.app.now = func() time.Time { return time.Unix(ts, 0) }
}

func TestBillingDeliveryBoundaries(t *testing.T) {
	guest := billingFixture(t)
	alice, admin := guest.signedIn(t, "register", "alice"), guest.signedIn(t, "admin", "operator")
	cli := guest.app
	pending := alice.order(t, "/orders", billingRequest("light", 1, 1), "pending")
	end := billingAt("2027-02-28")
	id := pending.ID
	if cli.Deliver(id, billingAlias, billingPrimary, billingClash, 100, end) == nil {
		t.Fatal("pending order delivered")
	}
	admin.order(t, "/admin/orders/"+id+"/review", billingApprove, "approved")
	for i, bad := range []struct {
		alias, url, clash string
		gb                int
		end               int64
	}{
		{"legacy", billingPrimary, "", 100, end},
		{"qy-0123456789ABCDEF", billingPrimary, "", 100, end},
		{"qy-0123456789abcde", billingPrimary, "", 100, end},
		{"qy-" + strings.Repeat("a", 33), billingPrimary, "", 100, end},
		{billingAlias, "", "", 100, end},
		{billingAlias, "http://subscription.example:2096/sample", "", 100, end},
		{billingAlias, "https://subscription.example/sample", "", 100, end},
		{billingAlias, "https://subscription.example:8443/sample", "", 100, end},
		{billingAlias, "https://subscription.example.other:2096/sample", "", 100, end},
		{billingAlias, "https://other@subscription.example:2096/sample", "", 100, end},
		{billingAlias, billingPrimary, "https://other.example/sample", 100, end},
		{billingAlias, billingPrimary, "", 200, end},
		{billingAlias, billingPrimary, "", 100, end - 301},
		{billingAlias, billingPrimary, "", 100, end + 301},
		{billingAlias, billingPrimary, "", 100, -1 << 63},
	} {
		err := cli.Deliver(id, bad.alias, bad.url, bad.clash, bad.gb, bad.end)
		if err == nil || strings.Contains(err.Error(), "https://") {
			t.Fatalf("invalid delivery %d allowed or echoed URL", i)
		}
	}
	guest.app.deliveryHost = ""
	if cli.Deliver(id, billingAlias, billingPrimary, billingClash, 100, end) == nil {
		t.Fatal("unconfigured delivery host accepted")
	}
	guest.app.deliveryHost = "SUBSCRIPTION.EXAMPLE:2096"
	answers := make(chan error, 4)
	for range cap(answers) {
		go func() { answers <- cli.Deliver(id, billingAlias, billingPrimary, billingClash, 100, end+300) }()
	}
	success := 0
	for range cap(answers) {
		if <-answers == nil {
			success++
		}
	}
	if success != 1 {
		t.Fatalf("successful deliveries: %d", success)
	}
	s := alice.subscription(t, "pending_sync")
	if len(s.Periods) != 1 || s.Current == nil || s.UsedBytes != nil || s.ExpiresAt != end || s.SyncedAt != 0 || s.Current.OrderID != id {
		t.Fatal("delivery must record one exact period without inventing usage")
	}
	var sealed string
	if err := guest.app.db.QueryRow("SELECT sealed_links FROM billing_profiles WHERE profile_id=?", billingAlias).Scan(&sealed); err != nil || sealed == "" || strings.Contains(sealed, "fixture-") {
		t.Fatal("missing ciphertext or plaintext credential storage")
	}
	if _, err := guest.app.db.Exec("UPDATE billing_periods SET end_at=end_at+1 WHERE order_id=?", id); err == nil {
		t.Fatal("period was mutable")
	}
	if _, err := guest.app.db.Exec("UPDATE billing_orders SET gb=900 WHERE id=?", id); err == nil {
		t.Fatal("agreed quota was mutable")
	}
	if got := alice.order(t, "/orders", billingRequest("light", 1, 1), "delivered"); got.ID != id {
		t.Fatal("replay created another entitlement")
	}
}

func TestBillingAccessAndUsageIsolation(t *testing.T) {
	guest := billingFixture(t)
	alice, bob := guest.signedIn(t, "register", "alice"), guest.signedIn(t, "register", "bob")
	admin := guest.signedIn(t, "admin", "operator")
	cli := guest.app
	start, end := billingAt("2027-01-31"), billingAt("2027-02-28")
	id := alice.approved(t, admin, "light", "new", 1)
	if err := cli.Deliver(id, billingAlias, billingPrimary, billingClash, 100, end); err != nil {
		t.Fatal(err)
	}
	other := bob.approved(t, admin, "light", "new", 1)
	if cli.Deliver(other, billingAlias, billingOther, "", 100, end) == nil ||
		cli.Deliver(other, billingAliasB, billingPrimary, "", 100, end) == nil ||
		cli.Deliver(other, billingAliasB, billingOther, billingClash, 100, end) == nil {
		t.Fatal("another account claimed an active profile or a link")
	}
	if err := cli.Deliver(other, billingAliasB, billingOther, "", 100, end); err != nil {
		t.Fatal(err)
	}
	guest.at(start + 10)
	if err := cli.SyncUsage(billingAlias, start, 42, start+5); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []struct {
		alias          string
		from, used, at int64
	}{
		{billingAlias, start, -1, start + 6},
		{billingAlias, start + 1, 100, start + 6},
		{billingAlias, start, 41, start + 6},
		{billingAlias, start, 45, start + 4},
		{billingAlias, start, 50, start + 5},
		{billingAlias, start, 45, start + 11},
		{billingAlias, start, 45, start - 1},
		{"qy-1111111111111111", start, 45, start + 6},
	} {
		if cli.SyncUsage(bad.alias, bad.from, bad.used, bad.at) == nil {
			t.Fatal("invalid usage accepted")
		}
	}
	s := alice.subscription(t, "active")
	if s.UsedBytes == nil || *s.UsedBytes != 42 || s.SyncedAt != start+5 {
		t.Fatal("authoritative usage changed")
	}
	bob.subscription(t, "pending_sync")
	bob.call(t, "/access", `{"orderId":"forged"}`, 400, nil)
	var links struct{ URL, ClashURL string }
	alice.call(t, "/access", "{}", 200, &links)
	if links.URL != billingPrimary || links.ClashURL != billingClash {
		t.Fatal("wrong owner's links")
	}
	for _, rr := range []string{alice.request("/orders", "").Body.String(), alice.request("/subscription", "").Body.String(), admin.request("/admin/orders", "").Body.String(), admin.request("/admin/audit", "").Body.String()} {
		if strings.Contains(rr, "fixture-") || strings.Contains(rr, billingAlias) {
			t.Fatal("private configuration leaked")
		}
	}
	if err := cli.SyncUsage(billingAliasB, start, 0, start+8); err != nil {
		t.Fatal(err)
	}
	bob.call(t, "/access", "{}", 200, &links)
	if links.URL != billingOther || links.ClashURL != "" {
		t.Fatal("optional clash link was not empty")
	}
	if _, err := guest.app.db.Exec(`UPDATE billing_profiles SET sealed_links=(SELECT sealed_links FROM billing_profiles WHERE profile_id=?) WHERE profile_id=?`, billingAlias, billingAliasB); err != nil {
		t.Fatal(err)
	}
	bob.subscription(t, "pending_sync")
	const quota = int64(100) << 30
	if err := cli.SyncUsage(billingAlias, start, quota-1, start+9); err != nil {
		t.Fatal(err)
	}
	alice.subscription(t, "active")
	if err := cli.SyncUsage(billingAlias, start, quota, start+10); err != nil {
		t.Fatal(err)
	}
	alice.subscription(t, "exhausted")
}

func TestBillingRenewChangeExpireAndReanchor(t *testing.T) {
	guest := billingFixture(t)
	alice, admin := guest.signedIn(t, "register", "alice"), guest.signedIn(t, "admin", "operator")
	cli := guest.app
	jan, feb, mar, apr := billingAt("2027-01-31"), billingAt("2027-02-28"), billingAt("2027-03-31"), billingAt("2027-04-30")
	first := alice.approved(t, admin, "light", "new", 1)
	if err := cli.Deliver(first, billingAlias, billingPrimary, "", 100, feb); err != nil {
		t.Fatal(err)
	}
	if err := cli.SyncUsage(billingAlias, jan, 100<<30, jan); err != nil {
		t.Fatal(err)
	}
	renew := alice.approved(t, admin, "light", "renew", 2)
	if cli.Deliver(renew, billingAliasB, billingOther, "", 100, mar) == nil ||
		cli.Deliver(renew, billingAlias, billingOther, "", 100, mar) == nil ||
		cli.Deliver(renew, billingAlias, billingPrimary, "", 100, feb) == nil {
		t.Fatal("renewal replaced the profile or ended too soon")
	}
	if err := cli.Deliver(renew, billingAlias, billingPrimary, "", 100, mar); err != nil {
		t.Fatal(err)
	}
	change := alice.approved(t, admin, "max", "change", 3)
	if err := cli.Deliver(change, billingAlias, billingPrimary, "", 300, apr); err != nil {
		t.Fatal(err)
	}
	s := alice.subscription(t, "exhausted")
	if len(s.Periods) != 3 || s.ExpiresAt != apr || s.Current == nil || s.Current.OrderID != first || s.Current.Plan.GB != 100 ||
		s.Periods[1].StartAt != feb || s.Periods[1].EndAt != mar || s.Periods[2].StartAt != mar || s.Periods[2].EndAt != apr {
		t.Fatal("renewal or plan change altered the original period or calendar")
	}
	if cli.SyncUsage(billingAlias, feb, 0, jan) == nil {
		t.Fatal("future usage accepted")
	}
	guest.at(feb)
	alice = guest.signedIn(t, "login", "alice")
	s = alice.subscription(t, "pending_sync")
	if s.UsedBytes != nil || s.SyncedAt != 0 || s.Current == nil || s.Current.OrderID != renew {
		t.Fatal("new month inherited usage or assumed a full quota")
	}
	if cli.SyncUsage(billingAlias, jan, 100<<30, feb-1) == nil {
		t.Fatal("stale period usage accepted")
	}
	if err := cli.SyncUsage(billingAlias, feb, 0, feb); err != nil {
		t.Fatal(err)
	}
	if got := alice.subscription(t, "active"); got.UsedBytes == nil || *got.UsedBytes != 0 {
		t.Fatal("verified zero did not survive JSON")
	}
	guest.at(mar)
	alice = guest.signedIn(t, "login", "alice")
	if err := cli.SyncUsage(billingAlias, mar, 150<<30, mar); err != nil {
		t.Fatal(err)
	}
	if got := alice.subscription(t, "active"); got.Current == nil || got.Current.OrderID != change || got.Current.Plan.GB != 300 {
		t.Fatal("plan change did not take effect at boundary")
	}
	guest.at(apr)
	alice = guest.signedIn(t, "login", "alice")
	if got := alice.subscription(t, "expired"); got.Current != nil || got.ExpiresAt != apr {
		t.Fatal("expired current period or missing expiry")
	}
	o := alice.order(t, "/orders", billingRequest("light", 1, 4), "pending")
	if o.Kind != "new" {
		t.Fatal("expired customer did not get a fresh application")
	}
	if cli.SyncUsage(billingAlias, mar, 200<<30, apr) == nil {
		t.Fatal("expired period accepted usage")
	}
	guest.at(billingAt("2027-05-04"))
	login := guest.request("/login", `{"email":"operator@example.test","password":"`+billingPassword+`","otp":"689396"}`)
	if login.Code != 200 {
		t.Fatal("operator login failed after expiry")
	}
	admin.cookies = login.Result().Cookies()
	admin.order(t, "/admin/orders/"+o.ID+"/review", billingApprove, "approved")
	if err := cli.Deliver(o.ID, billingAliasB, billingOther, "", 100, billingAt("2027-06-04")); err != nil {
		t.Fatal(err)
	}
	alice = guest.signedIn(t, "login", "alice")
	s = alice.subscription(t, "pending_sync")
	if s.Current == nil || s.Current.StartAt != billingAt("2027-05-04") || s.ExpiresAt != billingAt("2027-06-04") || s.UsedBytes != nil {
		t.Fatal("reactivation after expiry reused the previous anchor or usage")
	}
}

func TestBillingOperatorCanRecoverPeriod(t *testing.T) {
	guest := billingFixture(t)
	alice, admin := guest.signedIn(t, "register", "alice"), guest.signedIn(t, "admin", "operator")
	cli := guest.app
	verify := func(wantStart, wantEnd int64) {
		t.Helper()
		start, end, err := cli.CurrentPeriod(billingAlias)
		if (err != nil) != (wantStart == 0) || start != wantStart || end != wantEnd {
			t.Fatalf("period lookup: got [%d, %d), want [%d, %d)", start, end, wantStart, wantEnd)
		}
	}
	jan, feb, mar := billingAt("2027-01-31"), billingAt("2027-02-28"), billingAt("2027-03-31")
	verify(0, 0)
	first := alice.approved(t, admin, "light", "new", 1)
	if err := cli.Deliver(first, billingAlias, billingPrimary, "", 100, feb); err != nil {
		t.Fatal(err)
	}
	verify(jan, feb)
	if err := cli.SyncUsage(billingAlias, jan, 1, jan); err != nil {
		t.Fatal(err)
	}
	verify(jan, feb)
	guest.at(jan + 1)
	if err := cli.SyncUsage(billingAlias, jan, 100<<30, jan+1); err != nil {
		t.Fatal(err)
	}
	next := alice.approved(t, admin, "plus", "change", 2)
	if err := cli.Deliver(next, billingAlias, billingPrimary, "", 200, mar); err != nil {
		t.Fatal(err)
	}
	verify(jan, feb)
	guest.at(feb)
	verify(feb, mar)
	guest.at(mar)
	verify(0, 0)
}

// A suppressed state transition must not leave a committed credential, period
// or misleading audit event. Reopen the same database as an operator would.
func TestBillingInterruptedDeliveryRecovery(t *testing.T) {
	config := Config{Database: filepath.Join(t.TempDir(), "restart.db"), Key: [32]byte{1}, Origin: "http://localhost", DeliveryHost: "subscription.example:2096"}
	start, end := billingAt("2027-01-31"), billingAt("2027-02-28")
	open := func() billingClient {
		t.Helper()
		app, err := Open(config)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { app.Close() })
		client := billingClient{app: app}
		client.at(start)
		return client
	}
	web := open()
	alice, admin := web.signedIn(t, "register", "alice"), web.signedIn(t, "admin", "operator")
	id := alice.approved(t, admin, "light", "new", 1)
	operator := open()
	if _, err := operator.app.db.Exec(`CREATE TEMP TRIGGER pause_delivery BEFORE UPDATE OF status ON billing_orders
		WHEN NEW.status='delivered' BEGIN SELECT RAISE(IGNORE); END`); err != nil {
		t.Fatal(err)
	}
	if operator.app.Deliver(id, billingAlias, billingPrimary, "", 100, end) == nil {
		t.Fatal("delivery acknowledged a missing transition")
	}
	if err := operator.app.Close(); err != nil {
		t.Fatal(err)
	}
	for _, trigger := range []string{
		"BEFORE INSERT ON billing_periods BEGIN SELECT RAISE(IGNORE); END",
		"BEFORE INSERT ON audit_log WHEN NEW.action='order.deliver' BEGIN SELECT RAISE(ABORT,'audit unavailable'); END",
	} {
		attempt := open()
		if _, err := attempt.app.db.Exec("CREATE TEMP TRIGGER stop_delivery " + trigger); err != nil {
			t.Fatal(err)
		}
		if attempt.app.Deliver(id, billingAlias, billingPrimary, "", 100, end) == nil {
			t.Fatal("delivery acknowledged an incomplete write")
		}
		if err := attempt.app.Close(); err != nil {
			t.Fatal(err)
		}
	}
	for _, query := range []string{
		"SELECT count(*) FROM billing_profiles",
		"SELECT count(*) FROM billing_link_owners",
		"SELECT count(*) FROM billing_periods",
		"SELECT count(*) FROM audit_log WHERE action='order.deliver'",
	} {
		var n int
		if err := web.app.db.QueryRow(query).Scan(&n); err != nil || n != 0 {
			t.Fatal("partial delivery was committed")
		}
	}
	alice.order(t, "/orders", billingRequest("light", 1, 1), "approved")
	// Both clients may accept the same URL. Its owner must still be unique.
	retryA, retryB := open(), open()
	results := make(chan error, 2)
	for _, process := range []billingClient{retryA, retryB} {
		go func() { results <- process.app.Deliver(id, billingAlias, billingPrimary, billingPrimary, 100, end) }()
	}
	if (<-results == nil) == (<-results == nil) {
		t.Fatal("expected one delivery across two database connections")
	}
	fresh := open()
	from, to, err := fresh.app.CurrentPeriod(billingAlias)
	if err != nil || from != start || to != end {
		t.Fatal("could not recover the committed period after reopening")
	}
	if err := fresh.app.SyncUsage(billingAlias, from, 0, from); err != nil {
		t.Fatal(err)
	}
	var links struct{ URL, ClashURL string }
	alice.call(t, "/access", "{}", 200, &links)
	if links.URL != billingPrimary || links.ClashURL != billingPrimary {
		t.Fatal("recovered credentials changed")
	}
	// Verify a copied snapshot in isolation, including the ciphertext, usage,
	// original owner and the one-delivery guarantee.
	config.Database = filepath.Join(t.TempDir(), "isolated-restore.db")
	if err := fresh.app.Snapshot(config.Database); err != nil {
		t.Fatal(err)
	}
	restored := open()
	if err := restored.app.Check(); err != nil {
		t.Fatal(err)
	}
	owner := restored.signedIn(t, "login", "alice")
	s := owner.subscription(t, "active")
	if len(s.Periods) != 1 || s.UsedBytes == nil || *s.UsedBytes != 0 {
		t.Fatal("snapshot lost period or usage")
	}
	links.URL, links.ClashURL = "", ""
	owner.call(t, "/access", "{}", 200, &links)
	if links.URL != billingPrimary || links.ClashURL != billingPrimary {
		t.Fatal("snapshot lost encrypted credentials")
	}
	if restored.app.Deliver(id, billingAlias, billingPrimary, billingPrimary, 100, end) == nil {
		t.Fatal("restored order was delivered twice")
	}
}
