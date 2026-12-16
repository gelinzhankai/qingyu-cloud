package cloud

import "testing"

const failedFulfillment = `{"decision":"return","note":"供给不足，暂时无法开通"}`

func TestBillingReturnBeforeDelivery(t *testing.T) {
	guest := billingFixture(t)
	buyer, admin := guest.signedIn(t, "register", "customer"), guest.signedIn(t, "admin", "operator")
	first := buyer.order(t, "/orders", billingRequest("light", 1, 51), "pending")
	path := "/admin/orders/" + first.ID + "/review"
	admin.call(t, path, failedFulfillment, 409, nil)
	admin.order(t, path, billingApprove, "approved")
	buyer.call(t, path, failedFulfillment, 403, nil)
	admin.call(t, path, `{"decision":"reject","note":"来自过期窗口的审核"}`, 409, nil)
	for _, bad := range []string{`{"decision":"return"}`, `{"decision":"return","note":"  ！ "}`} {
		admin.call(t, path, bad, 400, nil)
	}
	failed := admin.order(t, path, failedFulfillment, "rejected")
	if failed.Note != "供给不足，暂时无法开通" {
		t.Fatal("customer reason missing")
	}
	admin.call(t, path, failedFulfillment, 409, nil)
	var n int
	if guest.app.db.QueryRow("SELECT count(*) FROM audit_log WHERE action='order.return' AND target=?", first.ID).Scan(&n) != nil || n != 1 {
		t.Fatal("missing audit record")
	}
	if _, err := guest.app.DeliveryPreview(first.ID); err == nil {
		t.Fatal("returned order is deliverable")
	}
	if guest.app.Deliver(first.ID, billingAlias, billingPrimary, "", 100, billingAt("2027-02-28")) == nil {
		t.Fatal("returned order delivered")
	}
	next := buyer.approved(t, admin, "light", "new", 52)
	if err := guest.app.Deliver(next, billingAlias, billingPrimary, "", 100, billingAt("2027-02-28")); err != nil {
		t.Fatal(err)
	}
	admin.call(t, "/admin/orders/"+next+"/review", failedFulfillment, 409, nil)
}

func TestBillingReturnRacesDelivery(t *testing.T) {
	guest := billingFixture(t)
	buyer, admin := guest.signedIn(t, "register", "customer"), guest.signedIn(t, "admin", "operator")
	id := buyer.approved(t, admin, "light", "new", 55)
	begin := make(chan struct{})
	completed := make(chan error, 1)
	go func() {
		<-begin
		completed <- guest.app.Deliver(id, billingAlias, billingPrimary, "", 100, billingAt("2027-02-28"))
	}()
	close(begin)
	result := admin.request("/admin/orders/"+id+"/review", failedFulfillment)
	err := <-completed
	var state string
	var periods int
	if e := guest.app.db.QueryRow("SELECT status,(SELECT count(*) FROM billing_periods WHERE order_id=?) FROM billing_orders WHERE id=?", id, id).Scan(&state, &periods); e != nil {
		t.Fatal(e)
	}
	if err == nil && result.Code == 409 && state == "delivered" && periods == 1 {
		return
	}
	if err != nil && result.Code == 200 && state == "rejected" && periods == 0 {
		return
	}
	t.Fatalf("inconsistent resolution %d %s %d", result.Code, state, periods)
}
