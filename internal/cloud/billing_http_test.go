package cloud

import (
	"encoding/base32"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

type billingClient struct {
	app     *App
	cookies []*http.Cookie
}

func (c billingClient) request(path, body string) *httptest.ResponseRecorder {
	method := "GET"
	if body != "" {
		method = "POST"
	}
	req := httptest.NewRequest(method, c.app.origin+"/api"+path, strings.NewReader(body))
	req.Header.Set("Origin", c.app.origin)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-QY-Request", "1")
	for _, cookie := range c.cookies {
		req.AddCookie(cookie)
	}
	rr := httptest.NewRecorder()
	c.app.Handler().ServeHTTP(rr, req)
	return rr
}

func (c billingClient) call(t *testing.T, path, body string, status int, out any) {
	t.Helper()
	rr := c.request(path, body)
	if rr.Code != status || rr.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("%s: got %d, want %d with no-store", path, rr.Code, status)
	}
	if out != nil {
		if err := json.Unmarshal(rr.Body.Bytes(), out); err != nil {
			t.Fatal(err)
		}
	}
}

func billingFixture(t *testing.T) billingClient {
	t.Helper()
	a := newTestApp(t)
	a.now = func() time.Time { return time.Unix(billingAt("2027-01-31"), 0) }
	return billingClient{app: a}
}

type billingTestPlan struct {
	ID, Name              string
	GB, PriceFen, Version int
	Active                bool
}

func TestBillingPublicCatalog(t *testing.T) {
	guest := billingFixture(t)
	var got struct{ Plans []billingTestPlan }
	guest.call(t, "/plans", "", 200, &got)
	want := []billingTestPlan{{"light", "轻享", 100, 2900, 1, true}, {"plus", "畅享", 200, 4900, 1, true}, {"max", "尽享", 300, 6900, 1, true}}
	if len(got.Plans) != len(want) {
		t.Fatalf("public plan count: %d", len(got.Plans))
	}
	for i, p := range got.Plans {
		if p != want[i] {
			t.Errorf("public plan %d: %+v", i, p)
		}
	}
}

func TestBillingProtectedRoutes(t *testing.T) {
	guest := billingFixture(t)
	for _, path := range []string{"/orders", "/subscription", "/admin/orders", "/admin/plans"} {
		t.Run("get"+path, func(t *testing.T) { guest.call(t, path, "", 401, nil) })
	}
	for _, path := range []string{"/orders", "/orders/missing/cancel", "/access", "/admin/plans/light", "/admin/orders/missing/review"} {
		t.Run("post"+path, func(t *testing.T) { guest.call(t, path, "{}", 401, nil) })
	}
}

const billingPassword = "billing-test-passphrase"

func (c billingClient) signedIn(t *testing.T, action, name string) billingClient {
	t.Helper()
	credentials := map[string]string{"email": name + "@example.test", "password": billingPassword}
	if action == "admin" {
		// RFC 6238 SHA-1 test seed at 2027-01-31 00:01:07 Beijing time.
		seed := base32.StdEncoding.EncodeToString([]byte("12345678901234567890"))
		if err := c.app.BootstrapAdmin(credentials["email"], billingPassword, seed); err != nil {
			t.Fatal("could not bootstrap billing operator")
		}
		action = "login"
		credentials["otp"] = "842522"
	}
	body, err := json.Marshal(credentials)
	if err != nil {
		t.Fatal(err)
	}
	rr := (billingClient{app: c.app}).request("/"+action, string(body))
	c.cookies = rr.Result().Cookies()
	if rr.Code != 200 || len(c.cookies) == 0 {
		t.Fatalf("%s: expected signed-in fixture, got %d", action, rr.Code)
	}
	return c
}

func billingRequest(plan string, version, serial int) string {
	return fmt.Sprintf(`{"planId":%q,"version":%d,"requestId":"00000000-0000-4000-a000-%012d"}`, plan, version, serial)
}

type billingTestOrder struct {
	ID, Email, UserID, Kind, Status, Note string
	Plan                                  billingTestPlan
	CreatedAt, UpdatedAt                  int64
}

func (c billingClient) order(t *testing.T, path, body, status string) billingTestOrder {
	t.Helper()
	var res struct{ Order billingTestOrder }
	c.call(t, path, body, 200, &res)
	o := res.Order
	if o.ID == "" || o.Status != status || o.CreatedAt <= 0 || o.UpdatedAt < o.CreatedAt || o.Email != "" || o.UserID != "" {
		t.Fatalf("%s: wrong order status or fields (%s)", path, o.Status)
	}
	return o
}

const billingApprove = `{"decision":"approve","note":"已核对申请"}`

