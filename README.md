<h1 align="center">Roughcast</h1>

<p align="center"><em>A local screencast recorder with a hand-drawn annotation editor.</em></p>

<p align="center">
  <a href="https://go.dev"><img src="https://img.shields.io/badge/Go-1.27-00ADD8?logo=go&logoColor=white" alt="Go 1.27"></a>
  <a href="https://svelte.dev"><img src="https://img.shields.io/badge/Svelte-5-FF3E00?logo=svelte&logoColor=white" alt="Svelte 5"></a>
  <a href="https://www.sqlite.org/"><img src="https://img.shields.io/badge/SQLite-003B57?logo=sqlite&logoColor=white" alt="SQLite"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MPL--2.0-blue" alt="MPL-2.0"></a>
  <img src="https://img.shields.io/badge/local--first-loopback%20only-2ea44f" alt="Local-first, loopback only">
</p>

Roughcast records a browser window or a monitor with `getDisplayMedia`, writes the video in small
chunks to a local Go server, and opens a canvas-based editor for the cut, zooms, text, scribbles,
and manual click rings.

Design choices:

- one Go binary with the Svelte UI embedded;
- loopback only, with no account and no cloud service by default;
- the raw recording is immutable; edits live in a JSON project;
- **Video only in step 1:** microphone, system audio, and camera capture are not implemented;
- voiceover is local by default; the optional AssemblyAI provider is an explicit server-side opt-in
  that sends only the spoken text to a third party.

> **Limitation:** a browser cannot remove the system cursor from a desktop recording. The
> cursor is recorded as-is. Roughcast can add manual click rings and annotations in the editor, but
> it cannot smooth or hide the cursor automatically.

## Documentation

Detailed documentation lives in [`docs/`](docs/README.md). Start with the
[architecture](docs/architecture.md); [AGENTS.md](AGENTS.md) contains the working agreements. The
[docs index](docs/README.md) maps every document, every ADR and the plans.

Documentation overview:

- [Architecture](docs/architecture.md): principles, startup, components, concurrency, persistence
- [Recording](docs/recording.md): capture engines, chunk upload, recovery
- [Editor and timeline](docs/editor-and-timeline.md): project model, trim, annotations, autosave
- [Animations and zoom](docs/animations-and-zoom.md): enter and exit effects, word stagger, draw-on strokes, zoom ramps
- [Export](docs/export.md): canvas render pass, server finishing, formats
- [Compositions](docs/compositions.md): clip references, canvas layout, per-clip framing, export
- [Voiceover](docs/voiceover.md): local and AssemblyAI providers, timing, the implicit freeze, export mix
- [Portier](docs/portier.md): optional registration, stable origin, mise runner, restart and busy handling
- [API and data](docs/api-and-data.md): data directory, SQLite schema, HTTP API, control token
- [Development](docs/development.md): build, tests, repository layout, quality gates
- [Troubleshooting](docs/troubleshooting.md): known limits and failure modes

## Requirements

To run a release binary:

- A current Chrome or Edge on the machine that records
- Optional: `ffmpeg` on the `PATH` (or `--ffmpeg`) to export MP4, remux WebM with a cue index, cut out ranges, and mux voiceover audio
- Optional: a local TTS engine for AI voiceover: `espeak-ng` or Piper on Linux, `say` on macOS; Piper needs a voice model and both can be selected with `--tts`/`--tts-model`
- Optional: an AssemblyAI account and API key for the opt-in cloud voiceover provider; local remains the default
- Optional: a desktop with a system tray host (StatusNotifierItem on Linux) for the tray icon; `--headless` runs without a tray

To build from source, also install Go 1.27+, Node 26+ and pnpm 11+.

## Install

