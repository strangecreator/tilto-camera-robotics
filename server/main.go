package main

import (
	"context"
	"errors"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"golang.org/x/time/rate"
)

type config struct {
	root, updates, downloads, creatorKey, publicIP string
	dev                                            bool
	tcpAddr                                        string
	origins                                        map[string]bool
	maxRooms, maxViews                             int
}

func env(key, fallback string) string {
	if s := os.Getenv(key); s != "" {
		return s
	}
	return fallback
}

func count(key string, fallback int) int {
	value, err := strconv.Atoi(env(key, strconv.Itoa(fallback)))
	if err != nil || value < 1 {
		log.Fatalf("%s needs a positive integer", key)
	}
	return value
}

func settings() config {
	c := config{
		root:       env("TILTO_ROOT", ".."),
		updates:    os.Getenv("TILTO_UPDATES"),
		downloads:  os.Getenv("TILTO_DOWNLOADS"),
		publicIP:   os.Getenv("TILTO_PUBLIC_IP"),
		creatorKey: os.Getenv("TILTO_CREATOR_KEY"),
		dev:        os.Getenv("TILTO_DEV") == "1",
		origins:    map[string]bool{"tilto://app": true},
		maxRooms:   count("TILTO_MAX_ROOMS", 12),
		maxViews:   count("TILTO_MAX_VIEWS", 4),
	}

	if os.Getenv("TILTO_TCP_PORT") != "" {
		c.tcpAddr = ":" + strconv.Itoa(count("TILTO_TCP_PORT", 50000))
	}

	for _, origin := range strings.Split(os.Getenv("TILTO_ORIGINS"), ",") {
		c.origins[strings.TrimSpace(origin)] = true
	}
	if c.dev {
		c.origins["null"] = true
	}
	return c
}

func main() {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()

	cfg := settings()
	port := count("TILTO_UDP_PORT", 50000)
	conn, err := net.ListenUDP("udp4", &net.UDPAddr{Port: port})
	if err != nil {
		log.Fatal(err)
	}

	relay, err := newRelay(cfg, conn)
	if err != nil {
		log.Fatal(err)
	}
	defer relay.close()
	go relay.sweep(ctx)

	srv := &http.Server{
		Addr:              env("TILTO_HTTP", "127.0.0.1:8080"),
		Handler:           relay.routes(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       12 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    16 << 10,
	}
	log.Printf("Tilto relay on %s and UDP %d", srv.Addr, port)
	if cfg.tcpAddr != "" {
		log.Printf("ICE-TCP fallback on %s", cfg.tcpAddr)
	}
	if cfg.creatorKey == "" {
		log.Print("Meeting creation is public. Set TILTO_CREATOR_KEY to limit access.")
	}

	done := make(chan error, 1)
	go func() { done <- srv.ListenAndServe() }()

	select {
	case err := <-done:
		if !errors.Is(err, http.ErrServerClosed) {
			log.Fatal(err)
		}
	case <-ctx.Done():
		deadline, stop := context.WithTimeout(context.Background(), 5*time.Second)
		defer stop()
		if err := srv.Shutdown(deadline); err != nil {
			log.Print(err)
		}
	}
}

func redirectPage(w http.ResponseWriter, r *http.Request, directory string, status int) {
	// Use a clean local path so an encoded slash cannot turn the destination into a hostname.
	target := url.URL{Path: strings.TrimSuffix(directory, "/") + "/", RawQuery: r.URL.RawQuery}
	http.Redirect(w, r, target.RequestURI(), status)
}

// Only static distribution roots are exposed. Disable directory browsing and
// hidden files, including accidental copies of build credentials.
func static(dir string) http.Handler {
	fs := http.Dir(dir)
	files := http.FileServer(fs)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := "/" + strings.TrimPrefix(path.Clean(r.URL.Path), "/")
		if strings.Contains(name, "/.") && name != "/." {
			http.NotFound(w, r)
			return
		}
		if name == "/." {
			name = "/"
		}
		if strings.HasSuffix(r.URL.Path, "/") || r.URL.Path == "" {
			name = path.Join(name, "index.html")
		}

		f, err := fs.Open(name)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		s, err := f.Stat()
		f.Close()
		if err != nil {
			http.NotFound(w, r)
			return
		}
		if s.IsDir() {
			// Keep the trailing slash for relative module and stylesheet URLs.
			redirectPage(w, r, name, http.StatusTemporaryRedirect)
			return
		}
		files.ServeHTTP(w, r)
	})
}

func (s *relay) routes() http.Handler {
	mux := http.NewServeMux()
	site := static(filepath.Join(s.cfg.root, "site"))
	mux.Handle("GET /", site)
	s.mountDownloads(mux)
	mux.HandleFunc("GET /meetings/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if len(id) == 12 && !strings.Contains(id, ".") {
			http.ServeFile(w, r, filepath.Join(s.cfg.root, "site", "meetings", "index.html"))
			return
		}
		site.ServeHTTP(w, r)
	})
	mux.Handle("GET /shared/", http.StripPrefix("/shared", static(filepath.Join(s.cfg.root, "shared"))))
	if s.cfg.dev {
		mux.Handle("GET /receiver/", http.StripPrefix("/receiver", static(filepath.Join(s.cfg.root, "desktop", "renderer"))))
	}
	if s.cfg.updates != "" {
		mux.Handle("GET /updates/", http.StripPrefix("/updates", static(s.cfg.updates)))
	}

	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) { jsonResponse(w, 200, map[string]string{"status": "ok"}) })
	mux.HandleFunc("POST /meetings/v1", s.create)
	mux.HandleFunc("DELETE /meetings/v1/{id}", s.end)
	mux.HandleFunc("POST /stream/v1/{id}/{role}", s.negotiate)
	mux.HandleFunc("POST /stream/v1/{id}/camera", s.camera)
	mux.HandleFunc("GET /stream/v1/{id}/camera", s.camera)
	const diagnostics = "POST /stream/v1/{id}/{role}/diagnostics"
	mux.HandleFunc(diagnostics, s.diagnostics)
	const boardDiagnostics = "POST /control/v1/{id}/diagnostics"
	mux.HandleFunc(boardDiagnostics, s.boardDiagnostics)
	mux.HandleFunc("GET /control/v1/{id}/{role}", s.control)

	// Browser and desktop origins use the same check, including WebSocket upgrades.
	handshakes := rate.NewLimiter(30, 60)
	reports := rate.NewLimiter(30, 90)
	boardRate := boardReportsPerSecond * s.cfg.maxRooms
	boardReports := rate.NewLimiter(rate.Limit(boardRate), max(90, boardRate))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Cache-Control", "no-cache")

		origin := r.Header.Get("Origin")
		if origin != "" {
			secure := origin == "https://"+r.Host
			local := origin == "http://"+r.Host && (s.cfg.dev || s.cfg.publicIP == "")
			if !secure && !local && !s.cfg.origins[origin] {
				fail(w, 403, "Origin refused")
				return
			}
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
		}

		if r.Method == "OPTIONS" {
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type")
			w.WriteHeader(http.StatusNoContent)
			return
		}

		if r.Method != "GET" || strings.HasPrefix(r.URL.Path, "/control/") {
			limiter := handshakes
			switch _, pattern := mux.Handler(r); pattern {
			case diagnostics:
				limiter = reports
			case boardDiagnostics:
				limiter = boardReports
			}
			if !limiter.Allow() {
				fail(w, 429, "Too many requests")
				return
			}
		}
		mux.ServeHTTP(w, r)
	})
}
