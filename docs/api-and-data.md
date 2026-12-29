# API and data

Roughcast stores metadata and project JSON in SQLite and media files on the local filesystem. The
HTTP API is loopback-only by default and serves both the PWA and the recorder's upload path.

## Data directory

The default data directory depends on the platform:

| Platform | Default |
| --- | --- |
| Linux | `$XDG_DATA_HOME/roughcast` or `~/.local/share/roughcast` |
| macOS | `~/Library/Application Support/roughcast` |
| Windows | `%LOCALAPPDATA%\roughcast` |

Override it with `--data-dir` or `ROUGHCAST_DATA_DIR`.

```text
roughcast/
  roughcast.db              SQLite database in WAL mode
  roughcast.db-wal          WAL file while the server runs
  roughcast.db-shm          shared-memory file while the server runs
  control.json              URL or Unix socket, and token, of the running server
  control.token             persistent control token
  takes/
    <ulid>/
      raw.webm              immutable raw recording
      raw.mp4               alternative raw container
      poster.jpg            JPEG poster captured at stop
      chunks/
        0000000001.part     temporary chunks while recording
  voice/
    <sha256>.wav            cached TTS output (provider-scoped content hash)
    jobs/
      <ulid>.json           voiceover manifest for one export
  tmp/                      export and ffmpeg temporary files
```

The `chunks/` directory exists only while a take is recording. It is removed after completion or
finalization.

## SQLite schema

The store uses goose migrations embedded in `internal/takes/migrations`.

```sql
CREATE TABLE takes (
    id           TEXT PRIMARY KEY,
    title        TEXT NOT NULL,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL,
    status       TEXT NOT NULL,
    source       TEXT NOT NULL DEFAULT '',
    mime         TEXT NOT NULL DEFAULT 'video/webm',
    width        INTEGER NOT NULL DEFAULT 0,
    height       INTEGER NOT NULL DEFAULT 0,
    fps          INTEGER NOT NULL DEFAULT 0,
    duration_ms  INTEGER NOT NULL DEFAULT 0,
    size_bytes   INTEGER NOT NULL DEFAULT 0,
    has_poster   INTEGER NOT NULL DEFAULT 0,
    kind         TEXT NOT NULL DEFAULT 'take',
    project_json TEXT NOT NULL
);

CREATE INDEX takes_created_at_idx ON takes (created_at DESC);
CREATE INDEX takes_kind_idx ON takes (kind);
```

Timestamps are Unix milliseconds. `has_poster` is stored as `0` or `1`.

### Statuses

| Status | Meaning |
| --- | --- |
| `recording` | A take is reserved and may still receive chunks |
| `ready` | Finalization completed normally |
| `partial` | Finalized from incomplete chunks after a crash or manual recovery |
| `failed` | No usable media arrived |

### Kinds

| Kind | Meaning |
| --- | --- |
| `take` | A raw recording |
| `composition` | A project that references other takes |

### Project JSON

For a take, `project_json` is a `TakeProject`: trim, crop, zoom, annotations, frame, and time
effects. For a composition, it is a `CompositionProject`: clip references plus an `edit` layer.

The server validates that saved projects are valid JSON objects and stay under the project size
limit. It does not deeply validate every annotation field; the client normalizes project data before
using it.

## HTTP API

All routes are under `/api/v1`.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Liveness and version |
| `GET` | `/status` | Lifecycle, version and whether a recording is in progress |
| `POST` | `/quit` | Graceful shutdown (used by Portier) |
| `GET` | `/system` | Version, limits, ffmpeg availability, TTS diagnostics, and the Portier origin when managed |
| `GET` | `/takes` | List takes and compositions, newest first |
| `POST` | `/takes` | Reserve a recording |
| `GET` | `/takes/{id}` | Read one take, including its project |
| `PATCH` | `/takes/{id}` | Rename a take |
| `DELETE` | `/takes/{id}` | Delete a take and its files |
| `POST` | `/compositions` | Create a composition from ordered take IDs |
| `PUT` | `/compositions/{id}` | Save a composition project and derived metadata |
| `PUT` | `/takes/{id}/chunks/{seq}` | Upload one chunk |
| `POST` | `/takes/{id}/complete` | Finalize a recording |
| `POST` | `/takes/{id}/finalize` | Recover a partial or interrupted take |
| `PUT` | `/takes/{id}/poster` | Upload the poster |
| `GET` | `/takes/{id}/poster` | Read the poster |
| `GET` | `/takes/{id}/media` | Stream the raw media with HTTP range support |
| `GET` | `/takes/{id}/project` | Read the project JSON |
| `PUT` | `/takes/{id}/project` | Save the project JSON |
| `POST` | `/tts` | Synthesize one voice line |
| `GET` | `/tts/{key}` | Read a cached WAV |
| `POST` | `/voiceovers` | Build a voiceover job |
| `POST` | `/export` | Finish an exported WebM blob |
| `GET` | `/control/events` | SSE stream for recorder commands; the SPA keeps one open for the whole session, which also signals activity to a Portier-managed backend |
| `POST` | `/control/{command}` | Send stop, pause, or resume |

### Create a take

