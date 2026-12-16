package cloud

import (
	"bytes"
	"encoding/base32"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const (
	authEmail = "reader@example.test"
	authPass  = "test-only-passphrase"
)

// Keep secrets out of failure messages, even when the handler returns unexpected data.
type authReply struct {
	User         *Actor
	AdminLogin   string
	RecoveryCode string
	Sessions     []struct {
		ID, Device           string
		Current              bool
		CreatedAt, ExpiresAt int64
	}
	OK   bool
	Code string
}

func authRequest(a *App, path string, body any, cookie *http.Cookie, ip string) *httptest.ResponseRecorder {
	method := http.MethodGet
	var buf bytes.Buffer
	if body != nil {
		method = http.MethodPost
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			panic(err)
		}
	}
	r := httptest.NewRequest(method, a.origin+"/api/"+path, &buf)
	r.RemoteAddr = ip + ":4321"
	r.Header.Set("Origin", a.origin)
	r.Header.Set("X-QY-Request", "1")
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 raw-tracking-marker")
	if cookie != nil {
		r.AddCookie(cookie)
	}
	w := httptest.NewRecorder()
	a.Handler().ServeHTTP(w, r)
	return w
}

func authCall(t *testing.T, a *App, path string, body any, cookie *http.Cookie, want int) (authReply, *http.Cookie) {
	t.Helper()
	w := authRequest(a, path, body, cookie, "192.0.2.1")
	var res authReply
	if w.Code != want || json.Unmarshal(w.Body.Bytes(), &res) != nil {
		t.Fatalf("%s: HTTP %d, want JSON with HTTP %d", path, w.Code, want)
	}
	if want >= 400 && res.Code == "" {
		t.Fatalf("%s: missing error code", path)
	}
	cookies := w.Result().Cookies()
	if len(cookies) == 0 {
		return res, nil
	}
	if len(cookies) != 1 || strings.Contains(w.Body.String(), cookies[0].Value) && cookies[0].Value != "" {
		t.Fatalf("%s: unexpected cookie or token in response body", path)
	}
	return res, cookies[0]
}

func authCredentials(email string) map[string]string {
	return map[string]string{"email": email, "password": authPass}
}

func TestAuthRegister(t *testing.T) {
	a := newTestApp(t)
	guest, _ := authCall(t, a, "session", nil, nil, 200)
	if guest.User != nil {
		t.Fatal("anonymous session unexpectedly authenticated")
	}
	out, c := authCall(t, a, "register", authCredentials(" Reader@Example.Test "), nil, 200)
	if out.User == nil || out.User.ID == "" || out.User.Email != authEmail || out.User.Role != "user" || len(out.RecoveryCode) < 32 {
		t.Fatal("missing account, role, normalization or recovery code")
	}
	if c == nil || c.Value == "" || !c.HttpOnly || c.SameSite != http.SameSiteStrictMode || c.Path != "/api/" || c.Domain != "" {
		t.Fatal("missing protected host-only session")
	}
	s := authRequest(a, "session", nil, c, "192.0.2.1")
	var data map[string]map[string]any
	if json.Unmarshal(s.Body.Bytes(), &data) != nil || len(data) != 1 || len(data["user"]) != 3 || data["user"]["id"] != out.User.ID {
		t.Fatal("session must expose only the current public user fields")
	}
	authCall(t, a, "register", authCredentials(authEmail), nil, 409)
	inject := authCredentials("other@example.test")
	inject["role"] = "admin"
	authCall(t, a, "register", inject, nil, 400)
	authCall(t, a, "register", authCredentials("Reader <user@example.test>"), nil, 400)
	for _, pw := range []string{strings.Repeat("x", 9), strings.Repeat("汉", 43)} {
		authCall(t, a, "register", map[string]string{"email": "short@example.test", "password": pw}, nil, 400)
	}
	valid := map[string]string{"email": "long@example.test", "password": strings.Repeat("汉", 42) + "xy"}
	authCall(t, a, "register", valid, nil, 200)
	authCall(t, a, "login", valid, nil, 200)
}

