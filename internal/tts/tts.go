// Package tts turns text into a local voice track. It deliberately wraps a small set of command
// line engines; nothing leaves the machine.
package tts

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
)

// Config describes the optional speech engine and its cache. Provider is "local" or "assemblyai".
type Config struct {
	Binary     string
	Model      string
	Voice      string
	DataDir    string
	FFmpegPath string
	CacheDir   string
	Provider   string
	APIKey     string
	Region     string
	Language   string
	// BaseURL overrides the AssemblyAI host. It exists for tests; production selects the host from
	// the region.
	BaseURL string
}

// Result is one synthesized WAV file.
type Result struct {
	Key        string
	Path       string
	DurationMS int64
}

// Synthesizer wraps a local command line engine or the optional AssemblyAI HTTP API.
type Synthesizer struct {
	engine    string
	binary    string
	model     string
	voice     string
	dataDir   string
	ffmpeg    string
	cacheDir  string
	provider  string
	apiKey    string
	region    string
	language  string
	baseURL   string
	client    *http.Client
	configErr error
}

// Detect resolves the configured provider. Local is the default and keeps the espeak-ng, Piper and
// macOS say detection. AssemblyAI is an explicit opt-in: its host is selected from the region and
// its configuration is validated without any network call. A synthesizer is returned even when the
// provider is misconfigured so cached audio still resolves; Available stays false and the reason is
// stored in the configuration error.
func Detect(cfg Config) (*Synthesizer, error) {
	s := &Synthesizer{
		model:    strings.TrimSpace(cfg.Model),
		voice:    strings.TrimSpace(cfg.Voice),
		dataDir:  strings.TrimSpace(cfg.DataDir),
		ffmpeg:   strings.TrimSpace(cfg.FFmpegPath),
		cacheDir: strings.TrimSpace(cfg.CacheDir),
		provider: strings.ToLower(strings.TrimSpace(cfg.Provider)),
		apiKey:   strings.TrimSpace(cfg.APIKey),
		region:   strings.ToLower(strings.TrimSpace(cfg.Region)),
		language: strings.ToLower(strings.TrimSpace(cfg.Language)),
		baseURL:  strings.TrimSuffix(strings.TrimSpace(cfg.BaseURL), "/"),
		client:   http.DefaultClient,
	}
	if s.provider == "" {
		s.provider = "local"
	}
	if s.region == "" {
		s.region = "eu"
	}
	if s.language == "" {
		s.language = "english"
	}
	if s.cacheDir == "" {
		return nil, errors.New("text-to-speech cache directory is not configured")
	}
	if err := os.MkdirAll(s.cacheDir, 0o755); err != nil {
		return nil, fmt.Errorf("create voice cache: %w", err)
	}
	switch s.provider {
	case "assemblyai":
		if err := s.detectAssemblyAI(); err != nil {
			s.configErr = err
			return s, err
		}
		s.engine = "assemblyai"
		return s, nil
	case "local":
		if err := s.detectLocal(cfg); err != nil {
			s.configErr = err
			return s, err
		}
		return s, nil
	default:
		err := fmt.Errorf("unknown text-to-speech provider %q (want local or assemblyai)", s.provider)
		s.configErr = err
		return s, err
	}
}

// detectLocal finds a usable command line engine. A configured binary wins; otherwise Piper is tried
// first when a voice model is set, then espeak-ng, espeak and the macOS say command.
func (s *Synthesizer) detectLocal(cfg Config) error {
	binary := strings.TrimSpace(cfg.Binary)
	if binary != "" {
		path, err := exec.LookPath(binary)
		if err != nil {
			return fmt.Errorf("text-to-speech binary not found: %s", binary)
		}
		s.binary = path
	} else {
		// A configured voice model only makes sense for Piper, so prefer it over an installed
		// eSpeak. Otherwise espeak-ng, espeak and the macOS say command are tried in that order.
		if s.model != "" {
			if path, err := exec.LookPath("piper"); err == nil {
				s.binary = path
			}
		}
		if s.binary == "" {
			for _, candidate := range []string{"espeak-ng", "espeak"} {
				if path, err := exec.LookPath(candidate); err == nil {
					s.binary = path
					break
				}
			}
		}
		if s.binary == "" && s.ffmpeg != "" {
			if path, err := exec.LookPath("say"); err == nil {
				s.binary = path
			}
		}
		if s.binary == "" {
			if s.model != "" {
				return fmt.Errorf("piper voice model is configured (%s) but the piper binary was not found; install Piper or pass --tts", s.model)
			}
			return errors.New("no text-to-speech engine found: install espeak-ng, Piper with --tts/--tts-model, or use macOS say")
		}
	}
	base := strings.ToLower(filepath.Base(s.binary))
	switch {
	case strings.Contains(base, "piper"):
		if s.model == "" {
			return fmt.Errorf("piper found at %s but no voice model is configured; set --tts-model", s.binary)
		}
		info, err := os.Stat(s.model)
		if err != nil || info.IsDir() {
			return fmt.Errorf("piper voice model not found: %s", s.model)
		}
		if _, err := os.Stat(s.model + ".json"); err != nil {
			return fmt.Errorf("piper voice config not found: %s.json", s.model)
		}
		s.engine = "piper"
	case strings.Contains(base, "espeak"):
		if s.dataDir != "" {
			if info, err := os.Stat(s.dataDir); err != nil || !info.IsDir() {
				return fmt.Errorf("eSpeak data directory not found: %s", s.dataDir)
			}
		}
		s.engine = "espeak"
	case strings.Contains(base, "say"):
		if s.ffmpeg == "" {
			return errors.New("macOS say needs ffmpeg to convert its audio")
		}
		s.engine = "say"
	default:
		return fmt.Errorf("unsupported text-to-speech binary: %s", s.binary)
	}
	return nil
}

