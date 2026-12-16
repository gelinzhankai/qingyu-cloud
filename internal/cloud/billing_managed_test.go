package cloud

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func managedFetch(app *App, method, path string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, app.origin+path, nil)
	rr := httptest.NewRecorder()
	app.Handler().ServeHTTP(rr, r)
	return rr
}

const (
	managedRawFirst   = "ZXhhbXBsZS1maXJzdA==\r\n"
	managedClashFirst = "proxies: []\n# fixture-first\r\n"
	managedRawNext    = "ZXhhbXBsZS1uZXh0\n"
	managedClashNext  = "proxies: []\n# fixture-next\n"
	managedThirdAlias = "qy-00223344556677889900"
)

func managedPaths(t *testing.T, c billingClient) billingLinks {
	t.Helper()
	var out billingLinks
	c.call(t, "/access", "{}", 200, &out)
	if out.URL == out.ClashURL {
		t.Fatal("raw and Clash endpoints shared a bearer")
	}
	for _, link := range []*string{&out.URL, &out.ClashURL} {
		p, ok := strings.CutPrefix(*link, c.app.origin)
		if !ok || !regexp.MustCompile(`^/feed/[0-9a-f]{64}$`).MatchString(p) {
			t.Fatal("invalid stable feed path")
		}
		*link = p
	}
	return out
}

func checkManagedFeeds(t *testing.T, app *App, paths billingLinks, raw, clash string, gb int, used, end int64) {
	t.Helper()
	for path, want := range map[string]string{paths.URL: raw, paths.ClashURL: clash} {
		rr := managedFetch(app, "GET", path)
		h := rr.Header()
		metadata := fmt.Sprintf("upload=0; download=%d; total=%d; expire=%d", used, int64(gb)<<30, end)
		if rr.Code != 200 || rr.Body.String() != want || h.Get("Cache-Control") != "no-store" || h.Get("Location") != "" ||
			h.Get("Subscription-Userinfo") != metadata || h.Get("X-Content-Type-Options") != "nosniff" ||
			strings.HasPrefix(h.Get("Content-Type"), "text/html") || h.Get("Set-Cookie") != "" {
			t.Fatalf("unexpected managed feed or metadata, status=%d", rr.Code)
		}
	}
}

