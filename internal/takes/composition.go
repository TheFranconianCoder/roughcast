package takes

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/oklog/ulid/v2"
)

// MaxCompositionClips keeps a composition small enough to load and play in one tab.
const MaxCompositionClips = 64

// CompositionInput creates a composition from existing recordings, in order.
type CompositionInput struct {
	Title   string   `json:"title"`
	TakeIDs []string `json:"takeIds"`
}

// CompositionProject is the JSON stored for a composition take. It deliberately contains
// references and per-clip settings only; the source recordings stay untouched.
type CompositionProject struct {
	Version int               `json:"version"`
	Clips   []CompositionClip `json:"clips"`
	Aspect  string            `json:"aspect,omitempty"`
}

// CompositionClip is one recording on the composition timeline.
type CompositionClip struct {
	ID     string           `json:"id"`
	TakeID string           `json:"takeId"`
	Trim   CompositionRange `json:"trim"`
	Crop   CompositionCrop  `json:"crop"`
	Frame  CompositionFrame `json:"frame"`
}

// CompositionRange is a source-time range in milliseconds.
type CompositionRange struct {
	StartMS int64 `json:"startMs"`
	EndMS   int64 `json:"endMs"`
}

// CompositionCrop is the visible fraction removed from each edge.
type CompositionCrop struct {
	Top    float64 `json:"top"`
	Right  float64 `json:"right"`
	Bottom float64 `json:"bottom"`
	Left   float64 `json:"left"`
}

// CompositionFrame describes the window around one clip. The background may be sampled from the
// clip's own frames; chrome scales with that clip, not with the composition canvas.
type CompositionFrame struct {
	Background string  `json:"background"`
	Color      string  `json:"color"`
	Color2     string  `json:"color2"`
	Chrome     string  `json:"chrome"`
	Padding    float64 `json:"padding"`
	Radius     float64 `json:"radius"`
	Shadow     bool    `json:"shadow"`
	Title      string  `json:"title"`
}

// CreateComposition reserves a composition and copies the first poster if there is one.
func (s *Store) CreateComposition(ctx context.Context, in CompositionInput) (Take, error) {
	if len(in.TakeIDs) == 0 {
		return Take{}, fmt.Errorf("%w: a composition needs at least one recording", ErrInvalid)
	}
	if len(in.TakeIDs) > MaxCompositionClips {
		return Take{}, fmt.Errorf("%w: a composition holds at most %d recordings", ErrInvalid, MaxCompositionClips)
	}

	sources := make([]Take, 0, len(in.TakeIDs))
	for _, id := range in.TakeIDs {
		id = strings.TrimSpace(id)
		if id == "" {
			return Take{}, fmt.Errorf("%w: take id is empty", ErrInvalid)
		}
		take, err := s.GetSummary(ctx, id)
		if err != nil {
			return Take{}, err
		}
		if take.Kind != KindTake {
			return Take{}, fmt.Errorf("%w: only recordings can be combined", ErrInvalid)
		}
		if take.Status != StatusReady && take.Status != StatusPartial {
			return Take{}, fmt.Errorf("%w: recording %s is not finished", ErrInvalid, take.ID)
		}
		if take.Width <= 0 || take.Height <= 0 {
			return Take{}, fmt.Errorf("%w: recording %s has no video size", ErrInvalid, take.ID)
		}
		sources = append(sources, take)
	}

	project := buildCompositionProject(sources)
	rawProject, err := json.Marshal(project)
	if err != nil {
		return Take{}, fmt.Errorf("encode composition: %w", err)
	}

	title := strings.TrimSpace(in.Title)
	if title == "" {
		title = "Composition"
	}
	now := time.Now().UTC()
	take := Take{
		ID:        ulid.Make().String(),
		Title:     CleanTitle(title),
		CreatedAt: now,
		UpdatedAt: now,
		Status:    StatusReady,
		Kind:      KindComposition,
		Source:    "composition",
		MIME:      "",
		Project:   json.RawMessage(rawProject),
	}
	for _, source := range sources {
		if source.Width > take.Width {
			take.Width = source.Width
		}
		if source.Height > take.Height {
			take.Height = source.Height
		}
		if source.DurationMS > 0 {
			take.DurationMS += source.DurationMS
		}
	}

	if err := os.MkdirAll(s.takeDir(take.ID), 0o755); err != nil {
		return Take{}, fmt.Errorf("create composition directory: %w", err)
	}
	if sources[0].HasPoster {
		if err := copyFile(
			filepath.Join(s.takeDir(sources[0].ID), "poster.jpg"),
			filepath.Join(s.takeDir(take.ID), "poster.jpg"),
		); err == nil {
			take.HasPoster = true
		}
	}

	_, err = s.db.ExecContext(ctx,
		`INSERT INTO takes
			(id, title, created_at, updated_at, status, kind, source, mime, width, height, fps,
			 duration_ms, size_bytes, has_poster, project_json)
		 VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, 0, ?, 0, ?, ?)`,
		take.ID, take.Title, take.CreatedAt.UnixMilli(), take.UpdatedAt.UnixMilli(),
		string(take.Status), string(take.Kind), take.Source,
		take.Width, take.Height, take.DurationMS, boolInt(take.HasPoster), string(rawProject),
	)
	if err != nil {
		_ = os.RemoveAll(s.takeDir(take.ID))
		return Take{}, fmt.Errorf("insert composition: %w", err)
	}
	return s.GetSummary(ctx, take.ID)
}

