package tts

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type capturedRequest struct {
	method string
	path   string
	auth   string
	body   assemblyAIRequest
	raw    map[string]any
}

func newAssemblyAIServer(t *testing.T, calls *int, captured *capturedRequest) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if calls != nil {
			*calls++
		}
		if captured != nil {
			captured.method = r.Method
			captured.path = r.URL.Path
			captured.auth = r.Header.Get("Authorization")
			raw, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(raw, &captured.raw)
			_ = json.Unmarshal(raw, &captured.body)
		}
		w.Header().Set("Content-Type", "audio/wav")
		_, _ = w.Write(testWAV(24000, 12000))
	}))
}

func TestAssemblyAIRequestShape(t *testing.T) {
	var captured capturedRequest
	calls := 0
	server := newAssemblyAIServer(t, &calls, &captured)
	defer server.Close()

	synth, err := Detect(Config{
		Provider: "assemblyai",
		APIKey:   "secret-key",
		Region:   "us",
		Language: "german",
		Voice:    "voice-1",
		BaseURL:  server.URL,
		CacheDir: t.TempDir(),
	})
	if err != nil {
		t.Fatalf("detect: %v", err)
	}
	result, err := synth.Synthesize(context.Background(), "Hallo Welt", "per-line-voice", 2)
	if err != nil {
		t.Fatalf("synthesize: %v", err)
	}
	if result.DurationMS <= 0 || result.Key == "" {
		t.Fatalf("result = %+v", result)
	}
	if captured.method != http.MethodPost || captured.path != "/v1/speech" {
		t.Fatalf("request = %s %s", captured.method, captured.path)
	}
	if captured.auth != "secret-key" {
		t.Fatalf("authorization = %q", captured.auth)
	}
	if captured.body.Text != "Hallo Welt" || captured.body.Container != "wav" || captured.body.Stream || captured.body.SampleRate != 24000 {
		t.Fatalf("body = %+v", captured.body)
	}
	if captured.body.VoiceID != "voice-1" {
		t.Fatalf("voice_id = %q, want the server voice", captured.body.VoiceID)
	}
	if captured.body.Language != "german" {
		t.Fatalf("language = %q", captured.body.Language)
	}
	if _, ok := captured.raw["speed"]; ok {
		t.Fatal("request must not carry a speed field")
	}
	if captured.raw["voice_id"] == "per-line-voice" {
		t.Fatal("per-line voice leaked into the request")
	}
}

func TestAssemblyAISecondCallUsesCache(t *testing.T) {
	calls := 0
	server := newAssemblyAIServer(t, &calls, nil)
	defer server.Close()

	synth, err := Detect(Config{
		Provider: "assemblyai",
		APIKey:   "secret-key",
		Region:   "eu",
		Language: "english",
		BaseURL:  server.URL,
		CacheDir: t.TempDir(),
	})
	if err != nil {
		t.Fatalf("detect: %v", err)
	}
	if _, err := synth.Synthesize(context.Background(), "Same line", "", 1); err != nil {
		t.Fatalf("first synthesize: %v", err)
	}
	if _, err := synth.Synthesize(context.Background(), "Same line", "", 1); err != nil {
		t.Fatalf("second synthesize: %v", err)
	}
	if calls != 1 {
		t.Fatalf("calls = %d, want 1", calls)
	}
}

func TestAssemblyAIHostSelection(t *testing.T) {
	us, err := Detect(Config{Provider: "assemblyai", APIKey: "k", Region: "us", CacheDir: t.TempDir()})
	if err != nil {
		t.Fatalf("detect us: %v", err)
	}
	if us.Binary() != "https://tts.us.assemblyai.com" {
		t.Fatalf("us host = %q", us.Binary())
	}
	eu, err := Detect(Config{Provider: "assemblyai", APIKey: "k", Region: "eu", CacheDir: t.TempDir()})
	if err != nil {
		t.Fatalf("detect eu: %v", err)
	}
	if eu.Binary() != "https://tts.eu.assemblyai.com" {
		t.Fatalf("eu host = %q", eu.Binary())
	}
}