func TestBillingManagedIsolatedPeriods(t *testing.T) {
	g := billingFixture(t)
	alice, admin := g.signedIn(t, "register", "alice"), g.signedIn(t, "admin", "operator")
	app, cli := g.app, g.app
	app.deliveryHost = ""
	jan, feb, mar := billingAt("2027-01-31"), billingAt("2027-02-28"), billingAt("2027-03-31")
	order := alice.approved(t, admin, "light", "new", 1)
	first := func() error {
		return cli.DeliverManaged(order, billingAlias, 100, feb, []byte(managedRawFirst), []byte(managedClashFirst))
	}
	if err := first(); err != nil {
		t.Fatal(err)
	}
	if first() == nil {
		t.Fatal("repeated delivery")
	}
	alice.subscription(t, "pending_sync")
	if err := app.SyncUsage(billingAlias, jan, 25, jan); err != nil {
		t.Fatal(err)
	}
	paths := managedPaths(t, alice)
	checkManagedFeeds(t, app, paths, managedRawFirst, managedClashFirst, 100, 25, feb)
	next := alice.approved(t, admin, "max", "change", 2)
	p, err := app.DeliveryPreview(next)
	if err != nil || p.ReuseProfile || p.ProfileID != "" || p.StartAt != feb || p.EndAt != mar || p.GB != 300 {
		t.Fatal("managed renewal must reserve a new profile for the exact next period")
	}
	if cli.DeliverManaged(next, billingAlias, 300, mar, []byte(managedRawNext), []byte(managedClashNext)) == nil {
		t.Fatal("reused last month's profile")
	}
	if err := cli.DeliverManaged(next, billingAliasB, 300, mar, []byte(managedRawNext), []byte(managedClashNext)); err != nil {
		t.Fatal(err)
	}
	if app.SyncUsage(billingAliasB, feb, 0, jan) == nil {
		t.Fatal("future usage accepted")
	}
	if s := alice.subscription(t, "active"); s.Current.OrderID != order || s.Current.Plan.GB != 100 || *s.UsedBytes != 25 {
		t.Fatal("advance reservation replaced this month's entitlement")
	}
	if managedPaths(t, alice) != paths {
		t.Fatal("advance reservation rotated the active endpoints")
	}
	checkManagedFeeds(t, app, paths, managedRawFirst, managedClashFirst, 100, 25, feb)
	if err := app.DisableManaged(billingAlias); err != nil {
		t.Fatal(err)
	}
	assertFeedDenied(t, managedFetch(app, "GET", paths.URL))
	g.at(feb)
	alice = g.signedIn(t, "login", "alice")
	alice.subscription(t, "pending_sync")
	assertFeedDenied(t, managedFetch(app, "GET", paths.URL))
	if app.SyncUsage(billingAlias, jan, 30, feb-1) == nil {
		t.Fatal("old account still active")
	}
	if err := app.SyncUsage(billingAliasB, feb, 0, feb); err != nil {
		t.Fatal(err)
	}
	if managedPaths(t, alice) != paths {
		t.Fatal("continuous renewal rotated feed URLs")
	}
	checkManagedFeeds(t, app, paths, managedRawNext, managedClashNext, 300, 0, mar)
	g.at(mar)
	alice = g.signedIn(t, "login", "alice")
	alice.subscription(t, "expired")
	assertFeedDenied(t, managedFetch(app, "GET", paths.ClashURL))
	g.at(billingAt("2027-05-04"))
	login := g.request("/login", `{"email":"operator@example.test","password":"`+billingPassword+`","otp":"689396"}`)
	if login.Code != 200 {
		t.Fatal("operator login failed")
	}
	admin.cookies = login.Result().Cookies()
	alice = g.signedIn(t, "login", "alice")
	again := alice.approved(t, admin, "plus", "new", 3)
	may, june := billingAt("2027-05-04"), billingAt("2027-06-04")
	if err := cli.DeliverManaged(again, managedThirdAlias, 200, june, []byte("cmVhY3RpdmF0ZWQ="), []byte("proxies: []\n# again")); err != nil {
		t.Fatal(err)
	}
	if err := app.SyncUsage(managedThirdAlias, may, 7, may); err != nil {
		t.Fatal(err)
	}
	newPaths := managedPaths(t, alice)
	if paths.URL == newPaths.URL || paths.ClashURL == newPaths.ClashURL {
		t.Fatal("reactivation reused expired token")
	}
	assertFeedDenied(t, managedFetch(app, "GET", paths.URL))
	assertFeedDenied(t, managedFetch(app, "GET", paths.ClashURL))
	checkManagedFeeds(t, app, newPaths, "cmVhY3RpdmF0ZWQ=", "proxies: []\n# again", 200, 7, june)
}

