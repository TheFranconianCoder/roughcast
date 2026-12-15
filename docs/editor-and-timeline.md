# Editor and timeline

The editor is the core workspace. It plays the raw take, draws a canvas preview at the current
output time, and stores every change in a JSON project. The raw recording is never modified.

## Layout

The editor fills the viewport and never scrolls the page.

- Center: video preview on a canvas.
- Below the preview: a film strip that also acts as a source-time seek bar.
- Left rail: clips (for compositions) and annotation/timeline elements.
- Right: inspector for the selected element or clip.
- Bottom: a stacked timeline sized for about eight lanes, with a sticky time ruler; it scrolls
  horizontally when zoomed.
- Top: title, save state, undo/redo, tools, play controls, and export controls.

Selecting an element in the list highlights it in the timeline and seeks the preview to just inside
its start. Selecting a bar in the timeline highlights the list row but does not move the playhead.
The timeline packs overlapping bars onto separate rows so they remain visible.

## Project model

A recording project is `TakeProject` version 1 (abbreviated):

```json
{
  "version": 1,
  "trim": { "startMs": 0, "endMs": 0 },
  "crop": { "top": 0, "right": 0, "bottom": 0, "left": 0 },
  "zoom": [],
  "annotations": [],
  "frame": { "...": "..." },
  "time": { "holds": [], "speeds": [], "placeholders": [], "cutouts": [] },
  "links": []
}
```

Annotations carry optional `enterMs` and `exitMs`; zoom segments carry an optional `rampMs`.
`links` stores persistent edge links created from the element sidebar. All four fields are optional
on read; defaults and limits are applied by `web/src/lib/project.ts`.

The project is stored in `project_json` in SQLite. Defaults are defined in
`internal/takes/take.go` and normalized again in `web/src/lib/project.ts` before the editor uses
them.

A composition stores a separate `CompositionProject` (abbreviated):

```json
{
  "version": 1,
  "clips": [],
  "aspect": "auto",
  "edit": { "...": "a TakeProject edit layer" }
}
```

The composition's `edit` layer holds annotations, zoom, trim, and time effects for the whole
composition timeline. Per-clip trim, crop, background, and chrome live on each clip.

## Time domains

Roughcast distinguishes two time domains:

- **Source time** is a position inside a raw video, as reported by the video element.
- **Output time** is the timeline the viewer sees after freezes, placeholders, and speed changes.

The time map in `web/src/lib/editor/time.ts` converts between them in 20 ms samples. Annotation
starts and ends, zoom segments, trim, and cut outs are stored in output time. Clip trim in a
composition is stored in source time.

This distinction matters:

- A freeze holds one source frame but the output time continues.
- A placeholder inserts pure background without advancing the source video.
- A speed range compresses or stretches source time into less or more output time.
- A cut out is an export marker in output time and does not change the timeline.

## Editing interactions

### Canvas

- Click a selected annotation to drag it.
- Text uses a bottom-right size handle.
- Shapes expose their two defining points.
- Rings expose a radius handle.
- Zoom focus can be picked directly from the frame.
- New annotations are placed at the playhead and selected immediately.

Spatial values in the inspector are shown in pixels where possible:

- Crop values are source pixels.
- Annotation positions and zoom focus are pixels in the framed body.
- Frame padding and corner radius are output-canvas pixels.

### Timeline

- Click or drag anywhere in the strip under the preview to seek. The strip is drawn in source time;
  the pointer position is mapped back through the time map, so speeds, freezes and placeholders
  still land on the right output frame. Arrow keys step the focused strip by one second, Shift by
  five.
- Click or drag anywhere on the ruler to seek. The lane area below the ruler is for selecting
  elements only: an empty lane click does nothing, and selecting a bar does not move the playhead.
- Element bars are read-only. A click selects the element and seeks to its start; there are no drag
  or resize handles. Timing is edited in the inspector and with the alignment actions in the
  element sidebar, which is more precise than pointer dragging on a packed timeline.
- The in and out range is edited with the **In** and **Out** fields in the transport. The timeline
  only shades the trimmed range.
- Use **Start = playhead** and **End = playhead** in the inspector for exact placement.
- The ruler remains reachable even when element bars fill the lanes below it.
- Zoom the timeline from 1× to 32× with the `−` / `+` buttons in the timeline header or with
  Ctrl/Cmd + wheel. The playhead stays centered and the ruler picks finer steps as the visible span
  shrinks.
- Space plays and pauses. Arrow keys step one second.

### Aligning elements

The element sidebar exposes compact alignment actions on hover or on the selected row. Hovering a
row also highlights the matching bar in the timeline and scrolls it into view.

