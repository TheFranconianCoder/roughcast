# Architecture

Roughcast is a local-first screencast recorder and annotation editor. The browser captures a
window or monitor, uploads compressed video chunks to a Go process on the same machine, and opens a
canvas-based editor. The Go process serves the embedded Svelte PWA, stores metadata in SQLite, and
finishes exports with optional local tools.

There is no account, cloud service, analytics endpoint, or hidden upload path by default. The only
outbound call is the optional AssemblyAI text-to-speech request, and only when the server is
explicitly configured for it.

## Design principles

- **Local first.** The server binds `127.0.0.1` only. There is no telemetry and no hidden network
  operation by default; the optional tools (ffmpeg, local TTS) are local subprocesses. The opt-in
  AssemblyAI provider sends only the spoken text. See
  [ADR 0010](adr/0010-assemblyai-tts-is-an-explicit-opt-in.md).
- **The recording is immutable.** The raw take is written once; edits live in project JSON, and
  export writes a new file. See [ADR 0001](adr/0001-the-raw-take-is-immutable.md).
- **Chunks are the source of truth until completion.** A recording is uploadable in two-second
  slices, so a closed tab leaves a recoverable partial take. See
  [ADR 0002](adr/0002-chunks-are-the-source-of-truth.md).
- **The browser renders, the server finishes.** The canvas is the only renderer; Go cuts, remuxes,
  encodes and muxes. See [ADR 0003](adr/0003-the-browser-renders-the-server-finishes.md).
- **One coordinator.** A single process owns the store, the upload path, the control hub and the
  tray. The PWA is a client of that process, not a second source of truth.
- **No silent losses.** A failed upload keeps the browser's blobs; an interrupted take is finalized
  as `partial` or reported as `failed`, never hidden.

## Runtime shape

```mermaid
flowchart LR
    B["Chrome or Edge PWA"] -->|"display capture + chunk uploads"| G["Go process"]
    B -->|"project JSON, export blob"| G
    G -->|"SSE control commands"| B
    CLI["roughcast ctl"] -->|"authenticated command"| G
    Tray["System tray"] -->|"in-process command"| G
    G --> DB[("SQLite: roughcast.db")]
    G --> FS[("takes/, voice/, tmp/")]
    G -->|"embedded assets"| B
    G -->|"optional subprocess"| FF["ffmpeg"]
    G -->|"local provider"| TTS["espeak-ng, Piper, or say"]
    G -->|"explicit opt-in"| AAI["AssemblyAI TTS API"]
```

The normal deployment is a single binary bound to `127.0.0.1:47801`. The built web assets are
compiled into the binary with `go:embed`, so no separate web server is needed at runtime.

## Process startup

`cmd/roughcast/main.go` handles these entry points:

- `roughcast` starts the server and, unless `--headless` is set, the system tray.
- `roughcast serve ...` is the explicit server form.
- `roughcast ctl stop|pause|resume` sends a command to an already running server.
- `roughcast install|uninstall|status|restart` is the optional Portier integration; it requires the
  `portier` CLI and never runs automatically.

The server path does the following, in order:

1. Parse `ServeConfig` and resolve the data directory and optional tool paths.
2. Create the data directory.
3. Open the SQLite store, run goose migrations, and enable WAL mode.
4. Recover takes left in `recording` state by finalizing whatever chunks exist.
5. Ensure the persistent control token exists in `control.token`.
6. Create the in-process control hub.
7. Build the HTTP server with the store, hub, token, version, ffmpeg path, and TTS synthesizer.
8. Resolve the TTS provider: detect a local engine, or validate the opt-in AssemblyAI key, region,
   and language, and remember any configuration error for diagnostics.
9. Create the export temp directory.
10. Listen on the configured TCP address, or on a Unix socket with `--socket` (Portier mode).
11. Write `control.json` with the resolved URL or socket and token so the CLI can find this instance.
12. Start the HTTP server, open the browser if requested, and run the tray if enabled. Socket mode
    forces headless: no browser and no tray. The SPA opens one `/api/v1/control/events` stream for
    the whole session; the Recorder subscribes to its commands instead of opening a second one.
13. Shut down the HTTP server and remove `control.json` on a signal, tray quit, or server error.

Recovery happens before the listener opens, so the library never presents an interrupted take as a
finished recording after a restart.

## Backend components

| Path | Responsibility |
| --- | --- |
| `cmd/roughcast/` | Process entry point and control CLI |
| `internal/app/` | Configuration, data directory, control info, browser opening, tray icon |
| `internal/api/` | chi router, media range serving, chunk upload, export, voiceover, SSE control |
| `internal/takes/` | Domain types, SQLite store, composition model, chunk finalization, recovery |
| `internal/control/` | In-process fan-out hub for stop, pause, and resume commands |
| `internal/tts/` | Local speech engine detection, synthesis, WAV duration parsing, cache |
| `internal/webm/` | Native WebM duration parsing and header patching |
| `internal/web/` | Embedded PWA handler and the "UI not built" fallback page |