func TestAuthRecoverOnce(t *testing.T) {
	a := newTestApp(t)
	out, first := authCall(t, a, "register", authCredentials(authEmail), nil, 200)
	_, second := authCall(t, a, "login", authCredentials(authEmail), nil, 200)
	reset := map[string]string{"email": authEmail, "recoveryCode": out.RecoveryCode, "password": "replacement-test-pass"}
	next, c := authCall(t, a, "recover", reset, nil, 200)
	if c != nil && c.Value != "" || next.RecoveryCode == "" || next.RecoveryCode == out.RecoveryCode {
		t.Fatal("recovery must replace code and require new login")
	}
	for _, old := range []*http.Cookie{first, second} {
		authCall(t, a, "sessions", nil, old, 401)
	}
	authCall(t, a, "recover", reset, nil, 401)
	authCall(t, a, "login", authCredentials(authEmail), nil, 401)
	authCall(t, a, "login", map[string]string{"email": authEmail, "password": reset["password"]}, nil, 200)
	reset["recoveryCode"] = next.RecoveryCode
	reset["password"] = "third-test-passphrase"
	authCall(t, a, "recover", reset, nil, 200)
}

func TestAuthRevokeOnlyOwnSession(t *testing.T) {
	a := newTestApp(t)
	_, first := authCall(t, a, "register", authCredentials(authEmail), nil, 200)
	_, second := authCall(t, a, "login", authCredentials(authEmail), nil, 200)
	_, other := authCall(t, a, "register", authCredentials("other@example.test"), nil, 200)
	list, _ := authCall(t, a, "sessions", nil, second, 200)
	if len(list.Sessions) != 2 {
		t.Fatal("session list must be scoped to account")
	}
	var id string
	for _, s := range list.Sessions {
		if s.ID == "" || s.ID == first.Value || s.ID == second.Value || s.ExpiresAt <= s.CreatedAt || s.Device == "" || strings.Contains(s.Device, "raw-tracking-marker") {
			t.Fatal("unexpected session metadata")
		}
		if !s.Current {
			id = s.ID
		}
	}
	if id == "" || list.Sessions[0].Current == list.Sessions[1].Current {
		t.Fatal("exactly one current session required")
	}
	fake := *first
	fake.Value = id
	authCall(t, a, "sessions", nil, &fake, 401)
	path := "sessions/" + id + "/revoke"
	authCall(t, a, path, struct{}{}, other, 404)
	authCall(t, a, "sessions", nil, first, 200)
	revoked, _ := authCall(t, a, path, struct{}{}, second, 200)
	if !revoked.OK {
		t.Fatal("revoke did not acknowledge success")
	}
	authCall(t, a, "sessions", nil, first, 401)
	authCall(t, a, "sessions", nil, second, 200)
	loggedOut, expired := authCall(t, a, "logout", struct{}{}, second, 200)
	if !loggedOut.OK || expired == nil || expired.MaxAge >= 0 {
		t.Fatal("logout must remove cookie")
	}
	authCall(t, a, "sessions", nil, second, 401)
}

func TestAuthPasswordRevokesOtherSessions(t *testing.T) {
	a := newTestApp(t)
	out, first := authCall(t, a, "register", authCredentials(authEmail), nil, 200)
	_, other := authCall(t, a, "login", authCredentials(authEmail), nil, 200)
	change := map[string]string{"oldPassword": "wrong password", "password": "replacement-test-pass"}
	authCall(t, a, "password", change, first, 401)
	change["oldPassword"] = authPass
	next, renewed := authCall(t, a, "password", change, first, 200)
	if next.RecoveryCode == "" || next.RecoveryCode == out.RecoveryCode || renewed == nil || renewed.Value == first.Value {
		t.Fatal("expected recovery code and bearer rotation")
	}
	live, _ := authCall(t, a, "sessions", nil, renewed, 200)
	if len(live.Sessions) != 1 || !live.Sessions[0].Current {
		t.Fatal("password change must preserve exactly this session")
	}
	authCall(t, a, "sessions", nil, first, 401)
	authCall(t, a, "sessions", nil, other, 401)
	authCall(t, a, "recover", map[string]string{"email": authEmail, "password": authPass, "recoveryCode": out.RecoveryCode}, nil, 401)
	authCall(t, a, "login", authCredentials(authEmail), nil, 401)
	authCall(t, a, "login", map[string]string{"email": authEmail, "password": change["password"]}, nil, 200)
}