| Action | Meaning |
| --- | --- |
| Playhead start | Move the start to the playhead; the element keeps its length |
| Playhead end | Set the end to the playhead; the start stays and the length changes |
| S→S / S→E | Link the start to the selected element's start / end; the length is kept |
| E→S / E→E | Link the end to the selected element's start / end; the length changes |

Aligning a start is a **move**: the end shifts by the same amount, so the duration is unchanged. If
the element would run past the end of the timeline, the start stops early so the whole length still
fits. Aligning an end is a **trim**: the start stays and the duration changes. The **Duration**
field is the explicit trim path and moves the end; it is disabled while the end is linked.

The selected element is the reference, and alignment actions do not change the selection. The four
reference actions cover start-to-start, start-to-end, end-to-start and end-to-end. For a speed range,
the editor searches the source boundary whose measured output edge lands on the requested time, then
applies it through the normal speed update path. A start alignment also shifts the speed end so the
range keeps its source length; an end alignment trims it. A plain output-to-source conversion would
be wrong there: changing the segment rewrites the mapping that produced the playhead. The output
timeline and the overlays after the range shift correctly. Freezes and placeholders map the requested
edge back to their source moment; an end alignment changes their duration instead of their position.

Reference alignment on annotations, zoom segments and cut outs creates a persistent link. A linked
edge is driven by its reference: its inspector input is disabled, and it follows the reference after
later changes. A start link keeps the follower's length while it moves; an end link keeps the start
and changes the length. Other edges stay editable. Cut outs, annotations and zoom segments are the
only link followers, because moving a time effect would change every mapping. A speed range, freeze
or placeholder can be a link target but is aligned once when it is the follower. The row shows an
unlink badge; deleting the reference drops the link.

A link is rejected when it would make the follower cross its other edge or the timeline end. Start
must always stay before end; an impossible option is disabled in the sidebar and explains why in its
tooltip. The same rule is applied when a new link is committed, so a stale render cannot slip an
invalid link through.

The link type is:

```json
{ "id": "l1", "followerId": "annotation-b", "followerEdge": "start",
  "targetId": "annotation-a", "targetEdge": "start" }
```

Links are normalized and resolved after loading and after every project change. A bounded number of
passes resolves chains; links with a missing target are dropped. The speed boundary search lives in
`web/src/lib/editor/align.ts`; link resolution lives in `web/src/lib/project.ts`.

Changing an annotation's start or end never makes it shorter than 200 ms in the editor. The
normalizer rejects ranges that have no positive duration after clamping.

### Number fields

Numeric fields accept typed values, Arrow Up/Down, and Ctrl/Cmd + wheel. The wheel and arrow steps
commit immediately through the same `change` path, so the project and the timeline update. Shift
multiplies the step by ten.

### Autosave and history

- Edits are saved 650 ms after the last change with a debounced `PUT`.
- The toolbar shows `Saved`, `Saving…`, `Unsaved`, or `Save failed`.
- Undo and redo are `Ctrl+Z` and `Ctrl+Shift+Z`.
- History keeps up to 80 snapshots. Rapid changes within 350 ms are coalesced into one snapshot to
  avoid one undo step per pixel of a drag.

The editor starts a save when an export begins. The canvas pass uses the in-memory project
directly, so the export matches the visible state even if the save request is still in flight.

## Trim and output duration

`trim.startMs` and `trim.endMs` select the exported range in output time. The editor length label
and export duration follow this range.

The output timeline length is computed from the source duration plus freezes and placeholders,
divided by speed ranges. A trim range cannot extend past that output duration. A generated voiceover
line that outlasts the video content derives an implicit held-frame tail and extends the effective
output and trim end so the full audio is audible; the stored project keeps no such hold.

## Crop

Crop removes fractions from each edge:

- Each edge is limited to 45% of the source dimension.
- Top plus bottom, and left plus right, are limited to 90% combined.
- The visible body aspect determines the preview and the no-frame export aspect.

When crop changes, the editor remaps existing annotations and zoom focus into the new visible body:

- Normalized positions are transformed by the old and new visible rectangles.
- Text and ring sizes scale with the height ratio so they keep their visual proportion.
- This prevents annotations from jumping to the wrong place after trimming an edge.

The raw media is not cropped. Crop is applied while rendering the scene.

## Frame and background

Frame settings are baked into the preview and export, not into the raw take.

| Field | Meaning |
| --- | --- |
| `enabled` | Whether the video is inset on a background |
| `aspect` | `auto`, `16:9`, `9:16`, `4:3`, `3:2`, `1:1`, or `21:9` |
| `background` | Solid color or linear gradient |
| `color`, `color2` | Background colors |
| `padding` | Inset as a fraction of the output canvas |
| `radius` | Corner radius as a fraction of output height |
| `chrome` | `none`, `mac`, `windows`, or `minimal` |
| `shadow` | Drop shadow behind the window |
| `title` | Text in artificial window chrome |

