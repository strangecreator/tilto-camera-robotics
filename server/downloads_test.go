package main

import (
	"io"
	"mime"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

const (
	boardFile    = "Tilto-Board-0.1.8-r2-Setup.exe"
	receiverFile = "Tilto-0.1.8-win-x64.zip"
	catalog      = `{
		"receiver":[{"files":[{"name":"` + receiverFile + `"},{"name":"Tilto-0.1.2-linux-x64.tar.gz"}]}],
		"board":[{"files":[{"name":"` + boardFile + `"}]}]
	}`
)

func testDownloads(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	dir := filepath.Join(root, "site", "downloads")
	check(t, os.MkdirAll(dir, 0700))
	check(t, os.WriteFile(filepath.Join(dir, "releases.json"), []byte(catalog), 0600))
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

func TestAnonymousDownloads(t *testing.T) {
	root := testDownloads(t)
	_, url := fixture(t, config{root: root, downloads: root, creatorKey: "test-key"})
	transfer(t, "POST", url+"/meetings/v1", nil, 401)

	for product, filename := range map[string]string{"receiver": receiverFile, "board": boardFile} {
		t.Run(product, func(t *testing.T) {
			path := url + "/downloads/files/" + product + "/" + filename
			res, body := transfer(t, "HEAD", path, nil, 200)
			if body != "" || res.ContentLength != int64(len(filename)) || len(res.Cookies()) != 0 {
				t.Fatal("Expected the file size without a response body or cookies")
			}

			res, body = transfer(t, "GET", path, nil, 200)
			disposition, params, err := mime.ParseMediaType(res.Header.Get("Content-Disposition"))
			check(t, err)
			if body != filename || disposition != "attachment" || params["filename"] != filename ||
				res.Header.Get("Content-Type") != "application/octet-stream" || res.Header.Get("Accept-Ranges") != "bytes" || len(res.Cookies()) != 0 {
				t.Fatal("Expected a resumable public attachment with its original filename")
			}

			res, body = transfer(t, "GET", path, http.Header{"Range": {"bytes=3-9"}}, 206)
			if body != filename[3:10] || res.Header.Get("Content-Range") != "bytes 3-9/"+strconv.Itoa(len(filename)) {
				t.Fatal("Expected a partial download")
			}
			transfer(t, "GET", path, http.Header{"Range": {"bytes=1000-"}}, 416)
		})
	}
}

func TestRetiredDownload(t *testing.T) {
	root := testDownloads(t)
	_, url := fixture(t, config{root: root, downloads: root})
	base := url + "/downloads/files/board/"
	old := "Tilto-Board-0.1.8-Setup.exe"
	check(t, os.WriteFile(filepath.Join(root, "board", old), []byte("retired"), 0600))
	transfer(t, "GET", base+old, nil, 404)
	transfer(t, "HEAD", base+old, nil, 404)
	transfer(t, "GET", base+boardFile, nil, 200)

	path := filepath.Join(root, "site", "downloads", "releases.json")
	for _, contents := range []string{`{"board":[]}`, `{"board":`} {
		check(t, os.WriteFile(path, []byte(contents), 0600))
		transfer(t, "GET", base+boardFile, nil, 404)
	}
	check(t, os.Remove(path))
	transfer(t, "HEAD", base+boardFile, nil, 404)
}

func TestDownloadNames(t *testing.T) {
	for product, files := range map[string][]string{
		"receiver": {receiverFile, "Tilto-0.1.8-mac-arm64.zip", "Tilto-0.1.2-linux-x64.tar.gz", "Tilto-1.10.8-win-arm64.zip"},
		"board":    {boardFile, "Tilto-Board-0.1.8-r2-mac-arm64.app.zip", "Tilto-Board-0.1.8-r2-linux-x64.tar.gz", "Tilto-Board-0.1.9-Setup.exe", "Tilto-Board-1.0.0-linux-x64.tar.gz"},
	} {
		for _, file := range files {
			if !installers[product].MatchString(file) {
				t.Fatal("Missing installer", file)
			}
		}
	}

	root := testDownloads(t)
	_, url := fixture(t, config{root: root, downloads: root, creatorKey: "pilot"})
	base := url + "/downloads/files/"
	for _, file := range []string{
		"receiver/" + boardFile, "board/" + receiverFile, "receiver/.env", "receiver/notes.md",
		"receiver/Tilto-1.2-linux-x64.tar.gz", "receiver/Tilto-1.02.3-mac-arm64.zip", "receiver/Tilto-1.2.3-win-x64.zip.bak",
		"board/Tilto-Board-0.1.8-mac-x64.zip", "board/Tilto-Board-0.1.8-Setup.exe.part",
		"board/Tilto-Board-0.1.8-r02-Setup.exe", "board/Tilto-Board-0.1.8-r2-r2-Setup.exe", "receiver/Tilto-0.1.8-r2-win-x64.zip",
	} {
		if installers[filepath.Dir(file)].MatchString(filepath.Base(file)) {
			t.Fatal("Unexpected installer name", file)
		}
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
	t.Setenv("TILTO_ROOT", dir)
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