`POST /takes` accepts:

```json
{
  "title": "Optional title",
  "source": "window",
  "mime": "video/webm;codecs=vp9",
  "width": 1920,
  "height": 1080,
  "fps": 30
}
```

`source` is normalized to `window`, `monitor`, `browser`, or an empty string. The MIME type must
start with `video/` and contain `webm` or `mp4`.

The response is the reserved take with status `recording`.

### Complete a take

`POST /takes/{id}/complete` accepts:

```json
{
  "mime": "video/webm;codecs=vp9",
  "width": 1920,
  "height": 1080,
  "fps": 30,
  "durationMs": 12345
}
```

The server concatenates chunks, patches WebM duration when possible, and returns the `ready` take.

### Export

`POST /export` accepts a `video/webm` body and query parameters:

| Parameter | Meaning |
| --- | --- |
| `format` | `webm` or `mp4` |
| `durationMs` | Intermediate export duration |
| `quality` | `standard`, `high`, or `maximum` |
| `cuts` | Comma-separated `start-end` ranges in milliseconds |
| `voiceover` | Optional voiceover job ID |

The response is the finished file as an attachment.

## Limits

| Limit | Default | Notes |
| --- | --- | --- |
| Chunk size | 64 MiB | `maxChunkBytes` |
| Poster size | 4 MiB | `maxPosterBytes` |
| Project size | 1 MiB | `maxProjectBytes` |
| Export body | 16 GiB | `maxExportBytes` |
| Composition clips | 64 | `MaxCompositionClips` |
| Composition duration | 24 hours | Validated on save |
| Composition dimensions | 16,384 px | Validated on save |
| TTS text | 2,000 characters | Per line |

The `/system` endpoint returns the active limits so the client can display them.

## Voiceover API

`POST /tts` synthesizes one line and returns a WAV. Diagnostic response headers include
`X-Roughcast-Voice-Key`, `X-Roughcast-Voice-Duration-Ms`, `X-TTS-Provider`, `X-TTS-Region`, and
`X-TTS-Language`. `GET /tts/{key}` serves a cached WAV without any engine.

`POST /voiceovers` accepts a `segments` array. Each segment carries `text`, `startMs`, `offsetMs`,
`key`, `voice`, `rate`, and `volume`. The server reuses a segment's `key` when the WAV exists, even
with no engine or API key, and synthesizes only a missing or stale line. The job duration comes from
the audible part after `offsetMs`.

`GET /system` exposes `tts`, `ttsProvider`, `ttsEngine`, `ttsVoice`, `ttsLanguage`, `ttsRegion`,
`ttsSupportsRate`, and `ttsError`. It never exposes an API key. The key is read from the environment
or a flag only; it is never written to the data directory, project JSON, or the browser.

TTS failures map once in `internal/api`:

- `409` when no provider is configured or a line is neither cached nor synthesizable
- `400` for empty text, oversized text, or an offset beyond the audio
- `502` for an AssemblyAI upstream failure, with the AssemblyAI `request_id` when present

## Errors

JSON errors use:

```json
{ "error": "human-readable message" }
```

Typical status codes:

- `400` for malformed input or invalid ranges
- `401` for a missing or wrong control token
- `404` for a missing take, poster, media file, or voice
- `409` for an operation on a take that is not in the right state
- `413` for a body over the configured limit
- `500` for an unexpected server failure

## Control channel

The control API lets a desktop shortcut stop or pause a monitor recording without switching back
to the Roughcast tab.

1. The server generates a token on first start and stores it in `control.token`.
2. It writes `control.json` with the resolved URL and token while running.
3. `roughcast ctl stop` reads both files and sends:

```http
POST /api/v1/control/stop
X-Roughcast-Token: <token>
```

4. The server compares the token in constant time.
5. A valid command is broadcast to every SSE subscriber.
6. The recording tab receives a `command` event and stops, pauses, or resumes.

The tray sends the stop command in-process without HTTP.

`control.json` is removed on shutdown. `control.token` persists so a shortcut keeps working across
restarts.

## Security model

- The default bind is `127.0.0.1:47801`.
- API responses use `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.
- Requests with a non-empty `Origin` header are accepted when the origin's host equals the request
  `Host` (the normal same-origin case, including a Portier proxy) or when it is a loopback dev
  origin (`127.0.0.1`, `localhost`, `::1`). Cross-site writes are rejected.
- Media is served with range support through `http.ServeContent`.
- The PWA has no login. Binding to a wider interface adds no authentication; treat it as an explicit
  trust decision.

## Backup and deletion

To back up a library, stop Roughcast and copy the whole data directory. Copying only
`roughcast.db` is not enough because media and voice files live on the filesystem.

Deletion behavior:

- Deleting a take removes its row and `takes/<ulid>/` directory.
- Deleting a composition removes its row, project, and copied poster, but not the source takes.
- Deleting a source take leaves any composition references dangling. The editor reports them as
  missing clips.

## Related documents

- [Architecture](architecture.md)
- [Recording](recording.md)
- [Export](export.md)
- [Voiceover](voiceover.md)
- [Troubleshooting](troubleshooting.md)
