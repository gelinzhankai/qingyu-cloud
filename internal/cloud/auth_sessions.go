package cloud

import (
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"time"
)

func (a *App) cookieName() string {
	if a.secure {
		return "__Secure-qy"
	}
	return "qy-local"
}

func (a *App) sessionCookie(token string, now, expires int64) *http.Cookie {
	// A host can serve unrelated applications on other paths and ports.
	// Never set Domain or send this cookie with requests outside /api/.
	return &http.Cookie{
		Name: a.cookieName(), Value: token, Path: "/api/", HttpOnly: true, Secure: a.secure, SameSite: http.SameSiteStrictMode,
		MaxAge: int(expires - now), Expires: time.Unix(expires, 0).UTC(),
	}
}

func (a *App) clearCookie(w http.ResponseWriter) {
	http.SetCookie(w, a.sessionCookie("", 1, 0))
}

func (a *App) authenticate(r *http.Request) (Actor, bool) {
	u, err := a.lookupSession(r)
	return u, err == nil
}

// The prefix is included in the stored digest. Restoring TOTP, even by
// reverting to the old release (64-byte cookies only), rejects these grants.
const passwordLoginPrefix = "p."

func (a *App) newSessionToken(u Actor) string {
	token := newID() + newID()
	if u.Role == "admin" && a.adminLogin == "password" {
		return passwordLoginPrefix + token
	}
	return token
}

func (a *App) lookupSession(r *http.Request) (Actor, error) {
	cookies := r.CookiesNamed(a.cookieName())
	if len(cookies) != 1 {
		return Actor{}, sql.ErrNoRows
	}
	token := cookies[0].Value
	if len(token) != 64 && !(a.adminLogin == "password" && strings.HasPrefix(token, passwordLoginPrefix) && len(token) == 64+len(passwordLoginPrefix)) {
		return Actor{}, sql.ErrNoRows
	}
	var u Actor
	err := a.db.QueryRowContext(r.Context(), `SELECT u.id,u.email,u.role,s.id FROM sessions s
		JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?`, tokenDigest(token), a.now().Unix()).
		Scan(&u.ID, &u.Email, &u.Role, &u.SessionID)
	return u, err
}

func (a *App) currentSession(w http.ResponseWriter, r *http.Request) {
	u, err := a.lookupSession(r)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		internalError(w)
		return
	}
	data := map[string]any{"user": nil}
	if err == nil {
		data["user"] = u
	}
	if r.URL.Query().Get("portal") == "ops" {
		data["adminLogin"] = a.adminLogin
	}
	send(w, 200, data)
}

// Keep a coarse, printable device label only. Raw UA strings may carry
// identifying information and are fully controlled by the client.
func sessionDevice(ua string) string {
	os := "其他设备"
	switch {
	case strings.Contains(ua, "iPhone"):
		os = "iPhone"
	case strings.Contains(ua, "iPad"):
		os = "iPad"
	case strings.Contains(ua, "Android"):
		os = "Android"
	case strings.Contains(ua, "Windows"):
		os = "Windows"
	case strings.Contains(ua, "Macintosh"):
		os = "macOS"
	case strings.Contains(ua, "Linux"):
		os = "Linux"
	}
	for _, browser := range []struct{ mark, name string }{{"Edg/", "Edge"}, {"Firefox/", "Firefox"}, {"Chrome/", "Chrome"}, {"Safari/", "Safari"}} {
		if strings.Contains(ua, browser.mark) {
			return os + " · " + browser.name
		}
	}
	return os
}

func (a *App) openSession(tx *sql.Tx, now int64, u Actor, r *http.Request) (*http.Cookie, error) {
	if _, err := tx.Exec("DELETE FROM sessions WHERE expires_at<=?", now); err != nil {
		return nil, err
	}
	// A new login replaces the prior bearer in this browser, if any.
	if old, err := r.Cookie(a.cookieName()); err == nil {
		if _, err = tx.Exec("DELETE FROM sessions WHERE token_hash=?", tokenDigest(old.Value)); err != nil {
			return nil, err
		}
	}
	expires := now + 30*24*3600
	if u.Role == "admin" {
		expires = now + 8*3600
	}
	token := a.newSessionToken(u)
	_, err := tx.Exec(`INSERT INTO sessions(id,user_id,token_hash,created_at,expires_at,device)
		VALUES(?,?,?,?,?,?)`, newID(), u.ID, tokenDigest(token), now, expires, sessionDevice(r.UserAgent()))
	if err != nil {
		return nil, err
	}
	return a.sessionCookie(token, now, expires), nil
}

