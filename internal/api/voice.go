package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/TheFranconianCoder/roughcast/internal/takes"
	"github.com/TheFranconianCoder/roughcast/internal/tts"
	"github.com/go-chi/chi/v5"
	"github.com/oklog/ulid/v2"
)

const maxVoiceSegments = 200

type voiceRequest struct {
	Text  string  `json:"text"`
	Voice string  `json:"voice"`
	Rate  float64 `json:"rate"`
}

type voiceoverRequest struct {
	Segments []voiceoverSegment `json:"segments"`
}

type voiceoverSegment struct {
	Text     string   `json:"text"`
	StartMS  int64    `json:"startMs"`
	OffsetMS int64    `json:"offsetMs"`
	Key      string   `json:"key"`
	Voice    string   `json:"voice"`
	Rate     float64  `json:"rate"`
	Volume   *float64 `json:"volume"`
}

type voiceJob struct {
	ID         string            `json:"id"`
	DurationMS int64             `json:"durationMs"`
	Segments   []voiceJobSegment `json:"segments"`
}

type voiceJobSegment struct {
	Path       string  `json:"path"`
	StartMS    int64   `json:"startMs"`
	OffsetMS   int64   `json:"offsetMs"`
	DurationMS int64   `json:"durationMs"`
	Volume     float64 `json:"volume"`
}

// mapTTSError turns a typed text-to-speech error into one HTTP status.
func (s *Server) mapTTSError(w http.ResponseWriter, err error) {
	var upstream *tts.UpstreamError
	switch {
	case errors.Is(err, tts.ErrNotConfigured):
		writeError(w, http.StatusConflict, err.Error())
	case errors.Is(err, tts.ErrInput):
		writeError(w, http.StatusBadRequest, err.Error())
	case errors.As(err, &upstream):
		writeError(w, http.StatusBadGateway, err.Error())
	default:
		s.Logger.Printf("text-to-speech failed: %v", err)
		writeError(w, http.StatusInternalServerError, "text-to-speech failed")
	}
}