func TestBillingManagedMigrationKeepsManualService(t *testing.T) {
	g := billingFixture(t)
	alice, admin := g.signedIn(t, "register", "alice"), g.signedIn(t, "admin", "operator")
	start := billingAt("2027-01-31")
	id := alice.approved(t, admin, "light", "new", 1)
	if err := g.app.Deliver(id, billingAlias, billingPrimary, billingClash, 100, billingAt("2027-02-28")); err != nil {
		t.Fatal(err)
	}
	if err := g.app.SyncUsage(billingAlias, start, 10, start); err != nil {
		t.Fatal(err)
	}

	// Recreate the immediately preceding schema in a throwaway snapshot which
	// only has one legacy order. Reopening it exercises the actual upgrade.
	path := filepath.Join(t.TempDir(), "legacy.db")
	if err := g.app.Snapshot(path); err != nil {
		t.Fatal(err)
	}
	old, err := connectStore(path, false)
	if err != nil {
		t.Fatal(err)
	}
	defer old.Close()
	if _, err := old.Exec(`DROP TABLE billing_managed_profiles;
		DROP TABLE billing_managed_feeds;
		DELETE FROM schema_log WHERE file='04_managed.sql'`); err != nil {
		t.Fatal(err)
	}
	if err := old.Close(); err != nil {
		t.Fatal(err)
	}
	updated, err := OpenExisting(Config{Database: path, Origin: g.app.origin, Key: g.app.key, DeliveryHost: g.app.deliveryHost})
	if err != nil {
		t.Fatal(err)
	}
	defer updated.Close()
	if err := updated.Check(); err != nil {
		t.Fatal(err)
	}
	client := billingClient{app: updated, cookies: alice.cookies}
	client.at(start + 601)
	if s := client.subscription(t, "active"); s.Current == nil || s.Current.OrderID != id || s.UsedBytes == nil || *s.UsedBytes != 10 || s.Disabled || s.MeterExpiresAt != 0 {
		t.Fatal("migration changed prior terms or accounting")
	}
	var links billingLinks
	client.call(t, "/access", "{}", 200, &links)
	if links.URL != billingPrimary || links.ClashURL != billingClash {
		t.Fatal("migration changed an existing private link")
	}
}

func TestBillingManagedUsageStopAndAudit(t *testing.T) {
	g := billingFixture(t)
	alice, bob, admin := g.signedIn(t, "register", "alice"), g.signedIn(t, "register", "bob"), g.signedIn(t, "admin", "operator")
	app, cli := g.app, g.app
	from, end := billingAt("2027-01-31"), billingAt("2027-02-28")
	id := alice.approved(t, admin, "light", "new", 1)
	idB := bob.approved(t, admin, "light", "new", 1)
	if err := cli.DeliverManaged(id, billingAlias, 100, end, []byte(managedRawFirst), []byte(managedClashFirst)); err != nil {
		t.Fatal(err)
	}
	if cli.DeliverManaged(idB, billingAlias, 100, end, []byte(managedRawNext), []byte(managedClashNext)) == nil {
		t.Fatal("cross-account profile reuse")
	}
	if err := cli.DeliverManaged(idB, billingAliasB, 100, end, []byte(managedRawNext), []byte(managedClashNext)); err != nil {
		t.Fatal(err)
	}
	if err := app.SyncUsage(billingAlias, from, 0, from); err != nil {
		t.Fatal(err)
	}
	paths := managedPaths(t, alice)
	bob.subscription(t, "pending_sync")
	if err := app.SyncUsage(billingAliasB, from, 5, from); err != nil {
		t.Fatal(err)
	}
	bpaths := managedPaths(t, bob)
	if paths.URL == bpaths.URL || paths.ClashURL == bpaths.ClashURL {
		t.Fatal("two accounts share feeds")
	}
	checkManagedFeeds(t, app, paths, managedRawFirst, managedClashFirst, 100, 0, end)
	checkManagedFeeds(t, app, bpaths, managedRawNext, managedClashNext, 100, 5, end)
	for _, method := range []string{"HEAD", "POST", "DELETE", "PUT", "OPTIONS"} {
		assertFeedDenied(t, managedFetch(app, method, paths.URL))
	}
	for _, path := range []string{paths.URL + "?format=clash", paths.URL + "/", strings.Replace(paths.URL, "/feed/", "/feed//", 1), paths.URL + "#bad"} {
		assertFeedDenied(t, managedFetch(app, "GET", path))
	}
	g.at(from + 600)
	if s := alice.subscription(t, "active"); s.Disabled || s.MeterExpiresAt != from+601 {
		t.Error("missing first invalid second at the ten-minute boundary")
	}
	checkManagedFeeds(t, app, paths, managedRawFirst, managedClashFirst, 100, 0, end)
	g.at(from + 601)
	s := alice.subscription(t, "pending_sync")
	if s.UsedBytes == nil || *s.UsedBytes != 0 || s.SyncedAt != from || s.Disabled || s.MeterExpiresAt != from+601 {
		t.Fatal("stale observation lost its timestamp")
	}
	assertFeedDenied(t, managedFetch(app, "GET", paths.URL))
	for i := int64(1); i <= 3; i++ {
		g.at(from + 601 + i)
		if err := app.SyncUsage(billingAlias, from, i, from+601+i); err != nil {
			t.Fatal(err)
		}
	}
	checkManagedFeeds(t, app, paths, managedRawFirst, managedClashFirst, 100, 3, end)
	for i := int64(0); i < 2; i++ {
		g.at(from + 605 + i)
		if err := app.SyncUsage(billingAlias, from, 100<<30+i, from+605+i); err != nil {
			t.Fatal(err)
		}
	}
	alice.subscription(t, "exhausted")
	assertFeedDenied(t, managedFetch(app, "GET", paths.ClashURL))
	if err := app.SyncUsage(billingAliasB, from, 9, from+606); err != nil {
		t.Fatal(err)
	}
	if err := cli.DisableManaged(billingAliasB); err != nil {
		t.Fatal(err)
	}
	if err := cli.DisableManaged(billingAliasB); err != nil {
		t.Fatal("disable cannot be retried")
	}
	if s := bob.subscription(t, "pending_sync"); !s.Disabled || s.UsedBytes == nil || *s.UsedBytes != 9 || s.SyncedAt != from+606 {
		t.Fatal("permanent stop missing or last reading unavailable")
	}
	assertFeedDenied(t, managedFetch(app, "GET", bpaths.URL))
	g.at(from + 607)
	if app.SyncUsage(billingAliasB, from, 12, from+607) == nil {
		t.Fatal("disabled profile accepted a fresh reading")
	}
	for _, tc := range []struct {
		action, id string
		n          int
	}{{"usage.sync", id, 2}, {"usage.sync", idB, 1}, {"subscription.disable", idB, 1}} {
		var n int
		if err := app.db.QueryRow("SELECT count(*) FROM audit_log WHERE action=? AND target=?", tc.action, tc.id).Scan(&n); err != nil || n != tc.n {
			t.Errorf("%s: got %d records, want %d", tc.action, n, tc.n)
		}
	}
}

