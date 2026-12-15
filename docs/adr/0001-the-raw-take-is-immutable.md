# 0001 — The raw take is immutable

**Status:** accepted

**Date:** 2026-11-29

## Context

A screencast is captured once and annotated afterwards: trim, zoom, text, shapes, redactions,
compositions and voiceover. The obvious implementation is a non-linear editor that rewrites the
media file as the user works. That would make every edit destructive, make a crash in the editor a
data-loss event, and turn a simple feature (undo) into a media problem.

## Decision

- The recording is written once, when the take completes, into `takes/<ulid>/raw.webm` (or
  `raw.mp4` when the capture container is MP4). Nothing in the app rewrites it.
- Editing writes `project_json` on the take row: trim, time effects, zoom, annotations, frame and
  crop settings. The editor draws the raw video and applies the project at render time.
- Compositions reference source takes and never copy their media.
- Export renders a new file in the browser and finishes it on the server; the output is a new
  download, never a replacement of the take.
- Deleting a take removes its own directory and row. It never rewrites another take.

## Consequences

- A crash, a failed export or a bad edit can lose the project JSON at worst, never the recording.
- The player and the editor both read the raw file as the source of truth; there is no second copy
  to keep in sync.
- Storage is not reduced by trimming. A trimmed export is a new file; the raw take stays.
- A project that references a missing or partial take must degrade visibly (see
  `docs/compositions.md`) instead of silently rendering black.