func TestBillingPlanVersionAndOrderSnapshot(t *testing.T) {
	guest := billingFixture(t)
	alice := guest.signedIn(t, "register", "alice")
	admin := guest.signedIn(t, "admin", "operator")
	first := billingRequest("light", 1, 1)
	original := alice.order(t, "/orders", first, "pending")
	if original.Plan.PriceFen != 2900 || original.Kind != "new" {
		t.Fatal("incorrect starting price or kind")
	}
	const edit = `{"name":"轻享新版","gb":110,"priceFen":3200,"active":false,"version":1}`
	for _, bad := range []string{
		strings.Replace(edit, "110", "0", 1), strings.Replace(edit, "3200", "-1", 1),
		strings.Replace(edit, "轻享新版", " ", 1), strings.Replace(edit, `"active":false,`, "", 1),
		strings.Replace(edit, `"priceFen":3200,`, "", 1),
	} {
		admin.call(t, "/admin/plans/light", bad, 400, nil)
	}
	var res struct {
		Plan  billingTestPlan
		Plans []billingTestPlan
	}
	admin.call(t, "/admin/plans/light", edit, 200, &res)
	if res.Plan != (billingTestPlan{"light", "轻享新版", 110, 3200, 2, false}) {
		t.Fatalf("unexpected edited plan %+v", res.Plan)
	}
	admin.call(t, "/admin/plans/light", edit, 409, nil)
	guest.call(t, "/plans", "", 200, &res)
	if len(res.Plans) != 2 || res.Plans[0].ID != "plus" {
		t.Fatal("hidden plan still public")
	}
	admin.call(t, "/admin/plans", "", 200, &res)
	if len(res.Plans) != 3 || res.Plans[0].Active {
		t.Fatal("hidden plan not manageable")
	}
	if again := alice.order(t, "/orders", first, "pending"); again != original {
		t.Fatal("retry did not preserve original terms")
	}
	alice.call(t, "/orders", billingRequest("max", 1, 1), 409, nil)
	alice.order(t, "/orders/"+original.ID+"/cancel", "{}", "cancelled")
	alice.call(t, "/orders", billingRequest("light", 2, 2), 409, nil)
	active := strings.Replace(strings.Replace(edit, "false", "true", 1), `"version":1`, `"version":2`, 1)
	admin.call(t, "/admin/plans/light", active, 200, nil)
	alice.call(t, "/orders", billingRequest("light", 1, 2), 409, nil)
	if again := alice.order(t, "/orders", first, "cancelled"); again.Plan != original.Plan || again.ID != original.ID {
		t.Fatal("old request replay created a new order")
	}
	recent := alice.order(t, "/orders", billingRequest("light", 3, 2), "pending")
	var list struct{ Orders []billingTestOrder }
	alice.call(t, "/orders", "", 200, &list)
	if len(list.Orders) != 2 || list.Orders[0] != recent || list.Orders[1].Plan != original.Plan || recent.Plan.PriceFen != 3200 {
		t.Fatal("order sorting or immutable historical terms incorrect")
	}
}

func TestBillingReviewAndIsolation(t *testing.T) {
	guest := billingFixture(t)
	alice, bob := guest.signedIn(t, "register", "alice"), guest.signedIn(t, "register", "bob")
	admin := guest.signedIn(t, "admin", "operator")
	guest.call(t, "/orders", "", 401, nil)
	guest.call(t, "/orders", billingRequest("max", 1, 1), 401, nil)
	alice.call(t, "/admin/orders", "", 403, nil)
	alice.call(t, "/admin/plans", "", 403, nil)
	alice.call(t, "/admin/plans/light", "{}", 403, nil)
	admin.call(t, "/orders", billingRequest("light", 1, 1), 403, nil)
	alice.call(t, "/orders", `{"planId":"max","version":1,"requestId":"bad"}`, 400, nil)
	alice.call(t, "/orders", strings.Replace(billingRequest("light", 1, 1), "}", `,"priceFen":0}`, 1), 400, nil)
	o := alice.order(t, "/orders", billingRequest("max", 1, 1), "pending")
	var list struct{ Orders []billingTestOrder }
	bob.call(t, "/orders", "", 200, &list)
	if list.Orders == nil || len(list.Orders) != 0 {
		t.Fatal("orders must be private and empty lists must be arrays")
	}
	admin.call(t, "/admin/orders", "", 200, &list)
	if len(list.Orders) != 1 || list.Orders[0].Email != "alice@example.test" || list.Orders[0].UserID == "" {
		t.Fatal("operator cannot identify applicant")
	}
	cancel := "/orders/" + o.ID + "/cancel"
	review := "/admin/orders/" + o.ID + "/review"
	bob.call(t, cancel, "{}", 404, nil)
	alice.call(t, review, billingApprove, 403, nil)
	alice.call(t, "/orders", billingRequest("max", 1, 2), 409, nil)
	admin.call(t, review, `{"decision":"deliver"}`, 400, nil)
	admin.call(t, review, strings.Replace(billingApprove, "已核对申请", strings.Repeat("甲", 501), 1), 400, nil)
	if got := admin.order(t, review, billingApprove, "approved"); got.Note != "已核对申请" {
		t.Fatal("operator note missing")
	}
	admin.call(t, review, billingApprove, 409, nil)
	alice.call(t, cancel, "{}", 409, nil)
	alice.call(t, "/orders", billingRequest("plus", 1, 2), 409, nil)
	other := bob.order(t, "/orders", billingRequest("max", 1, 1), "pending")
	admin.order(t, "/admin/orders/"+other.ID+"/review", `{"decision":"reject","note":"请重新申请"}`, "rejected")
	bob.order(t, "/orders", billingRequest("light", 1, 2), "pending")
}

