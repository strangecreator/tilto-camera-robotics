package main

import (
	"io"
	"mime"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

const (
	boardFile    = "Tilto-Board-0.1.8-Setup.exe"
	receiverFile = "Tilto-0.1.8-win-x64.zip"
)

func testDownloads(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	for product, filename := range map[string]string{"receiver": receiverFile, "board": boardFile} {
		dir := filepath.Join(root, product)
		check(t, os.Mkdir(dir, 0700))
		check(t, os.WriteFile(filepath.Join(dir, filename), []byte(filename), 0600))
	}
	return root
}

func transfer(t *testing.T, method, url string, headers http.Header, status int) (*http.Response, string) {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), method, url, nil)
	check(t, err)
	req.Header = headers.Clone()
	res, err := http.DefaultClient.Do(req)
	check(t, err)
	defer res.Body.Close()
	body, err := io.ReadAll(res.Body)
	check(t, err)
	if res.StatusCode != status {
		t.Fatalf("%s %s expected %d, got %d", method, url, status, res.StatusCode)
	}
	return res, string(body)
}

func TestDownloadFiles(t *testing.T) {
	root := testDownloads(t)
	journal := captureJournal(t)
	_, url := fixture(t, config{downloads: root, creatorKey: "test-key"})
	board := url + boardPath + boardFile
	receiver := url + "/downloads/files/receiver/" + receiverFile
	access := url + "/downloads/access"

	res, body := transfer(t, "GET", receiver, nil, 200)
	if body != receiverFile || res.Header.Get("Accept-Ranges") != "bytes" {
		t.Fatal("Expected a resumable public receiver download")
	}

	key := http.Header{"Authorization": {"Bearer test-key"}}
	for _, method := range []string{"HEAD", "GET"} {
		res, _ = transfer(t, method, board, key, 401)
		if res.Header.Get("Cache-Control") != "private, no-store" {
			t.Fatal("Expected a private response")
		}
	}
	transfer(t, "POST", access, nil, 401)
	transfer(t, "POST", access, http.Header{"Authorization": {"Bearer wrong"}}, 401)
	res, _ = transfer(t, "POST", access, key, 204)
	if len(res.Cookies()) != 1 || res.Header.Get("Cache-Control") != "private, no-store" {
		t.Fatal("Expected one private download grant")
	}
	cookie := res.Cookies()[0]
	if cookie.Path != boardPath || cookie.Domain != "" || !cookie.Secure || !cookie.HttpOnly ||
		cookie.SameSite != http.SameSiteStrictMode || cookie.MaxAge != 600 || len(cookie.Value) != 43 {
		t.Fatal("Expected a ten-minute, host-only, secure Board cookie")
	}

	header := http.Header{"Cookie": {cookie.Name + "=" + cookie.Value}}
	res, body = transfer(t, "HEAD", board, header, 200)
	if len(body) != 0 || res.ContentLength != int64(len(boardFile)) {
		t.Fatal("HEAD must return the real file size and no data")
	}
	res, body = transfer(t, "GET", board, header, 200)
	disposition, params, err := mime.ParseMediaType(res.Header.Get("Content-Disposition"))
	check(t, err)
	if body != boardFile || disposition != "attachment" || params["filename"] != boardFile ||
		res.Header.Get("Cache-Control") != "private, no-store" || res.Header.Get("Content-Type") != "application/octet-stream" {
		t.Fatal("Expected the private attachment with its original filename")
	}
	header.Set("Range", "bytes=3-9")
	res, body = transfer(t, "GET", board, header, 206)
	if body != boardFile[3:10] || res.Header.Get("Content-Range") != "bytes 3-9/"+strconv.Itoa(len(boardFile)) {
		t.Fatal("Expected a partial download")
	}
	header.Set("Range", "bytes=1000-")
	res, _ = transfer(t, "GET", board, header, 416)
	if res.Header.Get("Cache-Control") != "private, no-store" {
		t.Fatal("Expected a private range error")
	}
	transfer(t, "GET", board, http.Header{"Cookie": {cookie.Name + "=" + token(32)}}, 401)
	_, fresh := fixture(t, config{downloads: root, creatorKey: "test-key"})
	transfer(t, "HEAD", fresh+boardPath+boardFile, header, 401)
	text := journal.text()
	if strings.Contains(text, cookie.Value) || strings.Contains(text, "test-key") {
		t.Fatal("Journal contained an access key or cookie")
	}
}