`frame.aspect = auto` follows the cropped video aspect. A fixed aspect extends the outer canvas
around the cropped video; the video keeps its own aspect inside. The frame layout is computed in
`web/src/lib/editor/frame.ts`.

The window corner radius starts at 0.005 of output height, which is about 5 px at 1080p.

## 3D window view

The tilt is a timed `view3d` annotation in `project.annotations`, not a project-wide switch. It is
autosaved, participates in undo/redo, appears in the timeline and the element list, and supports
selection, deletion, timing edits and edge links like every other annotation. `+ 3D view` creates
one from the playhead with a 4 s duration and the gentle default tilt: the right-side view
(`-8°` yaw, `4°` pitch), where the window's right edge is the nearer edge. The button is disabled
while there is no timeline, and on a single take while the frame is off.

| Field | Meaning |
| --- | --- |
| `startMs`, `endMs` | The range in output time where the tilt is active |
| `yaw` | Turn around the vertical axis, clamped to `-30..30` degrees |
| `pitch` | Tilt around the horizontal axis, clamped to `-20..20` degrees |
| `enterMs`, `exitMs` | Ramp lengths into and out of the stored angles |

Yaw and pitch ramp from flat (0/0) to the stored angles over `enterMs` after the start, hold, and
ramp back to flat over `exitMs` before the end. Outside every range the render is flat. At the exact
`startMs` and `endMs` the pose is `{ 0, 0 }` but stays active, so the renderer keeps the projected
path across the edges and a flat pose composites 1:1.

Overlapping `view3d` ranges cross-fade instead of snapping. The active ranges are folded in start
order (stable by array index on a tie): each lerps the running pose toward its angles by its own ramp
weight (`min(enter, exit)`). A newer range starts from the pose already on screen and hands back to
the older range as it exits. This matches the zoom fold in `docs/animations-and-zoom.md`. A pose with
zero angles renders flat, but the annotation stays in place.

The whole window layer is tilted together: video body, chrome, shadow, border and the annotations
inside it. Only that layer is projected and composited back with a 3x3 homography; the frame
background is painted flat and never projected. The projection helper lives in
`web/src/lib/editor/view3d.ts`. Canvas 2D has no perspective transform, so `view3d-webgl.ts`
composites the layer in one projective WebGL pass: a single fullscreen triangle samples the prepared
layer through the inverse homography once per output pixel, so there is no per-strip seam. The
layer is uploaded as a premultiplied texture and written without blending. If WebGL is unavailable
the layer falls back to a Canvas 2D strip warp, clipped per strip to the projection of its sampled
source rectangle so a slanted edge is not cut by an axis-aligned band.

For a single take the effect is available only while `frame.enabled` is true. The annotation can
still exist and stays inert while the frame is off. A composition always applies the active pose to
the composition content plane; the per-clip background stays flat.

The inspector shows Turn (yaw) and Tilt (pitch) sliders, Subtle (-8/4) and Steep (-22/12) presets,
both looking from the right, and the generic Start, End, Duration, Enter time and Exit time fields;
there the enter and exit times are the ramp lengths. The `view3d` annotation is a controller, not a drawable element: it has no
bounding box, handles or hit target, and the pointer mapping still inverse-projects input for every
spatial annotation on the tilted window.

## Annotations

Annotations are normalized and clamped in `web/src/lib/project.ts`.

| Type | Fields | Notes |
| --- | --- | --- |
| `text` | text, position, font, size, color, enter, stagger, staggerMs, backdrop, align | Can be a voiceover line |
| `line` | two points, color, width | Hand-drawn double stroke |
| `arrow` | two points, color, width | Line plus a clean arrowhead |
| `rect` | two points, color, width, fill | Hand-drawn box |
| `ellipse` | two points, color, width, fill | Hand-drawn circle |
| `ring` | center, radius, color, width | Manual click ring |
| `redact` | rectangle or ellipse, blur or pixelate, strength, softness | Applied to the video before other annotations |
| `highlight` | rectangle, color, opacity | Hand-drawn marker strokes behind text and shapes |
| `view3d` | yaw, pitch, enter/exit ramp | Timed tilt of the framed window; never drawn as a shape |

Text is limited to 2000 characters. The bundled fonts are loaded from `@fontsource` and grouped into
handwriting, sans, serif, mono, and display families.

