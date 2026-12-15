// Package api exposes the loopback HTTP surface used by the PWA and the control CLI.
package api

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/TheFranconianCoder/roughcast/internal/control"
	"github.com/TheFranconianCoder/roughcast/internal/takes"
	"github.com/TheFranconianCoder/roughcast/internal/tts"
	"github.com/TheFranconianCoder/roughcast/internal/web"
	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
)

const (
	defaultMaxChunk   = 64 << 20
	defaultMaxPoster  = 4 << 20
	defaultMaxProject = 1 << 20
)

// Server wires the store, command hub and embedded PWA into one handler.
type Server struct {
	Store           *takes.Store
	Hub             *control.Hub
	Token           string
	Version         string
	StartedAt       time.Time
	Logger          *log.Logger
	FFmpegPath      string
	DataDir         string
	TTS             *tts.Synthesizer
	TTSError        string
	TempDir         string
	OuterOrigin     string
	MaxChunkBytes   int64
	MaxPosterBytes  int64
	MaxProjectBytes int64
	MaxExportBytes  int64

	// Quit stops the local server gracefully. It is wired by main; nil in tests.
	Quit func()
	busy atomic.Bool
}

// New returns a server with the production limits.
func New(store *takes.Store, hub *control.Hub, token string) *Server {
	return &Server{
		Store:           store,
		Hub:             hub,
		Token:           token,
		Version:         "0.1.0",
		StartedAt:       time.Now().UTC(),
		Logger:          log.Default(),
		TempDir:         os.TempDir(),
		MaxChunkBytes:   defaultMaxChunk,
		MaxPosterBytes:  defaultMaxPoster,
		MaxProjectBytes: defaultMaxProject,
		MaxExportBytes:  16 << 30,
	}
}

// Handler builds the HTTP router.
func (s *Server) Handler() http.Handler {
	r := chi.NewRouter()
	r.Use(middleware.Recoverer)
	r.Use(s.logRequests)

	r.Route("/api", func(r chi.Router) {
		r.Use(s.noCache)
		r.Use(s.sameOrigin)
		r.Route("/v1", func(r chi.Router) {
			r.Get("/health", s.health)
			r.Get("/status", s.status)
			r.Post("/quit", s.quit)
			r.Get("/system", s.system)

			r.Get("/takes", s.listTakes)
			r.Post("/takes", s.createTake)
			r.Get("/takes/{id}", s.getTake)
			r.Patch("/takes/{id}", s.patchTake)
			r.Delete("/takes/{id}", s.deleteTake)
			r.Post("/compositions", s.createComposition)
			r.Put("/compositions/{id}", s.saveComposition)
			r.Put("/takes/{id}/chunks/{seq}", s.putChunk)
			r.Post("/takes/{id}/complete", s.completeTake)
			r.Post("/takes/{id}/finalize", s.finalizeTake)
			r.Put("/takes/{id}/poster", s.putPoster)
			r.Get("/takes/{id}/media", s.getMedia)
			r.Get("/takes/{id}/poster", s.getPoster)
			r.Get("/takes/{id}/project", s.getProject)
			r.Put("/takes/{id}/project", s.putProject)
			r.Post("/tts", s.synthesizeVoice)
			r.Get("/tts/{key}", s.getVoice)
			r.Post("/voiceovers", s.createVoiceover)
			r.Post("/export", s.exportMedia)

			r.Get("/control/events", s.controlEvents)
			r.Post("/control/{command}", s.controlCommand)
		})
		r.NotFound(func(w http.ResponseWriter, _ *http.Request) {
			writeError(w, http.StatusNotFound, "not found")
		})
	})

	r.Handle("/*", web.Handler())
	return r
}

func (s *Server) noCache(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		next.ServeHTTP(w, r)
	})
}

// sameOrigin rejects cross-site writes while allowing the Vite dev server on another local port.
func (s *Server) sameOrigin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := strings.TrimSpace(r.Header.Get("Origin"))
		if origin != "" {
			u, err := url.Parse(origin)
			if err != nil {
				writeError(w, http.StatusForbidden, "cross-origin request rejected")
				return
			}
			// Portier proxies the app on its own origin; the Host header is
			// preserved, so same-origin means equal hosts. The loopback check
			// keeps the Vite dev server on another port working.
			if u.Host != r.Host &&
				u.Hostname() != "127.0.0.1" && u.Hostname() != "localhost" && u.Hostname() != "::1" {
				writeError(w, http.StatusForbidden, "cross-origin request rejected")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		next.ServeHTTP(w, r)
		s.Logger.Printf("%s %s %s", r.Method, r.URL.Path, time.Since(start).Round(time.Millisecond))
	})
}

func (s *Server) health(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "lifecycle": "ready", "version": s.Version})
}

func (s *Server) status(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"lifecycle": "ready",
		"version":   s.Version,
		"busy":      s.busy.Load(),
	})
}