func TestAuthPasswordOnlyAdmin(t *testing.T) {
	cfg := Config{Database: filepath.Join(t.TempDir(), "admin.db"), Origin: "https://site.example.test", Key: [32]byte{7}}
	a, err := Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	seed := base32.StdEncoding.EncodeToString([]byte("12345678901234567890"))
	if err = a.BootstrapAdmin(authEmail, authPass, seed); err != nil {
		t.Fatal(err)
	}
	_, member := authCall(t, a, "register", authCredentials("person@example.test"), nil, 200)
	admin := authCredentials(authEmail)
	authCall(t, a, "login", admin, nil, 401)
	if err := a.Close(); err != nil {
		t.Fatal(err)
	}

	cfg.AdminLogin = "password"
	a, err = OpenExisting(cfg)
	if err != nil {
		t.Fatal(err)
	}
	guest, _ := authCall(t, a, "session?portal=ops", nil, nil, 200)
	if guest.User != nil || guest.AdminLogin != "password" {
		t.Fatal("wrong sign-in mode")
	}
	invalid := authCredentials(authEmail)
	invalid["password"] = "wrong-example-password"
	if _, cookie := authCall(t, a, "login", invalid, nil, 401); cookie != nil {
		t.Fatal("accepted wrong password")
	}
	authCall(t, a, "admin/orders", nil, member, 403)
	reply, first := authCall(t, a, "login", admin, nil, 200)
	if first == nil || reply.User == nil || reply.User.Role != "admin" || first.MaxAge != 8*3600 || !first.Secure || !first.HttpOnly || first.SameSite != http.SameSiteStrictMode {
		t.Fatal("password login lost role, cookie protections or lifetime")
	}
	authCall(t, a, "admin/orders", nil, first, 200)
	_, other := authCall(t, a, "login", admin, nil, 200)
	authCall(t, a, "logout", map[string]string{}, first, 200)
	authCall(t, a, "admin/orders", nil, first, 401)
	authCall(t, a, "admin/orders", nil, other, 200)
	authCall(t, a, "password", map[string]string{"oldPassword": authPass, "password": "updated-test-pass"}, other, 401)
	authCall(t, a, "recover", map[string]string{"email": authEmail, "password": authPass, "recoveryCode": ""}, nil, 401)
	if err := a.Close(); err != nil {
		t.Fatal(err)
	}

	cfg.AdminLogin = "totp"
	strict, err := OpenExisting(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer strict.Close()
	authCall(t, strict, "admin/orders", nil, other, 401)
	session, _ := authCall(t, strict, "session?portal=ops", nil, member, 200)
	if session.AdminLogin != "totp" || session.User == nil || session.User.Role != "user" {
		t.Fatal("policy rollback affected customer")
	}
	authCall(t, strict, "login", admin, nil, 401)
	strict.now = func() time.Time { return time.Unix(1111111109, 0) }
	admin["otp"] = "081804"
	authCall(t, strict, "login", admin, nil, 200)
}

func TestAuthRejectsUnknownAdminLogin(t *testing.T) {
	app, err := Open(Config{Database: filepath.Join(t.TempDir(), "invalid.db"), Origin: "https://site.example.test", Key: [32]byte{7}, AdminLogin: "pasword"})
	if err == nil {
		app.Close()
		t.Fatal("unknown sign-in policy silently accepted")
	}
}

func TestAuthAdminRequiresFreshOTP(t *testing.T) {
	// RFC 6238 Appendix B SHA-1 test vectors, truncated to six decimal digits.
	a := newTestApp(t)
	now := int64(1111111109)
	a.now = func() time.Time { return time.Unix(now, 0) }
	seed := base32.StdEncoding.EncodeToString([]byte("12345678901234567890"))
	if a.BootstrapAdmin(authEmail, authPass, "AAAA") == nil {
		t.Fatal("weak shared secret accepted")
	}
	if err := a.BootstrapAdmin(authEmail, authPass, seed); err != nil {
		t.Fatal("admin bootstrap failed")
	}
	if a.BootstrapAdmin(authEmail, "another-password", seed) == nil {
		t.Fatal("admin bootstrap overwrote existing account")
	}
	body := authCredentials(authEmail)
	authCall(t, a, "login", body, nil, 401)
	body["otp"] = "000000"
	authCall(t, a, "login", body, nil, 401)
	body["otp"] = "081804"
	logged, c := authCall(t, a, "login", body, nil, 200)
	if logged.User == nil || logged.User.Role != "admin" || c == nil {
		t.Fatal("valid admin with leading-zero OTP denied")
	}
	authCall(t, a, "login", body, nil, 401)
	change := map[string]string{"oldPassword": authPass, "password": "updated-test-pass", "otp": body["otp"]}
	authCall(t, a, "password", change, c, 401)
	now = 1111111111
	change["otp"] = "050471"
	next, _ := authCall(t, a, "password", change, c, 200)
	if next.RecoveryCode != "" {
		t.Fatal("ordinary recovery must be unavailable for operators")
	}
	authCall(t, a, "recover", map[string]string{"email": authEmail, "password": authPass, "recoveryCode": ""}, nil, 401)
	body["password"] = change["password"]
	body["otp"] = change["otp"]
	authCall(t, a, "login", body, nil, 401)
}

func TestAuthRateLimits(t *testing.T) {
	a := newTestApp(t)
	authCall(t, a, "register", authCredentials(authEmail), nil, 200)
	wrong := authCredentials(authEmail)
	wrong["password"] = "invalid-test-pass"
	unknown := authCredentials("unknown@example.test")
	first := authRequest(a, "login", wrong, nil, "192.0.2.1")
	second := authRequest(a, "login", unknown, nil, "192.0.2.1")
	if first.Code != 401 || first.Body.String() != second.Body.String() || second.Code != 401 {
		t.Fatal("login reveals account existence")
	}
	for i := 2; i <= 11; i++ {
		w := authRequest(a, "login", wrong, nil, fmt.Sprintf("192.0.2.%d", i))
		if i == 11 && w.Code != 429 || i < 11 && w.Code != 401 {
			t.Fatalf("per-account limit: attempt %d got %d", i, w.Code)
		}
	}
	for i := 2; i <= 13; i++ {
		out := authRequest(a, "register", authCredentials(fmt.Sprintf("reader%d@example.test", i)), nil, "192.0.2.1")
		if i == 13 && out.Code != 429 || i < 13 && out.Code != 200 {
			t.Fatalf("registration limit: attempt %d got %d", i, out.Code)
		}
	}
}

func TestAuthBoundHashConcurrency(t *testing.T) {
	a := newTestApp(t)
	for i := 0; i < cap(a.hashSlots); i++ {
		a.hashSlots <- struct{}{}
	}
	authCall(t, a, "login", authCredentials("missing@example.test"), nil, 429)
	authCall(t, a, "register", authCredentials(authEmail), nil, 429)
	authCall(t, a, "recover", map[string]string{"email": authEmail, "password": authPass, "recoveryCode": "invalid"}, nil, 429)
	for len(a.hashSlots) > 0 {
		<-a.hashSlots
	}
	authCall(t, a, "register", authCredentials(authEmail), nil, 200)
}
