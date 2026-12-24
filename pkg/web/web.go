// Package web serves the embedded frontend build: static assets at their
// paths, SPA routes falling back to index.html.
package web

import (
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"io"
	"io/fs"
	"net/http"
	"path"
	"strings"
	"time"
)

//go:embed dist
var distFS embed.FS

const indexHTML = "index.html"

// assetsDir holds the Vite fingerprinted bundles, a content hash in every
// name means those responses can cache forever and never need revalidation.
const assetsDir = "assets/"

// assetsRoot is the bare assets directory, a request for it is never a route.
const assetsRoot = "assets"

// The two cache classes: only /assets/ caches long-term, everything else
// must revalidate on every load so an upgraded binary wins on the next visit.
const (
	cacheRevalidate = "no-cache"
	cacheImmutable  = "public, max-age=31536000, immutable"
)

// contentSecurityPolicy guards the SPA document. The script hash pins the
// inline theme-bootstrap, web_test.go recomputes it from the embedded
// document so an edit to that script fails there first. unsafe-inline covers
// shiki's style attributes, data: and blob: cover base64 transcript images.
const contentSecurityPolicy = "default-src 'self'; " +
	"script-src 'self' 'sha256-eXuypOrSsSDvDXeQzvBzS72R+cY/WoeQg5LUOjgbSn8='; " +
	"style-src 'self' 'unsafe-inline'; " +
	"img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; " +
	"object-src 'none'; base-uri 'self'; frame-ancestors 'none'"

// Handler serves the embedded dist directory. A miss renders the SPA
// document unless the name looks like an asset (has an extension or sits
// under assets/), so a broken script reference stays a visible 404 instead
// of silently parsing HTML.
func Handler() http.Handler {
	sub, err := fs.Sub(distFS, "dist")
	if err != nil { // unreachable for the embedded layout
		panic("web: embed dist missing: " + err.Error())
	}
	etags := fileETags(sub)
	docETag := etags[indexHTML]
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}

		name := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
		// fingerprinted names are never routes, so an assets/ miss stays a
		// visible 404 rather than serving the document
		isAsset := name == assetsRoot || strings.HasPrefix(name, assetsDir)
		if name == "" || name == indexHTML {
			// the root and a direct /index.html are document responses too
			serveDocument(w, r, sub, docETag)
			return
		}
		f, err := sub.Open(name)
		if err != nil {
			if isAsset || path.Ext(name) != "" {
				serveNotFound(w, r)
				return
			}
			serveDocument(w, r, sub, docETag)
			return
		}
		defer func() { _ = f.Close() }()

		fi, err := f.Stat()
		if err == nil && fi.IsDir() {
			if isAsset {
				serveNotFound(w, r)
				return
			}
			// directory hits are SPA routes in disguise (e.g. /sessions/)
			serveDocument(w, r, sub, docETag)
			return
		}

		// validators track the cache class: a matching If-None-Match yields a
		// 304, fingerprinted assets cache forever and never revalidate
		cache := cacheRevalidate
		if isAsset {
			cache = cacheImmutable
		} else if etag, ok := etags[name]; ok {
			w.Header().Set("ETag", etag)
		}
		w.Header().Set("Cache-Control", cache)
		content := f.(io.ReadSeeker)
		http.ServeContent(w, r, path.Base(name), time.Time{}, content)
	})
}

// serveNotFound answers a visible 404. No negative caching, so a rebuilt
// asset applies at once.
func serveNotFound(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", cacheRevalidate)
	http.NotFound(w, r)
}

// serveDocument serves the SPA document with its content security policy and
// revalidation headers. The etag pins the embedded bytes so conditional
// requests answer 304 until an upgraded binary changes the document.
func serveDocument(w http.ResponseWriter, r *http.Request, fsys fs.FS, etag string) {
	w.Header().Set("Content-Security-Policy", contentSecurityPolicy)
	w.Header().Set("Cache-Control", cacheRevalidate)
	w.Header().Set("ETag", etag)
	f, err := fsys.Open(indexHTML)
	if err != nil { // only for a broken embed, index.html always exists
		http.NotFound(w, r)
		return
	}
	defer func() { _ = f.Close() }()
	content := f.(io.ReadSeeker)
	http.ServeContent(w, r, indexHTML, time.Time{}, content)
}

// fileETags maps every non-asset file in fsys to the strong etag of its
// bytes. Fingerprinted assets never revalidate and carry none. Panics for a
// broken embed, like the dist check in Handler.
func fileETags(fsys fs.FS) map[string]string {
	out := make(map[string]string)
	err := fs.WalkDir(fsys, ".", func(name string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() || strings.HasPrefix(name, assetsDir) {
			return nil
		}
		b, err := fs.ReadFile(fsys, name)
		if err != nil {
			return err
		}
		sum := sha256.Sum256(b)
		out[name] = `"` + hex.EncodeToString(sum[:]) + `"`
		return nil
	})
	if err != nil { // unreachable for the embedded layout
		panic("web: embed dist unreadable: " + err.Error())
	}
	if _, ok := out[indexHTML]; !ok { // unreachable for the embedded layout
		panic("web: embed index.html missing")
	}
	return out
}
