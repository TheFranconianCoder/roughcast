// Package web embeds the built PWA into the same binary as the API.
package web

import (
	"embed"
	"io/fs"
	"net/http"
	"strings"
)

//go:embed all:dist
var distFS embed.FS

// Handler serves the PWA. Unknown non-asset paths fall back to index.html so client-side routes
// survive a reload.
func Handler() http.Handler {
	sub, err := fs.Sub(distFS, "dist")
	if err != nil {
		panic(err)
	}
	index, indexErr := fs.ReadFile(sub, "index.html")
	if indexErr != nil {
		return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			serveHTML(w, http.StatusOK, []byte(notBuiltPage))
		})
	}

	files := http.FileServer(http.FS(sub))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			files.ServeHTTP(w, r)
			return
		}
		setCacheHeaders(w, r.URL.Path)
		if strings.HasSuffix(r.URL.Path, ".webmanifest") {
			w.Header().Set("Content-Type", "application/manifest+json")
		}
		name := strings.TrimPrefix(r.URL.Path, "/")
		if name == "" {
			serveHTML(w, http.StatusOK, index)
			return
		}
		if exists(sub, name) {
			files.ServeHTTP(w, r)
			return
		}
		if strings.Contains(lastSegment(name), ".") {
			http.NotFound(w, r)
			return
		}
		serveHTML(w, http.StatusOK, index)
	})
}

func setCacheHeaders(w http.ResponseWriter, path string) {
	if strings.HasPrefix(path, "/assets/") {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		return
	}
	w.Header().Set("Cache-Control", "no-cache")
}

func exists(sub fs.FS, name string) bool {
	f, err := sub.Open(name)
	if err != nil {
		return false
	}
	_ = f.Close()
	return true
}

func lastSegment(p string) string {
	if i := strings.LastIndexByte(p, '/'); i >= 0 {
		return p[i+1:]
	}
	return p
}

func serveHTML(w http.ResponseWriter, status int, body []byte) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(status)
	_, _ = w.Write(body)
}

const notBuiltPage = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Roughcast</title></head>
<body style="font-family:system-ui;margin:3rem;color:#111">
<h1>UI not built</h1>
<p>The PWA assets are missing from this binary. Build them with <code>task web:build</code>
(or <code>cd web &amp;&amp; pnpm install &amp;&amp; pnpm run build</code>) and rebuild the binary.</p>
</body></html>`
