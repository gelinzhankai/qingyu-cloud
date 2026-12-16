package cloud

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"path"
	"strings"
	"time"
)

type privateHandler func(http.ResponseWriter, *http.Request, Actor)

// An old tab may still be showing a different person's form. Never use the
// expectation as authentication: compare only after looking up the cookie.
func wrongOwner(w http.ResponseWriter, r *http.Request, u Actor) bool {
	if expected := r.Header.Get("X-QY-Account"); expected != "" && expected != u.ID {
		fail(w, 401, "account_changed", "登录账号已切换，请重新核对")
		return true
	}
	return false
}

func (a *App) member(h privateHandler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		user, err := a.lookupSession(r)
		switch {
		case err == nil:
			if !wrongOwner(w, r, user) {
				h(w, r, user)
			}
		case errors.Is(err, sql.ErrNoRows):
			fail(w, 401, "unauthorized", "请先登录")
		default:
			internalError(w)
		}
	}
}

func (a *App) admin(h privateHandler) http.HandlerFunc {
	return a.member(func(w http.ResponseWriter, r *http.Request, u Actor) {
		if u.Role != "admin" {
			fail(w, 403, "forbidden", "需要运营权限")
			return
		}
		h(w, r, u)
	})
}

func (a *App) guard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hdr := w.Header()
		hdr.Set("Cache-Control", "no-store")
		hdr.Set("Referrer-Policy", "no-referrer")
		hdr.Set("X-Content-Type-Options", "nosniff")
		hdr.Set("X-Frame-Options", "DENY")
		hdr.Set("Cross-Origin-Resource-Policy", "same-origin")
		hdr.Set("Cross-Origin-Opener-Policy", "same-origin")
		hdr.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()")
		hdr.Set("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'")
		if !strings.EqualFold(r.Host, a.host) {
			fail(w, 421, "bad_host", "访问地址无效")
			return
		}
		// A private feed must never pass through ServeMux's path-cleaning redirects.
		if clean := path.Clean(r.URL.Path); clean == "/feed" || strings.HasPrefix(clean, "/feed/") || strings.HasPrefix(r.URL.Path, "/feed/") {
			a.serveManagedFeed(w, r)
			return
		}
		if r.Method != "GET" && r.Method != "HEAD" && r.Method != "POST" {
			fail(w, 405, "method", "不支持此请求方式")
			return
		}
		if strings.HasPrefix(r.URL.Path, "/api/") {
			if !a.allowed("all:"+clientIP(r), 360, time.Minute) {
				hdr.Set("Retry-After", "60")
				fail(w, 429, "rate_limit", "访问频繁，请稍后再试")
				return
			}
			if r.Method == "POST" {
				if r.Header.Get("Origin") != a.origin || r.Header.Get("X-QY-Request") != "1" ||
					(r.Header.Get("Sec-Fetch-Site") != "" && r.Header.Get("Sec-Fetch-Site") != "same-origin") {
					fail(w, 403, "origin", "请从本站重新提交")
					return
				}
				t, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
				if err != nil || t != "application/json" {
					fail(w, 415, "type", "请求格式不正确")
					return
				}
				// Read the bounded body before authenticating. A stalled sender cannot
				// keep a previously approved operation alive by withholding the body.
				raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<10))
				if err != nil {
					fail(w, 413, "size", "请求内容过大或不完整")
					return
				}
				raw = bytes.TrimSpace(raw)
				if len(raw) == 0 || raw[0] != '{' {
					fail(w, 400, "invalid", "请提交有效对象")
					return
				}
				r.Body = io.NopCloser(bytes.NewReader(raw))
			}
		}
		next.ServeHTTP(w, r)
	})
}

func decode(w http.ResponseWriter, r *http.Request, out any) bool {
	raw, err := io.ReadAll(r.Body)
	raw = bytes.TrimSpace(raw)
	if err != nil || len(raw) == 0 || raw[0] != '{' {
		fail(w, 400, "invalid", "请提交有效对象")
		return false
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if dec.Decode(out) != nil || dec.Decode(new(any)) != io.EOF {
		fail(w, 400, "invalid", "请检查提交的内容")
		return false
	}
	return true
}

func send(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, status int, code, message string) {
	send(w, status, map[string]string{"code": code, "error": message})
}
func internalError(w http.ResponseWriter) {
	fail(w, 500, "internal", "暂时无法处理，请稍后重试")
}