func TestAssemblyAIRejectsBadConfiguration(t *testing.T) {
	if _, err := Detect(Config{Provider: "assemblyai", CacheDir: t.TempDir()}); err == nil {
		t.Fatal("expected a missing key error")
	}
	if _, err := Detect(Config{Provider: "assemblyai", APIKey: "k", Region: "mars", CacheDir: t.TempDir()}); err == nil {
		t.Fatal("expected a region error")
	}
	if _, err := Detect(Config{Provider: "assemblyai", APIKey: "k", Language: "klingon", CacheDir: t.TempDir()}); err == nil {
		t.Fatal("expected a language error")
	}
	if _, err := Detect(Config{Provider: "assemblyai", APIKey: "k", Voice: strings.Repeat("x", 65), CacheDir: t.TempDir()}); err == nil {
		t.Fatal("expected a voice_id length error")
	}
	if _, err := Detect(Config{Provider: "cloud", CacheDir: t.TempDir()}); err == nil {
		t.Fatal("expected an unknown provider error")
	}
}

func TestAssemblyAICacheKeyVaries(t *testing.T) {
	base := Config{Provider: "assemblyai", APIKey: "k", Region: "eu", Language: "english", Voice: "v1", BaseURL: "", CacheDir: t.TempDir()}
	a, _ := Detect(base)
	b, _ := Detect(Config{Provider: "assemblyai", APIKey: "k", Region: "us", Language: "english", Voice: "v1", CacheDir: t.TempDir()})
	c, _ := Detect(Config{Provider: "assemblyai", APIKey: "k", Region: "eu", Language: "english", Voice: "v2", CacheDir: t.TempDir()})
	d, _ := Detect(Config{Provider: "assemblyai", APIKey: "k", Region: "eu", Language: "german", Voice: "v1", CacheDir: t.TempDir()})
	key := a.assemblyAIKey("Hello")
	if key == b.assemblyAIKey("Hello") {
		t.Fatal("region must change the key")
	}
	if key == c.assemblyAIKey("Hello") {
		t.Fatal("voice must change the key")
	}
	if key == d.assemblyAIKey("Hello") {
		t.Fatal("language must change the key")
	}
	if key == a.assemblyAIKey("Other") {
		t.Fatal("text must change the key")
	}
}

func TestAssemblyAIErrorMapping(t *testing.T) {
	cases := []struct {
		status   int
		body     string
		request  string
		code     string
		param    string
		retry    bool
		afterSec int
		contains []string
	}{
		{http.StatusUnauthorized, `{"code":"unauthorized","message":"bad key","request_id":"req-401"}`, "req-401", "unauthorized", "", false, 0, []string{"bad key"}},
		{http.StatusPaymentRequired, `{"code":"insufficient_funds","message":"no credit","request_id":"req-402"}`, "req-402", "insufficient_funds", "", false, 0, []string{"no credit"}},
		{http.StatusForbidden, `{"code":"forbidden","message":"key revoked","request_id":"req-403"}`, "req-403", "forbidden", "", false, 0, []string{"key revoked"}},
		{http.StatusTooManyRequests, `{"code":"rate_limited","message":"slow down","request_id":"req-429","retryable":true,"retry_after_seconds":5}`, "req-429", "rate_limited", "", true, 5, []string{"retry after 5s"}},
		{http.StatusServiceUnavailable, `{"code":"unavailable","message":"try later","request_id":"req-503","retryable":true,"retry_after_seconds":3}`, "req-503", "unavailable", "", true, 3, []string{"retry after 3s"}},
		{http.StatusUnprocessableEntity, `{"code":"voice_not_found","message":"voice missing","param":"voice_id","request_id":"req-422","retryable":false}`, "req-422", "voice_not_found", "voice_id", false, 0, []string{"voice missing", "--assemblyai-region"}},
		{http.StatusUnprocessableEntity, `{"code":"invalid_parameter","message":"voice_id is too long","param":"voice_id","request_id":"req-422b","errors":[{"message":"voice_id is too long","param":"voice_id"}]}`, "req-422b", "invalid_parameter", "voice_id", false, 0, []string{"voice_id is too long"}},
	}
	for _, tc := range cases {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("X-Request-Id", tc.request)
			w.WriteHeader(tc.status)
			_, _ = w.Write([]byte(tc.body))
		}))
		synth, err := Detect(Config{Provider: "assemblyai", APIKey: "k", Region: "eu", BaseURL: server.URL, CacheDir: t.TempDir()})
		if err != nil {
			server.Close()
			t.Fatalf("detect: %v", err)
		}
		_, err = synth.Synthesize(context.Background(), "Hello", "", 1)
		upstream, ok := IsUpstream(err)
		if !ok {
			server.Close()
			t.Fatalf("status %d: expected an upstream error, got %v", tc.status, err)
		}
		if upstream.RequestID != tc.request {
			server.Close()
			t.Fatalf("status %d: request id = %q", tc.status, upstream.RequestID)
		}
		if upstream.Code != tc.code || upstream.Param != tc.param {
			server.Close()
			t.Fatalf("status %d: code/param = %q/%q, want %q/%q", tc.status, upstream.Code, upstream.Param, tc.code, tc.param)
		}
		if upstream.Retryable != tc.retry || upstream.RetryAfterSeconds != tc.afterSec {
			server.Close()
			t.Fatalf("status %d: retry hints = %+v", tc.status, upstream)
		}
		msg := upstream.Error()
		for _, want := range tc.contains {
			if !strings.Contains(msg, want) {
				server.Close()
				t.Fatalf("status %d: message %q is missing %q", tc.status, msg, want)
			}
		}
		if !strings.Contains(msg, "code "+upstream.Code) {
			server.Close()
			t.Fatalf("status %d: message %q is missing the code", tc.status, msg)
		}
		server.Close()
	}
}

