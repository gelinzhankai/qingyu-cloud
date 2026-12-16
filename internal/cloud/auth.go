package cloud

import (
	"context"
	"crypto/subtle"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"net/mail"
	"strings"
	"time"
)

var (
	errInvalidAuth = errors.New("invalid credentials")
	errEmailTaken  = errors.New("email unavailable")
	errNoSession   = errors.New("session not found")
)

func (a *App) authRoutes(mux *http.ServeMux) {
	handle := func(pattern string, h http.HandlerFunc) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			if len(r.CookiesNamed(a.cookieName())) > 1 {
				fail(w, 400, "ambiguous_session", "会话冲突，请清除本站 Cookie 后重试")
				return
			}
			h(w, r)
		})
	}
	handle("GET /api/session", a.currentSession)
	handle("POST /api/register", a.register)
	handle("POST /api/login", a.login)
	handle("POST /api/logout", a.logout)
	handle("POST /api/recover", a.recoverPassword)
	handle("POST /api/password", a.member(a.changePassword))
	handle("GET /api/sessions", a.member(a.listSessions))
	handle("POST /api/sessions/{id}/revoke", a.member(a.revokeSession))
}

func normalizeEmail(value string) string { return strings.ToLower(strings.TrimSpace(value)) }

func validAccount(email, password string) bool {
	if len(email) > 254 || !validPassword(password) {
		return false
	}
	parsed, err := mail.ParseAddress(email)
	return err == nil && parsed.Address == email && strings.Count(email, "@") == 1
}

func validPassword(value string) bool { return len(value) >= 10 && len(value) <= 128 }

func authFailure(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, errInvalidAuth):
		fail(w, 401, "credentials", "邮箱、密码或验证码不正确")
	case errors.Is(err, errEmailTaken):
		fail(w, 409, "email_unavailable", "此邮箱暂不可用，请尝试登录或找回密码")
	case errors.Is(err, errNoSession):
		fail(w, 404, "session_missing", "未找到此会话")
	default:
		internalError(w)
	}
}

func (a *App) acquireHashSlot() bool {
	select {
	case a.hashSlots <- struct{}{}:
		return true
	default:
		return false
	}
}

func (a *App) releaseHashSlot() { <-a.hashSlots }

// Apply the same limits to all accounts, including unknown ones. Gate the
// expensive work without building an unbounded queue of pending requests.
func (a *App) beginAuth(w http.ResponseWriter, r *http.Request, action, email string) bool {
	ip := clientIP(r)
	var allowed bool
	if action == "register" {
		allowed = a.allowed("register:"+ip, 12, time.Hour)
	} else {
		prefix := "auth:" + action + ":"
		allowed = a.allowed(prefix+"ip:"+ip, 50, 10*time.Minute) &&
			a.allowed(prefix+fmt.Sprintf("account:%x", tokenDigest(email)), 10, 10*time.Minute)
	}
	if !allowed || !a.acquireHashSlot() {
		fail(w, 429, "rate_limit", "尝试次数过多，请稍后再试")
		return false
	}
	return true
}

// Credentials are derived before starting a transaction. Commit the identity
// update, session changes and audit entry together, before sending any cookie.
func (a *App) authTx(ctx context.Context, actor, action, target string, write func(*sql.Tx, int64) error) error {
	tx, err := a.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	now := a.now().Unix()
	if err = write(tx, now); err != nil {
		return err
	}
	if err = audit(tx, now, actor, action, target); err != nil {
		return err
	}
	return tx.Commit()
}

func insertAccount(tx *sql.Tx, now int64, u Actor, passwordHash, recoveryHash []byte, secret string) error {
	res, err := tx.Exec(`INSERT INTO users(id,email,role,password_hash,recovery_hash,totp_secret,created_at)
		VALUES(?,?,?,?,?,?,?) ON CONFLICT(email) DO NOTHING`, u.ID, u.Email, u.Role, passwordHash, recoveryHash, secret, now)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err == nil && n == 0 {
		return errEmailTaken
	}
	return err
}

func adminSeed(email, password, totpSecret string) ([]byte, error) {
	if !validAccount(normalizeEmail(email), password) {
		return nil, errors.New("invalid administrator email or password length")
	}
	return decodeOTPSecret(totpSecret)
}