The server uses a single SQLite connection. One connection is enough for a loopback application and
avoids write-lock surprises. Finalization and deletion are serialized with a mutex so two requests
cannot concatenate the same chunk directory or remove a take while it is being finished.

## Frontend components

The PWA uses Svelte 5, Vite, and TypeScript. `web/src/main.ts` mounts `App.svelte`, applies window
controls overlay geometry before the first paint, and registers the service worker in production
builds.

Routing is hash-based in `web/src/lib/router.svelte.ts`:

| Route | Component | Purpose |
| --- | --- | --- |
| `#/` | `Library.svelte` | List takes and compositions, rename, delete, recover, combine |
| `#/record` | `Recorder.svelte` | Choose quality and source, count down, record, upload |
| `#/take/{id}` | `Player.svelte` | Play the raw take, inspect metadata, download it |
| `#/take/{id}/edit` | `Editor.svelte` | Full-screen editor for a recording |
| `#/composition/{id}` | `Editor.svelte` | Full-screen editor for a composition |
| `#/settings` | `Settings.svelte` | Browser capabilities, server capabilities, TTS and ffmpeg status |

Supporting frontend modules:

- `web/src/lib/api.ts` is the typed client for the local API.
- `web/src/lib/recorder.ts` owns one display capture and its ordered upload queue.
- `web/src/lib/types.ts` defines takes, annotations, frame settings, time effects, and compositions.
- `web/src/lib/project.ts` normalizes stored JSON, computes active zoom, crop geometry, and output
  dimensions.
- `web/src/lib/composition.ts` computes composition timelines, canvas size, and per-clip layout.
- `web/src/lib/editor/` contains the shared renderer, time map, export functions, and timeline
  packing.

The built PWA is written to `internal/web/dist` by Vite. `internal/web/embed.go` serves that
directory and falls back to `index.html` for non-asset routes so client-side routes survive a
reload. If the assets are missing, a checkout still compiles and serves a "UI not built" page.

## Main data flows

### Recording

1. The browser reserves a take with `POST /api/v1/takes`.
2. The capture engine produces WebM chunks.
3. Each chunk is uploaded in order with `PUT /api/v1/takes/{id}/chunks/{seq}`.
4. On stop, the browser uploads a poster and calls `POST /api/v1/takes/{id}/complete`.
5. The server concatenates the chunks, writes duration metadata, and marks the take `ready`.

See [Recording](recording.md) for the engine and recovery details.

### Editing

1. The editor loads the take and its project JSON.
2. Edits change the in-memory project and are debounced to `PUT /api/v1/takes/{id}/project`.
3. The canvas renderer draws the raw video and the project at the current output playhead.
4. The raw media file is never rewritten.

See [Editor and timeline](editor-and-timeline.md) and
[Animations and zoom](animations-and-zoom.md).

### Export

1. The browser renders the project to a hidden canvas in real time.
2. `canvas.captureStream()` and `MediaRecorder` create a new WebM blob.
3. The blob is posted to `POST /api/v1/export`.
4. The server optionally cuts ranges, muxes voiceover audio, remuxes WebM, or encodes MP4 with
   ffmpeg.
5. The finished file is returned as a download.

See [Export](export.md).

## Persistence and immutability

SQLite stores metadata and project JSON. The filesystem stores the raw media, posters, chunks and
voice cache. A take is one row plus a directory named by its ULID.

| Path | Content | Kind |
| --- | --- | --- |
| `<data>/roughcast.db` | takes, compositions, projects, status | record |
| `<data>/control.token` | persistent control token | record |
| `<data>/control.json` | resolved URL and token while running | runtime |
| `<data>/takes/<ulid>/raw.webm` (or `.mp4`) | the immutable raw recording | record |
| `<data>/takes/<ulid>/poster.jpg` | JPEG poster captured at stop | record |
| `<data>/takes/<ulid>/chunks/<seq>.part` | temporary upload chunks | temporary |
| `<data>/voice/<sha256>.wav` | cached TTS output | derived |
| `<data>/voice/jobs/<ulid>.json` | voiceover manifest for one export | temporary |
| `<data>/tmp/` | export and ffmpeg temporary files | temporary |

`--data-dir` moves the whole tree; the platform default is resolved in `internal/app`.

The raw media is immutable by design:

- Editing writes `project_json` only.
- Export writes a new temporary file and streams it to the browser.
- Compositions reference source takes and never copy their media.
- Deleting a take removes its own directory and row, but does not rewrite any other take.

See [API and data](api-and-data.md) for the exact directory layout and schema.

