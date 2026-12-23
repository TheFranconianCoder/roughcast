# Development

Roughcast is a Go server with an embedded Svelte PWA. The backend is CGO-free, the database is
SQLite through `modernc.org/sqlite`, and the frontend is Svelte 5 with Vite and TypeScript.

## Requirements

- Go 1.27 or newer
- Node 26 or newer
- pnpm 11 or newer
- A current Chrome or Edge for recording
- Optional: ffmpeg for MP4, cut outs, WebM remuxing, and voiceover muxing
- Optional: a local TTS engine for voiceover, or an AssemblyAI key for the opt-in cloud provider
- Optional: a system tray host for the tray icon

## Repository layout

```text
cmd/roughcast/          process entry point, control CLI
internal/app/           config, data dir, control info, browser open, tray
internal/api/           chi router, range media, chunk upload, SSE control, export
internal/takes/         domain model, SQLite store, compositions, recovery
internal/tts/           local text-to-speech detection, optional AssemblyAI client, and cache
internal/control/       in-process command hub
internal/version/       build-stamped version, commit and date
internal/web/           go:embed of the built PWA
internal/webm/          native WebM duration patching
web/                    Svelte 5 + Vite + TypeScript
docs/                   behavior, architecture, ADRs, plans
```

The Svelte source is under `web/src`:

```text
components/             Library, Recorder, Player, Editor, Settings
lib/api.ts              typed API client
lib/recorder.ts         capture and upload session
lib/project.ts          project normalization, zoom, crop, output dimensions
lib/composition.ts      composition timeline and layout
lib/editor/             renderer, frame layout, time map, export, timeline packing
lib/types.ts            shared domain types
```

## App icon

`web/icons/pictogram.svg` is the studio pictogram (a copy of
`studio-page/design/pictograms/roughcast.svg`) and the only source of the mark: the
machined-gloss artwork on its quartic-squircle tile (`x⁴ + y⁴ = r⁴`). It is never redrawn for a
smaller surface; the renderer only reframes it for the square, opaque variants.

`web/scripts/render-icons.mjs` derives the PWA icons, the maskable icons, the 180 px Apple touch
icon and the 32 px tray icon. The maskable icons are full-bleed without a drawn squircle, with the
glyph in the central 80% safe-zone circle; manifest icon URLs carry a `?v=N` cache-buster bumped
together with the service-worker cache name:

```bash
node web/scripts/render-icons.mjs          # write the assets
node web/scripts/render-icons.mjs --check  # report what would change
```

The script needs `sharp`. It uses `web/node_modules/sharp` when installed, otherwise the copy in
`../studio-page/node_modules`. Do not hand-edit the generated PNGs, `web/public/icon.svg` or
`internal/app/icon.png`; do not edit `internal/web/dist` (build output) at all.

## Commands

```bash
task build          # build the PWA, then the Go binary
task run            # build and run with tray and browser
task run:headless   # build and serve without tray or browser
task web:dev        # Vite on :5174, proxy /api to :47801
task test           # go test ./... + vitest
task check          # format check + vet + both test suites + svelte-check
task format         # rewrite Go files with gofmt
task audit          # SBOM, vulnerability and license scan
task hooks          # install the lefthook Git hooks
task icons          # re-render the app icons after editing web/icons/pictogram.svg
task web:build      # build the PWA into internal/web/dist
task web:test       # run the frontend unit tests
task web:check      # type-check the Svelte app
```

Without `task`:

```bash
cd web && pnpm install && pnpm run build && cd ..
CGO_ENABLED=0 go build -o dist/roughcast ./cmd/roughcast
./dist/roughcast
```

### Development servers

Run the Go server and Vite in separate terminals:

```bash
go run ./cmd/roughcast --headless
cd web && pnpm install && pnpm dev
```

Vite serves the UI on `http://localhost:5174` and proxies `/api` to `http://127.0.0.1:47801`. The
API's same-origin check accepts localhost origins, so development writes work without disabling it.

The production build writes assets to `internal/web/dist`. `go:embed` includes that directory in the
binary. A checkout without a web build still compiles and serves a "UI not built" page.

## Tests

The test suite has two halves.

Go tests cover:

- Store creation, chunk append, completion, recovery, deletion
- Composition creation and validation
- API behavior and export helpers
- WebM duration patching
- TTS WAV parsing and cache behavior
- Configuration parsing and control info

Frontend tests cover:

- Project normalization and output geometry
- Time mapping for holds, placeholders, and speeds
- Cut out range merging
- Composition timeline and layout
- Timeline packing
- Frame and render helpers

The Go and web suites can also be run directly:

```bash
go test ./...
cd web && pnpm test
```

`task check` is the whole gate: the format check, `go vet`, the linter, both test suites and the
Svelte type check. That is what the lefthook pre-push hook runs, and it is the definition of done.

## Quality gates

| Gate | Command | What it proves |
| --- | --- | --- |
| Format | `task format:check` | Every Go file is `gofmt`-clean (`task format` rewrites) |
| Vet | `go vet ./...` | Standard-analysis findings, including printf and lock misuse |
| Lint | `task lint` | `golangci-lint` findings beyond `go vet` (`.golangci.yml`) |
| Go tests | `go test ./...` | Store, API, export, WebM, TTS and configuration behavior |
| Web check | `task web:check` | Svelte and TypeScript types |
| Web tests | `task web:test` | Project model, time map, frame, render and composition helpers |
| Supply chain | `task audit` | CycloneDX SBOM (syft), vulnerabilities (grype), licenses (grant) |

`task audit` fails on high and critical vulnerabilities (`grype`, configured in `.grype.yaml`) and on
a license outside `.grant.yaml`. The bundled fonts are OFL-1.1, so that license is allowed next to
the permissive set and MPL-2.0. The tool versions are pinned in `mise.toml`; `mise install`
provisions them.

`task hooks` installs the lefthook hooks: pre-commit formats and lints Go files, type-checks the web
app, and runs the audit when `go.mod` or `go.sum` changes; pre-push runs `task check`.

## Conventions

The working agreements are owned by [AGENTS.md](../AGENTS.md); this document only repeats the build
mechanics. In short: loopback only, CGO off, the take is immutable, chunks are the source of truth,
the browser renders and the server finishes, errors are sentinel types, and all artifacts are
written in English.

## Editing the documentation

- Update the matching document in the same change as the behavior.
- Keep the README as a short overview. Put pipeline details and edge cases in `docs/`.
- Use American English in `docs/`.
- Prefer file references for behavior that is easy to move: `web/src/lib/editor/render.ts`,
  `web/src/lib/editor/time.ts`, `internal/takes/store.go`.
- Keep the document map in [docs/README.md](README.md) current when adding or renaming a document.
- Verify relative links after moving files.
- Do not describe future behavior as implemented. Mark limitations and optional tools explicitly.

## Adding a feature

A typical feature touches more than one layer:

1. Add or change the domain field in `internal/takes` or `web/src/lib/types.ts`.
2. Normalize stored values in `web/src/lib/project.ts` or `web/src/lib/composition.ts`.
3. Render it in `web/src/lib/editor/render.ts` or `web/src/lib/editor/frame.ts`.
4. Expose controls in `web/src/components/Editor.svelte`.
5. Persist it through the project save path.
6. If it affects export, update `web/src/lib/editor/export.ts`,
   `web/src/lib/editor/composition-export.ts`, or `internal/api/export.go`.
7. Add tests and update the matching documents.

For new HTTP endpoints, update the route table, request limits, and the API document together.

## Related documents

- [Architecture](architecture.md)
- [API and data](api-and-data.md)
- [Troubleshooting](troubleshooting.md)