// ValidAdminInput checks the local command before opening a potentially older store.
func ValidAdminInput(email, password, totpSecret string) bool {
	_, err := adminSeed(email, password, totpSecret)
	return err == nil
}

// BootstrapAdmin is only called by the local administrative command. It
// creates a new account and never upgrades or replaces an existing identity.
func (a *App) BootstrapAdmin(email, password, totpSecret string) error {
	seed, err := adminSeed(email, password, totpSecret)
	if err != nil {
		return err
	}
	if !a.acquireHashSlot() {
		return errors.New("authentication busy")
	}
	defer a.releaseHashSlot()
	u := Actor{ID: newID(), Email: normalizeEmail(email), Role: "admin"}
	secret, err := seal(a.key, string(seed), "totp:"+u.ID)
	if err != nil {
		return err
	}
	hash := hashPassword(password)
	return a.authTx(context.Background(), "system", "admin.create", u.ID, func(tx *sql.Tx, now int64) error {
		return insertAccount(tx, now, u, hash, nil, secret)
	})
}

func (a *App) register(w http.ResponseWriter, r *http.Request) {
	var in struct{ Email, Password string }
	if !decode(w, r, &in) {
		return
	}
	email := normalizeEmail(in.Email)
	if !validAccount(email, in.Password) {
		fail(w, 400, "invalid_account", "请输入有效邮箱，密码需为 10 至 128 个字节")
		return
	}
	if !a.beginAuth(w, r, "register", email) {
		return
	}
	defer a.releaseHashSlot()
	u := Actor{ID: newID(), Email: email, Role: "user"}
	recovery := newID()
	hash := hashPassword(in.Password)
	var cookie *http.Cookie
	err := a.authTx(r.Context(), u.ID, "account.register", u.ID, func(tx *sql.Tx, now int64) error {
		if err := insertAccount(tx, now, u, hash, tokenDigest(recovery), ""); err != nil {
			return err
		}
		var err error
		cookie, err = a.openSession(tx, now, u, r)
		return err
	})
	if err != nil {
		authFailure(w, err)
		return
	}
	http.SetCookie(w, cookie)
	send(w, 200, map[string]any{"user": u, "recoveryCode": recovery})
}

type verifiedAccount struct {
	Actor
	hash []byte
}

func (a *App) checkPassword(ctx context.Context, email, password string) (verifiedAccount, error) {
	var c verifiedAccount
	err := a.db.QueryRowContext(ctx, "SELECT id,email,role,password_hash FROM users WHERE email=?", email).Scan(&c.ID, &c.Email, &c.Role, &c.hash)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return c, err
	}
	if !passwordMatches(password, c.hash) || err != nil {
		return c, errInvalidAuth
	}
	return c, nil
}

// Recheck the exact password record inside the write transaction to prevent
// an in-flight login surviving password recovery. Consume an OTP only if the
// session creation or password rotation also commits successfully.
func (a *App) confirmCredentials(tx *sql.Tx, now int64, c verifiedAccount, otp, purpose string) error {
	var secret string
	var last int64
	err := tx.QueryRow("SELECT totp_secret,totp_step FROM users WHERE id=? AND role=? AND password_hash=?", c.ID, c.Role, c.hash).Scan(&secret, &last)
	if errors.Is(err, sql.ErrNoRows) {
		return errInvalidAuth
	}
	if err != nil || c.Role == "user" {
		return err
	}
	// Only the server's login policy may relax the second factor. A change
	// to the operator's password still requires proof from the authenticator.
	if purpose == "login" && c.Role == "admin" && a.adminLogin == "password" {
		return nil
	}
	raw, err := unseal(a.key, secret, "totp:"+c.ID)
	if err != nil {
		return err
	}
	step, ok := matchOTP([]byte(raw), otp, now, last)
	if !ok {
		return errInvalidAuth
	}
	_, err = tx.Exec("UPDATE users SET totp_step=? WHERE id=?", step, c.ID)
	return err
}