func TestBillingManagedRejectsIncompatibleModesAndInputs(t *testing.T) {
	g := billingFixture(t)
	alice, bob, admin := g.signedIn(t, "register", "alice"), g.signedIn(t, "register", "bob"), g.signedIn(t, "admin", "operator")
	app, cli := g.app, g.app
	first := alice.order(t, "/orders", billingRequest("light", 1, 1), "pending")
	feb, mar := billingAt("2027-02-28"), billingAt("2027-03-31")
	raw, clash := []byte(managedRawFirst), []byte(managedClashFirst)
	if cli.DeliverManaged(first.ID, billingAlias, 100, feb, raw, clash) == nil {
		t.Fatal("unapproved delivery")
	}
	admin.order(t, "/admin/orders/"+first.ID+"/review", billingApprove, "approved")
	huge := bytes.Repeat([]byte("a"), 20*1024+1)
	for i, bad := range []struct {
		alias      string
		gb         int
		end        int64
		raw, clash []byte
	}{
		{"not-independent", 100, feb, raw, clash}, {billingAlias, 200, feb, raw, clash},
		{billingAlias, 100, feb - 301, raw, clash}, {billingAlias, 100, feb + 301, raw, clash},
		{billingAlias, 100, feb, huge, clash}, {billingAlias, 100, feb, raw, huge},
		{billingAlias, 100, feb, nil, clash}, {billingAlias, 100, feb, raw, nil},
		{billingAlias, 100, feb, []byte("<html>not subscription</html>"), clash},
		{billingAlias, 100, feb, raw, []byte(" \n<!DOCTYPE HTML>")},
	} {
		if cli.DeliverManaged(first.ID, bad.alias, bad.gb, bad.end, bad.raw, bad.clash) == nil {
			t.Fatalf("bad delivery %d accepted", i)
		}
	}
	if err := cli.DeliverManaged(first.ID, billingAlias, 100, feb, raw, clash); err != nil {
		t.Fatal(err)
	}
	second := alice.approved(t, admin, "plus", "change", 2)
	if app.Deliver(second, billingAliasB, billingPrimary, "", 200, mar) == nil {
		t.Fatal("ordinary delivery took a managed chain")
	}
	ordinary := bob.approved(t, admin, "light", "new", 1)
	if err := app.Deliver(ordinary, billingAliasB, billingPrimary, "", 100, feb); err != nil {
		t.Fatal(err)
	}
	next := bob.approved(t, admin, "plus", "change", 2)
	if cli.DeliverManaged(next, managedThirdAlias, 200, mar, raw, clash) == nil || cli.DisableManaged(billingAliasB) == nil {
		t.Fatal("managed operation changed ordinary delivery")
	}
	data, _ := json.Marshal(alice.subscription(t, "pending_sync"))
	if strings.Contains(string(data), billingAlias) {
		t.Fatal("private alias in subscription metadata")
	}
	g.at(billingAt("2027-06-01"))
	if app.Deliver(second, managedThirdAlias, billingOther, "", 200, billingAt("2027-07-01")) == nil ||
		cli.DeliverManaged(next, managedThirdAlias, 200, billingAt("2027-07-01"), []byte(managedRawNext), []byte(managedClashNext)) == nil {
		t.Fatal("expiry switched an existing customer to another delivery mode")
	}
}