// cachedVoicePath resolves a cache key to an existing WAV, even without a configured engine.
func (s *Server) cachedVoicePath(key string) (string, bool) {
	if s.TTS != nil {
		if path, ok := s.TTS.Lookup(key); ok {
			return path, true
		}
	}
	key = strings.TrimSpace(key)
	if s.DataDir != "" && len(key) == 64 && !strings.ContainsAny(key, `/\`) {
		candidate := filepath.Join(s.DataDir, "voice", key+".wav")
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() && info.Size() > 44 {
			return candidate, true
		}
	}
	return "", false
}

func (s *Server) voiceJobPath(id string) string {
	return filepath.Join(s.DataDir, "voice", "jobs", id+".json")
}

func (s *Server) synthesizeVoice(w http.ResponseWriter, r *http.Request) {
	if s.TTS == nil || !s.TTS.Available() {
		writeError(w, http.StatusConflict, "No text-to-speech engine is configured. "+strings.TrimSpace(s.TTSError))
		return
	}
	var in voiceRequest
	if err := decodeJSON(w, r, &in, 1<<20); err != nil {
		s.fail(w, err)
		return
	}
	result, err := s.TTS.Synthesize(r.Context(), in.Text, in.Voice, in.Rate)
	if err != nil {
		s.mapTTSError(w, err)
		return
	}
	data, err := os.ReadFile(result.Path)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not read the generated voice")
		return
	}
	w.Header().Set("Content-Type", "audio/wav")
	w.Header().Set("Content-Length", fmt.Sprintf("%d", len(data)))
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Roughcast-Voice-Key", result.Key)
	w.Header().Set("X-Roughcast-Voice-Duration-Ms", fmt.Sprintf("%d", result.DurationMS))
	w.Header().Set("X-TTS-Provider", s.TTS.Provider())
	w.Header().Set("X-TTS-Region", s.TTS.Region())
	w.Header().Set("X-TTS-Language", s.TTS.Language())
	_, _ = w.Write(data)
}

func (s *Server) getVoice(w http.ResponseWriter, r *http.Request) {
	key := strings.TrimSpace(chi.URLParam(r, "key"))
	path, ok := s.cachedVoicePath(key)
	if !ok {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "audio/wav")
	w.Header().Set("Cache-Control", "no-store")
	http.ServeFile(w, r, path)
}

func (s *Server) createVoiceover(w http.ResponseWriter, r *http.Request) {
	if s.FFmpegPath == "" {
		writeError(w, http.StatusConflict, "Voiceover export needs ffmpeg on this machine.")
		return
	}
	var in voiceoverRequest
	if err := decodeJSON(w, r, &in, 2<<20); err != nil {
		s.fail(w, err)
		return
	}
	if len(in.Segments) == 0 {
		writeError(w, http.StatusBadRequest, "voiceover has no segments")
		return
	}
	if len(in.Segments) > maxVoiceSegments {
		writeError(w, http.StatusBadRequest, "voiceover has too many segments")
		return
	}

	job := voiceJob{ID: ulid.Make().String()}
	for _, segment := range in.Segments {
		if segment.StartMS < 0 {
			writeError(w, http.StatusBadRequest, "voiceover starts before the timeline")
			return
		}
		if strings.TrimSpace(segment.Text) == "" {
			writeError(w, http.StatusBadRequest, "voiceover segment is empty")
			return
		}
		volume := 1.0
		if segment.Volume != nil {
			volume = *segment.Volume
		}
		if volume < 0 {
			volume = 0
		}
		if volume > 2 {
			volume = 2
		}

		var path string
		var durationMS int64
		if cached, ok := s.cachedVoicePath(segment.Key); ok {
			path = cached
			length, err := tts.WAVDuration(cached)
			if err != nil || length <= 0 {
				writeError(w, http.StatusConflict, "the cached voiceover audio is unreadable; regenerate the line")
				return
			}
			durationMS = length
		} else if s.TTS != nil && s.TTS.Available() {
			result, err := s.TTS.Synthesize(r.Context(), segment.Text, segment.Voice, segment.Rate)
			if err != nil {
				s.mapTTSError(w, err)
				return
			}
			path = result.Path
			durationMS = result.DurationMS
		} else {
			writeError(w, http.StatusConflict, "a voiceover line is neither cached nor synthesizable; generate it first or configure a text-to-speech engine")
			return
		}

		offsetMS := segment.OffsetMS
		if offsetMS < 0 {
			offsetMS = 0
		}
		if offsetMS >= durationMS {
			writeError(w, http.StatusBadRequest, "voiceover offset exceeds the audio duration")
			return
		}
		audibleMS := durationMS - offsetMS
		job.Segments = append(job.Segments, voiceJobSegment{
			Path:       path,
			StartMS:    segment.StartMS,
			OffsetMS:   offsetMS,
			DurationMS: durationMS,
			Volume:     volume,
		})
		end := segment.StartMS + audibleMS
		if end > job.DurationMS {
			job.DurationMS = end
		}
	}

	dir := filepath.Join(s.DataDir, "voice", "jobs")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		writeError(w, http.StatusInternalServerError, "could not create the voiceover directory")
		return
	}
	raw, err := json.Marshal(job)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not encode the voiceover")
		return
	}
	if err := os.WriteFile(s.voiceJobPath(job.ID), raw, 0o600); err != nil {
		writeError(w, http.StatusInternalServerError, "could not store the voiceover")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"id":         job.ID,
		"durationMs": job.DurationMS,
	})
}

func (s *Server) loadVoiceJob(id string) (voiceJob, error) {
	id = strings.TrimSpace(id)
	if len(id) != 26 || strings.ContainsAny(id, `/\`) {
		return voiceJob{}, takes.ErrInvalid
	}
	raw, err := os.ReadFile(s.voiceJobPath(id))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return voiceJob{}, takes.ErrNotFound
		}
		return voiceJob{}, err
	}
	var job voiceJob
	if err := json.Unmarshal(raw, &job); err != nil {
		return voiceJob{}, fmt.Errorf("%w: malformed voiceover", takes.ErrInvalid)
	}
	if len(job.Segments) == 0 {
		return voiceJob{}, fmt.Errorf("%w: empty voiceover", takes.ErrInvalid)
	}
	for _, segment := range job.Segments {
		if segment.Path == "" || segment.StartMS < 0 || segment.DurationMS <= 0 {
			return voiceJob{}, fmt.Errorf("%w: malformed voiceover segment", takes.ErrInvalid)
		}
		if info, err := os.Stat(segment.Path); err != nil || info.IsDir() {
			return voiceJob{}, fmt.Errorf("%w: voiceover audio is missing", takes.ErrInvalid)
		}
	}
	return job, nil
}

func (s *Server) removeVoiceJob(id string) {
	if len(id) == 26 && !strings.ContainsAny(id, `/\`) {
		_ = os.Remove(s.voiceJobPath(id))
	}
}
