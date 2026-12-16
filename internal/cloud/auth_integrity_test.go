package cloud

import (
	"bytes"
	"encoding/base32"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The HTTP guard reads the body before authenticating. Trigger a logout while
// the sender is stalled to verify that the guard sees the revoked session.
type authSlowBody struct {
	*strings.Reader
	beforeRead func()
}

func (b *authSlowBody) Read(p []byte) (int, error) {
	if fn := b.beforeRead; fn != nil {
		b.beforeRead = nil
		fn()
	}
	return b.Reader.Read(p)
}

func TestAuthRevokedClientCannotFinishPendingRevocation(t *testing.T) {
	a := newTestApp(t)
	_, client := authCall(t, a, "register", authCredentials(authEmail), nil, 200)
	_, other := authCall(t, a, "login", authCredentials(authEmail), nil, 200)
	list, _ := authCall(t, a, "sessions", nil, other, 200)
	var id string
	for _, s := range list.Sessions {
		if s.Current {
			id = s.ID
		}
	}
	if id == "" {
		t.Fatal("missing target session")
	}
	body := &authSlowBody{Reader: strings.NewReader("{}"), beforeRead: func() {
		authCall(t, a, "logout", struct{}{}, client, 200)
	}}
	r := httptest.NewRequest("POST", a.origin+"/api/sessions/"+id+"/revoke", body)
	r.Header.Set("Origin", a.origin)
	r.Header.Set("X-QY-Request", "1")
	r.Header.Set("Content-Type", "application/json")
	r.AddCookie(client)
	w := httptest.NewRecorder()
	a.Handler().ServeHTTP(w, r)
	if w.Code != 401 {
		t.Fatalf("revoked session still authorized a pending action, got %d", w.Code)
	}
	authCall(t, a, "sessions", nil, other, 200)
}

func TestAuthRevokeRechecksIdentityAfterAuthentication(t *testing.T) {
	a := newTestApp(t)
	_, client := authCall(t, a, "register", authCredentials(authEmail), nil, 200)
	_, other := authCall(t, a, "login", authCredentials(authEmail), nil, 200)
	targetReq := httptest.NewRequest("GET", a.origin+"/api/session", nil)
	targetReq.AddCookie(other)
	target, ok := a.authenticate(targetReq)
	if !ok || target.SessionID == "" {
		t.Fatal("target session must be live")
	}
	r := httptest.NewRequest("POST", a.origin+"/api/sessions/"+target.SessionID+"/revoke", strings.NewReader("{}"))
	r.SetPathValue("id", target.SessionID)
	r.AddCookie(client)
	actor, ok := a.authenticate(r)
	if !ok || actor.ID != target.ID || actor.SessionID == target.SessionID {
		t.Fatal("expected two distinct sessions for the same account")
	}
	// Reproduce a revocation after the member middleware resolves the actor.
	// Calling the handler directly avoids re-authenticating the stale request.
	authCall(t, a, "logout", struct{}{}, client, 200)
	w := httptest.NewRecorder()
	a.revokeSession(w, r, actor)
	if w.Code != 401 {
		t.Errorf("stale identity was allowed to revoke another device, got %d", w.Code)
	}
	authCall(t, a, "sessions", nil, other, 200)
}

// Exercise the failure path with a real unavailable store. Logout must not
// claim a server-side revocation that did not happen.
func TestAuthStoreUnavailable(t *testing.T) {
	a := newTestApp(t)
	_, c := authCall(t, a, "register", authCredentials(authEmail), nil, 200)
	if err := a.Close(); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"session", "logout", "sessions", "admin/audit"} {
		var body any
		if path == "logout" {
			body = struct{}{}
		}
		w := authRequest(a, path, body, c, "192.0.2.1")
		if w.Code != 500 || len(w.Result().Cookies()) != 0 {
			t.Errorf("%s must report store failure, got HTTP %d", path, w.Code)
		}
	}
	authCall(t, a, "sessions", nil, nil, 401)
}

func TestAuthSecretStorageAndHTTPS(t *testing.T) {
	path := filepath.Join(t.TempDir(), "auth.db")
	a, err := Open(Config{Database: path, Origin: "https://identity.example.test", Key: [32]byte{1}})
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	registered, c := authCall(t, a, "register", authCredentials(authEmail), nil, 200)
	if c == nil || !strings.HasPrefix(c.Name, "__Secure-") || !c.Secure || !c.HttpOnly || c.Path != "/api/" || c.SameSite != http.SameSiteStrictMode || c.Domain != "" {
		t.Fatal("missing protected HTTPS session cookie")
	}
	seed := base32.StdEncoding.EncodeToString([]byte("12345678901234567890"))
	if err = a.BootstrapAdmin("ops@example.test", authPass, seed); err != nil {
		t.Fatal("admin creation failed")
	}
	var distinct int
	if err = a.db.QueryRow("SELECT COUNT(DISTINCT password_hash) FROM users").Scan(&distinct); err != nil || distinct != 2 {
		t.Fatal("identical passwords must use separate salts")
	}
	if err = a.Close(); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil || len(data) == 0 || !bytes.Contains(data, []byte(authEmail)) {
		t.Fatal("missing persisted fixture")
	}
	for _, secret := range []string{authPass, c.Value, registered.RecoveryCode, seed, "12345678901234567890", "raw-tracking-marker"} {
		if secret == "" || bytes.Contains(data, []byte(secret)) {
			t.Fatal("credential or raw device identifier stored in database")
		}
	}
}

