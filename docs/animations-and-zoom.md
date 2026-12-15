# Animations and zoom

All motion in Roughcast is a pure function of output time. There is no keyframe engine and no
persisted animation state: given a project and a playhead position, the renderer computes the same
frame every time. Preview, scrubbing, and export all call the same drawing code.

The main implementation files are:

- `web/src/lib/editor/render.ts` for annotation effects and draw order.
- `web/src/lib/editor/frame.ts` for frame layout and the zoom transform.
- `web/src/lib/project.ts` for `activeZoom()` and normalization.
- `web/src/lib/editor/time.ts` for source-to-output time mapping.

## Common timing

Annotations become active when `startMs <= time <= endMs`.

The default entry and exit timings are:

| Phase | Duration | Easing |
| --- | --- | --- |
| Entry | 650 ms (`DEFAULT_ENTER_MS`) | Smoothstep |
| Exit | 380 ms (`DEFAULT_EXIT_MS`) | Smoothstep |

The defaults are deliberately unhurried. Every annotation also stores an optional `enterMs` and
`exitMs`, normalized to 80–4000 ms and edited in the inspector as **Enter time** and **Exit time**.
A missing value uses the default, so older projects load unchanged and still become calmer. Text
annotations with word stagger add an optional `staggerMs` spread (0 = automatic); see below.

The opacity is `min(enter, exit)`, so an annotation fades in at the start and out at the end. Some
effects use the entry duration for their own motion (word stagger, highlighter, redaction, click
ring), but the exit fade remains the common path unless noted.

Because effects use the output timeline, they continue over freezes and placeholders and are
unaffected by speed changes. The source video is synchronized separately.

Animation flanks are absolute. Adding, changing, or deleting a freeze, placeholder, or speed range
remaps an element's `startMs` and `endMs` through the time map, but `enterMs`, `exitMs`, `staggerMs`,
and a zoom segment's `rampMs` are never scaled. A range that straddles a 2x speed range therefore
gets shorter by the overlapping part while its 650 ms entry and 380 ms exit stay 650 ms and 380 ms.
See [ADR 0009](../adr/0009-time-effects-remap-overlay-edges.md).

## Text

The renderer first measures the wrapped text block: line breaks, line height, block size, alignment,
and backdrop padding. That same layout is used for drawing and for the editor selection handle.

### Entry effects

| Effect | Motion |
| --- | --- |
| `fade` | Alpha only |
| `rise` | Starts `0.26 × font size` below its final position |
| `pop` | Scales from `0.96` to `1.0` |
| `bounce` | Scales up to `1.06` at mid-animation and rises `0.09 × font size` |
| `blur` | Blur starts at `0.10 × font size` and reaches zero |
| `wipe` | Content is revealed by a horizontal clip |
| `slide-left` | Starts `1.1 × font size` to the right |
| `slide-right` | Starts `1.1 × font size` to the left |
| `zoom-in` | Scales from `0.84` to `1.0` |
| `typewriter` | Reveals a growing number of characters |

Scale effects transform around the text block center, so the text does not drift away from its
anchor.

### Word stagger

When `stagger` is enabled, each word enters separately instead of the whole block. The timing is
computed to fit the available range:

```text
available = endMs - startMs - exitMs
riseMs    = min(round(clamp(enterMs × 0.55, 120, 360)), max(80, available))
maxDelay  = max(0, (available - riseMs) / (wordCount - 1))
wanted    = staggerMs > 0 ? staggerMs / (wordCount - 1) : 95
delayMs   = max(0, min(wanted, maxDelay))
```

Each word starts `wordIndex × delayMs` later and uses the selected effect for `riseMs`. This keeps
the last word from being cut off by the exit fade. A backdrop, if enabled, appears first as one
block.

The inspector exposes **Stagger spread** in seconds. `0` keeps the automatic step (capped at 95 ms);
a positive value is the time from the first word start to the last word start and is clamped so the
last word still finishes before the exit. The field is hidden for the typewriter effect, which is
already character-by-character.

### Exit

Text exits by fading over its `exitMs`. Transform effects are not replayed in reverse; the block
fades from its settled position.

## Shapes and scribbles

Lines, arrows, boxes, and circles use a deterministic hand-drawn renderer in
`web/src/lib/editor/rough.ts`.

### Entry effects