Prebuilt binaries for Linux (`linux-amd64`, `linux-arm64`), macOS (`darwin-amd64`, `darwin-arm64`) and
Windows (`windows-amd64.exe`) are published on the
[Releases](https://github.com/TheFranconianCoder/roughcast/releases) page with `SHA256SUMS`. There is
no installer or package manager: each binary is self-contained, embeds the PWA, and keeps its data in
the per-user data directory. On Linux and macOS, make the downloaded file executable (`chmod +x`) and
run it.

To build from source:

```bash
task build
./dist/roughcast
```

## Run

`roughcast` opens `http://127.0.0.1:47801` and adds a tray icon with **Open Roughcast**, **Stop
recording**, and **Quit**. Use `--no-open` to start the tray without opening a browser, or
`--headless` to run only the local server (CI, WSL, or a desktop without a tray host). `--addr`
binds a different address and `--data-dir` chooses the storage location. The default is
loopback-only.

### Commands

| Command | Purpose |
| --- | --- |
| `roughcast` | Start the server and the tray. |
| `roughcast app` / `serve` | The explicit server form. |
| `roughcast ctl stop\|pause\|resume` | Send a command to the running server; reads `control.json`. |
| `roughcast install` | Register with Portier (optional; requires `portier`). |
| `roughcast uninstall` | Remove the Portier registration; takes are kept. |
| `roughcast status` | Show the Portier registration and running state. |
| `roughcast restart` | Restart the Portier-managed instance; refuses while recording. |
| `roughcast version` / `help` | Version and command overview. |

Server flags: `--addr`, `--socket`, `--data-dir`, `--ffmpeg`, `--tts*`, `--headless`, `--no-open`.
Run `roughcast --help` for the overview and `roughcast <command> --help` for a command's flags.

MP4 export is optional. Roughcast looks for `ffmpeg` on the `PATH`; override it with
`--ffmpeg /path/to/ffmpeg` or `ROUGHCAST_FFMPEG`. Without ffmpeg, exports are WebM only and the
server still writes the WebM duration natively. With ffmpeg, WebM exports are remuxed (`-c copy`) to
add a cue index, and MP4 is encoded with H.264 on this machine.

Voiceover is also optional. Roughcast auto-detects `espeak-ng`, `espeak` or macOS `say`; Piper is
selected with `--tts /path/to/piper --tts-model /path/to/voice.onnx`. `--tts-voice` sets the default
voice and `--tts-data` points at an eSpeak data directory for a bundled engine. Voiceover export
requires ffmpeg; generation and playback work without it.

AssemblyAI is an explicit opt-in; Roughcast does not select it by default or fall back to it.
Select it with `--tts-provider assemblyai`, set `ASSEMBLYAI_API_KEY` (or
`--assemblyai-api-key`), and choose the region (`--assemblyai-region us|eu`, default `eu`) and
language (`--tts-language`, default `english`). Spoken text then leaves the machine and is billed
per character; the key stays on the server and is never sent to the browser or logged. Cached
audio keeps working offline.

The maintained Piper is [`OHF-Voice/piper1-gpl`](https://github.com/OHF-Voice/piper1-gpl); the
original `rhasspy/piper` is archived, but both use the same `--model`/`--output_file` CLI and voice
format. The new Piper bundles its eSpeak data, so leave `--tts-data` unset for it. When no engine is
usable, the start log and Settings explain the reason (missing binary, model or eSpeak data); the
same details are in `/api/v1/system` as `ttsError`, `ttsBinary`, `ttsModel` and `ttsVoice`.

The UI is an installable PWA. Chrome or Edge can install it from the address bar (or the footer
button) and open Roughcast in its own window. Loopback counts as a secure context, so no HTTPS
certificate is needed. The installed window uses the Window Controls Overlay: the app header becomes
the title bar, the platform's minimize/maximize/close buttons sit in its right edge, and the empty
parts of the header drag the window. The page scrolls inside a container below that header, so the
custom scrollbar starts under the window controls and does not run beneath them. The app shell is
cached by a small service worker; the library, recording and export still require the local server.

For development, run the Go server and Vite separately:

```bash
go run ./cmd/roughcast --headless   # :47801, no tray
cd web && pnpm install && pnpm dev # :5174, proxies /api
```

## Portier (optional)

Roughcast runs standalone by default: it listens on `127.0.0.1:47801`, opens the browser and shows
the tray. Portier is an optional local agent that can provide a stable origin, start Roughcast on
demand and proxy it over a Unix socket. Portier is not required for standalone use.

Requirements:

- the `portier` CLI on `PATH` and an installed Portier agent (`portier install`);
- an installed Roughcast binary; a `go run` temporary build is not supported.

`roughcast install` fails with a clear message when Portier is missing; it never installs Portier
itself.

| Command | Purpose |
| --- | --- |
| `roughcast install` | Register this installation with Portier. Re-running updates the registration and keeps the origin. |
| `roughcast status` | Show the registration, running state and update hint. |
| `roughcast restart` | Restart the Portier-managed instance. Refuses while a recording is in progress unless `--force` is passed. |
| `roughcast uninstall` | Remove the Portier registration and pointer. Takes, data and the installed PWA stay. |

Useful flags:

- `--name NAME`: the Portier registration name (default `roughcast`). The name is the identity and
  is independent of the mise tool name.
- `--mise`, `--mise-tool NAME`, `--mise-dir DIR`, `--mise-bin PATH`: run the app through
  `mise exec` so updates follow the mise tool instead of a pinned version path.
- `--mode lazy|eager`: start when the origin is opened (default) or eagerly.
- `--data-dir DIR`, `--no-open`.
- `roughcast install` refuses while a standalone Roughcast is running; quit the tray/window first.

After a successful registration, `roughcast install` writes `<data-dir>/portier.json` with the name,
origin and registration time. `status`, `restart` and `uninstall` read that pointer.

Portier starts `roughcast serve --data-dir … --socket …`; socket mode is headless and never shows a
tray or opens a browser. While the PWA is open, the app keeps one `/api/v1/control/events` SSE stream
open, which Portier counts as activity, so a lazy instance is not stopped under an open window.
Closing the PWA ends the stream and lets the idle timeout stop the app. `/api/v1/status` reports
`lifecycle`, `version` and `busy`, and `/api/v1/quit` stops the app gracefully.

With `lazy` mode, closing the PWA and letting Portier stop the app is enough to pick up a new binary.
With `eager` mode, run `roughcast restart` after an update. A restart is refused while `busy` is true
because a recording is in progress; `--force` overrides that and risks losing the take.

See [`docs/portier.md`](docs/portier.md) and
[ADR 0011](docs/adr/0011-portier-is-an-optional-runner.md) for the full behavior.

## Recording

1. Open **Record**.
2. Pick a quality and countdown.
3. Click **Choose source & record** and select a **window** (recommended) or a **monitor** in
   Chrome's picker.
4. For a monitor, switch to the app during the countdown. The recording starts after the countdown,
   so the switch itself is not captured.
5. Stop with **Stop & save**, or bind a desktop shortcut to `roughcast ctl stop`.

Window capture keeps the Roughcast tab outside the recorded frame. Monitor capture includes the tab
unless you switch away; the **stop shortcut** lets you finish without switching back. The editor
can trim the head and tail in either case. While recording, the preview follows the captured
frame's aspect and fits the available height, so a square window is shown square. Library cards
contain the whole poster; portrait and square covers are not cropped to 16:9.

Chunks are uploaded every two seconds. Capture has two engines: **Master (WebCodecs)** and
**Compatible (MediaRecorder)**. Master encodes VP9/AV1 at a near-lossless bitrate, skips duplicate
frames, and produces larger files; Compatible keeps the Standard/High/Maximum bitrate presets
(High is about 25 Mbps at 1080p30, Maximum roughly doubles it). Text-heavy screens stay readable,
at the cost of larger raw takes. If the tab or server disappears, the take remains in the library
as `recording` and can be recovered as `partial`.

When a take is completed, the server writes the WebM `Duration` header natively. Players such as
VLC therefore show the length even though the browser streamed the file without a duration.

### Stop shortcut

`roughcast ctl stop` reads the running server address and token from the data directory and posts a
command. The recording tab receives it over SSE.

- **GNOME:** Settings → Keyboard → Custom Shortcuts → add `roughcast ctl stop`.
- **KDE:** System Settings → Shortcuts → Add Command → `roughcast ctl stop`.

`pause` and `resume` work the same way. The tray icon sends the same stop command.

## Editor

The editor fills the viewport and never scrolls the page. The video is centered, the element
list is on the left, the inspector on the right, and a stacked timeline sized for about eight lanes
runs across the bottom. Clicking an element in the list highlights it in both places and seeks the
video to just inside its start; clicking a bar in the timeline selects it without moving the
playhead. The timeline has its own sticky time ruler, so any point in the
video stays reachable even when element bars cover the lanes below.

Editing works in three places:

- **On the canvas:** click a selected annotation to drag it, use the orange handle to resize text,
  shapes, and rings. Shapes expose their two defining points; text uses a bottom-right size handle.
- **On the timeline:** the slim bars are read-only. Click one to select it without moving the
  playhead; use the inspector or the element sidebar's playhead and reference alignment to change
  its timing. The timeline is for seeking and overview; its bars cannot be dragged.
- **In the inspector:** exact numeric position, size, geometry, and time values. Spatial values are
  shown in pixels: crop in source pixels, annotations and zoom focus in the framed body, and frame
  padding/radius in the output canvas.

- **Cut:** trim the in and out points in the transport or the inspector. Cut outs are export markers and do
  not change the timeline; the length next to the Export button shows the shorter file.
- **Freeze:** add a freeze at the playhead. The frame stays held in the output timeline while text,
  shapes, and zoom continue to animate over it; the raw recording is untouched.
- **Speed:** add a source-video speed range (0.1×–10×) with a smooth ramp at both ends. The output
  timeline and trim range update to match the new duration.
- **Crop:** remove edges with Top, Right, Bottom and Left sliders. The preview and export aspect
  follow the visible crop; existing annotations and zoom focuses are re-anchored to the remaining
  content while you adjust it.
- **Zoom:** add a segment at the playhead, adjust scale and focus; the focus can be picked directly
  from the frame. Zoom scales and pans the whole framed window, including its chrome, toward the
  focus; the outer background border can only shrink, never grow.
- **Text:** click the frame, type in the inspector, choose from 11 bundled OFL fonts across
  handwriting, sans, serif, mono and display groups (SIL OFL 1.1 via `@fontsource`), and pick a
  rise, fade, pop, bounce, blur, wipe, slide, zoom-in or typewriter entry. Word stagger applies the
  chosen effect to each word in sequence (typewriter is already character-by-character); a backdrop
  is optional.
- **Scribbles:** line, arrow, box, and circle in a deterministic hand-drawn style. Shapes can have
  a soft fill and choose draw-on (traces the actual stroke path), fade, or pop entry.
- **Click ring:** place a manual ring on the cursor position at the current time. Automatic click
  detection is not possible with browser-only screen capture.
- **Redaction:** drag a rectangle or ellipse over sensitive content. Choose **Blur** or **Pixelate**,
  set the strength, and feather the edge. Redactions are applied to the video before annotations, so
  text, shapes, click rings and highlighters stay above the redacted area.
- **Highlighter:** drag a multi-line marker area. It is rendered as two hand-drawn marker strokes
  per line, with the thickness of a text line, and is actively drawn on entry. The color and
  opacity are editable; highlights sit behind text and shapes so labels stay readable.
- **Placeholder:** insert a pure-background pause at the playhead. The output timeline grows by the
  chosen duration, the source video waits on the same moment, and then continues. There is no
  transition or overlay during the placeholder.
- **Cut out:** place an export marker on the timeline. The timeline, preview and trim stay
  unchanged; only the export skips that range and joins the rest with a hard cut. The bar keeps the
  removed length, the inspector edits timeline start and removed duration, and the length next to
  Export updates immediately. Cutting uses ffmpeg; without ffmpeg, cut outs cannot be exported.
- **Zoom easing:** smooth, linear, ease-in, or ease-out.
- **Background & frame:** inset the video on a solid or gradient background with adjustable
  padding and rounded corners, a drop shadow, and optional artificial window chrome (macOS,
  Windows, or a minimal bar). The window title is editable. **Frame aspect** sets the outer canvas
  independently of the crop, so a cropped window can still render on 16:9, 9:16, 4:3, 3:2, 1:1, or
  21:9; the video keeps its cropped aspect inside. These settings are applied during export and do
  not alter the raw take. Canvas geometry is derived from the encoded video frame; the
  capture-settings metadata is not used, so a square window stays square even if the track reported
  16:9. The window corner radius starts at 5px at 1080p.
- **Export:** renders the canvas in real time, then finishes the file on the local server. Choose
  **MP4 (H.264)** or **WebM (VP9)**. MP4 is the default when `ffmpeg` is available and needs the
  optional binary; WebM works without it. Every finished file carries a duration header, so VLC and
  other players show the length. Quality can be **Standard**, **High** (default), or **Maximum**;
  with MP4 it maps to the x264 CRF, with WebM it raises the VP9 bitrate. Keep the tab visible while
  the canvas is recorded. The raw capture is already compressed, so a maximum-quality export cannot
  recover detail that was lost during recording, but it avoids adding a second layer of visible
  artifacts.

The project auto-saves. Undo/redo is `Ctrl+Z` / `Ctrl+Shift+Z`.

## Voiceover

Text annotations can be marked **Voiceover**. They are spoken by a TTS provider and are not drawn
on the canvas; the editor keeps them in the element list and timeline. Every local voice line
stores its own voice, rate and volume; the AssemblyAI provider uses one server-configured voice and
language. The natural audio length becomes the annotation's duration, so a line is not cut to a
fixed slot or time-stretched.

The first generation happens in the local server and is cached in the data directory. Playback uses
the cached WAV; the export sends a voiceover manifest with the video so ffmpeg can mix the lines at
their timestamps. The mix follows trim, speed, freeze, placeholders and cut outs, reuses cached keys
without a new request, and includes an implicit held-frame tail when a line outlasts the video.
Without a TTS engine, only cached lines can be previewed or exported; without ffmpeg a voiceover
cannot be muxed into the file.

## Compositions

Select two or more recordings in the library. The order of selection is the order of the clips, and
the numbers on the cards show it. **Combine into composition** creates a new library item with the
`composition` kind; no recording is copied and the raw files stay untouched.

A composition is a timeline of references with per-clip settings:

- **Trim** is source time inside that recording, so each clip can keep only the useful part.
- **Crop** applies to that clip only. A full-frame clip is not cropped by its neighbor.
- **Canvas size** is the largest cropped recording. Smaller recordings keep their native pixel size
  and sit centered on their own background; they are never stretched to fill the canvas. A **Frame
  aspect** (`Auto`, `16:9`, `9:16`, `4:3`, `3:2`, `1:1`, `21:9`) can extend that canvas around the
  native content; annotations and zoom stay attached to the content box.
- **Background** defaults to the average color of four sampled frames from that clip, darkened for
  contrast. It can be resampled, set to a solid color, or turned into a gradient per clip.
- **Window chrome** (`macOS`, `Windows`, or `minimal`) is sized from that clip's own height. A 540p
  clip therefore gets a smaller title bar than a 1080p clip. Chrome is optional; without it the clip
  still keeps its background around the native-size video.
- **Padding** insets that clip's window in canvas pixels; it is stored per clip and can differ
  between clips.
- Clips can be reordered, added, or removed. Space plays and pauses; the arrow keys step one second.
- The library card carries the composition kind, the combined duration, and the first clip's poster.

The composition opens in the same full-screen editor as a take. Clips and elements share the left
rail, the right inspector edits the selected clip or annotation, and the toolbar and timeline are the
same. The Canvas inspector chooses the outer Frame aspect. Per-clip crop, padding and corner radius
are entered in output pixels. Text, shapes, click rings,
zoom, redactions, highlighter, freeze, speed, placeholders and cut outs apply to the whole
composition timeline and live in the composition's `edit` layer. The page itself never scrolls.

Compositions export like a take: the browser renders the same canvas in real time, the local server
finishes MP4 or WebM, and cut-out markers shorten the file without changing the timeline. The
composition's `Size` control offers `1080p` (fit into a 1920×1080 box) or `Native`.

A composition references recordings, so deleting a recording leaves a missing clip in any composition
that used it. The editor names the missing clip and lets you remove it. Saving a composition stores
the clip list, its edit layer, and the derived canvas metadata in the same SQLite project slot as a
take; the media files and their edit projects are never modified.

## Data

Default data directory:

- Linux: `$XDG_DATA_HOME/roughcast` or `~/.local/share/roughcast`
- macOS: `~/Library/Application Support/roughcast`
- Windows: `%LOCALAPPDATA%\roughcast`

Override it with `--data-dir`. Recordings live under `takes/<ulid>/`; metadata and projects are in
`roughcast.db`. The `control.json` and `control.token` files let the CLI find a running server. The
Portier registration pointer lives in `portier.json` next to `control.json`.

## Development

```bash
task check   # format check + vet + golangci-lint + Go tests + svelte-check + Vitest
task test    # Go tests + Vitest
task lint    # golangci-lint
task audit   # SBOM (syft), vulnerability (grype) and license (grant) scan
task build   # Vite build into internal/web/dist, then go build
task icons   # regenerate the PWA and tray icons from web/icons/pictogram.svg
```

The same check gate runs in the lefthook hooks: install them once with `task hooks`.

The web build is embedded by `go:embed`. A checkout without a web build still compiles and serves a
"UI not built" page; run `task web:build` to install it. The app icon is the studio pictogram on
its quartic-squircle tile; `web/icons/pictogram.svg` is the artwork copy from
`studio-page/design/pictograms/roughcast.svg` and `web/scripts/render-icons.mjs` derives the PWA
icons, the maskable icons, the Apple touch icon and the 32 px tray icon.

## Known limits

- The system cursor is recorded as pixels; there is no automatic smoothing, idle hiding, or click
  detection.
- The browser records VP9 4:2:0. **Maximum** bitrate reduces compression artifacts, but fine red/blue
  text edges can still soften. The raw take is compressed; export cannot recover lost detail.
- Microphone, system audio and camera are not implemented. The only audio is generated TTS
  voiceover: a local engine plus ffmpeg for export, or the opt-in AssemblyAI provider plus ffmpeg.
- Wayland window capture can fail or freeze for occluded windows. Record a monitor if a window
  source misbehaves.
- Export is real time for the canvas pass. MP4 needs the optional `ffmpeg`; without it only WebM is
  offered. WebM duration metadata is written natively, so no external tool is required for WebM.
- Chrome may throttle a background tab. Keep the recorder tab open, especially on long takes.

## License

MPL-2.0. See [LICENSE](LICENSE).
