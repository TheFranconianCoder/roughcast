package takes

import (
	"context"
	"database/sql"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/TheFranconianCoder/roughcast/internal/webm"
	"github.com/oklog/ulid/v2"
	"github.com/pressly/goose/v3"
	_ "modernc.org/sqlite"
)

//go:embed migrations/*.sql
var migrationFS embed.FS

// Store persists recordings and their projects. It is deliberately small: SQLite holds the
// metadata, the filesystem holds the immutable media and posters.
type Store struct {
	db   *sql.DB
	root string

	// finalizeMu serializes finalization and deletion so two requests cannot concatenate the
	// same chunk directory at once.
	finalizeMu sync.Mutex
}

// Open opens (and migrates) a store below dataDir.
func Open(dataDir string) (*Store, error) {
	if err := os.MkdirAll(filepath.Join(dataDir, "takes"), 0o755); err != nil {
		return nil, fmt.Errorf("create data directory: %w", err)
	}

	dsn := "file:" + filepath.Join(dataDir, "roughcast.db") +
		"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite: %w", err)
	}
	// One connection is enough for a loopback app and removes write-lock surprises.
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)

	goose.SetBaseFS(migrationFS)
	goose.SetLogger(goose.NopLogger())
	if err := goose.SetDialect("sqlite3"); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("set migration dialect: %w", err)
	}
	if err := goose.Up(db, "migrations"); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("migrate store: %w", err)
	}

	return &Store{db: db, root: dataDir}, nil
}

// Close closes the database.
func (s *Store) Close() error { return s.db.Close() }

func (s *Store) takeDir(id string) string   { return filepath.Join(s.root, "takes", id) }
func (s *Store) chunksDir(id string) string { return filepath.Join(s.takeDir(id), "chunks") }

func mediaExtension(mime string) string {
	if strings.Contains(strings.ToLower(mime), "mp4") {
		return ".mp4"
	}
	return ".webm"
}

// Create reserves a take and its directory. No media exists yet.
func (s *Store) Create(ctx context.Context, in CreateInput) (Take, error) {
	if err := ValidateMIME(in.MIME); err != nil {
		return Take{}, err
	}
	source := normalizeSource(in.Source)
	now := time.Now().UTC()
	take := Take{
		ID:        ulid.Make().String(),
		Title:     CleanTitle(in.Title),
		CreatedAt: now,
		UpdatedAt: now,
		Status:    StatusRecording,
		Kind:      KindTake,
		Source:    source,
		MIME:      strings.TrimSpace(strings.ToLower(in.MIME)),
		Width:     nonNegative(in.Width),
		Height:    nonNegative(in.Height),
		FPS:       nonNegative(in.FPS),
		HasPoster: false,
		Project:   json.RawMessage(DefaultProject),
	}

	if err := os.MkdirAll(s.chunksDir(take.ID), 0o755); err != nil {
		return Take{}, fmt.Errorf("create take directory: %w", err)
	}

	_, err := s.db.ExecContext(ctx,
		`INSERT INTO takes
			(id, title, created_at, updated_at, status, kind, source, mime, width, height, fps,
			 duration_ms, size_bytes, has_poster, project_json)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?)`,
		take.ID, take.Title, take.CreatedAt.UnixMilli(), take.UpdatedAt.UnixMilli(),
		string(take.Status), string(take.Kind), take.Source, take.MIME, take.Width, take.Height, take.FPS,
		DefaultProject,
	)
	if err != nil {
		_ = os.RemoveAll(s.takeDir(take.ID))
		return Take{}, fmt.Errorf("insert take: %w", err)
	}
	return take, nil
}

// AppendChunk writes one numbered chunk. Re-uploading the same sequence replaces it, so a retry
// is idempotent and does not corrupt the final file.
func (s *Store) AppendChunk(ctx context.Context, id string, seq int, r io.Reader, maxBytes int64) error {
	if seq < 0 {
		return fmt.Errorf("%w: chunk sequence must not be negative", ErrInvalid)
	}
	take, err := s.GetSummary(ctx, id)
	if err != nil {
		return err
	}
	if take.Status != StatusRecording {
		return fmt.Errorf("%w: status is %s", ErrConflict, take.Status)
	}

	dir := s.chunksDir(id)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("create chunk directory: %w", err)
	}
	name := fmt.Sprintf("%010d.part", seq)
	tmp, err := os.CreateTemp(dir, name+".*.tmp")
	if err != nil {
		return fmt.Errorf("create chunk: %w", err)
	}
	tmpName := tmp.Name()
	defer func() {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
	}()

	written, err := io.Copy(tmp, io.LimitReader(r, maxBytes+1))
	if err != nil {
		return fmt.Errorf("write chunk: %w", err)
	}
	if written > maxBytes {
		return fmt.Errorf("%w: chunk exceeds %d bytes", ErrInvalid, maxBytes)
	}
	if err := tmp.Sync(); err != nil {
		return fmt.Errorf("sync chunk: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("close chunk: %w", err)
	}
	if err := os.Rename(tmpName, filepath.Join(dir, name)); err != nil {
		return fmt.Errorf("store chunk: %w", err)
	}

	_, err = s.db.ExecContext(ctx, `UPDATE takes SET updated_at = ? WHERE id = ?`,
		time.Now().UTC().UnixMilli(), id)
	if err != nil {
		return fmt.Errorf("touch take: %w", err)
	}
	return nil
}

