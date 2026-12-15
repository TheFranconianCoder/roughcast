# 0002 — Chunks are the source of truth until a take completes

**Status:** accepted

**Date:** 2026-11-29

## Context

A browser tab can close, crash or lose its network path mid-recording. Holding the whole recording
in memory until stop would lose everything in that case. Uploading a single file at the end has the
same failure mode and no progress. A desktop recorder needs the partial recording to survive.

## Decision

- The browser reserves the take with `POST /api/v1/takes` **before** the first frame, so a crash
  still leaves a visible row in the library.
- The capture engine emits roughly two-second chunks (`recorder.start(2000)` for the
  `MediaRecorder` path; the chunker for WebCodecs). Each chunk is uploaded sequentially with
  `PUT /api/v1/takes/{id}/chunks/{seq}`.
- The server writes each chunk to a temporary file, syncs it and renames it to `chunks/<seq>.part`
  (64 MiB limit per chunk by default). Re-uploading a sequence replaces that chunk, so a retry is
  idempotent.
- Completion concatenates the `*.part` files in lexical sequence order, writes the media file,
  patches the WebM duration header and marks the take `ready`.
- Recovery runs at startup **before the listener opens**: a take still in `recording` is finalized
  from the chunks that reached disk (`partial`) or marked `failed` when no media arrived.
- A failed upload keeps the browser's in-memory blobs and offers a local download instead of
  dropping them.

## Consequences

- The library never presents an interrupted take as a finished recording after a restart.
- A partial take is only as complete as the chunks that reached disk; the tail may be missing and
  the reference duration may not match the bytes.
- Finalization and deletion are serialized (one store mutex), so two requests cannot concatenate the
  same chunk directory or delete a take while it is being finished.
- The chunk directory is temporary by definition: once the media file exists, the chunks are
  removed.