func TestBillingManagedContentOwnership(t *testing.T) {
	g := billingFixture(t)
	alice, bob, admin := g.signedIn(t, "register", "alice"), g.signedIn(t, "register", "bob"), g.signedIn(t, "admin", "operator")
	app := g.app
	order := alice.approved(t, admin, "light", "new", 1)
	orderB := bob.approved(t, admin, "light", "new", 1)
	end := billingAt("2027-02-28")
	if err := app.DeliverManaged(order, billingAlias, 100, end, []byte(managedRawFirst), []byte(managedClashFirst)); err != nil {
		t.Fatal(err)
	}
	for i, pair := range [][2]string{
		{managedRawFirst, managedClashNext}, {managedRawNext, managedClashFirst},
		{managedClashFirst, managedClashNext}, {managedRawNext, managedRawFirst},
		{managedRawNext, managedRawNext},
	} {
		if app.DeliverManaged(orderB, billingAliasB, 100, end, []byte(pair[0]), []byte(pair[1])) == nil {
			t.Fatalf("copied response content accepted in case %d", i)
		}
	}
	if err := app.DeliverManaged(orderB, billingAliasB, 100, end, []byte(managedRawNext), []byte(managedClashNext)); err != nil {
		t.Fatal(err)
	}
}

func TestBillingManagedEncryptedSnapshotAndRevocation(t *testing.T) {
	g := billingFixture(t)
	alice, bob, admin := g.signedIn(t, "register", "alice"), g.signedIn(t, "register", "bob"), g.signedIn(t, "admin", "operator")
	app := g.app
	start, end := billingAt("2027-01-31"), billingAt("2027-02-28")
	first := alice.approved(t, admin, "light", "new", 1)
	next := bob.approved(t, admin, "light", "new", 1)
	if err := app.DeliverManaged(first, billingAlias, 100, end, []byte(managedRawFirst), []byte(managedClashFirst)); err != nil {
		t.Fatal(err)
	}
	if err := app.DeliverManaged(next, billingAliasB, 100, end, []byte(managedRawNext), []byte(managedClashNext)); err != nil {
		t.Fatal(err)
	}
	for _, alias := range []string{billingAlias, billingAliasB} {
		if err := app.SyncUsage(alias, start, 7, start); err != nil {
			t.Fatal(err)
		}
	}
	paths := managedPaths(t, alice)
	backup := filepath.Join(t.TempDir(), "managed.db")
	if err := app.Snapshot(backup); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(backup)
	if err != nil {
		t.Fatal(err)
	}
	for _, sensitive := range []string{strings.TrimPrefix(paths.URL, "/feed/"), strings.TrimPrefix(paths.ClashURL, "/feed/"),
		managedRawFirst, managedClashFirst, base64.StdEncoding.EncodeToString([]byte(managedRawFirst)), base64.StdEncoding.EncodeToString([]byte(managedClashFirst))} {
		if bytes.Contains(data, []byte(sensitive)) {
			t.Fatal("credential material was present in a plaintext snapshot")
		}
		for _, rr := range []*httptest.ResponseRecorder{alice.request("/subscription", ""), admin.request("/admin/orders", ""), admin.request("/admin/audit", "")} {
			if rr.Code != 200 || strings.Contains(rr.Body.String(), sensitive) {
				t.Fatal("credential disclosed through metadata or audit")
			}
		}
	}
	restored, err := OpenExisting(Config{Database: backup, Key: app.key, Origin: "https://store.example"})
	if err != nil {
		t.Fatal(err)
	}
	defer restored.Close()
	client := billingClient{app: restored}
	client.at(start)
	client = client.signedIn(t, "login", "alice")
	if managedPaths(t, client) != paths {
		t.Fatal("restore changed bearer tokens")
	}
	checkManagedFeeds(t, restored, paths, managedRawFirst, managedClashFirst, 100, 7, end)
	// Swapping encrypted data or token records cannot transfer ownership.
	if _, err := app.db.Exec(`UPDATE billing_profiles SET sealed_links=(SELECT sealed_links FROM billing_profiles WHERE profile_id=?) WHERE profile_id=?`, billingAliasB, billingAlias); err != nil {
		t.Fatal(err)
	}
	alice.subscription(t, "pending_sync")
	assertFeedDenied(t, managedFetch(app, "GET", paths.URL))
	if _, err := restored.db.Exec(`UPDATE billing_managed_feeds SET sealed_tokens=(SELECT sealed_tokens FROM billing_managed_feeds WHERE user_id=(SELECT user_id FROM billing_profiles WHERE profile_id=?)) WHERE user_id=(SELECT user_id FROM billing_profiles WHERE profile_id=?)`, billingAliasB, billingAlias); err != nil {
		t.Fatal(err)
	}
	client.subscription(t, "pending_sync")
	assertFeedDenied(t, managedFetch(restored, "GET", paths.ClashURL))
}

