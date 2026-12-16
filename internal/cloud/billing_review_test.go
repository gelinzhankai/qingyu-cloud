package cloud

import (
	"encoding/json"
	"fmt"
	"net/url"
	"reflect"
	"testing"
)

func TestBillingDeliveryPreview(t *testing.T) {
	guest := billingFixture(t)
	alice, admin := guest.signedIn(t, "register", "alice"), guest.signedIn(t, "admin", "operator")
	app := guest.app
	totalWrites := func() int64 {
		t.Helper()
		var n int64
		if err := app.db.QueryRow("SELECT total_changes()").Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	verify := func(id string, from, to int64, gb int, profile string) {
		t.Helper()
		before := totalWrites()
		value, err := app.DeliveryPreview(id)
		if totalWrites() != before {
			t.Fatal("delivery preview modified the database")
		}
		if from == 0 {
			if err == nil {
				t.Fatal("preview accepted a missing or unapproved order")
			}
			return
		}
		if err != nil {
			t.Fatal(err)
		}
		raw, marshalErr := json.Marshal(value)
		var fields map[string]any
		if marshalErr != nil || json.Unmarshal(raw, &fields) != nil {
			t.Fatal("preview was not JSON")
		}
		want := map[string]any{"orderId": id, "startAt": float64(from), "endAt": float64(to), "gb": float64(gb), "reuseProfile": profile != ""}
		if profile != "" {
			want["profileId"] = profile
		}
		if !reflect.DeepEqual(fields, want) {
			t.Fatal("incorrect delivery terms or extra private information")
		}
	}
	jan, feb, mar, apr := billingAt("2027-01-31"), billingAt("2027-02-28"), billingAt("2027-03-31"), billingAt("2027-04-30")
	verify("missing", 0, 0, 0, "")
	first := alice.order(t, "/orders", billingRequest("light", 1, 1), "pending")
	verify(first.ID, 0, 0, 0, "")
	admin.order(t, "/admin/orders/"+first.ID+"/review", billingApprove, "approved")
	admin.call(t, "/admin/plans/light", `{"name":"新版","gb":200,"priceFen":3900,"version":1,"active":true}`, 200, nil)
	verify(first.ID, jan, feb, 100, "")
	if err := app.Deliver(first.ID, billingAlias, billingPrimary, "", 100, feb); err != nil {
		t.Fatal(err)
	}
	verify(first.ID, 0, 0, 0, "")
	change := alice.approved(t, admin, "plus", "change", 2)
	verify(change, feb, mar, 200, billingAlias)
	if err := app.Deliver(change, billingAlias, billingPrimary, "", 200, mar); err != nil {
		t.Fatal(err)
	}
	next := alice.approved(t, admin, "plus", "renew", 3)
	verify(next, mar, apr, 200, billingAlias)
	// The approval was not fulfilled before the purchased service expired.
	guest.at(billingAt("2027-04-08"))
	verify(next, billingAt("2027-04-08"), billingAt("2027-05-08"), 200, "")
	if app.Deliver(next, billingAlias, billingPrimary, "", 200, apr) == nil {
		t.Fatal("stale preview overrode the current calendar")
	}
	if err := app.Deliver(next, billingAliasB, billingOther, "", 200, billingAt("2027-05-08")); err != nil {
		t.Fatal(err)
	}
}

func TestBillingOrderPagination(t *testing.T) {
	guest := billingFixture(t)
	alice, bob := guest.signedIn(t, "register", "alice"), guest.signedIn(t, "register", "bob")
	admin := guest.signedIn(t, "admin", "operator")
	oldest := bob.order(t, "/orders", billingRequest("light", 1, 1), "pending")
	// The two time groups are inserted out of chronological order. Each group
	// contains ties, and the larger group straddles a page boundary.
	start := billingAt("2027-01-31")
	_, err := guest.app.db.Exec(`
		WITH RECURSIVE seq(n) AS (VALUES (1) UNION ALL SELECT n+1 FROM seq WHERE n<200)
		INSERT INTO billing_orders
		(id,user_id,request_id,plan_id,plan_name,gb,price_fen,plan_version,kind,status,created_at,updated_at)
		SELECT printf('%032x',201-n),u.id,printf('00000000-0000-4000-a000-%012d',n),
			'light','轻享',100,2900,1,'new','cancelled',?+CASE WHEN n<=50 THEN 2 ELSE 1 END,?+3
		FROM seq JOIN users u ON u.email='alice@example.test' ORDER BY n`, start, start)
	if err != nil {
		t.Fatal(err)
	}
	guest.at(start + 3)
	page := func(client billingClient, path, cursor string, n int, more bool) ([]billingTestOrder, string) {
		t.Helper()
		if cursor != "" {
			path += "?before=" + url.QueryEscape(cursor)
		}
		var reply struct {
			Orders     []billingTestOrder
			NextCursor *string
		}
		client.call(t, path, "", 200, &reply)
		if len(reply.Orders) != n || reply.NextCursor == nil || (*reply.NextCursor != "") != more {
			t.Fatalf("expected %d orders and more=%t, got %d", n, more, len(reply.Orders))
		}
		return reply.Orders, *reply.NextCursor
	}
	firstUser, uc := page(alice, "/orders", "", 100, true)
	firstAdmin, ac := page(admin, "/admin/orders", "", 100, true)
	bob.call(t, "/orders?before="+url.QueryEscape(uc), "", 400, nil)
	alice.call(t, "/orders?before="+url.QueryEscape(ac), "", 400, nil)
	admin.call(t, "/admin/orders?before="+url.QueryEscape(uc), "", 400, nil)
	alice.call(t, "/orders?before="+url.QueryEscape(uc+"x"), "", 400, nil)
	alice.call(t, "/orders?before="+url.QueryEscape(uc)+"&before="+url.QueryEscape(uc), "", 400, nil)
	newest := alice.order(t, "/orders", billingRequest("max", 1, 201), "pending")
	secondUser, _ := page(alice, "/orders", uc, 100, false)
	secondAdmin, last := page(admin, "/admin/orders", ac, 100, true)
	lastAdmin, _ := page(admin, "/admin/orders", last, 1, false)
	if lastAdmin[0].ID != oldest.ID || lastAdmin[0].Status != "pending" || lastAdmin[0].Email != "bob@example.test" {
		t.Fatal("old pending request was unreachable")
	}
	userRows := append(firstUser, secondUser...)
	adminRows := append(firstAdmin, secondAdmin...)
	for i := range 200 {
		want := 151 + i
		if i >= 50 {
			want = i - 49
		}
		if userRows[i].ID != fmt.Sprintf("%032x", want) || userRows[i].ID != adminRows[i].ID ||
			userRows[i].Email != "" || userRows[i].UserID != "" || adminRows[i].Email != "alice@example.test" {
			t.Fatalf("missing, duplicated, out of order or unscoped result at %d", i)
		}
	}
	refreshed, _ := page(alice, "/orders", "", 100, true)
	if refreshed[0].ID != newest.ID {
		t.Fatal("refresh lost the latest application")
	}
}

func TestBillingUnavailableHostDisablesAccess(t *testing.T) {
	guest := billingFixture(t)
	alice, admin := guest.signedIn(t, "register", "alice"), guest.signedIn(t, "admin", "operator")
	app := guest.app
	id := alice.approved(t, admin, "light", "new", 1)
	if err := app.Deliver(id, billingAlias, billingPrimary, billingClash, 100, billingAt("2027-02-28")); err != nil {
		t.Fatal(err)
	}
	start := billingAt("2027-01-31")
	if err := app.SyncUsage(billingAlias, start, 42, start); err != nil {
		t.Fatal(err)
	}
	for _, host := range []string{"", "subscription.example", "subscription.example:8443", "another.example:2096"} {
		app.deliveryHost = host
		s := alice.subscription(t, "pending_sync")
		if s.Current == nil || s.UsedBytes == nil || *s.UsedBytes != 42 || s.SyncedAt != start {
			t.Fatal("a configuration mismatch erased verified usage")
		}
	}
	app.deliveryHost = "SUBSCRIPTION.EXAMPLE:2096"
	alice.subscription(t, "active")
	alice.call(t, "/access", "{}", 200, nil)
}
