# ADR 0009: Time effects remap overlay edges, not their animation flanks

## Status

Accepted (2026-12-05)

## Context

Freeze, placeholder, and speed segments change the source-to-output time mapping. Overlays are
stored in output time: annotations (including `view3d`), zoom segments, cut outs, and the trim range.
The previous helper shifted only overlays whose start lay after the changed span, so an overlay that
straddled the span could protrude past the new video end.

The product rule is exact: the part of an overlay inside a time effect scales with that effect, an
edge inside the effect moves with the effect, and the overlay's own animation durations do not
change. A 2x speed range halves the overlapping part of an annotation, but its 650 ms entry and
380 ms exit flanks stay 650 ms and 380 ms.

Voiceover is a special case. Its length is the natural length of the TTS audio, not a timeline value
that speed may compress. Only its start follows the new mapping. If a generated voiceover line
outlasts the video content, an implicit freeze extends the effective output so the audio is not cut
while the last source frame stays on screen.

## Rules & Solutions

- **Remap both edges through source time ->** For every time-effect edit, convert each overlay edge
  from old output time to source time with the old map, then to new output time with the new map.
  Use the segment start for the opening edge and the segment end for the closing edge so a range at
  a hold boundary does not collapse.
- **Apply the same rule to freeze, placeholder, and speed ->** There is no separate shift path for
  speed. All three effects use the remap.
- **Cover every output-time range ->** Remap annotations (including `view3d`), zoom segments, cut
  outs, and the trim range. Holds, placeholders, speeds, and links are not remapped; links are
  re-resolved after the remap.
- **Keep animation flanks absolute ->** `enterMs`, `exitMs`, `staggerMs`, and `rampMs` are never
  multiplied by the speed factor. Only `startMs` and `endMs` change.
- **Voiceover start only ->** For a text annotation with `voiceover: true` and a generated
  `voiceDurationMs`, remap `startMs`, keep `voiceDurationMs`, and set the end with the existing
  voiceover rule: `max(startMs + 200, startMs + voiceDurationMs)`. The TTS audio is never
  time-stretched. For a line without generated audio, remap both edges; the next synthesis replaces
  the end.
- **Extend with an implicit freeze ->** If a generated voiceover line (`voiceDurationMs > 0`)
  overlaps the trim range and ends after the current output duration, append an implicit hold at the
  source end with the overhang duration. The effective output duration and the trim end extend to
  the line's end. The hold is derived at runtime, is never written to project JSON, and is not a
  selectable timeline bar.
- **Render and export the tail ->** The renderer treats the implicit hold like an explicit freeze:
  it keeps the last source frame on screen and does not advance the video. The browser export and
  the server `durationMs` use the extended duration, so the voiceover is not cut.
- **Only generated lines extend the video ->** A voiceover line without `voiceDurationMs` does not
  add a tail.
- **Clamp at zero ->** A remapped start below zero is clamped to zero. The normalizer then applies
  the 200 ms minimum and the timeline bounds.
- **Do not clamp a generated voiceover end ->** A generated voiceover end follows the audio and
  extends the effective output. It is not clamped to the video content; the implicit freeze carries
  the overhang.
- **Remap on edits, not on load ->** Stored projects keep their saved output times. The remap runs
  when a time effect is added, changed, or deleted.

## Consequences

- An annotation that overlaps a 2x speed range becomes shorter by the overlapping amount, but its
  entry and exit fades keep their absolute durations.
- An annotation fully after a speed range shifts by the same delta as the video and keeps its
  duration.
- A voiceover line keeps its spoken length; only its start follows the new mapping. If it outlasts
  the video content, the effective output grows with an implicit freeze and the export includes the
  full audio while holding the last frame.
- The implicit freeze is not persisted, so a project without voiceover still loads with the same
  timeline.
- The old `shiftOverlaysAfter` helper is removed. Future time effects must use the remap.
