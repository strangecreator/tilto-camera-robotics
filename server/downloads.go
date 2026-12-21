package main

import (
	"maps"
	"mime"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"golang.org/x/time/rate"
)

const (
	boardCookie = "tilto_board_download"
	boardPath   = "/downloads/files/board/"
	grantTTL    = 10 * time.Minute
	versionPart = `(0|[1-9][0-9]*)`
	version     = versionPart + `\.` + versionPart + `\.` + versionPart
)

var installers = map[string]*regexp.Regexp{
	"receiver": regexp.MustCompile(`^Tilto-` + version + `-((mac|win)-(arm64|x64)\.zip|linux-(arm64|x64)\.tar\.gz)$`),
	"board":    regexp.MustCompile(`^Tilto-Board-` + version + `-(Setup\.exe|mac-(arm64|x64)\.app\.zip|linux-(arm64|x64)\.tar\.gz)$`),
}

type downloads struct {
	cfg      config
	attempts *rate.Limiter
	mu       sync.Mutex
	grants   map[string]time.Time
}

func (s *relay) mountDownloads(mux *http.ServeMux) {
	mux.Handle("GET /download", http.RedirectHandler("/downloads/", http.StatusPermanentRedirect))
	mux.Handle("GET /download/{$}", http.RedirectHandler("/downloads/", http.StatusPermanentRedirect))

	// Reserve this subtree even when the file store is disabled.
	mux.Handle("GET /downloads/files/", http.NotFoundHandler())
	if s.cfg.downloads == "" {
		return
	}

	d := &downloads{
		cfg:      s.cfg,
		attempts: rate.NewLimiter(rate.Every(2*time.Second), 10),
		grants:   make(map[string]time.Time),
	}
	mux.HandleFunc("POST /downloads/access", d.access)
	mux.HandleFunc("GET /downloads/files/{product}/{filename}", d.file)
}

func localHost(host string) bool {
	if name, _, err := net.SplitHostPort(host); err == nil {
		host = name
	}
	return strings.EqualFold(host, "localhost") || net.ParseIP(strings.Trim(host, "[]")).IsLoopback()
}

func (d *downloads) access(w http.ResponseWriter, r *http.Request) {
	if !d.attempts.Allow() {
		w.Header().Set("Retry-After", "2")
		fail(w, 429, "Too many access attempts")
		return
	}
	if d.cfg.creatorKey == "" || !authorized(r, d.cfg.creatorKey) {
		fail(w, 401, "Server access key required")
		return
	}

	// Only the random grant reaches the cookie jar. Expired entries are removed
	// at the next login. The access limiter bounds the number of live grants.
	now := time.Now()
	grant := token(32)
	d.mu.Lock()
	maps.DeleteFunc(d.grants, func(_ string, expiry time.Time) bool { return !now.Before(expiry) })
	d.grants[grant] = now.Add(grantTTL)
	d.mu.Unlock()

	local := d.cfg.dev && r.TLS == nil && localHost(r.Host) && localHost(r.RemoteAddr)
	http.SetCookie(w, &http.Cookie{
		Name: boardCookie, Value: grant, Path: boardPath, MaxAge: int(grantTTL.Seconds()),
		HttpOnly: true, Secure: !local, SameSite: http.SameSiteStrictMode,
	})
	w.Header().Set("Cache-Control", "private, no-store")
	w.WriteHeader(http.StatusNoContent)
}

func (d *downloads) permitted(r *http.Request) bool {
	cookie, err := r.Cookie(boardCookie)
	if err != nil || d.cfg.creatorKey == "" {
		return false
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	return time.Now().Before(d.grants[cookie.Value])
}

// ServeContent strips cache headers from range errors. Keep every Board response private.
type boardResponse struct{ http.ResponseWriter }

func (w boardResponse) WriteHeader(status int) {
	w.Header().Set("Cache-Control", "private, no-store")
	w.ResponseWriter.WriteHeader(status)
}

func (d *downloads) file(w http.ResponseWriter, r *http.Request) {
	product, name := r.PathValue("product"), r.PathValue("filename")
	if pattern := installers[product]; pattern == nil || !pattern.MatchString(name) {
		http.NotFound(w, r)
		return
	}

	controller := http.NewResponseController(w)
	if product == "board" {
		w = boardResponse{w}
		if !d.permitted(r) {
			fail(w, 401, "Server access key required")
			return
		}
	}

	// Reject symlinks, directories and special files. Keep each product under
	// its own filesystem root so a receiver path cannot resolve to a Board file.
	dir := filepath.Join(d.cfg.downloads, product)
	if info, err := os.Lstat(dir); err != nil || !info.IsDir() {
		http.NotFound(w, r)
		return
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer root.Close()
	info, err := root.Lstat(name)
	if err != nil || !info.Mode().IsRegular() {
		http.NotFound(w, r)
		return
	}
	file, err := root.Open(name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer file.Close()

	// Large installers can outlast the relay's 30-second request deadline.
	controller.SetWriteDeadline(time.Time{})
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
	http.ServeContent(w, r, name, info.ModTime(), file)
}