## Concurrency and safety

| Mechanism | Scope | Purpose |
| --- | --- | --- |
| One SQLite connection (`SetMaxOpenConns(1)`, WAL, 5 s busy timeout) | The store | No write-lock surprises; one writer by construction ([ADR 0006](adr/0006-one-sqlite-connection.md)) |
| Store mutex | Chunk finalization and deletion | Two requests cannot concatenate the same chunk directory or delete a take being finished |
| Sequential chunk upload | One take | The server appends by sequence number; the final file is their concatenation |
| Control token (constant time) | `/api/v1/control/*` | A desktop shortcut can stop or pause a recording without a browser ([ADR 0005](adr/0005-loopback-by-default-and-a-token-for-the-control-channel.md)) |
| Origin allowlist | All requests with an `Origin` header | Rejects cross-site writes while keeping the Vite dev server usable |
| Startup recovery before the listener | The take store | An interrupted take is finalized before the library is served |

The long-running unit of work is always outside SQLite: TTS and ffmpeg run as subprocesses, and the
store is updated before and after them, never while a transaction is open.


## Security and locality

The default and supported deployment is loopback only.

- The HTTP server binds to `127.0.0.1:47801` by default.
- API responses use `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.
- API requests with an `Origin` header are accepted only when the origin host is `127.0.0.1`,
  `localhost`, or `::1`. This allows the Vite development server on another local port while
  rejecting cross-site writes.
- The control endpoints require the token from `control.token` in the `X-Roughcast-Token` header.
  The token is generated with 32 random bytes and compared in constant time.
- The local TTS provider runs as a local subprocess. ffmpeg runs as a local subprocess. Neither
  uploads media. The opt-in AssemblyAI provider sends only the spoken text over HTTPS; the API key
  stays in the server process and is never sent to the browser, logged, or written to disk.
- The PWA service worker caches the app shell only. The library, recording, and export still need
  the local server.

Binding `--addr` to a non-loopback interface is not an authentication feature. The UI itself has no
login. Treat a wider bind as an explicit trust decision for a private machine or network.

## Failure handling

- A closed tab or stopped server leaves `recording` takes behind. Startup recovery finalizes them as
  `partial` when chunks exist, or marks them `failed` when no media arrived.
- A failed chunk upload keeps the browser's in-memory blobs and offers a local download instead of
  silently losing the recording.
- Export fails with a user-facing message if the video stalls, the encoder produces no frames, or
  ffmpeg cannot finish the file.
- The tray can disappear when the desktop shell restarts. The process keeps serving and falls back
  to signal handling instead of exiting.
- The editor uses the take's recorded duration rather than trusting a browser WebM `Infinity`
  duration. The server also patches the WebM duration header when it completes a take.

## Quality gates

`task check` is the definition of done: the Go format check, `go vet`, `go test ./...`,
`task web:check` (Svelte and TypeScript types) and `task web:test` (Vitest). The tests cover the
store and chunk path, the API and export helpers, WebM patching, TTS caching, configuration, and the
project/time/render helpers of the PWA.

| Gate | Command | What it proves |
| --- | --- | --- |
| Format | `task format:check` | Every Go file is `gofmt`-clean (`task format` rewrites) |
| Vet | `go vet ./...` | Standard-analysis findings |
| Go tests | `go test ./...` | Store, API, export, WebM, TTS and configuration |
| Web check | `task web:check` | Svelte and TypeScript types |
| Web tests | `task web:test` | Project normalization, time map, frame, render and composition |
| Supply chain | `task audit` | CycloneDX SBOM (syft), vulnerabilities (grype), licenses (grant) |

`task hooks` installs the lefthook hooks: pre-commit formats and vets Go files, type-checks the web
app and audits a changed `go.mod`/`go.sum`; pre-push runs `task check`. Releases are cut from `main`
with the `release` skill; the version is stamped into `internal/version` at build time.

## Related documents

- [Recording](recording.md)
- [Editor and timeline](editor-and-timeline.md)
- [Export](export.md)
- [API and data](api-and-data.md)
- [Troubleshooting](troubleshooting.md)
- [ADR 0001](adr/0001-the-raw-take-is-immutable.md) — the immutable raw take
- [ADR 0002](adr/0002-chunks-are-the-source-of-truth.md) — chunks until completion
- [ADR 0003](adr/0003-the-browser-renders-the-server-finishes.md) — one renderer
- [ADR 0004](adr/0004-duration-is-metadata-and-the-webm-header-is-patched.md) — duration metadata
- [ADR 0005](adr/0005-loopback-by-default-and-a-token-for-the-control-channel.md) — loopback and the token
- [ADR 0006](adr/0006-one-sqlite-connection.md) — one connection
- [Plan: step 1](plans/2026-11-27-step-1.md) — the first milestone
