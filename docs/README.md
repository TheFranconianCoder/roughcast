# Roughcast documentation

These documents describe how Roughcast works: the local Go server, the browser recorder, the
project model, the canvas renderer, and the export pipeline. They complement the
[README](../README.md), which is the short overview and quick start, and [AGENTS.md](../AGENTS.md),
which covers orientation and the working agreements.

## Document map

| Document | What it covers |
| --- | --- |
| [Architecture](architecture.md) | Principles, process startup, backend and frontend components, request flow, concurrency, persistence, security, failure handling |
| [Recording](recording.md) | Capture engines, bitrate presets, chunk upload, completion, recovery, control commands |
| [Editor and timeline](editor-and-timeline.md) | Editor layout, project model, trim, crop, frame, annotations, time effects, autosave |
| [Animations and zoom](animations-and-zoom.md) | Enter and exit effects, word stagger, draw-on strokes, zoom ramps and transforms |
| [Export](export.md) | Real-time canvas capture, server finishing, formats, quality, cut outs, voiceover muxing |
| [Compositions](compositions.md) | Clip references, canvas layout, per-clip framing, playback, export, missing clips |
| [Voiceover](voiceover.md) | Local and AssemblyAI providers, cache keys, annotation timing, the implicit freeze, playback, export mix |
| [API and data](api-and-data.md) | Data directory, SQLite schema, HTTP endpoints, limits, control token |
| [Development](development.md) | Build, test, repository layout, quality gates, documentation changes |
| [Troubleshooting](troubleshooting.md) | Known limits, recovery steps, common failure modes |
| [Portier](portier.md) | Optional registration, stable origin, mise runner, restart and busy handling |

## Architecture decisions

An ADR records a decision that is not obvious from the code: the context, what was decided, and
what follows from it. A rule that changes needs the ADR changed first.

| ADR | Decision |
| --- | --- |
| [0001](adr/0001-the-raw-take-is-immutable.md) | The raw take is immutable; edits are project JSON |
| [0002](adr/0002-chunks-are-the-source-of-truth.md) | Chunks are the source of truth until a take completes |
| [0003](adr/0003-the-browser-renders-the-server-finishes.md) | The browser renders, the server finishes |
| [0004](adr/0004-duration-is-metadata-and-the-webm-header-is-patched.md) | The duration is metadata, and the WebM header is patched |
| [0005](adr/0005-loopback-by-default-and-a-token-for-the-control-channel.md) | Loopback by default, plus a token for the control channel |
| [0006](adr/0006-one-sqlite-connection.md) | One SQLite connection and one finalization mutex |
| [0007](adr/0007-edge-links-are-follower-constraints.md) | Edge links are follower constraints on overlays only |
| [0008](adr/0008-tilted-window-is-a-timed-annotation.md) | The tilted window is a timed annotation |
| [0009](adr/0009-time-effects-remap-overlay-edges.md) | Time effects remap overlay edges and leave animation durations unchanged |
| [0010](adr/0010-assemblyai-tts-is-an-explicit-opt-in.md) | AssemblyAI TTS is an explicit, server-side opt-in |
| [0011](adr/0011-portier-is-an-optional-runner.md) | Portier is an optional runner |

## Reading paths

- **New contributor:** start with [Architecture](architecture.md), then read
  [Recording](recording.md) and [Editor and timeline](editor-and-timeline.md).
- **Working on visual behavior:** read [Animations and zoom](animations-and-zoom.md) and
  [Export](export.md). The preview and the export share the same renderer, so both documents matter.
- **Working on storage or the HTTP API:** read [API and data](api-and-data.md), the store
  section of [Architecture](architecture.md), and ADRs 0002 and 0006.
- **Debugging a capture or export:** read [Troubleshooting](troubleshooting.md) after the relevant
  pipeline document.

## Conventions

- These documents use American English.
- Behavior is described from the current implementation; future plans are not described as
  implemented.
- Code references point at the files that implement a behavior. When behavior changes, update the
  matching document in the same change.
- Times are in milliseconds unless a section says otherwise. Positions are normalized to `0..1`
  unless a section says otherwise.
- "Raw take" means the immutable file written by the recorder. "Project" means the editable JSON
  stored in SQLite.
