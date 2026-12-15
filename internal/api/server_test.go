package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/TheFranconianCoder/roughcast/internal/control"
	"github.com/TheFranconianCoder/roughcast/internal/takes"
)

type testEnv struct {
	store  *takes.Store
	hub    *control.Hub
	api    *Server
	server *httptest.Server
	token  string
}

func newTestEnv(t *testing.T) *testEnv {
	t.Helper()
	store, err := takes.Open(t.TempDir())
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	hub := control.NewHub()
	token := "test-token"
	srv := New(store, hub, token)
	srv.Logger = log.New(io.Discard, "", 0)
	server := httptest.NewServer(srv.Handler())
	t.Cleanup(func() {
		server.Close()
		_ = store.Close()
	})
	return &testEnv{store: store, hub: hub, api: srv, server: server, token: token}
}

func (env *testEnv) do(t *testing.T, method, path string, body []byte, headers map[string]string) *http.Response {
	t.Helper()
	req, err := http.NewRequest(method, env.server.URL+path, bytes.NewReader(body))
	if err != nil {
		t.Fatalf("request: %v", err)
	}
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	res, err := env.server.Client().Do(req)
	if err != nil {
		t.Fatalf("do request: %v", err)
	}
	t.Cleanup(func() { _ = res.Body.Close() })
	return res
}

func decode[T any](t *testing.T, res *http.Response) T {
	t.Helper()
	var value T
	if err := json.NewDecoder(res.Body).Decode(&value); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	return value
}

func TestTakeLifecycle(t *testing.T) {
	env := newTestEnv(t)

	createBody := []byte(`{"title":"Demo","source":"window","mime":"video/webm;codecs=vp9","width":1920,"height":1080,"fps":30}`)
	res := env.do(t, http.MethodPost, "/api/v1/takes", createBody, map[string]string{"Content-Type": "application/json"})
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("create status = %d", res.StatusCode)
	}
	take := decode[takes.Take](t, res)
	if take.ID == "" || take.Title != "Demo" {
		t.Fatalf("take = %+v", take)
	}

	for seq, chunk := range []string{"hello ", "world"} {
		res = env.do(t, http.MethodPut, "/api/v1/takes/"+take.ID+"/chunks/"+strconv.Itoa(seq), []byte(chunk), map[string]string{"Content-Type": "application/octet-stream"})
		if res.StatusCode != http.StatusNoContent {
			t.Fatalf("chunk %d status = %d", seq, res.StatusCode)
		}
	}

	completeBody := []byte(`{"mime":"video/webm","width":1280,"height":720,"fps":30,"durationMs":2500}`)
	res = env.do(t, http.MethodPost, "/api/v1/takes/"+take.ID+"/complete", completeBody, map[string]string{"Content-Type": "application/json"})
	if res.StatusCode != http.StatusOK {
		t.Fatalf("complete status = %d", res.StatusCode)
	}
	completed := decode[takes.Take](t, res)
	if completed.Status != takes.StatusReady || completed.SizeBytes != 11 {
		t.Fatalf("completed = %+v", completed)
	}

	req, err := http.NewRequest(http.MethodGet, env.server.URL+"/api/v1/takes/"+take.ID+"/media", nil)
	if err != nil {
		t.Fatalf("media request: %v", err)
	}
	req.Header.Set("Range", "bytes=0-4")
	res, err = env.server.Client().Do(req)
	if err != nil {
		t.Fatalf("media request: %v", err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusPartialContent {
		t.Fatalf("range status = %d", res.StatusCode)
	}
	media, _ := io.ReadAll(res.Body)
	if string(media) != "hello" {
		t.Fatalf("range body = %q", media)
	}

	project := []byte(`{"version":1,"trim":{"startMs":0,"endMs":2500},"zoom":[],"annotations":[]}`)
	res = env.do(t, http.MethodPut, "/api/v1/takes/"+take.ID+"/project", project, map[string]string{"Content-Type": "application/json"})
	if res.StatusCode != http.StatusNoContent {
		t.Fatalf("project put status = %d", res.StatusCode)
	}
	res = env.do(t, http.MethodGet, "/api/v1/takes/"+take.ID+"/project", nil, nil)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("project get status = %d", res.StatusCode)
	}
	projectBody, _ := io.ReadAll(res.Body)
	if !bytes.Equal(projectBody, project) {
		t.Fatalf("project = %s", projectBody)
	}

	res = env.do(t, http.MethodPatch, "/api/v1/takes/"+take.ID, []byte(`{"title":"Renamed"}`), map[string]string{"Content-Type": "application/json"})
	if res.StatusCode != http.StatusOK {
		t.Fatalf("patch status = %d", res.StatusCode)
	}
	if renamed := decode[takes.Take](t, res); renamed.Title != "Renamed" {
		t.Fatalf("title = %q", renamed.Title)
	}

	res = env.do(t, http.MethodGet, "/api/v1/takes", nil, nil)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("list status = %d", res.StatusCode)
	}
	var list struct {
		Takes []takes.Take `json:"takes"`
	}
	if err := json.NewDecoder(res.Body).Decode(&list); err != nil {
		t.Fatalf("list decode: %v", err)
	}
	if len(list.Takes) != 1 || list.Takes[0].Title != "Renamed" {
		t.Fatalf("list = %+v", list.Takes)
	}

	res = env.do(t, http.MethodDelete, "/api/v1/takes/"+take.ID, nil, nil)
	if res.StatusCode != http.StatusNoContent {
		t.Fatalf("delete status = %d", res.StatusCode)
	}
}

