package main

import (
	"encoding/json"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"time"
)

const (
	versionPart = `(0|[1-9][0-9]*)`
	version     = versionPart + `\.` + versionPart + `\.` + versionPart
)

var installers = map[string]*regexp.Regexp{
	"receiver": regexp.MustCompile(`^Tilto-` + version + `-((mac|win)-(arm64|x64)\.zip|linux-(arm64|x64)\.tar\.gz)$`),
	"board":    regexp.MustCompile(`^Tilto-Board-` + version + `(-r2)?-(Setup\.exe|mac-(arm64|x64)\.app\.zip|linux-(arm64|x64)\.tar\.gz)$`),
}

func (s *relay) mountDownloads(mux *http.ServeMux) {
	redirect := func(w http.ResponseWriter, r *http.Request) {
		redirectPage(w, r, "/downloads", http.StatusPermanentRedirect)
	}

	mux.HandleFunc("GET /download", redirect)
	mux.HandleFunc("GET /download/{$}", redirect)

	// Reserve this subtree even when the file store is disabled.
	mux.Handle("GET /downloads/files/", http.NotFoundHandler())
	if s.cfg.downloads == "" {
		return
	}

	mux.HandleFunc("GET /downloads/files/{product}/{filename}", s.download)
}

// Read the active catalog on each download so retiring a package takes effect
// immediately, even when its file remains on disk during a rollout.
func (s *relay) published(product, name string) bool {
	data, err := os.ReadFile(filepath.Join(s.cfg.root, "site", "downloads", "releases.json"))
	if err != nil {
		return false
	}

	var catalog map[string][]struct {
		Files []struct{ Name string }
	}
	if json.Unmarshal(data, &catalog) != nil {
		return false
	}
	for _, release := range catalog[product] {
		for _, file := range release.Files {
			if file.Name == name {
				return true
			}
		}
	}
	return false
}

func (s *relay) download(w http.ResponseWriter, r *http.Request) {
	product, name := r.PathValue("product"), r.PathValue("filename")
	if pattern := installers[product]; pattern == nil || !pattern.MatchString(name) || !s.published(product, name) {
		http.NotFound(w, r)
		return
	}

	// Serve only regular files in the selected product directory.
	dir := filepath.Join(s.cfg.downloads, product)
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
	http.NewResponseController(w).SetWriteDeadline(time.Time{})
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
	http.ServeContent(w, r, name, info.ModTime(), file)
}