func TestBillingManagedNoReadingStopAndPeriodLimit(t *testing.T) {
	g := billingFixture(t)
	alice, bob, admin := g.signedIn(t, "register", "alice"), g.signedIn(t, "register", "bob"), g.signedIn(t, "admin", "operator")
	start, end := billingAt("2027-01-31"), billingAt("2027-02-28")
	if err := g.app.DeliverManaged(alice.approved(t, admin, "light", "new", 1), billingAlias, 100, end, []byte(managedRawFirst), []byte(managedClashFirst)); err != nil {
		t.Fatal(err)
	}
	if err := g.app.DeliverManaged(bob.approved(t, admin, "light", "new", 1), billingAliasB, 100, end, []byte(managedRawNext), []byte(managedClashNext)); err != nil {
		t.Fatal(err)
	}
	if err := g.app.DisableManaged(billingAlias); err != nil {
		t.Fatal(err)
	}
	if s := alice.subscription(t, "pending_sync"); !s.Disabled || s.UsedBytes != nil || s.MeterExpiresAt != 0 {
		t.Error("permanent stop without a sample not reported")
	}
	g.at(end - 10)
	bob = g.signedIn(t, "login", "bob")
	if err := g.app.SyncUsage(billingAliasB, start, 500, end-10); err != nil {
		t.Fatal(err)
	}
	if s := bob.subscription(t, "active"); s.MeterExpiresAt != end || s.Disabled {
		t.Error("meter deadline must not extend beyond the current term")
	}
	g.at(end)
	if s := bob.subscription(t, "expired"); s.Disabled || s.MeterExpiresAt != 0 {
		t.Fatal("old meter deadline attached to expired term")
	}
}