func TestOriginAndControlToken(t *testing.T) {
	env := newTestEnv(t)

	res := env.do(t, http.MethodPost, "/api/v1/takes", []byte(`{"mime":"video/webm"}`), map[string]string{
		"Content-Type": "application/json",
		"Origin":       "http://evil.example",
	})
	if res.StatusCode != http.StatusForbidden {
		t.Fatalf("cross origin status = %d", res.StatusCode)
	}

	res = env.do(t, http.MethodPost, "/api/v1/takes", []byte(`{"mime":"video/webm"}`), map[string]string{
		"Content-Type": "application/json",
		"Origin":       "http://127.0.0.1:5174",
	})
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("local origin status = %d", res.StatusCode)
	}

	res = env.do(t, http.MethodPost, "/api/v1/control/stop", nil, nil)
	if res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("missing token status = %d", res.StatusCode)
	}

	commands, unsubscribe := env.hub.Subscribe()
	defer unsubscribe()
	res = env.do(t, http.MethodPost, "/api/v1/control/stop", nil, map[string]string{"X-Roughcast-Token": env.token})
	if res.StatusCode != http.StatusAccepted {
		t.Fatalf("control status = %d", res.StatusCode)
	}
	if command := <-commands; command != control.CommandStop {
		t.Fatalf("command = %q", command)
	}
}

func TestInvalidInputs(t *testing.T) {
	env := newTestEnv(t)
	res := env.do(t, http.MethodPost, "/api/v1/takes", []byte(`{"mime":"audio/webm"}`), map[string]string{"Content-Type": "application/json"})
	if res.StatusCode != http.StatusBadRequest {
		t.Fatalf("invalid mime status = %d", res.StatusCode)
	}
	res = env.do(t, http.MethodPut, "/api/v1/takes/nope/chunks/0", []byte("x"), nil)
	if res.StatusCode != http.StatusNotFound {
		t.Fatalf("missing take status = %d", res.StatusCode)
	}
	res = env.do(t, http.MethodGet, "/api/v1/unknown", nil, nil)
	if res.StatusCode != http.StatusNotFound {
		t.Fatalf("unknown api status = %d", res.StatusCode)
	}
	if !strings.Contains(res.Header.Get("Content-Type"), "application/json") {
		t.Fatalf("unknown api content type = %q", res.Header.Get("Content-Type"))
	}
}

func readyRecording(t *testing.T, env *testEnv, title string, width, height int, durationMS int64) takes.Take {
	t.Helper()
	ctx := context.Background()
	take, err := env.store.Create(ctx, takes.CreateInput{
		Title: title, Source: "window", MIME: "video/mp4", Width: width, Height: height, FPS: 30,
	})
	if err != nil {
		t.Fatalf("create recording: %v", err)
	}
	if err := env.store.AppendChunk(ctx, take.ID, 0, bytes.NewReader([]byte("video")), 1024); err != nil {
		t.Fatalf("chunk recording: %v", err)
	}
	completed, err := env.store.Complete(ctx, take.ID, takes.CompleteInput{
		MIME: "video/mp4", Width: width, Height: height, FPS: 30, DurationMS: durationMS,
	})
	if err != nil {
		t.Fatalf("complete recording: %v", err)
	}
	return completed
}

