package api

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/TheFranconianCoder/roughcast/internal/control"
	"github.com/TheFranconianCoder/roughcast/internal/takes"
	"github.com/TheFranconianCoder/roughcast/internal/tts"
)

func wavBytes(dataSize, byteRate uint32) []byte {
	data := make([]byte, 0, 44+dataSize)
	data = append(data, 'R', 'I', 'F', 'F')
	header := make([]byte, 4)
	binary.LittleEndian.PutUint32(header, 36+dataSize)
	data = append(data, header...)
	data = append(data, 'W', 'A', 'V', 'E')
	data = append(data, 'f', 'm', 't', ' ')
	binary.LittleEndian.PutUint32(header, 16)
	data = append(data, header...)
	chunk := make([]byte, 16)
	binary.LittleEndian.PutUint16(chunk[0:2], 1)
	binary.LittleEndian.PutUint16(chunk[2:4], 1)
	binary.LittleEndian.PutUint32(chunk[4:8], byteRate)
	binary.LittleEndian.PutUint32(chunk[8:12], byteRate)
	binary.LittleEndian.PutUint16(chunk[12:14], 1)
	binary.LittleEndian.PutUint16(chunk[14:16], 8)
	data = append(data, chunk...)
	data = append(data, 'd', 'a', 't', 'a')
	binary.LittleEndian.PutUint32(header, dataSize)
	data = append(data, header...)
	data = append(data, make([]byte, dataSize)...)
	return data
}

func newVoiceEnv(t *testing.T, synth *tts.Synthesizer) (*testEnv, *Server) {
	t.Helper()
	dataDir := t.TempDir()
	store, err := takes.Open(dataDir)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	srv := New(store, control.NewHub(), "token")
	srv.Logger = log.New(io.Discard, "", 0)
	srv.DataDir = dataDir
	srv.FFmpegPath = "ffmpeg"
	srv.TTS = synth
	server := httptest.NewServer(srv.Handler())
	t.Cleanup(func() {
		server.Close()
		_ = store.Close()
	})
	return &testEnv{store: store, server: server, token: "token"}, srv
}

func TestSystemExposesProviderWithoutKey(t *testing.T) {
	synth, err := tts.Detect(tts.Config{
		Provider: "assemblyai",
		APIKey:   "super-secret",
		Region:   "eu",
		Language: "german",
		Voice:    "voice-7",
		CacheDir: t.TempDir(),
	})
	if err != nil {
		t.Fatalf("detect: %v", err)
	}
	env, _ := newVoiceEnv(t, synth)
	res := env.do(t, http.MethodGet, "/api/v1/system", nil, nil)
	body, _ := io.ReadAll(res.Body)
	system := map[string]any{}
	if err := json.Unmarshal(body, &system); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if system["ttsProvider"] != "assemblyai" {
		t.Fatalf("provider = %v", system["ttsProvider"])
	}
	if system["ttsRegion"] != "eu" || system["ttsLanguage"] != "german" || system["ttsVoice"] != "voice-7" {
		t.Fatalf("system = %v", system)
	}
	if system["ttsSupportsRate"] != false {
		t.Fatalf("supports rate = %v", system["ttsSupportsRate"])
	}
	if bytes.Contains(body, []byte("super-secret")) {
		t.Fatal("the API key leaked into /system")
	}
}

