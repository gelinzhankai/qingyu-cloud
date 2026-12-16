// Package cloud owns the isolated store, customer accounts and operator APIs.
package cloud

import (
	"database/sql"
	"errors"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

type Config struct {
	Database     string
	AdminLogin   string
	Origin       string
	Key          [32]byte
	DeliveryHost string
	StaticDir    string
}

type App struct {
	db                         *sql.DB
	adminLogin                 string
	now                        func() time.Time
	key                        [32]byte
	origin, host, deliveryHost string
	secure                     bool
	hashSlots                  chan struct{}
	limitMu                    sync.Mutex
	limits                     map[string]window
	nextSweep                  time.Time
	handler                    http.Handler
}

type Actor struct {
	ID        string `json:"id"`
	Email     string `json:"email"`
	Role      string `json:"role"`
	SessionID string `json:"-"`
}

type window struct {
	count int
	end   time.Time
}

// Open initializes a new path or verifies an existing Qingyu database.
func Open(c Config) (*App, error) {
	return openApp(c, openOrCreate)
}

// OpenExisting never creates a database, even if it disappears while opening.
func OpenExisting(c Config) (*App, error) {
	return openApp(c, requireExisting)
}

// Create is the exclusive initialization path used by the init command.
func Create(c Config) (*App, error) {
	return openApp(c, requireNew)
}

func openApp(c Config, mode openMode) (*App, error) {
	switch c.AdminLogin {
	case "":
		c.AdminLogin = "totp"
	case "totp", "password":
	default:
		return nil, errors.New("unknown administrator login policy")
	}
	u, err := url.Parse(c.Origin)
	if err != nil || u.Hostname() == "" || u.User != nil || u.Path != "" || u.Fragment != "" || u.RawQuery != "" ||
		(u.Scheme != "https" && !(u.Scheme == "http" && (u.Hostname() == "localhost" || net.ParseIP(u.Hostname()).IsLoopback()))) {
		return nil, errors.New("a single HTTPS origin (HTTP on loopback only) is required")
	}
	if c.Database == "" || c.Key == ([32]byte{}) {
		return nil, errors.New("a separate database and encryption key are required")
	}
	db, err := openDatabase(c.Database, c.Key, mode)
	if err != nil {
		return nil, err
	}
	a := &App{
		db: db, now: time.Now, key: c.Key, origin: c.Origin, host: u.Host, deliveryHost: c.DeliveryHost,
		adminLogin: c.AdminLogin, secure: u.Scheme == "https", hashSlots: make(chan struct{}, 2), limits: make(map[string]window),
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		if err := a.db.PingContext(r.Context()); err != nil {
			fail(w, 503, "unavailable", "服务暂不可用")
			return
		}
		send(w, 200, map[string]bool{"ok": true})
	})
	a.authRoutes(mux)
	a.billingRoutes(mux)
	a.supportRoutes(mux)
	missing := func(w http.ResponseWriter, r *http.Request) { fail(w, 404, "not_found", "未找到此接口") }
	mux.HandleFunc("GET /api/", missing)
	mux.HandleFunc("POST /api/", missing)
	if c.StaticDir != "" {
		if err := mountSite(mux, c.StaticDir); err != nil {
			db.Close()
			return nil, err
		}
	}
	a.handler = a.guard(mux)
	return a, nil
}

func (a *App) Handler() http.Handler { return a.handler }
func (a *App) Close() error          { return a.db.Close() }

func (a *App) allowed(bucket string, n int, period time.Duration) bool {
	now := a.now()
	a.limitMu.Lock()
	defer a.limitMu.Unlock()
	if !now.Before(a.nextSweep) {
		for k, v := range a.limits {
			if !now.Before(v.end) {
				delete(a.limits, k)
			}
		}
		a.nextSweep = now.Add(time.Minute)
	}
	v, found := a.limits[bucket]
	if !found && len(a.limits) >= 20000 {
		return false
	}
	if !now.Before(v.end) {
		v = window{end: now.Add(period)}
	}
	if v.count >= n {
		return false
	}
	v.count++
	a.limits[bucket] = v
	return true
}

func clientIP(r *http.Request) string {
	host, _, e := net.SplitHostPort(r.RemoteAddr)
	if e != nil {
		host = r.RemoteAddr
	}
	ip := net.ParseIP(host)
	if ip.IsLoopback() {
		if real := net.ParseIP(strings.TrimSpace(r.Header.Get("X-Real-IP"))); real != nil {
			return real.String()
		}
	}
	if ip == nil {
		return "unknown"
	}
	return ip.String()
}
