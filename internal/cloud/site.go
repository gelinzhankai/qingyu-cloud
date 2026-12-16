package cloud

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var hashedName = regexp.MustCompile(`-[A-Za-z0-9_]{8,32}\.(js|css|woff2|webp|png|mp4|avif)$`)
var publicLicense = regexp.MustCompile(`^assets/(Lucide|LobeHub|SimpleIcons)-LICENSE\.txt$`)
var publicFile = regexp.MustCompile(`^(?:assets|account|home|ops|shared)/[A-Za-z0-9_./-]+\.(?:js|css|ico|png|webp|jpg|avif|mp4|woff2|svg)$`)

type publicAsset struct {
	path, cache, contentType string
	etag                     map[string]string
	br, gz                   bool
}

// Release archives normalize modification times. Equal-length pages may refer
// to entirely different chunks, so fingerprint each encoded representation once.
func fileTag(name string) (string, error) {
	f, err := os.Open(name)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err = io.Copy(h, f); err != nil {
		return "", err
	}
	return strconv.Quote(hex.EncodeToString(h.Sum(nil)[:16])), nil
}

// Build an allow-list once per immutable deployment. No directory listing,
// private config files, maps, raw compression suffixes or arbitrary fallback.
func mountSite(mux *http.ServeMux, dir string) error {
	files := map[string]publicAsset{}
	pages := map[string]string{"index.html": "/", "account/index.html": "/account/", "ops/index.html": "/ops/"}
	err := filepath.WalkDir(dir, func(name string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !d.Type().IsRegular() {
			return nil
		}
		rel, e := filepath.Rel(dir, name)
		if e != nil {
			return e
		}
		rel = filepath.ToSlash(rel)
		url, html := pages[rel]
		if !html {
			if (!publicFile.MatchString(rel) && !publicLicense.MatchString(rel)) || strings.Contains("/"+rel, "/.") {
				return nil
			}
			url = "/" + rel
		}
		entry := publicAsset{path: name, contentType: mime.TypeByExtension(path.Ext(url)), cache: "public, max-age=3600, must-revalidate"}
		if html {
			entry.contentType = "text/html; charset=utf-8"
			entry.cache = "no-cache"
			if url != "/" {
				entry.cache = "no-store"
			}
		}
		if path.Ext(rel) == ".svg" {
			entry.contentType = "image/svg+xml"
		}
		if path.Ext(rel) == ".js" {
			entry.contentType = "text/javascript; charset=utf-8"
		}
		if path.Ext(rel) == ".mp4" {
			entry.contentType = "video/mp4"
		}
		if hashedName.MatchString(rel) {
			entry.cache = "public, max-age=31536000, immutable"
		}
		exists := func(p string) bool { f, err := os.Lstat(p); return err == nil && f.Mode().IsRegular() }
		entry.br = exists(name + ".br")
		entry.gz = exists(name + ".gz")
		entry.etag = make(map[string]string, 3)
		for enc, suffix := range map[string]string{"": "", "br": ".br", "gzip": ".gz"} {
			if enc == "br" && !entry.br || enc == "gzip" && !entry.gz {
				continue
			}
			stamp, e := fileTag(name + suffix)
			if e != nil {
				return e
			}
			entry.etag[enc] = stamp
		}
		files[url] = entry
		return nil
	})
	if err != nil {
		return err
	}
	for _, u := range pages {
		if _, ok := files[u]; !ok {
			return errors.New("missing site entry " + u)
		}
	}
	mux.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) {
		entry, ok := files[r.URL.Path]
		if !ok {
			if r.URL.Path == "/account" || r.URL.Path == "/ops" {
				http.Redirect(w, r, r.URL.Path+"/", http.StatusPermanentRedirect)
				return
			}
			http.NotFound(w, r)
			return
		}
		entry.serve(w, r)
	})
	return nil
}

func accepts(header, codec string) bool {
	for _, token := range strings.Split(header, ",") {
		name, opts, _ := strings.Cut(strings.TrimSpace(token), ";")
		if !strings.EqualFold(strings.TrimSpace(name), codec) {
			continue
		}
		if opts == "" {
			return true
		}
		k, v, ok := strings.Cut(strings.TrimSpace(opts), "=")
		q, err := strconv.ParseFloat(strings.TrimSpace(v), 32)
		return ok && strings.EqualFold(k, "q") && err == nil && q > 0 && q <= 1
	}
	return false
}

func (f publicAsset) serve(w http.ResponseWriter, r *http.Request) {
	header := w.Header()
	file := f.path
	encoding := ""
	if f.br || f.gz {
		header.Set("Vary", "Accept-Encoding")
		a := r.Header.Get("Accept-Encoding")
		if r.Header.Get("Range") == "" {
			switch {
			case f.br && accepts(a, "br"):
				file += ".br"
				encoding = "br"
			case f.gz && accepts(a, "gzip"):
				file += ".gz"
				encoding = "gzip"
			}
		}
	}
	stream, e := os.Open(file)
	if e != nil {
		http.NotFound(w, r)
		return
	}
	defer stream.Close()
	fi, e := stream.Stat()
	if e != nil {
		http.NotFound(w, r)
		return
	}
	if encoding != "" {
		header.Set("Content-Encoding", encoding)
		header.Set("Content-Length", strconv.FormatInt(fi.Size(), 10))
	}
	header.Set("Content-Type", f.contentType)
	header.Set("Cache-Control", f.cache)
	header.Set("ETag", f.etag[encoding])
	http.ServeContent(w, r, f.path, time.Time{}, stream)
}