// assemblyAILanguages is the set of languages the AssemblyAI speech endpoint accepts.
var assemblyAILanguages = map[string]bool{
	"english":    true,
	"german":     true,
	"spanish":    true,
	"french":     true,
	"portuguese": true,
	"italian":    true,
}

func (s *Synthesizer) detectAssemblyAI() error {
	switch s.region {
	case "us", "eu":
	default:
		return fmt.Errorf("AssemblyAI region must be us or eu, got %q", s.region)
	}
	if s.baseURL == "" {
		s.baseURL = "https://tts." + s.region + ".assemblyai.com"
	}
	if s.apiKey == "" {
		return errors.New("AssemblyAI is selected but ASSEMBLYAI_API_KEY or --assemblyai-api-key is not set")
	}
	if !assemblyAILanguages[s.language] {
		return fmt.Errorf("AssemblyAI language %q is not supported (english, german, spanish, french, portuguese, italian)", s.language)
	}
	if len(s.voice) > 64 {
		return errors.New("AssemblyAI voice_id is longer than 64 characters")
	}
	return nil
}

// Binary is the resolved executable path or the AssemblyAI host (diagnostics only).
func (s *Synthesizer) Binary() string {
	if s == nil {
		return ""
	}
	if s.provider == "assemblyai" {
		return s.baseURL
	}
	return s.binary
}

// Model is the configured Piper voice model (diagnostics only).
func (s *Synthesizer) Model() string {
	if s == nil || s.provider == "assemblyai" {
		return ""
	}
	return s.model
}

// DefaultVoice is the configured fallback voice (diagnostics only).
func (s *Synthesizer) DefaultVoice() string {
	if s == nil {
		return ""
	}
	return s.voice
}

// Provider names the configured backend: local or assemblyai.
func (s *Synthesizer) Provider() string {
	if s == nil {
		return ""
	}
	return s.provider
}

// Language is the configured AssemblyAI language (diagnostics only).
func (s *Synthesizer) Language() string {
	if s == nil {
		return ""
	}
	return s.language
}

// Region is the configured AssemblyAI region (diagnostics only).
func (s *Synthesizer) Region() string {
	if s == nil {
		return ""
	}
	return s.region
}

// SupportsRate reports whether the per-annotation speaking rate applies. AssemblyAI only accepts
// speed 1, so its rate is never offered.
func (s *Synthesizer) SupportsRate() bool {
	return s.Available() && s.provider != "assemblyai"
}

// Available reports whether a usable engine or provider is configured.
func (s *Synthesizer) Available() bool {
	return s != nil && s.engine != "" && s.configErr == nil
}

// Error is the stored configuration error, if any.
func (s *Synthesizer) Error() error {
	if s == nil {
		return nil
	}
	return s.configErr
}

// Engine names the active backend for the system endpoint.
func (s *Synthesizer) Engine() string {
	if !s.Available() {
		return ""
	}
	return s.engine
}

// CacheDir is where generated WAV files live.
func (s *Synthesizer) CacheDir() string {
	if s == nil {
		return ""
	}
	return s.cacheDir
}