func TestVoiceoverCachedKeyWithOffset(t *testing.T) {
	env, srv := newVoiceEnv(t, nil)
	key := "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	dir := filepath.Join(srv.DataDir, "voice")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	// 24 kHz byte rate, 48000 bytes of audio = 2000 ms.
	if err := os.WriteFile(filepath.Join(dir, key+".wav"), wavBytes(48000, 24000), 0o644); err != nil {
		t.Fatal(err)
	}
	payload, _ := json.Marshal(map[string]any{
		"segments": []map[string]any{
			{"text": "Hello", "startMs": 1000, "offsetMs": 500, "key": key, "volume": 1},
		},
	})
	res := env.do(t, http.MethodPost, "/api/v1/voiceovers", payload, map[string]string{"Content-Type": "application/json"})
	if res.StatusCode != http.StatusCreated {
		body, _ := io.ReadAll(res.Body)
		t.Fatalf("status = %d body = %s", res.StatusCode, body)
	}
	var created struct {
		ID         string `json:"id"`
		DurationMS int64  `json:"durationMs"`
	}
	_ = json.NewDecoder(res.Body).Decode(&created)
	if created.DurationMS != 2500 {
		t.Fatalf("job duration = %d, want 1000 start + (2000-500) audible = 2500", created.DurationMS)
	}
	raw, err := os.ReadFile(filepath.Join(srv.DataDir, "voice", "jobs", created.ID+".json"))
	if err != nil {
		t.Fatalf("read job: %v", err)
	}
	var job voiceJob
	if err := json.Unmarshal(raw, &job); err != nil {
		t.Fatalf("decode job: %v", err)
	}
	if job.Segments[0].OffsetMS != 500 {
		t.Fatalf("offset = %d", job.Segments[0].OffsetMS)
	}
	graph := voiceFilter(&job, nil, 3000)
	if !bytes.Contains([]byte(graph), []byte("atrim=start=0.500")) {
		t.Fatalf("graph missing offset trim: %s", graph)
	}
}

func TestVoiceoverRejectsOffsetBeyondAudio(t *testing.T) {
	env, srv := newVoiceEnv(t, nil)
	key := "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	dir := filepath.Join(srv.DataDir, "voice")
	_ = os.MkdirAll(dir, 0o755)
	_ = os.WriteFile(filepath.Join(dir, key+".wav"), wavBytes(24000, 24000), 0o644)
	payload, _ := json.Marshal(map[string]any{
		"segments": []map[string]any{{"text": "Hello", "startMs": 0, "offsetMs": 5000, "key": key}},
	})
	res := env.do(t, http.MethodPost, "/api/v1/voiceovers", payload, map[string]string{"Content-Type": "application/json"})
	if res.StatusCode != http.StatusBadRequest {
		t.Fatalf("status = %d", res.StatusCode)
	}
}

func TestVoiceoverWithoutCacheOrEngine(t *testing.T) {
	env, _ := newVoiceEnv(t, nil)
	payload, _ := json.Marshal(map[string]any{
		"segments": []map[string]any{{"text": "Hello", "startMs": 0}},
	})
	res := env.do(t, http.MethodPost, "/api/v1/voiceovers", payload, map[string]string{"Content-Type": "application/json"})
	if res.StatusCode != http.StatusConflict {
		t.Fatalf("status = %d", res.StatusCode)
	}
}

func TestTTSUpstreamErrorMapsToBadGateway(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Request-Id", "req-402")
		w.WriteHeader(http.StatusPaymentRequired)
		_, _ = w.Write([]byte(`{"code":"insufficient_funds","message":"no credit","param":null,"request_id":"req-402","retryable":false}`))
	}))
	defer upstream.Close()
	synth, err := tts.Detect(tts.Config{Provider: "assemblyai", APIKey: "k", Region: "eu", BaseURL: upstream.URL, CacheDir: t.TempDir()})
	if err != nil {
		t.Fatalf("detect: %v", err)
	}
	env, _ := newVoiceEnv(t, synth)
	res := env.do(t, http.MethodPost, "/api/v1/tts", []byte(`{"text":"Hello"}`), map[string]string{"Content-Type": "application/json"})
	if res.StatusCode != http.StatusBadGateway {
		t.Fatalf("status = %d", res.StatusCode)
	}
	body, _ := io.ReadAll(res.Body)
	if !bytes.Contains(body, []byte("req-402")) || !bytes.Contains(body, []byte("no credit")) || !bytes.Contains(body, []byte("insufficient_funds")) {
		t.Fatalf("body missing upstream detail: %s", body)
	}
}

func TestTTSInputErrorMapsToBadRequest(t *testing.T) {
	synth, err := tts.Detect(tts.Config{Provider: "assemblyai", APIKey: "k", Region: "eu", BaseURL: "http://127.0.0.1:1", CacheDir: t.TempDir()})
	if err != nil {
		t.Fatalf("detect: %v", err)
	}
	env, _ := newVoiceEnv(t, synth)
	res := env.do(t, http.MethodPost, "/api/v1/tts", []byte(`{"text":"   "}`), map[string]string{"Content-Type": "application/json"})
	if res.StatusCode != http.StatusBadRequest {
		t.Fatalf("status = %d", res.StatusCode)
	}
}