- **`draw` (default):** the stroke is revealed along its actual path length. A line grows from
  start to end, a rectangle draws edge by edge around its perimeter, and an ellipse traces its
  circumference. Arrowheads appear only in the last 20% of the entry.
- **`fade`:** alpha only.
- **`pop`:** scales from `0.9` to `1.0` around the shape center.

Filled shapes reveal their fill gradually during the draw animation. The fill is intentionally soft
(about 12% opacity for rectangles and 10% for ellipses).

### Hand-drawn stability

Every shape has two slightly offset strokes. The jitter is generated from a seeded random function
using the annotation ID, so the wobble is identical on every frame and in the export. It is not
random noise that changes 30 times per second.

The arrowhead is drawn as one clean pass instead of a jittered double stroke, because a short
doubled stroke turns into an unreadable scribble.

### Exit

Shapes fade with their `exitMs`. The draw-on effect does not retract.

## Click rings

A click ring expands over its `enterMs` (650 ms by default) with a cubic ease-out:

```text
progress = clamp(age / enterMs, 0, 1)
eased    = 1 - (1 - progress)^3
radius   = targetRadius × (0.25 + 0.75 × eased)
```

The stroke fades to about 8% of its original opacity by the end of the expansion. A small center dot
remains, which makes the ring read as a cursor click rather than a permanent circle.

## Highlighter

A highlighter area is rendered as two marker strokes per text row. Rows are spaced to match a text
line height, and the marker band has a seeded irregular edge.

- Paint-on duration: the annotation's `enterMs` (650 ms by default) across all strokes.
- Strokes start sequentially, so the marker appears to move down the area.
- The first stroke of a row moves left to right; the second moves right to left.
- Exit fade: the annotation's `exitMs`.

The highlighter is drawn behind text and shapes so labels stay readable.

## Redactions

A redaction is not an entry animation in the decorative sense, but it fades in and out:

- Fade-in: the annotation's `enterMs`.
- Fade-out: the annotation's `exitMs`.
- Blur or pixelate strength is scaled to the output size.
- Feathering uses a blurred mask.

The redaction pipeline samples the current canvas, applies blur or a downsample/upscale pixelation,
builds a mask from the rectangle or ellipse, and composites the result back. It runs before text,
shapes, rings, and highlighter.

## Zoom segments

A zoom segment has:

| Field | Meaning |
| --- | --- |
| `startMs`, `endMs` | Output-time range |
| `scale` | Target scale, normalized to `1..3` |
| `x`, `y` | Focus position in the framed body, normalized to `0..1` |
| `ease` | `inOut`, `linear`, `in`, or `out` |
| `rampMs` | Ramp duration, normalized to `0..4000`, default `600` |

`activeZoom()` folds every segment that contains the playhead in start order (stable by array index
on a tie). Overlapping zoom segments cross-fade: each folds the running state toward its target by
its own eased ramp weight, so a newer segment starts from the zoom already on screen and hands back
to the older segment as it exits. A single segment still ramps from the identity state.

### Ramps

Zoom does not snap on and off. It ramps in and out over:

```text
ramp = min(rampMs, segmentLength / 2)
```

Outside the ramps, the target is fully applied. Inside a ramp, progress runs from 0 to 1. The
inspector exposes the ramp as **Ramp** in seconds; a longer ramp makes the camera move calmer and a
short ramp makes it more immediate.

### Easing

| Ease | Formula |
| --- | --- |
| `inOut` | `smoothstep(t)` |
| `linear` | `t` |
| `in` | `t²` |
| `out` | `1 - (1 - t)²` |

A single segment interpolates scale and focus from the identity state; overlapping segments fold
from the state already on screen:

```text
scale = 1 + (targetScale - 1) × eased
x     = 0.5 + (targetX - 0.5) × eased
y     = 0.5 + (targetY - 0.5) × eased
```

The identity focus is the center (`0.5, 0.5`), so a zoom always starts from a centered camera and
moves toward the selected point.

### What the transform does

`zoomTransform()` in `web/src/lib/editor/frame.ts` computes a scale and translation that:

1. Moves the focus point toward the center of the framed body.
2. Keeps every outer window edge at or outside its original position.
3. Never allows the background border to grow.

The translation is clamped to the window bounds:

```text
focusX = body.x + x × body.width
focusY = body.y + y × body.height
center = body center

translateX = clamp(centerX - scale × focusX,
                   -grow × (window.x + window.width),
                   -grow × window.x)
```

The same clamp is applied vertically. As a result, a zoom near an edge cannot expose empty space
outside the window.

