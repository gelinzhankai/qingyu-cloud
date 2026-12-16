package cloud

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func newTestApp(t *testing.T) *App {
	t.Helper()
	var key [32]byte
	key[0] = 1
	a, err := Open(Config{Database: filepath.Join(t.TempDir(), "test.db"), Key: key, Origin: "http://localhost", DeliveryHost: "subscription.example:2096"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { a.Close() })
	return a
}

func TestProtocolGuards(t *testing.T) {
	a := newTestApp(t)
	for _, c := range []struct {
		method, path, origin, marker string
		status                       int
	}{
		{"GET", "/api/health", "", "", 200},
		{"GET", "/api/missing", "", "", 404},
		{"POST", "/api/tickets", "https://outside.example", "1", 403},
		{"POST", "/api/tickets", "http://localhost", "", 403},
		{"POST", "/api/tickets", "http://localhost", "1", 401},
		{"POST", "/api/tickets", "", "1", 403},
	} {
		req := httptest.NewRequest(c.method, a.origin+c.path, bytes.NewBufferString("{}"))
		req.Header.Set("Origin", c.origin)
		req.Header.Set("X-QY-Request", c.marker)
		req.Header.Set("Content-Type", "application/json")
		rr := httptest.NewRecorder()
		a.Handler().ServeHTTP(rr, req)
		if rr.Code != c.status || rr.Header().Get("Cache-Control") != "no-store" || !strings.Contains(rr.Header().Get("Content-Type"), "application/json") {
			t.Errorf("%s %s expected %d got %d %s", c.method, c.path, c.status, rr.Code, rr.Body.String())
		}
	}
	req := httptest.NewRequest("GET", "http://wronghost.local/api/health", nil)
	rr := httptest.NewRecorder()
	a.Handler().ServeHTTP(rr, req)
	if rr.Code != http.StatusMisdirectedRequest {
		t.Errorf("wrong host served, %d", rr.Code)
	}
}

func TestSecretsScope(t *testing.T) {
	a := newTestApp(t)
	x, e := seal(a.key, "opaque", "alice")
	if e != nil || strings.Contains(x, "opaque") {
		t.Fatal("seal failed")
	}
	if v, e := unseal(a.key, x, "alice"); e != nil || v != "opaque" {
		t.Fatal("unseal failed")
	}
	if _, e := unseal(a.key, x, "bob"); e == nil {
		t.Fatal("unbound secret")
	}
	if _, e := unseal(a.key, x[:3], "alice"); e == nil {
		t.Fatal("truncated accepted")
	}
	if !a.allowed("ip", 1, time.Minute) || a.allowed("ip", 1, time.Minute) {
		t.Fatal("rate limit")
	}
}

func TestClientUntrustedHeaders(t *testing.T) {
	req := httptest.NewRequest("GET", "http://localhost", nil)
	req.RemoteAddr = "203.0.113.1:991"
	req.Header.Set("X-Real-IP", "10.0.2.1")
	if clientIP(req) != "203.0.113.1" {
		t.Fatal("spoofed client")
	}
}
func TestDecodeRequiresObject(t *testing.T) {
	for _, raw := range []string{"null", "[{}]", "true", "{}{}", `{"unexpected":1}`, ""} {
		r := httptest.NewRequest("POST", "/", strings.NewReader(raw))
		w := httptest.NewRecorder()
		if decode(w, r, &struct{}{}) || w.Code != 400 {
			t.Errorf("accepted %q", raw)
		}
	}
}
func TestRejectOversizedBeforeAuth(t *testing.T) {
	a := newTestApp(t)
	for _, body := range []string{"null", `{"body":"` + strings.Repeat("a", 65536) + `"}`} {
		r := httptest.NewRequest("POST", a.origin+"/api/tickets", strings.NewReader(body))
		r.Header.Set("Origin", a.origin)
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("X-QY-Request", "1")
		w := httptest.NewRecorder()
		a.Handler().ServeHTTP(w, r)
		if w.Code != 400 && w.Code != 413 {
			t.Errorf("accepted invalid request before session lookup: %d", w.Code)
		}
	}
}
func TestExpectedSessionOwner(t *testing.T) {
	a := newTestApp(t)
	res, alice := authCall(t, a, "register", authCredentials("first@example.test"), nil, 200)
	_, bob := authCall(t, a, "register", authCredentials("next@example.test"), nil, 200)
	for _, tc := range []struct {
		path, body string
		expected   int
		cookie     *http.Cookie
	}{
		{"/api/tickets", "", 401, bob},
		{"/api/tickets", `{"subject":"账户切换","body":"禁止错误归属"}`, 401, bob},
		{"/api/logout", "{}", 401, bob},
		{"/api/tickets", "", 200, alice},
	} {
		method := "GET"
		if tc.body != "" {
			method = "POST"
		}
		r := httptest.NewRequest(method, a.origin+tc.path, strings.NewReader(tc.body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("X-QY-Request", "1")
		r.Header.Set("Origin", a.origin)
		r.Header.Set("X-QY-Account", res.User.ID)
		r.AddCookie(tc.cookie)
		w := httptest.NewRecorder()
		a.Handler().ServeHTTP(w, r)
		if w.Code != tc.expected || tc.expected == 401 && !strings.Contains(w.Body.String(), "account_changed") {
			t.Errorf("%s %s %d", method, tc.path, w.Code)
		}
	}
	authCall(t, a, "sessions", nil, bob, 200)
}