// Complete concatenates the chunks and marks the take ready.
func (s *Store) Complete(ctx context.Context, id string, in CompleteInput) (Take, error) {
	s.finalizeMu.Lock()
	defer s.finalizeMu.Unlock()

	take, err := s.Get(ctx, id)
	if err != nil {
		return Take{}, err
	}
	if take.Status == StatusReady {
		return take, nil
	}
	if take.Status == StatusFailed {
		return Take{}, fmt.Errorf("%w: take failed", ErrConflict)
	}

	mime := take.MIME
	if in.MIME != "" {
		if err := ValidateMIME(in.MIME); err != nil {
			return Take{}, err
		}
		mime = strings.ToLower(strings.TrimSpace(in.MIME))
	}
	size, err := s.finalizeLocked(id, mime)
	if err != nil {
		return Take{}, err
	}

	now := time.Now().UTC()
	if in.Width > 0 {
		take.Width = nonNegative(in.Width)
	}
	if in.Height > 0 {
		take.Height = nonNegative(in.Height)
	}
	if in.FPS > 0 {
		take.FPS = nonNegative(in.FPS)
	}
	if in.DurationMS > 0 {
		take.DurationMS = in.DurationMS
	}
	take.MIME = mime
	if take.DurationMS > 0 && strings.Contains(strings.ToLower(mime), "webm") {
		mediaPath := filepath.Join(s.takeDir(id), "raw"+mediaExtension(mime))
		patchedSize, patchErr := webm.PatchDurationFile(mediaPath, take.DurationMS)
		if patchErr != nil {
			// A missing duration is cosmetic; keep the take playable even if the header is unusual.
			log.Printf("patch webm duration for %s: %v", id, patchErr)
		} else {
			size = patchedSize
		}
	}
	take.SizeBytes = size
	take.Status = StatusReady
	take.UpdatedAt = now

	if _, err := s.db.ExecContext(ctx,
		`UPDATE takes SET mime = ?, width = ?, height = ?, fps = ?, duration_ms = ?,
		 size_bytes = ?, status = ?, updated_at = ? WHERE id = ?`,
		take.MIME, take.Width, take.Height, take.FPS, take.DurationMS, take.SizeBytes,
		string(take.Status), take.UpdatedAt.UnixMilli(), id,
	); err != nil {
		return Take{}, fmt.Errorf("complete take: %w", err)
	}
	return s.Get(ctx, id)
}

// Finalize recovers a take whose tab or server disappeared, keeping whatever media exists.
func (s *Store) Finalize(ctx context.Context, id string) (Take, error) {
	s.finalizeMu.Lock()
	defer s.finalizeMu.Unlock()

	take, err := s.Get(ctx, id)
	if err != nil {
		return Take{}, err
	}
	if take.Status == StatusReady || take.Status == StatusPartial {
		return take, nil
	}

	size, err := s.finalizeLocked(id, take.MIME)
	if err != nil {
		return Take{}, err
	}
	if size == 0 {
		return Take{}, fmt.Errorf("%w: no chunks to finalize", ErrConflict)
	}

	take.SizeBytes = size
	take.Status = StatusPartial
	take.UpdatedAt = time.Now().UTC()
	if _, err := s.db.ExecContext(ctx,
		`UPDATE takes SET size_bytes = ?, status = ?, updated_at = ? WHERE id = ?`,
		take.SizeBytes, string(take.Status), take.UpdatedAt.UnixMilli(), id,
	); err != nil {
		return Take{}, fmt.Errorf("finalize take: %w", err)
	}
	return s.Get(ctx, id)
}

