// Package takes owns the on-disk recordings and their editable project data.
package takes

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

// Status is the lifecycle state of a take.
type Status string

const (
	StatusRecording Status = "recording"
	StatusReady     Status = "ready"
	StatusPartial   Status = "partial"
	StatusFailed    Status = "failed"
)

// Kind separates a raw recording from a composition built from other takes.
type Kind string

const (
	KindTake        Kind = "take"
	KindComposition Kind = "composition"
)

// Take is one recording plus its editing project.
type Take struct {
	ID         string          `json:"id"`
	Title      string          `json:"title"`
	CreatedAt  time.Time       `json:"createdAt"`
	UpdatedAt  time.Time       `json:"updatedAt"`
	Status     Status          `json:"status"`
	Kind       Kind            `json:"kind"`
	Source     string          `json:"source"`
	MIME       string          `json:"mime"`
	Width      int             `json:"width"`
	Height     int             `json:"height"`
	FPS        int             `json:"fps"`
	DurationMS int64           `json:"durationMs"`
	SizeBytes  int64           `json:"sizeBytes"`
	HasPoster  bool            `json:"hasPoster"`
	Project    json.RawMessage `json:"project,omitempty"`
}

// CreateInput is what the recorder sends before the first chunk.
type CreateInput struct {
	Title  string `json:"title"`
	Source string `json:"source"`
	MIME   string `json:"mime"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
	FPS    int    `json:"fps"`
}

// CompleteInput closes an upload.
type CompleteInput struct {
	MIME       string `json:"mime"`
	Width      int    `json:"width"`
	Height     int    `json:"height"`
	FPS        int    `json:"fps"`
	DurationMS int64  `json:"durationMs"`
}

var (
	// ErrNotFound is returned when a take does not exist.
	ErrNotFound = errors.New("take not found")
	// ErrConflict is returned for a take that is not in a state that allows the operation.
	ErrConflict = errors.New("take is not accepting this operation")
	// ErrInvalid is returned for malformed input.
	ErrInvalid = errors.New("invalid take input")
)

// DefaultProject is the empty editing project.
const DefaultProject = `{"version":1,"trim":{"startMs":0,"endMs":0},"crop":{"top":0,"right":0,"bottom":0,"left":0},"zoom":[],"annotations":[],"frame":{"enabled":false,"aspect":"auto","background":"solid","color":"#0d1117","color2":"#24140f","padding":0.06,"radius":0.005,"chrome":"none","shadow":true,"title":""},"time":{"holds":[],"speeds":[],"placeholders":[],"cutouts":[]}}`

// CleanTitle normalizes a title and applies the UI default.
func CleanTitle(title string) string {
	title = strings.TrimSpace(title)
	if title == "" {
		return "Untitled recording"
	}
	if len(title) > 200 {
		title = strings.TrimSpace(title[:200])
	}
	return title
}

// ValidateMIME accepts the browser encoders Roughcast records.
func ValidateMIME(mime string) error {
	mime = strings.ToLower(strings.TrimSpace(mime))
	if len(mime) > 120 {
		return fmt.Errorf("%w: mime is too long", ErrInvalid)
	}
	if !strings.HasPrefix(mime, "video/") {
		return fmt.Errorf("%w: expected a video mime type", ErrInvalid)
	}
	switch {
	case strings.Contains(mime, "webm"), strings.Contains(mime, "mp4"):
		return nil
	default:
		return fmt.Errorf("%w: unsupported video container", ErrInvalid)
	}
}

func normalizeSource(source string) string {
	switch strings.ToLower(strings.TrimSpace(source)) {
	case "monitor", "screen":
		return "monitor"
	case "window":
		return "window"
	case "browser", "tab":
		return "browser"
	default:
		return ""
	}
}

func nonNegative(n int) int {
	if n < 0 {
		return 0
	}
	return n
}