func TestBillingManagedAtomicDeliveryAndFeedLimit(t *testing.T) {
	g := billingFixture(t)
	alice, admin := g.signedIn(t, "register", "alice"), g.signedIn(t, "admin", "operator")
	app := g.app
	id := alice.approved(t, admin, "light", "new", 1)
	start, end := billingAt("2027-01-31"), billingAt("2027-02-28")
	deliver := func() error {
		return app.DeliverManaged(id, billingAlias, 100, end, []byte(managedRawFirst), []byte(managedClashFirst))
	}
	if _, err := app.db.Exec(`CREATE TEMP TRIGGER break_managed BEFORE INSERT ON billing_managed_profiles BEGIN SELECT RAISE(IGNORE); END`); err != nil {
		t.Fatal(err)
	}
	if deliver() == nil {
		t.Fatal("incomplete managed delivery acknowledged")
	}
	if _, err := app.db.Exec("DROP TRIGGER break_managed"); err != nil {
		t.Fatal(err)
	}
	for _, table := range []string{"billing_profiles", "billing_periods", "billing_managed_feeds", "billing_managed_profiles", "billing_link_owners"} {
		var n int
		if err := app.db.QueryRow("SELECT count(*) FROM " + table).Scan(&n); err != nil || n != 0 {
			t.Fatal("partial delivery survived rollback")
		}
	}
	results := make(chan error, 6)
	for range cap(results) {
		go func() { results <- deliver() }()
	}
	success := 0
	for range cap(results) {
		if <-results == nil {
			success++
		}
	}
	if success != 1 {
		t.Fatalf("successful deliveries %d", success)
	}
	if err := app.SyncUsage(billingAlias, start, 0, start); err != nil {
		t.Fatal(err)
	}
	paths := managedPaths(t, alice)
	for range 60 {
		if rr := managedFetch(app, "GET", paths.URL); rr.Code != 200 {
			t.Fatal("valid request unexpectedly denied")
		}
	}
	assertFeedDenied(t, managedFetch(app, "GET", paths.URL))
	g.at(start + 60)
	checkManagedFeeds(t, app, paths, managedRawFirst, managedClashFirst, 100, 0, end)
}

func assertFeedDenied(t *testing.T, rr *httptest.ResponseRecorder) {
	t.Helper()
	if rr.Code != 404 || rr.Header().Get("Cache-Control") != "no-store" || rr.Header().Get("Location") != "" ||
		rr.Header().Get("Subscription-Userinfo") != "" || rr.Header().Get("Content-Type") != "text/plain; charset=utf-8" ||
		rr.Body.String() != "404 page not found\n" {
		t.Fatalf("unexpected denial, status %d", rr.Code)
	}
}

func TestBillingManagedInvalidFeedRoutes(t *testing.T) {
	app := billingFixture(t).app
	token := strings.Repeat("a", 64)
	for _, path := range []string{"/feed", "/feed/", "/feed//" + token, "/feed/../" + token, "//feed/" + token, "/other/../feed/" + token,
		"/feed/%2e%2e/" + token, "/feed/short", "/feed/" + token + "/extra", "/feed/" + token} {
		for _, method := range []string{"GET", "HEAD", "POST", "PUT", "DELETE", "OPTIONS"} {
			assertFeedDenied(t, managedFetch(app, method, path))
		}
	}
}