func (a *App) login(w http.ResponseWriter, r *http.Request) {
	var in struct{ Email, Password, OTP string }
	if !decode(w, r, &in) {
		return
	}
	email := normalizeEmail(in.Email)
	if !a.beginAuth(w, r, "login", email) {
		return
	}
	defer a.releaseHashSlot()
	c, err := a.checkPassword(r.Context(), email, in.Password)
	if err != nil {
		if a.adminLogin == "password" && errors.Is(err, errInvalidAuth) {
			fail(w, 401, "credentials", "邮箱或密码不正确")
			return
		}
		authFailure(w, err)
		return
	}
	var cookie *http.Cookie
	err = a.authTx(r.Context(), c.ID, "session.login", c.ID, func(tx *sql.Tx, now int64) error {
		if err := a.confirmCredentials(tx, now, c, in.OTP, "login"); err != nil {
			return err
		}
		var err error
		cookie, err = a.openSession(tx, now, c.Actor, r)
		return err
	})
	if err != nil {
		authFailure(w, err)
		return
	}
	http.SetCookie(w, cookie)
	send(w, 200, map[string]Actor{"user": c.Actor})
}

func (a *App) recoverPassword(w http.ResponseWriter, r *http.Request) {
	var in struct{ Email, RecoveryCode, Password string }
	if !decode(w, r, &in) {
		return
	}
	if !validPassword(in.Password) {
		fail(w, 400, "password_length", "密码需为 10 至 128 个字节")
		return
	}
	email := normalizeEmail(in.Email)
	if !a.beginAuth(w, r, "recover", email) {
		return
	}
	defer a.releaseHashSlot()
	// Use the same KDF work for nonexistent accounts and incorrect codes.
	hash := hashPassword(in.Password)
	recovery := newID()
	var id string
	// Keep a full-length dummy digest for the missing-account comparison.
	stored := make([]byte, 32)
	err := a.db.QueryRowContext(r.Context(), "SELECT id,recovery_hash FROM users WHERE email=? AND role='user'", email).Scan(&id, &stored)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		internalError(w)
		return
	}
	supplied := tokenDigest(strings.TrimSpace(in.RecoveryCode))
	if subtle.ConstantTimeCompare(stored, supplied) != 1 || err != nil {
		authFailure(w, errInvalidAuth)
		return
	}
	err = a.authTx(r.Context(), id, "account.recover", id, func(tx *sql.Tx, now int64) error {
		// Compare-and-swap prevents two simultaneous recoveries with the same code.
		res, err := tx.Exec(`UPDATE users SET password_hash=?,recovery_hash=?
			WHERE id=? AND role='user' AND recovery_hash=?`, hash, tokenDigest(recovery), id, supplied)
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if n != 1 {
			return errInvalidAuth
		}
		_, err = tx.Exec("DELETE FROM sessions WHERE user_id=?", id)
		return err
	})
	if err != nil {
		authFailure(w, err)
		return
	}
	send(w, 200, map[string]string{"recoveryCode": recovery})
}

func (a *App) changePassword(w http.ResponseWriter, r *http.Request, u Actor) {
	var in struct{ OldPassword, Password, OTP string }
	if !decode(w, r, &in) {
		return
	}
	if !validPassword(in.Password) {
		fail(w, 400, "password_length", "密码需为 10 至 128 个字节")
		return
	}
	if !a.beginAuth(w, r, "password", u.Email) {
		return
	}
	defer a.releaseHashSlot()
	c, err := a.checkPassword(r.Context(), u.Email, in.OldPassword)
	if err != nil {
		authFailure(w, err)
		return
	}
	if c.ID != u.ID || c.Role != u.Role {
		authFailure(w, errInvalidAuth)
		return
	}
	hash := hashPassword(in.Password)
	var recovery string
	var recoveryHash []byte
	if u.Role == "user" {
		recovery = newID()
		recoveryHash = tokenDigest(recovery)
	}
	var cookie *http.Cookie
	err = a.authTx(r.Context(), u.ID, "account.password", u.ID, func(tx *sql.Tx, now int64) error {
		if err := a.confirmCredentials(tx, now, c, in.OTP, "password"); err != nil {
			return err
		}
		if _, err := tx.Exec("UPDATE users SET password_hash=?,recovery_hash=? WHERE id=?", hash, recoveryHash, u.ID); err != nil {
			return err
		}
		var err error
		cookie, err = a.rotateSession(tx, now, u, r)
		return err
	})
	if err != nil {
		authFailure(w, err)
		return
	}
	http.SetCookie(w, cookie)
	send(w, 200, map[string]string{"recoveryCode": recovery})
}