Every annotation also stores `enterMs` and `exitMs` (80–4000 ms, defaults 650/380 ms) for its entry
and exit motion. See [Animations and zoom](animations-and-zoom.md).

Drawing order in the scene:

1. Video, cropped and fitted into the framed body.
2. Redactions.
3. Highlighter washes.
4. Text, shapes, and rings.

The order matters: a redaction hides the video but remains below labels and highlights, so a caption
stays readable over a blurred area. Redactions use the already-rendered canvas as their source, then
mask the blurred or pixelated result back into the frame.

## Time effects

### Freeze (`holds`)

A freeze holds the current source frame for a duration. Text, shapes, and zoom continue to animate
over the held frame. The source video resumes at the same moment when the freeze ends.

### Placeholder

A placeholder inserts pure frame background for a duration. The source video waits on the same
moment, then continues. There is no transition and no retained video frame. Annotations stay on the
output timeline while the placeholder runs, so text, shapes, and rings can be placed inside it and
are rendered over the background in the preview and the export. They use the same body geometry and
zoom as the surrounding video.

### Speed (`speeds`)

Speed segments run from `0.1×` to `10×`. Each segment has a ramp at both ends, defaulting to 600 ms
and capped at 4000 ms. The ramp is editable in the inspector. The output timeline and trim range
update to match the new duration.

### Cut out

A cut out marks an output-time range that the export should remove. It does not change the preview,
the timeline length, or the trim range. The export joins the remaining ranges with a hard cut.

Cut outs require ffmpeg on the server. Without ffmpeg, the file can still be exported, but the cut
out markers cannot be applied.

### How time effects remap overlays

Freeze, placeholder, and speed edits all change the source-to-output mapping. When one is added,
changed, or deleted, every output-time overlay is remapped exactly: its edges are converted from old
output time to source time and back to new output time. The part of an overlay inside the effect
scales with it and the edge moves, but the overlay's own animation times (`enterMs`, `exitMs`,
`staggerMs`) and a zoom segment's `rampMs` stay absolute. A 10 s project with an annotation at
`1–9.5 s` and a new 2x speed range on `0–2 s` remaps the annotation to `0.5–8.5 s`; an annotation at
`8–9 s` remaps to `7–8 s`. The same remap applies to annotations (including `view3d`), zoom segments,
cut outs, and the trim range. Holds, placeholders, speeds, and links are not remapped; links are
re-resolved after the remap so a moved follower or target cannot keep a stale edge.

A generated voiceover line is the exception: only its start is remapped, its `voiceDurationMs` is
kept, and its end follows `max(startMs + 200, startMs + voiceDurationMs)`. If its audio outlasts the
video content, an implicit freeze extends the effective output with a held last frame. The implicit
hold is derived at runtime, is never written to project JSON, and is not a selectable timeline bar.
The composition `edit` layer uses the same remap and the same derived tail. See
[ADR 0009](../adr/0009-time-effects-remap-overlay-edges.md). The remap lives in
`web/src/lib/editor/remap.ts`; the implicit tail lives in `web/src/lib/editor/voiceover-tail.ts`.

## Timeline packing

`web/src/lib/editor/timeline.ts` sorts timeline entries by start time and places each on the first
free lane. Overlapping items therefore become separate rows instead of covering each other.

Entries include:

- Freezes
- Speed ranges
- Placeholders
- Cut outs
- Zooms
- Annotations

The row count grows with the densest overlap. The panel is sized so about eight lanes fit without
scrolling; more lanes scroll vertically. The bars are very slim: 3 px high with a 6 px row pitch,
plus an invisible hit area for selection. The vertical grid spans the whole lower area at all times,
even where no bar is packed, so the time axis stays readable. The timeline is a visualization and a
seek surface, not a drag surface. The ruler is sticky and rendered separately from the lanes. At a
zoom above 1× the inner track is wider than the viewport and scrolls horizontally; the ruler tick
density follows the visible span.

## Preview playback

Playback is driven by `requestAnimationFrame`:

1. The playhead advances by wall-clock delta, clamped to 120 ms to avoid huge jumps after a stall.
2. The video is synchronized to `sourceTimeAt(timeMap, playhead)`.
3. Speed ranges set `video.playbackRate`.
4. Freezes and placeholders pause the source video.
5. Voiceover audio is synchronized to the same output time.
6. The canvas is redrawn.

When the playhead reaches the trim end, playback pauses at the end.

If the browser cannot seek or decode a frame, the renderer keeps the last good video frame so the
preview does not flash the background while scrubbing.

## Related documents

- [Animations and zoom](animations-and-zoom.md)
- [Export](export.md)
- [Compositions](compositions.md)
- [Voiceover](voiceover.md)
- [API and data](api-and-data.md)