// Lookup returns an existing cached WAV for a key. It works without a configured engine so cached
// lines keep playing and exporting offline.
func (s *Synthesizer) Lookup(key string) (string, bool) {
	if s == nil || s.cacheDir == "" || !validKey(key) {
		return "", false
	}
	path := filepath.Join(s.cacheDir, key+".wav")
	if info, err := os.Stat(path); err == nil && !info.IsDir() && info.Size() > 44 {
		return path, true
	}
	return "", false
}

// Typed errors let the API map a failure to one HTTP status.
var (
	// ErrNotConfigured means no usable engine or provider is configured.
	ErrNotConfigured = errors.New("text-to-speech is not configured")
	// ErrInput means the text or voice request is invalid.
	ErrInput = errors.New("invalid text-to-speech input")
)

// UpstreamError is an AssemblyAI failure. No automatic retry is performed.
type UpstreamError struct {
	Status            int
	Code              string
	Message           string
	Param             string
	RequestID         string
	Retryable         bool
	RetryAfterSeconds int
}

func (e *UpstreamError) Error() string {
	message := e.Message
	if message == "" {
		message = "the AssemblyAI request failed"
	}
	if e.Code != "" {
		message = fmt.Sprintf("%s (code %s)", message, e.Code)
	}
	if e.Param != "" {
		message = fmt.Sprintf("%s (param %s)", message, e.Param)
	}
	if e.RequestID != "" {
		message = fmt.Sprintf("%s (request %s)", message, e.RequestID)
	}
	return message
}

// Synthesize creates or reuses a WAV for text. Rate is a multiplier: 2 speaks twice as fast. The
// AssemblyAI provider ignores the per-annotation voice and rate and uses its server settings.
func (s *Synthesizer) Synthesize(ctx context.Context, text, voice string, rate float64) (Result, error) {
	if s == nil {
		return Result{}, ErrNotConfigured
	}
	text = strings.TrimSpace(text)
	if text == "" {
		return Result{}, fmt.Errorf("%w: voiceover text is empty", ErrInput)
	}
	if len([]rune(text)) > 2000 {
		return Result{}, fmt.Errorf("%w: voiceover text is longer than 2000 characters", ErrInput)
	}
	if s.provider == "assemblyai" {
		return s.synthesizeAssemblyAI(ctx, text)
	}
	if !s.Available() {
		return Result{}, fmt.Errorf("%w: %s", ErrNotConfigured, s.reason())
	}
	return s.synthesizeLocal(ctx, text, voice, rate)
}

func (s *Synthesizer) reason() string {
	if s.configErr != nil {
		return s.configErr.Error()
	}
	if s.engine == "" {
		return "no local text-to-speech engine is configured"
	}
	return "text-to-speech is not available"
}

// localKey is the provider-scoped cache key for a local engine.
func (s *Synthesizer) localKey(text, voice string, rate float64) string {
	sum := sha256.Sum256([]byte(s.engine + "\x00" + s.binary + "\x00" + s.model + "\x00" + voice + "\x00" + strconv.FormatFloat(rate, 'f', 3, 64) + "\x00" + text))
	return hex.EncodeToString(sum[:])
}