func TestAuthAmbiguousSessionCookies(t *testing.T) {
	a := newTestApp(t)
	_, one := authCall(t, a, "register", authCredentials(authEmail), nil, 200)
	_, two := authCall(t, a, "register", authCredentials("other@example.test"), nil, 200)
	for _, cookies := range [][]*http.Cookie{{one, two}, {two, one}, {one, one}} {
		r := httptest.NewRequest("GET", a.origin+"/api/session", nil)
		for _, c := range cookies {
			r.AddCookie(c)
		}
		if _, ok := a.authenticate(r); ok {
			t.Error("ambiguous cookies authenticated a private request")
		}
		w := httptest.NewRecorder()
		a.Handler().ServeHTTP(w, r)
		if w.Code != 400 || len(w.Result().Cookies()) != 0 {
			t.Errorf("ambiguous identity not rejected, got %d", w.Code)
		}
	}
	// Neither identity should be affected by the malformed request.
	authCall(t, a, "sessions", nil, one, 200)
	authCall(t, a, "sessions", nil, two, 200)
}

func TestAuthAbsoluteExpiry(t *testing.T) {
	a := newTestApp(t)
	now := int64(2000000000)
	a.now = func() time.Time { return time.Unix(now, 0) }
	_, user := authCall(t, a, "register", authCredentials(authEmail), nil, 200)
	if err := a.BootstrapAdmin("ops@example.test", authPass, base32.StdEncoding.EncodeToString([]byte("12345678901234567890"))); err != nil {
		t.Fatal(err)
	}
	body := authCredentials("ops@example.test")
	body["otp"] = "279037"
	_, admin := authCall(t, a, "login", body, nil, 200)
	now += 8*3600 - 1
	authCall(t, a, "sessions", nil, admin, 200)
	now++
	authCall(t, a, "sessions", nil, admin, 401)
	authCall(t, a, "sessions", nil, user, 200)
	now = 2000000000 + 30*24*3600
	authCall(t, a, "sessions", nil, user, 401)
	s, _ := authCall(t, a, "session", nil, user, 200)
	if s.User != nil {
		t.Fatal("expired user remains authenticated")
	}
}

func TestAuthSingleUseUnderContention(t *testing.T) {
	a := newTestApp(t)
	a.now = func() time.Time { return time.Unix(1234567890, 0) }
	registered, _ := authCall(t, a, "register", authCredentials(authEmail), nil, 200)
	if err := a.BootstrapAdmin("ops@example.test", authPass, base32.StdEncoding.EncodeToString([]byte("12345678901234567890"))); err != nil {
		t.Fatal(err)
	}
	login := authCredentials("ops@example.test")
	login["otp"] = "005924"
	recover := map[string]string{"email": authEmail, "password": "replacement-test-pass", "recoveryCode": registered.RecoveryCode}
	for path, body := range map[string]map[string]string{"recover": recover, "login": login} {
		start := make(chan struct{})
		codes := make(chan int, 2)
		for i := 0; i < 2; i++ {
			go func() {
				<-start
				codes <- authRequest(a, path, body, nil, "192.0.2.2").Code
			}()
		}
		close(start)
		one, two := <-codes, <-codes
		if !(one == 200 && two == 401 || one == 401 && two == 200) {
			t.Fatalf("concurrent %s must succeed exactly once, got %d/%d", path, one, two)
		}
	}
}

func TestAuthAuditFailureRollsBack(t *testing.T) {
	a := newTestApp(t)
	out, c := authCall(t, a, "register", authCredentials(authEmail), nil, 200)
	if _, err := a.db.Exec(`CREATE TRIGGER reject_audit BEFORE INSERT ON audit_log BEGIN SELECT RAISE(ABORT,'unavailable'); END`); err != nil {
		t.Fatal(err)
	}
	recover := map[string]string{"email": authEmail, "password": "replacement-test-pass", "recoveryCode": out.RecoveryCode}
	authCall(t, a, "recover", recover, nil, 500)
	authCall(t, a, "sessions", nil, c, 200)
	if _, err := a.db.Exec("DROP TRIGGER reject_audit"); err != nil {
		t.Fatal(err)
	}
	authCall(t, a, "recover", recover, nil, 200)
	authCall(t, a, "sessions", nil, c, 401)
}

func TestAuthIPLimitsAcrossAccounts(t *testing.T) {
	a := newTestApp(t)
	now := time.Unix(1234567890, 0)
	a.now = func() time.Time { return now }
	for i := 1; i <= 51; i++ {
		wrong := authCredentials(fmt.Sprintf("unknown-%d@example.test", i))
		w := authRequest(a, "login", wrong, nil, "192.0.2.10")
		if i == 51 && w.Code != 429 || i <= 50 && w.Code != 401 {
			t.Fatalf("per-IP limit: attempt %d got %d", i, w.Code)
		}
	}
	now = now.Add(10 * time.Minute)
	if got := authRequest(a, "login", authCredentials(authEmail), nil, "192.0.2.10").Code; got != 401 {
		t.Fatalf("limit failed to expire, got %d", got)
	}
}