// SaveCompositionInput persists the edited clip list together with the derived metadata the
// library card needs without loading any video.
type SaveCompositionInput struct {
	Project    json.RawMessage `json:"project"`
	Width      int             `json:"width"`
	Height     int             `json:"height"`
	DurationMS int64           `json:"durationMs"`
}

// SaveComposition validates and stores a composition project and its output metadata.
func (s *Store) SaveComposition(ctx context.Context, id string, in SaveCompositionInput) error {
	take, err := s.GetSummary(ctx, id)
	if err != nil {
		return err
	}
	if take.Kind != KindComposition {
		return fmt.Errorf("%w: take is not a composition", ErrInvalid)
	}
	if !json.Valid(in.Project) {
		return fmt.Errorf("%w: project is not valid JSON", ErrInvalid)
	}
	trimmed := strings.TrimSpace(string(in.Project))
	if !strings.HasPrefix(trimmed, "{") {
		return fmt.Errorf("%w: project must be a JSON object", ErrInvalid)
	}
	var project CompositionProject
	if err := json.Unmarshal(in.Project, &project); err != nil {
		return fmt.Errorf("%w: composition project is malformed", ErrInvalid)
	}
	if len(project.Clips) == 0 {
		return fmt.Errorf("%w: a composition needs at least one recording", ErrInvalid)
	}
	switch project.Aspect {
	case "", "auto", "16:9", "9:16", "4:3", "3:2", "1:1", "21:9":
	default:
		return fmt.Errorf("%w: unknown composition aspect", ErrInvalid)
	}
	if len(project.Clips) > MaxCompositionClips {
		return fmt.Errorf("%w: a composition holds at most %d recordings", ErrInvalid, MaxCompositionClips)
	}
	for _, clip := range project.Clips {
		if strings.TrimSpace(clip.TakeID) == "" {
			return fmt.Errorf("%w: a clip has no recording", ErrInvalid)
		}
		if clip.Trim.EndMS <= clip.Trim.StartMS {
			return fmt.Errorf("%w: a clip has an empty trim range", ErrInvalid)
		}
	}
	if in.Width < 0 || in.Width > 16384 || in.Height < 0 || in.Height > 16384 {
		return fmt.Errorf("%w: composition size is out of range", ErrInvalid)
	}
	if in.DurationMS < 0 || in.DurationMS > 24*60*60*1000 {
		return fmt.Errorf("%w: composition duration is out of range", ErrInvalid)
	}

	res, err := s.db.ExecContext(ctx,
		`UPDATE takes SET project_json = ?, width = ?, height = ?, duration_ms = ?, updated_at = ?
		 WHERE id = ? AND kind = ?`,
		string(in.Project), in.Width, in.Height, in.DurationMS, time.Now().UTC().UnixMilli(),
		id, string(KindComposition),
	)
	if err != nil {
		return fmt.Errorf("save composition: %w", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("count composition update: %w", err)
	}
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

func buildCompositionProject(sources []Take) CompositionProject {
	clips := make([]CompositionClip, 0, len(sources))
	for _, source := range sources {
		end := source.DurationMS
		clips = append(clips, CompositionClip{
			ID:     ulid.Make().String(),
			TakeID: source.ID,
			Trim:   CompositionRange{StartMS: 0, EndMS: end},
			Crop:   CompositionCrop{},
			Frame: CompositionFrame{
				Background: "sample",
				Color:      "",
				Color2:     "#24140f",
				Chrome:     "none",
				Padding:    0,
				Radius:     0.005,
				Shadow:     true,
				Title:      source.Title,
			},
		})
	}
	return CompositionProject{Version: 1, Clips: clips, Aspect: "auto"}
}

func copyFile(from, to string) error {
	source, err := os.Open(from)
	if err != nil {
		return err
	}
	defer source.Close() //nolint:errcheck

	tmp, err := os.CreateTemp(filepath.Dir(to), "poster-*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer func() {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
	}()
	if _, err := io.Copy(tmp, source); err != nil {
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmpName, to)
}

func boolInt(value bool) int {
	if value {
		return 1
	}
	return 0
}
