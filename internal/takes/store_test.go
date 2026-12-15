package takes

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"math"
	"os"
	"path/filepath"
	"testing"
)

func openTestStore(t *testing.T) *Store {
	t.Helper()
	store, err := Open(t.TempDir())
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Errorf("close store: %v", err)
		}
	})
	return store
}

func TestCreateChunkCompleteAndMedia(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()

	take, err := store.Create(ctx, CreateInput{
		Title:  "  Demo take ",
		Source: "window",
		MIME:   "video/webm;codecs=vp9",
		Width:  1920,
		Height: 1080,
		FPS:    30,
	})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if take.Title != "Demo take" {
		t.Fatalf("title = %q", take.Title)
	}
	if take.Status != StatusRecording {
		t.Fatalf("status = %q", take.Status)
	}
	if take.Kind != KindTake {
		t.Fatalf("kind = %q", take.Kind)
	}

	// Deliberately upload out of order: finalization must sort by sequence.
	if err := store.AppendChunk(ctx, take.ID, 1, bytes.NewReader([]byte("world")), 64); err != nil {
		t.Fatalf("chunk 1: %v", err)
	}
	if err := store.AppendChunk(ctx, take.ID, 0, bytes.NewReader([]byte("hello ")), 64); err != nil {
		t.Fatalf("chunk 0: %v", err)
	}

	completed, err := store.Complete(ctx, take.ID, CompleteInput{
		MIME:       "video/webm",
		Width:      1280,
		Height:     720,
		FPS:        60,
		DurationMS: 12_345,
	})
	if err != nil {
		t.Fatalf("complete: %v", err)
	}
	if completed.Status != StatusReady {
		t.Fatalf("status = %q", completed.Status)
	}
	if completed.SizeBytes != int64(len("hello world")) {
		t.Fatalf("size = %d", completed.SizeBytes)
	}
	if completed.DurationMS != 12_345 || completed.Width != 1280 || completed.FPS != 60 {
		t.Fatalf("metadata not updated: %+v", completed)
	}

	path, mime, err := store.Media(ctx, take.ID)
	if err != nil {
		t.Fatalf("media: %v", err)
	}
	if mime != "video/webm" {
		t.Fatalf("mime = %q", mime)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read media: %v", err)
	}
	if string(raw) != "hello world" {
		t.Fatalf("media = %q", raw)
	}
	if filepath.Dir(path) != filepath.Join(store.root, "takes", take.ID) {
		t.Fatalf("media path = %q", path)
	}

	// Completing twice is idempotent.
	again, err := store.Complete(ctx, take.ID, CompleteInput{})
	if err != nil {
		t.Fatalf("complete again: %v", err)
	}
	if again.SizeBytes != completed.SizeBytes {
		t.Fatalf("idempotent complete changed size")
	}
}

func TestCompletePatchesWebMDuration(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	take, err := store.Create(ctx, CreateInput{MIME: "video/webm", Source: "screen"})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	chunk := minimalWebM()
	if err := store.AppendChunk(ctx, take.ID, 0, bytes.NewReader(chunk), 1024); err != nil {
		t.Fatalf("chunk: %v", err)
	}
	completed, err := store.Complete(ctx, take.ID, CompleteInput{DurationMS: 2500})
	if err != nil {
		t.Fatalf("complete: %v", err)
	}
	path, _, err := store.Media(ctx, take.ID)
	if err != nil {
		t.Fatalf("media: %v", err)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read media: %v", err)
	}
	if len(raw) != len(chunk)+11 {
		t.Fatalf("media length = %d, want %d", len(raw), len(chunk)+11)
	}
	if completed.SizeBytes != int64(len(raw)) {
		t.Fatalf("stored size = %d, file = %d", completed.SizeBytes, len(raw))
	}
	ticks, ok := findDurationValue(raw)
	if !ok || math.Abs(ticks-2500) > 0.01 {
		t.Fatalf("duration ticks = %v, found = %v", ticks, ok)
	}
}

func minimalWebM() []byte {
	return []byte{
		0x1A, 0x45, 0xDF, 0xA3, 0x80, // EBML header
		0x18, 0x53, 0x80, 0x67, 0xFF, // Segment with unknown size
		0x15, 0x49, 0xA9, 0x66, 0x87, // Info, 7 bytes
		0x2A, 0xD7, 0xB1, 0x83, 0x0F, 0x42, 0x40, // TimestampScale
		0x1F, 0x43, 0xB6, 0x75, 0x84, 0x01, 0x02, 0x03, 0x04, // Cluster
	}
}

func findDurationValue(data []byte) (float64, bool) {
	needle := []byte{0x44, 0x89, 0x88}
	index := bytes.Index(data, needle)
	if index < 0 || index+11 > len(data) {
		return 0, false
	}
	return math.Float64frombits(binary.BigEndian.Uint64(data[index+3 : index+11])), true
}