func (s *Server) quit(w http.ResponseWriter, _ *http.Request) {
	if s.Quit == nil {
		writeError(w, http.StatusNotImplemented, "quit is not wired")
		return
	}
	s.Quit()
	writeJSON(w, http.StatusAccepted, map[string]any{"ok": true})
}

func (s *Server) system(w http.ResponseWriter, _ *http.Request) {
	formats := []string{"webm"}
	if s.FFmpegPath != "" {
		formats = append(formats, "mp4")
	}
	engine := ""
	binary := ""
	model := ""
	voice := ""
	provider := ""
	language := ""
	region := ""
	supportsRate := false
	if s.TTS != nil {
		engine = s.TTS.Engine()
		binary = s.TTS.Binary()
		model = s.TTS.Model()
		voice = s.TTS.DefaultVoice()
		provider = s.TTS.Provider()
		language = s.TTS.Language()
		region = s.TTS.Region()
		supportsRate = s.TTS.SupportsRate()
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"version":         s.Version,
		"startedAt":       s.StartedAt,
		"outerOrigin":     s.OuterOrigin,
		"maxChunkBytes":   s.MaxChunkBytes,
		"maxPosterBytes":  s.MaxPosterBytes,
		"maxProjectBytes": s.MaxProjectBytes,
		"maxExportBytes":  s.MaxExportBytes,
		"ffmpeg":          s.FFmpegPath != "",
		"tts":             s.TTS != nil && s.TTS.Available(),
		"ttsEngine":       engine,
		"ttsBinary":       binary,
		"ttsModel":        model,
		"ttsVoice":        voice,
		"ttsProvider":     provider,
		"ttsLanguage":     language,
		"ttsRegion":       region,
		"ttsSupportsRate": supportsRate,
		"ttsError":        s.TTSError,
		"exportFormats":   formats,
		"recording":       "video-only",
	})
}

func (s *Server) listTakes(w http.ResponseWriter, r *http.Request) {
	items, err := s.Store.List(r.Context())
	if err != nil {
		s.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"takes": items})
}

func (s *Server) createTake(w http.ResponseWriter, r *http.Request) {
	var in takes.CreateInput
	if err := decodeJSON(w, r, &in, 1<<20); err != nil {
		s.fail(w, err)
		return
	}
	take, err := s.Store.Create(r.Context(), in)
	if err != nil {
		s.fail(w, err)
		return
	}
	s.busy.Store(true)
	writeJSON(w, http.StatusCreated, take)
}

func (s *Server) getTake(w http.ResponseWriter, r *http.Request) {
	take, err := s.Store.Get(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		s.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, take)
}

func (s *Server) patchTake(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Title string `json:"title"`
	}
	if err := decodeJSON(w, r, &in, 1<<20); err != nil {
		s.fail(w, err)
		return
	}
	take, err := s.Store.UpdateTitle(r.Context(), chi.URLParam(r, "id"), in.Title)
	if err != nil {
		s.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, take)
}

func (s *Server) deleteTake(w http.ResponseWriter, r *http.Request) {
	if err := s.Store.Delete(r.Context(), chi.URLParam(r, "id")); err != nil {
		s.fail(w, err)
		return
	}
	s.busy.Store(false)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) createComposition(w http.ResponseWriter, r *http.Request) {
	var in takes.CompositionInput
	if err := decodeJSON(w, r, &in, 1<<20); err != nil {
		s.fail(w, err)
		return
	}
	take, err := s.Store.CreateComposition(r.Context(), in)
	if err != nil {
		s.fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, take)
}