func TestAssemblyAIErrorFallbacks(t *testing.T) {
	nested := assemblyAIUpstreamMessage(t, http.StatusUnprocessableEntity, `{"error":{"code":"model_not_found","message":"unknown model","request_id":"req-nested"}}`)
	if !strings.Contains(nested, "unknown model") || !strings.Contains(nested, "model_not_found") {
		t.Fatalf("nested error lost its detail: %q", nested)
	}
	raw := assemblyAIUpstreamMessage(t, http.StatusBadGateway, `<html>bad gateway</html>`)
	if !strings.Contains(raw, "AssemblyAI responded with 502") || !strings.Contains(raw, "bad gateway") {
		t.Fatalf("unreadable error lost its detail: %q", raw)
	}
}

func assemblyAIUpstreamMessage(t *testing.T, status int, body string) string {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	defer server.Close()
	synth, err := Detect(Config{Provider: "assemblyai", APIKey: "k", Region: "eu", BaseURL: server.URL, CacheDir: t.TempDir()})
	if err != nil {
		t.Fatalf("detect: %v", err)
	}
	_, err = synth.Synthesize(context.Background(), "Hello", "", 1)
	upstream, ok := IsUpstream(err)
	if !ok {
		t.Fatalf("expected an upstream error, got %v", err)
	}
	return upstream.Error()
}

func TestCachedAssemblyAIResolvesWithoutKey(t *testing.T) {
	dir := t.TempDir()
	configured, err := Detect(Config{Provider: "assemblyai", APIKey: "k", Region: "eu", Language: "english", Voice: "v1", CacheDir: dir})
	if err != nil {
		t.Fatalf("detect: %v", err)
	}
	key := configured.assemblyAIKey("Offline line")
	if err := os.WriteFile(filepath.Join(dir, key+".wav"), testWAV(24000, 12000), 0o644); err != nil {
		t.Fatal(err)
	}
	offline, err := Detect(Config{Provider: "assemblyai", Region: "eu", Language: "english", Voice: "v1", CacheDir: dir})
	if err == nil || offline.Available() {
		t.Fatalf("expected an unavailable synthesizer, got %+v / %v", offline, err)
	}
	result, err := offline.Synthesize(context.Background(), "Offline line", "", 1)
	if err != nil {
		t.Fatalf("cached synthesize: %v", err)
	}
	if result.Key != key || result.DurationMS <= 0 {
		t.Fatalf("result = %+v", result)
	}
	if path, ok := offline.Lookup(key); !ok || path == "" {
		t.Fatal("cached lookup should work without a key")
	}
}