func TestCompositionAPI(t *testing.T) {
	env := newTestEnv(t)
	first := readyRecording(t, env, "First", 1280, 720, 2_500)
	second := readyRecording(t, env, "Second", 1920, 1080, 3_500)

	body, _ := json.Marshal(map[string]any{
		"title":   "Two recordings",
		"takeIds": []string{first.ID, second.ID},
	})
	res := env.do(t, http.MethodPost, "/api/v1/compositions", body, map[string]string{"Content-Type": "application/json"})
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("create composition status = %d", res.StatusCode)
	}
	composition := decode[takes.Take](t, res)
	if composition.Kind != takes.KindComposition || composition.DurationMS != 6_000 {
		t.Fatalf("composition = %+v", composition)
	}

	res = env.do(t, http.MethodGet, "/api/v1/takes/"+composition.ID, nil, nil)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("get composition status = %d", res.StatusCode)
	}
	if loaded := decode[takes.Take](t, res); loaded.Kind != takes.KindComposition {
		t.Fatalf("loaded kind = %q", loaded.Kind)
	}

	project := []byte(`{"version":1,"clips":[{"id":"c1","takeId":"` + first.ID + `","trim":{"startMs":0,"endMs":1000},"crop":{"top":0,"right":0,"bottom":0,"left":0.1},"frame":{"background":"sample","color":"#123456","color2":"#24140f","chrome":"mac","radius":0.02,"shadow":true,"title":"First"}}]}`)
	payload, _ := json.Marshal(map[string]any{
		"project": json.RawMessage(project), "width": 1280, "height": 720, "durationMs": 1000,
	})
	res = env.do(t, http.MethodPut, "/api/v1/compositions/"+composition.ID, payload, map[string]string{"Content-Type": "application/json"})
	if res.StatusCode != http.StatusNoContent {
		t.Fatalf("save composition status = %d", res.StatusCode)
	}
	res = env.do(t, http.MethodGet, "/api/v1/takes/"+composition.ID, nil, nil)
	updated := decode[takes.Take](t, res)
	if updated.DurationMS != 1000 || updated.Width != 1280 {
		t.Fatalf("updated = %+v", updated)
	}

	res = env.do(t, http.MethodPost, "/api/v1/compositions", []byte(`{"takeIds":[]}`), map[string]string{"Content-Type": "application/json"})
	if res.StatusCode != http.StatusBadRequest {
		t.Fatalf("empty composition status = %d", res.StatusCode)
	}
	res = env.do(t, http.MethodPost, "/api/v1/compositions", []byte(`{"takeIds":["missing"]}`), map[string]string{"Content-Type": "application/json"})
	if res.StatusCode != http.StatusNotFound {
		t.Fatalf("missing source status = %d", res.StatusCode)
	}
}

func TestVoiceEndpointsWithoutEngine(t *testing.T) {
	env := newTestEnv(t)
	res := env.do(t, http.MethodGet, "/api/v1/system", nil, nil)
	system := decode[map[string]any](t, res)
	if system["tts"] != false || system["ttsEngine"] != "" {
		t.Fatalf("tts system = %+v", system)
	}
	res = env.do(t, http.MethodPost, "/api/v1/tts", []byte(`{"text":"Hello"}`), map[string]string{"Content-Type": "application/json"})
	if res.StatusCode != http.StatusConflict {
		t.Fatalf("tts status = %d", res.StatusCode)
	}
	res = env.do(t, http.MethodGet, "/api/v1/tts/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", nil, nil)
	if res.StatusCode != http.StatusNotFound {
		t.Fatalf("voice cache status = %d", res.StatusCode)
	}
	res = env.do(t, http.MethodPost, "/api/v1/voiceovers", []byte(`{"segments":[]}`), map[string]string{"Content-Type": "application/json"})
	if res.StatusCode != http.StatusConflict {
		t.Fatalf("voiceover status = %d", res.StatusCode)
	}
}

func TestSameOriginThroughPortierProxy(t *testing.T) {
	env := newTestEnv(t)
	req, err := http.NewRequest(http.MethodPost, env.server.URL+"/api/v1/takes", strings.NewReader(`{"mime":"video/webm"}`))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "http://127.0.0.231:41001")
	req.Host = "127.0.0.231:41001"
	res, err := env.server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("proxy-origin status = %d, want 201", res.StatusCode)
	}
}

func TestSystemReportsOuterOrigin(t *testing.T) {
	env := newTestEnv(t)
	env.api.OuterOrigin = "127.0.0.231:41001"
	res := env.do(t, http.MethodGet, "/api/v1/system", nil, nil)
	var payload struct {
		OuterOrigin string `json:"outerOrigin"`
	}
	if err := json.NewDecoder(res.Body).Decode(&payload); err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != http.StatusOK || payload.OuterOrigin != env.api.OuterOrigin {
		t.Fatalf("system = %d %+v", res.StatusCode, payload)
	}
}

func TestStatusReportsBusy(t *testing.T) {
	env := newTestEnv(t)
	res := env.do(t, http.MethodGet, "/api/v1/status", nil, nil)
	var status struct {
		Lifecycle string `json:"lifecycle"`
		Busy      bool   `json:"busy"`
	}
	if err := json.NewDecoder(res.Body).Decode(&status); err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != http.StatusOK || status.Lifecycle != "ready" || status.Busy {
		t.Fatalf("status = %d %+v", res.StatusCode, status)
	}
}
