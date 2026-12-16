package cloud

import (
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPublicFiles(t *testing.T) {
	dir := t.TempDir()
	for path, content := range map[string]string{"index.html": "portal", "account/index.html": "login", "ops/index.html": "ops", "assets/test.mp4": "0123456789", "home/main-6UOOA899.js": "module", "secret.txt": "private", "assets/file.db": "not for sale"} {
		file := filepath.Join(dir, path)
		if e := os.MkdirAll(filepath.Dir(file), 0700); e != nil {
			t.Fatal(e)
		}
		if e := os.WriteFile(file, []byte(content), 0600); e != nil {
			t.Fatal(e)
		}
	}
	f, e := os.Create(filepath.Join(dir, "index.html.gz"))
	if e != nil {
		t.Fatal(e)
	}
	gz := gzip.NewWriter(f)
	_, _ = gz.Write([]byte("portal"))
	gz.Close()
	f.Close()
	mux := http.NewServeMux()
	if e = mountSite(mux, dir); e != nil {
		t.Fatal(e)
	}
	for _, c := range []struct {
		path, enc, rg string
		code          int
		want          string
	}{
		{"/", "", "", 200, "portal"}, {"/account/", "", "", 200, "login"}, {"/ops/", "", "", 200, "ops"},
		{"/secret.txt", "", "", 404, ""}, {"/assets/file.db", "", "", 404, ""}, {"/assets/test.mp4", "", "bytes=2-5", 206, "2345"},
		{"/", "gzip", "", 200, "portal"}, {"/", "gzip;q=0", "", 200, "portal"}, {"/home/main-6UOOA899.js", "", "", 200, "module"},
	} {
		req := httptest.NewRequest("GET", c.path, nil)
		req.Header.Set("Accept-Encoding", c.enc)
		req.Header.Set("Range", c.rg)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != c.code {
			t.Errorf("%s status %d", c.path, rec.Code)
			continue
		}
		if c.code == 404 {
			continue
		}
		b := rec.Body.String()
		if c.enc == "gzip" {
			if rec.Header().Get("Content-Encoding") != "gzip" {
				t.Fatal("gzip unavailable")
			}
			r, e := gzip.NewReader(rec.Body)
			if e != nil {
				t.Fatal(e)
			}
			data, e := io.ReadAll(r)
			r.Close()
			if e != nil {
				t.Fatal(e)
			}
			b = string(data)
		}
		if b != c.want {
			t.Errorf("%s body mismatch", c.path)
		}
		if strings.Contains(c.path, ".js") && !strings.Contains(rec.Header().Get("Cache-Control"), "immutable") {
			t.Error("versioned bundle not cached")
		}
	}
}

func TestStaticMountAndApiShareOrigin(t *testing.T) {
	dir := t.TempDir()
	for _, p := range []string{"index.html", "account/index.html", "ops/index.html"} {
		path := filepath.Join(dir, p)
		if e := os.MkdirAll(filepath.Dir(path), 0700); e != nil {
			t.Fatal(e)
		}
		if e := os.WriteFile(path, []byte("site"), 0600); e != nil {
			t.Fatal(e)
		}
	}
	a, err := Open(Config{Database: filepath.Join(t.TempDir(), "db"), Origin: "http://localhost", StaticDir: dir, Key: [32]byte{1}})
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	for _, u := range []string{"/account/", "/", "/api/health"} {
		w := httptest.NewRecorder()
		a.Handler().ServeHTTP(w, httptest.NewRequest("GET", "http://localhost"+u, nil))
		if w.Code != 200 {
			t.Errorf("%s %d", u, w.Code)
		}
	}
}

func TestEqualSizeReleaseAndRevalidatedPage(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{"index.html", "account/index.html", "ops/index.html"} {
		file := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte("start"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	fixed, err := os.Stat(filepath.Join(dir, "index.html"))
	if err != nil {
		t.Fatal(err)
	}
	load := func(text, etag string) *httptest.ResponseRecorder {
		t.Helper()
		file := filepath.Join(dir, "index.html")
		if e := os.WriteFile(file, []byte(text), 0600); e != nil {
			t.Fatal(e)
		}
		if e := os.Chtimes(file, fixed.ModTime(), fixed.ModTime()); e != nil {
			t.Fatal(e)
		}
		mux := http.NewServeMux()
		if e := mountSite(mux, dir); e != nil {
			t.Fatal(e)
		}
		req := httptest.NewRequest("GET", "/", nil)
		if etag != "" {
			req.Header.Set("If-None-Match", etag)
		}
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		return rec
	}
	before := load("old entry", "").Header().Get("ETag")
	got := load("new entry", before)
	if got.Code != http.StatusOK || got.Body.String() != "new entry" || got.Header().Get("ETag") == before {
		t.Fatal("browser kept stale page after equal-size release", got.Code)
	}
	if load("new entry", got.Header().Get("ETag")).Code != http.StatusNotModified {
		t.Fatal("unchanged asset was retransmitted")
	}
}
