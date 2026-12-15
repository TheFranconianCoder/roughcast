# 0004 — The duration is metadata, and the WebM header is patched

**Status:** accepted

**Date:** 2026-11-29

## Context

`MediaRecorder` produces WebM without a meaningful duration in the container header; browsers often
report `duration = Infinity` until the file has been played to the end. A player that trusts the
header therefore shows an unusable timeline, and a range request against an infinite duration
cannot seek. The browser also knows the real duration while recording.

## Decision

- The recorder sends `durationMs` with the take and it is stored in the take row. **The metadata is
  the authority**, not the container header.
- The server patches the WebM duration header natively when a take completes
  (`internal/webm`), so a downloaded file behaves in other players too. No external tool is needed
  for this.
- The editor and player use `durationMs`; for a partial take, where the recorded duration may be
  longer than the bytes, they fall back to a forced seek to discover the end.
- Export requests that depend on a duration (cut outs, compositions) take the metadata duration as
  the range source.

## Consequences

- A take is playable and seekable even when the browser wrote an infinite duration.
- A partial take can disagree with its header; the UI must keep the forced-seek fallback.
- The WebM patcher is a small, tested parser (`internal/webm`), not a general-purpose muxer.
  MP4 duration is ffmpeg's job.
- Do not "fix" a duration by re-encoding; the header patch is cheap and preserves the raw bytes.