func TestPosterProjectAndList(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	take, err := store.Create(ctx, CreateInput{MIME: "video/webm", Source: "monitor"})
	if err != nil {
		t.Fatalf("create: %v", err)
	}

	if err := store.SetPoster(ctx, take.ID, bytes.NewReader([]byte("jpeg")), 1024); err != nil {
		t.Fatalf("poster: %v", err)
	}
	poster, err := store.Poster(ctx, take.ID)
	if err != nil {
		t.Fatalf("poster path: %v", err)
	}
	if filepath.Base(poster) != "poster.jpg" {
		t.Fatalf("poster = %q", poster)
	}

	project := json.RawMessage(`{"version":1,"trim":{"startMs":0,"endMs":1000},"zoom":[],"annotations":[]}`)
	if err := store.SaveProject(ctx, take.ID, project); err != nil {
		t.Fatalf("save project: %v", err)
	}
	loaded, err := store.Get(ctx, take.ID)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if string(loaded.Project) != string(project) {
		t.Fatalf("project = %s", loaded.Project)
	}
	if !loaded.HasPoster {
		t.Fatalf("poster flag missing")
	}

	items, err := store.List(ctx)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(items) != 1 {
		t.Fatalf("list length = %d", len(items))
	}
	if len(items[0].Project) != 0 {
		t.Fatalf("list should omit project")
	}
}

func TestBadInputs(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()

	if _, err := store.Create(ctx, CreateInput{MIME: "audio/webm"}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("expected invalid mime, got %v", err)
	}

	take, err := store.Create(ctx, CreateInput{MIME: "video/webm"})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if err := store.AppendChunk(ctx, take.ID, 0, bytes.NewReader(bytes.Repeat([]byte("x"), 10)), 5); !errors.Is(err, ErrInvalid) {
		t.Fatalf("expected oversized chunk error, got %v", err)
	}
	if _, err := store.Complete(ctx, take.ID, CompleteInput{}); !errors.Is(err, ErrConflict) {
		t.Fatalf("expected conflict without media, got %v", err)
	}
	if err := store.SaveProject(ctx, take.ID, json.RawMessage(`[1,2]`)); !errors.Is(err, ErrInvalid) {
		t.Fatalf("expected project object error, got %v", err)
	}
}

func TestRecoverFinalizesInterruptedTake(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	take, err := store.Create(ctx, CreateInput{MIME: "video/webm"})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if err := store.AppendChunk(ctx, take.ID, 0, bytes.NewReader([]byte("partial")), 1024); err != nil {
		t.Fatalf("chunk: %v", err)
	}
	recovered, err := store.Recover(ctx)
	if err != nil {
		t.Fatalf("recover: %v", err)
	}
	if recovered != 1 {
		t.Fatalf("recovered = %d", recovered)
	}
	loaded, err := store.Get(ctx, take.ID)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if loaded.Status != StatusPartial {
		t.Fatalf("status = %q", loaded.Status)
	}
	if _, _, err := store.Media(ctx, take.ID); err != nil {
		t.Fatalf("media after recovery: %v", err)
	}
}

func TestDeleteRemovesFiles(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	take, err := store.Create(ctx, CreateInput{MIME: "video/webm"})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if err := store.Delete(ctx, take.ID); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if _, err := store.Get(ctx, take.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected not found, got %v", err)
	}
	if _, err := os.Stat(filepath.Join(store.root, "takes", take.ID)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected take directory removed, got %v", err)
	}
}

func readyTake(t *testing.T, store *Store, title string, width, height int, durationMS int64) Take {
	t.Helper()
	ctx := context.Background()
	take, err := store.Create(ctx, CreateInput{
		Title: title, Source: "window", MIME: "video/mp4", Width: width, Height: height, FPS: 30,
	})
	if err != nil {
		t.Fatalf("create %s: %v", title, err)
	}
	if err := store.AppendChunk(ctx, take.ID, 0, bytes.NewReader([]byte("video")), 1024); err != nil {
		t.Fatalf("chunk %s: %v", title, err)
	}
	completed, err := store.Complete(ctx, take.ID, CompleteInput{
		MIME: "video/mp4", Width: width, Height: height, FPS: 30, DurationMS: durationMS,
	})
	if err != nil {
		t.Fatalf("complete %s: %v", title, err)
	}
	return completed
}

