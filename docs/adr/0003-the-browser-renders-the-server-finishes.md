# 0003 — The browser renders, the server finishes

**Status:** accepted

**Date:** 2026-11-29

## Context

The editor preview draws a project on a canvas: raw video plus crop, frame, zoom, text, shapes,
redactions and time effects. Export must look exactly like the preview. The alternatives were a
second renderer in Go (two implementations of the same layout rules, guaranteed to drift) or a
browser-only export (no MP4, no cut outs, no audio muxing, no native duration fix).

## Decision

- The **browser** is the only renderer. Export draws the project to an offscreen canvas at the
  configured output size, captures it with `canvas.captureStream()` and `MediaRecorder`, and posts
  the resulting WebM blob to `POST /api/v1/export`.
- The **server** only finishes the file. It chooses one of four paths: cut out ranges with ffmpeg,
  remux WebM, encode MP4 with ffmpeg, or pass the WebM through unchanged. It muxes generated
  voiceover audio when present.
- The render pass runs at wall-clock speed; a ten-second range takes about ten seconds.
- Without ffmpeg the app stays usable: WebM export and the native duration patch still work. MP4,
  hard cut outs and remuxing report that ffmpeg is missing instead of producing a broken file.

## Consequences

- Preview and export share one renderer, so a visual fix lands in both.
- An export cannot run faster than real time, and the tab must stay visible; a throttled or hidden
  tab produces a stalled or truncated export.
- The Go side never grows a compositor. A server-side renderer would be a new ADR, not a feature.
- MP4 quality depends on the intermediate WebM bitrate, which is why the export quality setting
  clamps to 8–120 Mbps.
- Hard cut outs are an ffmpeg-only capability; the WebM passthrough cannot drop ranges.