// finalizeLocked concatenates all numbered chunks into the media file.
func (s *Store) finalizeLocked(id, mime string) (int64, error) {
	dir := s.chunksDir(id)
	entries, err := os.ReadDir(dir)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return 0, fmt.Errorf("read chunks: %w", err)
	}
	var chunks []string
	for _, entry := range entries {
		if !entry.IsDir() && strings.HasSuffix(entry.Name(), ".part") {
			chunks = append(chunks, entry.Name())
		}
	}
	sort.Strings(chunks)

	mediaPath := filepath.Join(s.takeDir(id), "raw"+mediaExtension(mime))
	if len(chunks) == 0 {
		if info, statErr := os.Stat(mediaPath); statErr == nil {
			return info.Size(), nil
		}
		return 0, fmt.Errorf("%w: no media", ErrConflict)
	}

	tmp, err := os.CreateTemp(s.takeDir(id), "raw-*.tmp")
	if err != nil {
		return 0, fmt.Errorf("create media: %w", err)
	}
	tmpName := tmp.Name()
	defer func() {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
	}()

	var total int64
	for _, name := range chunks {
		chunk, openErr := os.Open(filepath.Join(dir, name))
		if openErr != nil {
			return 0, fmt.Errorf("open chunk %s: %w", name, openErr)
		}
		n, copyErr := io.Copy(tmp, chunk)
		closeErr := chunk.Close()
		if copyErr != nil {
			return 0, fmt.Errorf("copy chunk %s: %w", name, copyErr)
		}
		if closeErr != nil {
			return 0, fmt.Errorf("close chunk %s: %w", name, closeErr)
		}
		total += n
	}
	if err := tmp.Sync(); err != nil {
		return 0, fmt.Errorf("sync media: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return 0, fmt.Errorf("close media: %w", err)
	}
	if err := os.Rename(tmpName, mediaPath); err != nil {
		return 0, fmt.Errorf("store media: %w", err)
	}
	if err := os.RemoveAll(dir); err != nil {
		return 0, fmt.Errorf("remove chunks: %w", err)
	}
	return total, nil
}

// Get returns a take including its project.
func (s *Store) Get(ctx context.Context, id string) (Take, error) {
	return s.scanOne(ctx, true, `SELECT ... FROM takes WHERE id = ?`, id)
}

// GetSummary returns a take without its project.
func (s *Store) GetSummary(ctx context.Context, id string) (Take, error) {
	return s.scanOne(ctx, false, `SELECT ... FROM takes WHERE id = ?`, id)
}

func (s *Store) scanOne(ctx context.Context, withProject bool, query string, args ...any) (Take, error) {
	query = strings.Replace(query, "SELECT ...", "SELECT "+selectColumns(withProject), 1)
	row := s.db.QueryRowContext(ctx, query, args...)
	take, err := scanTake(row, withProject)
	if errors.Is(err, sql.ErrNoRows) {
		return Take{}, ErrNotFound
	}
	if err != nil {
		return Take{}, fmt.Errorf("read take: %w", err)
	}
	return take, nil
}