func (s *Synthesizer) synthesizeLocal(ctx context.Context, text, voice string, rate float64) (Result, error) {
	if rate <= 0 {
		rate = 1
	}
	if rate < 0.5 {
		rate = 0.5
	}
	if rate > 2 {
		rate = 2
	}
	voice = strings.TrimSpace(voice)
	if voice == "" {
		voice = s.voice
	}
	key := s.localKey(text, voice, rate)
	path := filepath.Join(s.cacheDir, key+".wav")
	if duration, err := wavDuration(path); err == nil && duration > 0 {
		return Result{Key: key, Path: path, DurationMS: duration}, nil
	}

	tmp, err := os.CreateTemp(s.cacheDir, "tts-*.wav")
	if err != nil {
		return Result{}, fmt.Errorf("create voice file: %w", err)
	}
	tmpPath := tmp.Name()
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return Result{}, fmt.Errorf("close voice file: %w", err)
	}
	defer os.Remove(tmpPath) //nolint:errcheck

	var command *exec.Cmd
	switch s.engine {
	case "espeak":
		wpm := int(175*rate + 0.5)
		args := []string{"--stdin"}
		if voice != "" {
			args = append(args, "-v", voice)
		}
		args = append(args, "-s", strconv.Itoa(wpm), "-w", tmpPath)
		command = exec.CommandContext(ctx, s.binary, args...)
		command.Stdin = strings.NewReader(text)
	case "piper":
		args := []string{"--model", s.model, "--output_file", tmpPath, "--length_scale", strconv.FormatFloat(1/rate, 'f', 3, 64)}
		command = exec.CommandContext(ctx, s.binary, args...)
		command.Stdin = strings.NewReader(text)
	case "say":
		wpm := int(175*rate + 0.5)
		aiff, err := os.CreateTemp(s.cacheDir, "tts-*.aiff")
		if err != nil {
			return Result{}, fmt.Errorf("create voice file: %w", err)
		}
		aiffPath := aiff.Name()
		_ = aiff.Close()
		defer os.Remove(aiffPath) //nolint:errcheck
		args := []string{"-o", aiffPath}
		if voice != "" {
			args = append(args, "-v", voice)
		}
		args = append(args, "-r", strconv.Itoa(wpm), text)
		command = exec.CommandContext(ctx, s.binary, args...)
		if err := command.Run(); err != nil {
			return Result{}, fmt.Errorf("say: %w", err)
		}
		convert := exec.CommandContext(ctx, s.ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-i", aiffPath, "-ar", "22050", "-ac", "1", tmpPath)
		if output, err := convert.CombinedOutput(); err != nil {
			return Result{}, fmt.Errorf("convert voice: %s", strings.TrimSpace(string(output)))
		}
		command = nil
	default:
		return Result{}, errors.New("unsupported text-to-speech engine")
	}

	if command != nil {
		command.Env = s.environment()
		if output, err := command.CombinedOutput(); err != nil {
			message := strings.TrimSpace(string(output))
			if len(message) > 400 {
				message = message[len(message)-400:]
			}
			if message == "" {
				message = err.Error()
			}
			return Result{}, fmt.Errorf("%s: %s", s.engine, message)
		}
	}
	duration, err := wavDuration(tmpPath)
	if err != nil || duration <= 0 {
		return Result{}, errors.New("the speech engine produced no readable audio")
	}
	if err := os.Rename(tmpPath, path); err != nil {
		// Another request may have produced the same file concurrently.
		if _, statErr := os.Stat(path); statErr != nil {
			return Result{}, fmt.Errorf("store voice: %w", err)
		}
	}
	return Result{Key: key, Path: path, DurationMS: duration}, nil
}

func (s *Synthesizer) environment() []string {
	env := os.Environ()
	dir := filepath.Dir(s.binary)
	if hasFile(filepath.Join(dir, "libespeak-ng.so.1")) || hasFile(filepath.Join(dir, "libonnxruntime.so.1")) {
		env = withEnv(env, "LD_LIBRARY_PATH", dir+string(os.PathListSeparator)+os.Getenv("LD_LIBRARY_PATH"))
	}
	if s.dataDir != "" && s.engine == "espeak" {
		env = withEnv(env, "ESPEAK_DATA_PATH", s.dataDir)
	}
	return env
}

func withEnv(env []string, key, value string) []string {
	prefix := key + "="
	for index, item := range env {
		if strings.HasPrefix(item, prefix) {
			env[index] = prefix + value
			return env
		}
	}
	return append(env, prefix+value)
}

func hasFile(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

func validKey(key string) bool {
	if len(key) != 64 {
		return false
	}
	for _, char := range key {
		if (char < '0' || char > '9') && (char < 'a' || char > 'f') {
			return false
		}
	}
	return true
}

func wavDuration(path string) (int64, error) {
	return WAVDuration(path)
}

// WAVDuration returns the audio length of a WAV file in milliseconds. The API uses it to size a
// cached voiceover line without synthesizing it again.
func WAVDuration(path string) (int64, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return 0, err
	}
	if len(data) < 12 || string(data[:4]) != "RIFF" || string(data[8:12]) != "WAVE" {
		return 0, errors.New("not a WAV file")
	}
	var byteRate uint32
	var dataSize uint32
	for offset := 12; offset+8 <= len(data); {
		id := string(data[offset : offset+4])
		size := binary.LittleEndian.Uint32(data[offset+4 : offset+8])
		body := offset + 8
		if size > uint32(len(data)-body) {
			size = uint32(len(data) - body)
		}
		switch id {
		case "fmt ":
			if size >= 12 && body+12 <= len(data) {
				byteRate = binary.LittleEndian.Uint32(data[body+8 : body+12])
			}
		case "data":
			dataSize = size
		}
		offset = body + int(size)
		if size%2 == 1 {
			offset++
		}
	}
	if byteRate == 0 || dataSize == 0 {
		return 0, errors.New("WAV has no audio data")
	}
	return int64(float64(dataSize) * 1000 / float64(byteRate)), nil
}