func TestDownloadAccess(t *testing.T) {
	root := testDownloads(t)
	_, unconfigured := fixture(t, config{downloads: root})
	key := http.Header{"Authorization": {"Bearer pilot"}}
	transfer(t, "POST", unconfigured+"/downloads/access", key, 401)
	transfer(t, "GET", unconfigured+boardPath+boardFile, nil, 401)
	transfer(t, "GET", unconfigured+"/downloads/files/receiver/"+receiverFile, nil, 200)

	_, url := fixture(t, config{downloads: root, creatorKey: "pilot", dev: true})
	access := url + "/downloads/access"
	res, _ := transfer(t, "POST", access, key, 204)
	if len(res.Cookies()) != 1 || res.Cookies()[0].Secure {
		t.Fatal("Expected a loopback development cookie")
	}
	for i := 0; i < 9; i++ {
		transfer(t, "POST", access, nil, 401)
	}
	res, _ = transfer(t, "POST", access, nil, 429)
	if res.Header.Get("Retry-After") == "" {
		t.Fatal("Expected a wait period after repeated attempts")
	}

	req := httptest.NewRequest("GET", boardPath+boardFile, nil)
	req.AddCookie(&http.Cookie{Name: boardCookie, Value: "expired"})
	d := &downloads{cfg: config{creatorKey: "pilot"}, grants: map[string]time.Time{"expired": time.Now().Add(-time.Minute)}}
	if d.permitted(req) {
		t.Fatal("Expired server-side grant accepted")
	}
}

func TestDownloadNames(t *testing.T) {
	for product, files := range map[string][]string{
		"receiver": {receiverFile, "Tilto-0.1.8-mac-arm64.zip", "Tilto-0.1.2-linux-x64.tar.gz", "Tilto-1.10.8-win-arm64.zip"},
		"board":    {boardFile, "Tilto-Board-0.1.8-mac-arm64.app.zip", "Tilto-Board-1.0.0-linux-x64.tar.gz"},
	} {
		for _, file := range files {
			if !installers[product].MatchString(file) {
				t.Fatal("Missing installer", file)
			}
		}
	}

	root := testDownloads(t)
	_, url := fixture(t, config{downloads: root, creatorKey: "pilot"})
	base := url + "/downloads/files/"
	for _, file := range []string{
		"receiver/" + boardFile, "board/" + receiverFile, "receiver/.env", "receiver/notes.md",
		"receiver/Tilto-1.2-linux-x64.tar.gz", "receiver/Tilto-1.02.3-mac-arm64.zip", "receiver/Tilto-1.2.3-win-x64.zip.bak",
		"board/Tilto-Board-0.1.8-mac-x64.zip", "board/Tilto-Board-0.1.8-Setup.exe.part",
	} {
		check(t, os.WriteFile(filepath.Join(root, file), []byte("private"), 0600))
		transfer(t, "GET", base+file, nil, 404)
	}
	for _, suffix := range []string{
		"", "receiver/", "board/", "unknown/" + receiverFile, "receiver/child/" + receiverFile,
		"receiver/..%2fboard%2f" + boardFile, "receiver/%2e%2e", "receiver/Tilto-2.0.0-win-arm64.zip",
	} {
		transfer(t, "GET", base+suffix, nil, 404)
	}
	transfer(t, "POST", base+"receiver/"+receiverFile, nil, 405)
	name := filepath.Join(root, "receiver", "Tilto-0.1.2-linux-x64.tar.gz")
	check(t, os.Mkdir(name, 0700))
	transfer(t, "GET", base+"receiver/"+filepath.Base(name), nil, 404)
	check(t, os.Remove(name))
	check(t, os.Symlink(filepath.Join("..", "board", boardFile), name))
	transfer(t, "GET", base+"receiver/"+filepath.Base(name), nil, 404)
}

type deadlineRecorder struct {
	*httptest.ResponseRecorder
	deadline time.Time
}

func (w *deadlineRecorder) SetWriteDeadline(value time.Time) error {
	w.deadline = value
	return nil
}

func TestDownloadDeadline(t *testing.T) {
	dir := testDownloads(t)
	t.Setenv("TILTO_DOWNLOADS", dir)
	cfg := settings()
	handler := (&relay{cfg: cfg}).routes()
	url := "/downloads/files/receiver/" + receiverFile
	w := &deadlineRecorder{httptest.NewRecorder(), time.Now().Add(30 * time.Second)}
	handler.ServeHTTP(w, httptest.NewRequest("GET", url, nil))
	if w.Code != 200 || !w.deadline.IsZero() {
		t.Fatal("Large downloads should clear the relay write deadline")
	}
}