// List returns all takes newest first. Projects are omitted.
func (s *Store) List(ctx context.Context) ([]Take, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT `+selectColumns(false)+` FROM takes ORDER BY created_at DESC`)
	if err != nil {
		return nil, fmt.Errorf("list takes: %w", err)
	}
	defer rows.Close() //nolint:errcheck

	takes := make([]Take, 0, 16)
	for rows.Next() {
		take, scanErr := scanTake(rows, false)
		if scanErr != nil {
			return nil, fmt.Errorf("scan take: %w", scanErr)
		}
		takes = append(takes, take)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate takes: %w", err)
	}
	return takes, nil
}

func selectColumns(withProject bool) string {
	cols := `id, title, created_at, updated_at, status, kind, source, mime, width, height, fps,
	 duration_ms, size_bytes, has_poster`
	if withProject {
		cols += `, project_json`
	}
	return cols
}

type scanner interface {
	Scan(dest ...any) error
}

func scanTake(row scanner, withProject bool) (Take, error) {
	var take Take
	var created, updated int64
	var hasPoster int
	var project string

	dest := []any{
		&take.ID, &take.Title, &created, &updated, &take.Status, &take.Kind, &take.Source,
		&take.MIME, &take.Width, &take.Height, &take.FPS, &take.DurationMS,
		&take.SizeBytes, &hasPoster,
	}
	if withProject {
		dest = append(dest, &project)
	}
	if err := row.Scan(dest...); err != nil {
		return Take{}, err
	}
	take.CreatedAt = time.UnixMilli(created).UTC()
	take.UpdatedAt = time.UnixMilli(updated).UTC()
	take.HasPoster = hasPoster != 0
	if withProject {
		if strings.TrimSpace(project) == "" {
			project = DefaultProject
		}
		take.Project = json.RawMessage(project)
	}
	return take, nil
}

// UpdateTitle changes the display title.
func (s *Store) UpdateTitle(ctx context.Context, id, title string) (Take, error) {
	title = CleanTitle(title)
	res, err := s.db.ExecContext(ctx, `UPDATE takes SET title = ?, updated_at = ? WHERE id = ?`,
		title, time.Now().UTC().UnixMilli(), id)
	if err != nil {
		return Take{}, fmt.Errorf("update title: %w", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return Take{}, fmt.Errorf("count title update: %w", err)
	}
	if n == 0 {
		return Take{}, ErrNotFound
	}
	return s.GetSummary(ctx, id)
}

// SaveProject stores the editor project. The caller must have validated the JSON size.
func (s *Store) SaveProject(ctx context.Context, id string, project json.RawMessage) error {
	if !json.Valid(project) {
		return fmt.Errorf("%w: project is not valid JSON", ErrInvalid)
	}
	trimmed := strings.TrimSpace(string(project))
	if !strings.HasPrefix(trimmed, "{") {
		return fmt.Errorf("%w: project must be a JSON object", ErrInvalid)
	}
	res, err := s.db.ExecContext(ctx,
		`UPDATE takes SET project_json = ?, updated_at = ? WHERE id = ?`,
		string(project), time.Now().UTC().UnixMilli(), id)
	if err != nil {
		return fmt.Errorf("save project: %w", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("count project update: %w", err)
	}
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

// SetPoster stores a JPEG poster.
func (s *Store) SetPoster(ctx context.Context, id string, r io.Reader, maxBytes int64) error {
	take, err := s.GetSummary(ctx, id)
	if err != nil {
		return err
	}
	_ = take

	dir := s.takeDir(id)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("create take directory: %w", err)
	}
	tmp, err := os.CreateTemp(dir, "poster-*.tmp")
	if err != nil {
		return fmt.Errorf("create poster: %w", err)
	}
	tmpName := tmp.Name()
	defer func() {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
	}()

	written, err := io.Copy(tmp, io.LimitReader(r, maxBytes+1))
	if err != nil {
		return fmt.Errorf("write poster: %w", err)
	}
	if written > maxBytes {
		return fmt.Errorf("%w: poster is too large", ErrInvalid)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("close poster: %w", err)
	}
	if err := os.Rename(tmpName, filepath.Join(dir, "poster.jpg")); err != nil {
		return fmt.Errorf("store poster: %w", err)
	}
	if _, err := s.db.ExecContext(ctx,
		`UPDATE takes SET has_poster = 1, updated_at = ? WHERE id = ?`,
		time.Now().UTC().UnixMilli(), id); err != nil {
		return fmt.Errorf("mark poster: %w", err)
	}
	return nil
}

// Media returns the absolute media path and its MIME type.
func (s *Store) Media(ctx context.Context, id string) (string, string, error) {
	take, err := s.GetSummary(ctx, id)
	if err != nil {
		return "", "", err
	}
	path := filepath.Join(s.takeDir(id), "raw"+mediaExtension(take.MIME))
	if info, statErr := os.Stat(path); statErr != nil || info.IsDir() {
		return "", "", ErrNotFound
	}
	return path, take.MIME, nil
}

// Poster returns the absolute poster path.
func (s *Store) Poster(ctx context.Context, id string) (string, error) {
	take, err := s.GetSummary(ctx, id)
	if err != nil {
		return "", err
	}
	if !take.HasPoster {
		return "", ErrNotFound
	}
	path := filepath.Join(s.takeDir(id), "poster.jpg")
	if info, statErr := os.Stat(path); statErr != nil || info.IsDir() {
		return "", ErrNotFound
	}
	return path, nil
}

// Delete removes the take and its files.
func (s *Store) Delete(ctx context.Context, id string) error {
	s.finalizeMu.Lock()
	defer s.finalizeMu.Unlock()

	res, err := s.db.ExecContext(ctx, `DELETE FROM takes WHERE id = ?`, id)
	if err != nil {
		return fmt.Errorf("delete take: %w", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("count delete: %w", err)
	}
	if n == 0 {
		return ErrNotFound
	}
	if err := os.RemoveAll(s.takeDir(id)); err != nil {
		return fmt.Errorf("remove take files: %w", err)
	}
	return nil
}

// Recover finalizes takes left behind by a stopped server or closed tab.
func (s *Store) Recover(ctx context.Context) (int, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT id FROM takes WHERE status = ?`, string(StatusRecording))
	if err != nil {
		return 0, fmt.Errorf("list interrupted takes: %w", err)
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			_ = rows.Close()
			return 0, fmt.Errorf("scan interrupted take: %w", err)
		}
		ids = append(ids, id)
	}
	if err := rows.Close(); err != nil {
		return 0, fmt.Errorf("close interrupted takes: %w", err)
	}

	recovered := 0
	for _, id := range ids {
		if _, err := s.Finalize(ctx, id); err != nil {
			// No media means the tab never uploaded a chunk. Keep the row visible as failed
			// rather than silently deleting the user's intent.
			_, _ = s.db.ExecContext(ctx,
				`UPDATE takes SET status = ?, updated_at = ? WHERE id = ?`,
				string(StatusFailed), time.Now().UTC().UnixMilli(), id)
			continue
		}
		recovered++
	}
	return recovered, nil
}