The transform is applied before drawing the window, chrome, shadow, video, and annotations. This
means a zoom pushes in on the whole framed object, not just the video pixels. The outer background
is drawn first and stays fixed, so its visible border can only shrink as the window grows.

### Focus picking

The inspector can enter focus-pick mode. Clicking the frame sets the zoom's `x` and `y` from the
framed body coordinates. The values remain valid after crop changes because crop remaps annotation
positions and zoom focus into the new visible body.

### Zoom in compositions

A composition applies zoom around the composition content box:

- The full output canvas acts as the window.
- The content rectangle (the native clip area plus any frame aspect extension) acts as the body.
- The active clip, its background, chrome, and the composition-level annotations all receive the
  same transform.

This keeps text and shapes attached to the content while the camera pushes in.

### Render order with the 3D window view

The 3D view is an extra step in the same render path, not a second renderer. The order is:

1. The frame background is painted flat on the output canvas.
2. The window layer — shadow, window clip, video body, annotations, chrome and border — is drawn
   into a transparent offscreen canvas with the normal zoom transform.
3. The offscreen layer is sized to the intersection of the inverse-projected output and the
   zoomed window/shadow bounds, not to the output rectangle. The homography maps an output-sized
   layer boundary inward, which would cut an edge zoom before the projection and leave a flat
   strip; sizing from the inverse projection keeps an edge zoom filling to the outer edge. The
   projection matrix is translated by the layer origin when compositing.
4. The layer is composited through the plane homography from the active `view3d` annotation
   (`activeView3D()` in `web/src/lib/project.ts`) in one projective WebGL pass, not per strip. At a
   flat pose the prepared layer is drawn 1:1 at its origin with no warp, so a range's flat edge
   produces the same pixels as the direct flat path.
5. The flat background outside the projected layer stays untouched.

Annotations are drawn into the layer *before* the projection, so text, shapes, redactions and the
highlighter ride the window plane. Zoom is applied in flat space before the projection. The plane
projection is built from the unzoomed window, so auto-fit never cancels the zoom. The fit uses the
flat plane as its reference: the 2% margin of the smaller output dimension is headroom for the
perspective expansion beyond the flat plane and never insets the flat plane itself. A zero pose is
therefore the exact identity and the first tilted frame does not step in size. A zoomed window may
still extend past the output exactly as it does without 3D, and the layer covers the preimage of the
output so the zoom reaches the edge. On a placeholder the window is absent, the background stays
flat, and the annotation layer is projected with the same plane.

The warp is a single projective pass because Canvas 2D has no projective transform. The prepared
layer is uploaded as a premultiplied texture and one fullscreen triangle samples it through the
inverse homography once per output pixel: fragments whose homogeneous component is not positive or
whose preimage leaves the layer are discarded. One sample per output pixel is what removes the
vertical stripes a per-strip affine approximation produces, especially on the semi-transparent
shadow and border. The scene itself stays Canvas 2D; the warp only projects the already-rendered
layer. `view3d-webgl.ts` owns the lazy context, program and texture, and `compositePreparedLayer` in
`frame.ts` composites the layer: flat 1:1 blit first, then the GPU warp, then the strip fallback.

The Canvas 2D strip warp remains the degradation path when WebGL is unavailable, the context is
lost, or the layer exceeds `MAX_TEXTURE_SIZE`. Each strip is clipped to the projection of its
sampled source rectangle and the 0.5 px source halo makes adjacent clip quads overlap, which hides
the antialiased seam but can leave a faint line on the semi-transparent shadow and border. The
projection helper and its strip compositor are unit-tested in `view3d.test.ts`, including a coverage
invariant that unprojects sampled output points and asserts every point inside the prepared layer is
covered by a strip's clip quad and source range. That invariant keeps the fallback honest; it is not
a proof that the primary warp is seamless.

## Preview and export consistency

`renderFrame()` and `renderCompositionTimelineFrame()` are used by both the editor preview and the
export recorder. The export drives the same function with an output timestamp derived from the wall
clock and the trim range.

The only differences are:

- The export canvas is sized for the chosen output dimensions.
- The export captures the canvas stream into a new WebM.
- The export cannot render while the tab is throttled or hidden.

There is no second animation implementation for export.

## Related documents

- [Editor and timeline](editor-and-timeline.md)
- [Export](export.md)
- [Compositions](compositions.md)