func (s *Server) saveComposition(w http.ResponseWriter, r *http.Request) {
	raw, err := readLimited(r, s.MaxProjectBytes)
	if err != nil {
		s.fail(w, err)
		return
	}
	var in takes.SaveCompositionInput
	if err := json.Unmarshal(raw, &in); err != nil {
		writeError(w, http.StatusBadRequest, "invalid composition payload")
		return
	}
	if err := s.Store.SaveComposition(r.Context(), chi.URLParam(r, "id"), in); err != nil {
		s.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) putChunk(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	seq, err := strconv.Atoi(chi.URLParam(r, "seq"))
	if err != nil || seq < 0 {
		writeError(w, http.StatusBadRequest, "invalid chunk sequence")
		return
	}
	body := http.MaxBytesReader(w, r.Body, s.MaxChunkBytes)
	defer body.Close() //nolint:errcheck
	if err := s.Store.AppendChunk(r.Context(), id, seq, body, s.MaxChunkBytes); err != nil {
		s.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) completeTake(w http.ResponseWriter, r *http.Request) {
	var in takes.CompleteInput
	if err := decodeJSON(w, r, &in, 1<<20); err != nil {
		s.fail(w, err)
		return
	}
	take, err := s.Store.Complete(r.Context(), chi.URLParam(r, "id"), in)
	if err != nil {
		s.fail(w, err)
		return
	}
	s.busy.Store(false)
	writeJSON(w, http.StatusOK, take)
}

func (s *Server) finalizeTake(w http.ResponseWriter, r *http.Request) {
	take, err := s.Store.Finalize(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		s.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, take)
}

func (s *Server) putPoster(w http.ResponseWriter, r *http.Request) {
	contentType := strings.TrimSpace(r.Header.Get("Content-Type"))
	if !strings.HasPrefix(contentType, "image/") {
		writeError(w, http.StatusBadRequest, "poster must be an image")
		return
	}
	body := http.MaxBytesReader(w, r.Body, s.MaxPosterBytes)
	defer body.Close() //nolint:errcheck
	if err := s.Store.SetPoster(r.Context(), chi.URLParam(r, "id"), body, s.MaxPosterBytes); err != nil {
		s.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) getMedia(w http.ResponseWriter, r *http.Request) {
	path, mimeType, err := s.Store.Media(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		s.fail(w, err)
		return
	}
	s.serveFile(w, r, path, mimeType, "inline")
}

func (s *Server) getPoster(w http.ResponseWriter, r *http.Request) {
	path, err := s.Store.Poster(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		s.fail(w, err)
		return
	}
	s.serveFile(w, r, path, "image/jpeg", "inline")
}

func (s *Server) serveFile(w http.ResponseWriter, r *http.Request, path, contentType, disposition string) {
	f, err := os.Open(path)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close() //nolint:errcheck
	info, err := f.Stat()
	if err != nil || info.IsDir() {
		http.NotFound(w, r)
		return
	}
	if contentType == "" {
		contentType = mime.TypeByExtension(filepath.Ext(path))
	}
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Content-Disposition", disposition+`; filename="`+info.Name()+`"`)
	w.Header().Set("Cache-Control", "no-cache")
	http.ServeContent(w, r, info.Name(), info.ModTime(), f)
}

func (s *Server) getProject(w http.ResponseWriter, r *http.Request) {
	take, err := s.Store.Get(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		s.fail(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	if len(take.Project) == 0 {
		_, _ = w.Write([]byte(takes.DefaultProject))
		return
	}
	_, _ = w.Write(take.Project)
}

func (s *Server) putProject(w http.ResponseWriter, r *http.Request) {
	raw, err := readLimited(r, s.MaxProjectBytes)
	if err != nil {
		s.fail(w, err)
		return
	}
	if err := s.Store.SaveProject(r.Context(), chi.URLParam(r, "id"), raw); err != nil {
		s.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) controlEvents(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "streaming unsupported")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.WriteHeader(http.StatusOK)

	ch, unsubscribe := s.Hub.Subscribe()
	defer unsubscribe()

	_, _ = fmt.Fprint(w, "event: ready\ndata: {}\n\n")
	flusher.Flush()

	ticker := time.NewTicker(20 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case command := <-ch:
			payload, _ := json.Marshal(map[string]string{"command": string(command)})
			_, _ = fmt.Fprintf(w, "event: command\ndata: %s\n\n", payload)
			flusher.Flush()
		case <-ticker.C:
			_, _ = fmt.Fprint(w, ": ping\n\n")
			flusher.Flush()
		}
	}
}

func (s *Server) controlCommand(w http.ResponseWriter, r *http.Request) {
	if subtle.ConstantTimeCompare([]byte(r.Header.Get("X-Roughcast-Token")), []byte(s.Token)) != 1 {
		writeError(w, http.StatusUnauthorized, "invalid control token")
		return
	}
	command := control.Command(chi.URLParam(r, "command"))
	switch command {
	case control.CommandStop, control.CommandPause, control.CommandResume:
	default:
		writeError(w, http.StatusBadRequest, "unknown command")
		return
	}
	s.Hub.Broadcast(command)
	writeJSON(w, http.StatusAccepted, map[string]any{"ok": true, "command": command})
}

func (s *Server) fail(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, takes.ErrNotFound):
		writeError(w, http.StatusNotFound, "take not found")
	case errors.Is(err, takes.ErrConflict):
		writeError(w, http.StatusConflict, err.Error())
	case errors.Is(err, takes.ErrInvalid):
		writeError(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		writeError(w, http.StatusRequestTimeout, "request cancelled")
	default:
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			writeError(w, http.StatusRequestEntityTooLarge, "request body too large")
			return
		}
		s.Logger.Printf("request failed: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
	}
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}

func decodeJSON(w http.ResponseWriter, r *http.Request, dst any, maxBytes int64) error {
	body := http.MaxBytesReader(w, r.Body, maxBytes)
	defer body.Close() //nolint:errcheck
	dec := json.NewDecoder(body)
	if err := dec.Decode(dst); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			return maxErr
		}
		return fmt.Errorf("%w: %w", takes.ErrInvalid, err)
	}
	return nil
}

func readLimited(r *http.Request, maxBytes int64) ([]byte, error) {
	defer r.Body.Close() //nolint:errcheck
	raw, err := io.ReadAll(io.LimitReader(r.Body, maxBytes+1))
	if err != nil {
		return nil, fmt.Errorf("%w: %w", takes.ErrInvalid, err)
	}
	if int64(len(raw)) > maxBytes {
		return nil, &http.MaxBytesError{Limit: maxBytes}
	}
	return raw, nil
}