func TestBillingConcurrentRequests(t *testing.T) {
	guest := billingFixture(t)
	alice := guest.signedIn(t, "register", "alice")
	answers := make(chan *httptest.ResponseRecorder, 12)
	for i := 0; i < cap(answers); i++ {
		go func() { answers <- alice.request("/orders", billingRequest("plus", 1, i%2+1)) }()
	}
	var id string
	success, conflict := 0, 0
	for i := 0; i < cap(answers); i++ {
		rr := <-answers
		switch rr.Code {
		case 200:
			var r struct{ Order billingTestOrder }
			if err := json.Unmarshal(rr.Body.Bytes(), &r); err != nil || r.Order.ID == "" || id != "" && id != r.Order.ID {
				t.Fatal("duplicate or malformed order")
			}
			success++
			id = r.Order.ID
		case 409:
			conflict++
		default:
			t.Fatalf("concurrent order returned %d", rr.Code)
		}
	}
	if success != 6 || conflict != 6 {
		t.Fatalf("same-request replays %d, second requests blocked %d", success, conflict)
	}
}

func TestBillingConcurrentPlanAndReview(t *testing.T) {
	guest := billingFixture(t)
	alice, admin := guest.signedIn(t, "register", "alice"), guest.signedIn(t, "admin", "operator")
	race := func(first, second func() *httptest.ResponseRecorder) *httptest.ResponseRecorder {
		t.Helper()
		goNow := make(chan struct{})
		replies := make(chan *httptest.ResponseRecorder, 2)
		for _, do := range []func() *httptest.ResponseRecorder{first, second} {
			go func() { <-goNow; replies <- do() }()
		}
		close(goNow)
		a, b := <-replies, <-replies
		if b.Code == 200 {
			a, b = b, a
		}
		if a.Code != 200 || b.Code != 409 {
			t.Fatalf("unexpected conflicting writes: %d, %d", a.Code, b.Code)
		}
		return a
	}
	edit := func(price int) func() *httptest.ResponseRecorder {
		return func() *httptest.ResponseRecorder {
			return admin.request("/admin/plans/light", fmt.Sprintf(`{"name":"轻享","gb":100,"priceFen":%d,"version":1,"active":true}`, price))
		}
	}
	var updated struct{ Plan billingTestPlan }
	if err := json.Unmarshal(race(edit(3000), edit(3100)).Body.Bytes(), &updated); err != nil || updated.Plan.Version != 2 {
		t.Fatal("missing committed plan revision")
	}
	alice.call(t, "/orders", billingRequest("light", 1, 1), 409, nil)
	o := alice.order(t, "/orders", billingRequest("light", 2, 1), "pending")
	if o.Plan != updated.Plan {
		t.Fatal("order did not use the winning price")
	}
	winner := race(
		func() *httptest.ResponseRecorder { return alice.request("/orders/"+o.ID+"/cancel", "{}") },
		func() *httptest.ResponseRecorder {
			return admin.request("/admin/orders/"+o.ID+"/review", billingApprove)
		},
	)
	var result struct{ Order billingTestOrder }
	if err := json.Unmarshal(winner.Body.Bytes(), &result); err != nil || (result.Order.Status != "cancelled" && result.Order.Status != "approved") {
		t.Fatal("review and withdrawal left an invalid order")
	}
	var changes int
	if err := guest.app.db.QueryRow(`SELECT COUNT(*) FROM audit_log WHERE target=? AND action IN ('order.approve','order.cancel')`, o.ID).Scan(&changes); err != nil || changes != 1 {
		t.Fatal("expected one audited order transition")
	}
}