func TestCreateAndSaveComposition(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()

	first := readyTake(t, store, "First", 1280, 720, 3_000)
	if err := store.SetPoster(ctx, first.ID, bytes.NewReader([]byte("poster")), 1024); err != nil {
		t.Fatalf("poster: %v", err)
	}
	second := readyTake(t, store, "Second", 1920, 1080, 5_000)

	composition, err := store.CreateComposition(ctx, CompositionInput{
		Title:   "  Joined ",
		TakeIDs: []string{first.ID, second.ID},
	})
	if err != nil {
		t.Fatalf("create composition: %v", err)
	}
	if composition.Kind != KindComposition {
		t.Fatalf("kind = %q", composition.Kind)
	}
	if composition.Title != "Joined" {
		t.Fatalf("title = %q", composition.Title)
	}
	if composition.Width != 1920 || composition.Height != 1080 {
		t.Fatalf("size = %dx%d", composition.Width, composition.Height)
	}
	if composition.DurationMS != 8_000 {
		t.Fatalf("duration = %d", composition.DurationMS)
	}
	if composition.SizeBytes != 0 {
		t.Fatalf("size bytes = %d", composition.SizeBytes)
	}
	if !composition.HasPoster {
		t.Fatalf("expected the first poster to be copied")
	}
	poster, err := store.Poster(ctx, composition.ID)
	if err != nil {
		t.Fatalf("poster: %v", err)
	}
	rawPoster, err := os.ReadFile(poster)
	if err != nil || string(rawPoster) != "poster" {
		t.Fatalf("poster content = %q, err = %v", rawPoster, err)
	}

	loaded, err := store.Get(ctx, composition.ID)
	if err != nil {
		t.Fatalf("get composition: %v", err)
	}
	var project CompositionProject
	if err := json.Unmarshal(loaded.Project, &project); err != nil {
		t.Fatalf("decode project: %v", err)
	}
	if len(project.Clips) != 2 {
		t.Fatalf("clips = %d", len(project.Clips))
	}
	if project.Clips[0].TakeID != first.ID || project.Clips[0].Trim.EndMS != 3_000 {
		t.Fatalf("first clip = %+v", project.Clips[0])
	}
	if project.Clips[1].TakeID != second.ID || project.Clips[1].Trim.EndMS != 5_000 {
		t.Fatalf("second clip = %+v", project.Clips[1])
	}
	if project.Aspect != "auto" {
		t.Fatalf("aspect = %q", project.Aspect)
	}
	if project.Clips[0].Frame.Background != "sample" || project.Clips[0].Frame.Title != "First" {
		t.Fatalf("frame defaults = %+v", project.Clips[0].Frame)
	}

	project.Clips[0].Crop.Left = 0.1
	project.Clips[1].Frame.Chrome = "mac"
	edited, err := json.Marshal(project)
	if err != nil {
		t.Fatalf("encode project: %v", err)
	}
	if err := store.SaveComposition(ctx, composition.ID, SaveCompositionInput{
		Project: edited, Width: 1280, Height: 720, DurationMS: 4_000,
	}); err != nil {
		t.Fatalf("save composition: %v", err)
	}
	updated, err := store.Get(ctx, composition.ID)
	if err != nil {
		t.Fatalf("get updated: %v", err)
	}
	if updated.Width != 1280 || updated.Height != 720 || updated.DurationMS != 4_000 {
		t.Fatalf("updated metadata = %+v", updated)
	}
	var editedProject CompositionProject
	if err := json.Unmarshal(updated.Project, &editedProject); err != nil {
		t.Fatalf("decode edited project: %v", err)
	}
	if editedProject.Clips[1].Frame.Chrome != "mac" {
		t.Fatalf("edited project was not stored: %+v", editedProject)
	}
}

func TestCompositionRejectsUnusableSources(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()

	if _, err := store.CreateComposition(ctx, CompositionInput{}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("empty composition error = %v", err)
	}
	recording, err := store.Create(ctx, CreateInput{MIME: "video/mp4", Width: 1280, Height: 720})
	if err != nil {
		t.Fatalf("create recording: %v", err)
	}
	if _, err := store.CreateComposition(ctx, CompositionInput{TakeIDs: []string{recording.ID}}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("unfinished recording error = %v", err)
	}
	if _, err := store.CreateComposition(ctx, CompositionInput{TakeIDs: []string{"missing"}}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing recording error = %v", err)
	}

	first := readyTake(t, store, "First", 1280, 720, 2_000)
	composition, err := store.CreateComposition(ctx, CompositionInput{TakeIDs: []string{first.ID}})
	if err != nil {
		t.Fatalf("create composition: %v", err)
	}
	if _, err := store.CreateComposition(ctx, CompositionInput{TakeIDs: []string{composition.ID}}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("nested composition error = %v", err)
	}
	if err := store.SaveComposition(ctx, composition.ID, SaveCompositionInput{
		Project: json.RawMessage(`{"version":1,"clips":[]}`), Width: 1280, Height: 720,
	}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("empty project error = %v", err)
	}
	if err := store.SaveComposition(ctx, first.ID, SaveCompositionInput{
		Project: json.RawMessage(`{"version":1,"clips":[]}`),
	}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("save on recording error = %v", err)
	}
}
