package tts

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

// assemblyAISampleRate is the WAV sample rate requested from the speech endpoint.
const assemblyAISampleRate = 24000

// assemblyAIRequest is the native POST /v1/speech body. There is no speed field: the API only
// accepts speed 1, and the project speed never time-stretches generated audio.
type assemblyAIRequest struct {
	Text       string `json:"text"`
	VoiceID    string `json:"voice_id,omitempty"`
	Language   string `json:"language,omitempty"`
	Container  string `json:"container"`
	Stream     bool   `json:"stream"`
	SampleRate int    `json:"sample_rate"`
}

// assemblyAIErrorEnvelope is the native error body of /v1/speech: code, message and param live at
// the top level. The nested "error" object belongs to the OpenAI-compatible routes and is accepted
// only as a fallback.
type assemblyAIErrorEnvelope struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	Param   string `json:"param"`
	Errors  []struct {
		Message string `json:"message"`
		Param   string `json:"param"`
	} `json:"errors"`
	RequestID         string `json:"request_id"`
	Retryable         bool   `json:"retryable"`
	RetryAfterSeconds int    `json:"retry_after_seconds"`
}

type assemblyAINestedErrorEnvelope struct {
	Error assemblyAIErrorEnvelope `json:"error"`
}

// assemblyAIKey is the provider-scoped cache key. It covers the host, the global voice, the
// language and the text; per-annotation voice and rate are not part of it.
func (s *Synthesizer) assemblyAIKey(text string) string {
	sum := sha256.Sum256([]byte("assemblyai\x00" + s.baseURL + "\x00" + s.voice + "\x00" + s.language + "\x00" + text))
	return hex.EncodeToString(sum[:])
}

func (s *Synthesizer) synthesizeAssemblyAI(ctx context.Context, text string) (Result, error) {
	key := s.assemblyAIKey(text)
	path := filepath.Join(s.cacheDir, key+".wav")
	if duration, err := wavDuration(path); err == nil && duration > 0 {
		return Result{Key: key, Path: path, DurationMS: duration}, nil
	}
	if !s.Available() {
		return Result{}, fmt.Errorf("%w: %s", ErrNotConfigured, s.reason())
	}

	body, err := json.Marshal(assemblyAIRequest{
		Text:       text,
		VoiceID:    s.voice,
		Language:   s.language,
		Container:  "wav",
		Stream:     false,
		SampleRate: assemblyAISampleRate,
	})
	if err != nil {
		return Result{}, fmt.Errorf("encode AssemblyAI request: %w", err)
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, s.baseURL+"/v1/speech", bytes.NewReader(body))
	if err != nil {
		return Result{}, fmt.Errorf("build AssemblyAI request: %w", err)
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Authorization", s.apiKey)

	client := s.client
	if client == nil {
		client = http.DefaultClient
	}
	response, err := client.Do(request)
	if err != nil {
		return Result{}, &UpstreamError{Status: http.StatusBadGateway, Message: "could not reach AssemblyAI: " + err.Error(), Retryable: true}
	}
	defer response.Body.Close() //nolint:errcheck

	if response.StatusCode != http.StatusOK {
		return Result{}, parseAssemblyAIError(response)
	}

	audio, err := io.ReadAll(io.LimitReader(response.Body, 64<<20))
	if err != nil {
		return Result{}, &UpstreamError{Status: http.StatusBadGateway, Message: "could not read the AssemblyAI audio", RequestID: response.Header.Get("X-Request-Id")}
	}
	if len(audio) == 0 {
		return Result{}, &UpstreamError{Status: http.StatusBadGateway, Message: "AssemblyAI returned empty audio", RequestID: response.Header.Get("X-Request-Id")}
	}

	tmp, err := os.CreateTemp(s.cacheDir, "tts-*.wav")
	if err != nil {
		return Result{}, fmt.Errorf("create voice file: %w", err)
	}
	tmpPath := tmp.Name()
	if _, err := tmp.Write(audio); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return Result{}, fmt.Errorf("store AssemblyAI audio: %w", err)
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return Result{}, fmt.Errorf("close AssemblyAI audio: %w", err)
	}
	defer os.Remove(tmpPath) //nolint:errcheck

	duration, err := wavDuration(tmpPath)
	if err != nil || duration <= 0 {
		return Result{}, &UpstreamError{Status: http.StatusBadGateway, Message: "AssemblyAI returned unreadable audio", RequestID: response.Header.Get("X-Request-Id")}
	}
	if err := os.Rename(tmpPath, path); err != nil {
		if _, statErr := os.Stat(path); statErr != nil {
			return Result{}, fmt.Errorf("store voice: %w", err)
		}
	}
	return Result{Key: key, Path: path, DurationMS: duration}, nil
}

func parseAssemblyAIError(response *http.Response) error {
	raw, _ := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	requestID := strings.TrimSpace(response.Header.Get("X-Request-Id"))
	var envelope assemblyAIErrorEnvelope
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &envelope)
		if envelope.Code == "" && envelope.Message == "" {
			var nested assemblyAINestedErrorEnvelope
			if json.Unmarshal(raw, &nested) == nil {
				envelope = nested.Error
			}
		}
	}
	if envelope.RequestID != "" {
		requestID = envelope.RequestID
	}
	upstream := &UpstreamError{
		Status:            response.StatusCode,
		Code:              envelope.Code,
		Message:           envelope.Message,
		Param:             envelope.Param,
		RequestID:         requestID,
		Retryable:         envelope.Retryable,
		RetryAfterSeconds: envelope.RetryAfterSeconds,
	}
	if upstream.Message == "" && len(envelope.Errors) > 0 {
		messages := make([]string, 0, len(envelope.Errors))
		for _, item := range envelope.Errors {
			if item.Message != "" {
				messages = append(messages, item.Message)
			}
		}
		upstream.Message = strings.Join(messages, "; ")
	}
	if upstream.Message == "" {
		upstream.Message = fmt.Sprintf("AssemblyAI responded with %d", response.StatusCode)
		if detail := strings.Join(strings.Fields(string(raw)), " "); detail != "" {
			runes := []rune(detail)
			if len(runes) > 240 {
				detail = string(runes[:240]) + "…"
			}
			upstream.Message += ": " + detail
		}
	}
	if upstream.Code == "voice_not_found" {
		upstream.Message += " Check --tts-voice and --assemblyai-region (us or eu)."
	}
	switch response.StatusCode {
	case http.StatusUnauthorized, http.StatusForbidden:
		upstream.Message = "AssemblyAI rejected the API key: " + upstream.Message
	case http.StatusPaymentRequired:
		upstream.Message = "AssemblyAI reports a billing or credit problem: " + upstream.Message
	case http.StatusTooManyRequests, http.StatusServiceUnavailable:
		if response.StatusCode == http.StatusTooManyRequests {
			upstream.Retryable = true
		}
		if upstream.RetryAfterSeconds > 0 {
			upstream.Message = fmt.Sprintf("%s (retry after %ds)", upstream.Message, upstream.RetryAfterSeconds)
		}
	}
	return upstream
}

// IsUpstream reports whether the error is an AssemblyAI failure.
func IsUpstream(err error) (*UpstreamError, bool) {
	var upstream *UpstreamError
	if errors.As(err, &upstream) {
		return upstream, true
	}
	return nil, false
}