func (a *App) rotateSession(tx *sql.Tx, now int64, u Actor, r *http.Request) (*http.Cookie, error) {
	old, err := r.Cookie(a.cookieName())
	if err != nil {
		return nil, errInvalidAuth
	}
	token := a.newSessionToken(u)
	var expires int64
	err = tx.QueryRow(`UPDATE sessions SET token_hash=? WHERE id=? AND user_id=?
		AND token_hash=? AND expires_at>? RETURNING expires_at`, tokenDigest(token), u.SessionID, u.ID, tokenDigest(old.Value), now).Scan(&expires)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errInvalidAuth
	}
	if err != nil {
		return nil, err
	}
	if _, err = tx.Exec("DELETE FROM sessions WHERE user_id=? AND id<>?", u.ID, u.SessionID); err != nil {
		return nil, err
	}
	return a.sessionCookie(token, now, expires), nil
}

type sessionInfo struct {
	ID        string `json:"id"`
	Current   bool   `json:"current"`
	CreatedAt int64  `json:"createdAt"`
	ExpiresAt int64  `json:"expiresAt"`
	Device    string `json:"device"`
}

func (a *App) listSessions(w http.ResponseWriter, r *http.Request, u Actor) {
	rows, err := a.db.QueryContext(r.Context(), `SELECT id,created_at,expires_at,device FROM sessions
		WHERE user_id=? AND expires_at>? ORDER BY created_at DESC,rowid DESC`, u.ID, a.now().Unix())
	if err != nil {
		internalError(w)
		return
	}
	defer rows.Close()
	out := make([]sessionInfo, 0)
	for rows.Next() {
		var s sessionInfo
		if err = rows.Scan(&s.ID, &s.CreatedAt, &s.ExpiresAt, &s.Device); err != nil {
			internalError(w)
			return
		}
		s.Current = s.ID == u.SessionID
		out = append(out, s)
	}
	if rows.Err() != nil {
		internalError(w)
		return
	}
	send(w, 200, map[string]any{"sessions": out})
}

func (a *App) logout(w http.ResponseWriter, r *http.Request) {
	if !decode(w, r, &struct{}{}) {
		return
	}
	user, err := a.lookupSession(r)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		internalError(w)
		return
	}
	if err == nil {
		if wrongOwner(w, r, user) {
			return
		}
		err = a.removeSession(r, user, user.SessionID, "session.logout")
		if err != nil && !errors.Is(err, errNoSession) && !errors.Is(err, errInvalidAuth) {
			internalError(w)
			return
		}
	}
	a.clearCookie(w)
	send(w, 200, map[string]bool{"ok": true})
}

func (a *App) revokeSession(w http.ResponseWriter, r *http.Request, u Actor) {
	if !decode(w, r, &struct{}{}) {
		return
	}
	id := r.PathValue("id")
	if err := a.removeSession(r, u, id, "session.revoke"); err != nil {
		authFailure(w, err)
		return
	}
	if id == u.SessionID {
		a.clearCookie(w)
	}
	send(w, 200, map[string]bool{"ok": true})
}

func (a *App) removeSession(r *http.Request, u Actor, id, action string) error {
	cookie, err := r.Cookie(a.cookieName())
	if err != nil {
		return errInvalidAuth
	}
	return a.authTx(r.Context(), u.ID, action, id, func(tx *sql.Tx, now int64) error {
		// A slow request can outlive its own session between authentication
		// and decoding the body. Re-check the original bearer under the lock.
		var live bool
		err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM sessions
			WHERE id=? AND user_id=? AND token_hash=? AND expires_at>?)`,
			u.SessionID, u.ID, tokenDigest(cookie.Value), now).Scan(&live)
		if err != nil {
			return err
		}
		if !live {
			return errInvalidAuth
		}
		res, err := tx.Exec("DELETE FROM sessions WHERE id=? AND user_id=? AND expires_at>?", id, u.ID, now)
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err == nil && n != 1 {
			return errNoSession
		}
		return err
	})
}
