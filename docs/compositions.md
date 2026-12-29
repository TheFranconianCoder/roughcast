# Compositions

A composition is a library item that references several finished recordings and plays them in
order. It does not copy or rewrite the source media. The source takes keep their own project files,
and a composition stores its own clip list and edit layer.

## Creating a composition

1. Open the Library.
2. Select two or more recordings. The selection order becomes the clip order, and the cards show
   their position numbers.
3. Click **Combine into composition**.

The client posts the ordered take IDs to `POST /api/v1/compositions`. The server:

- Requires every source to be a `take`, not another composition.
- Requires every source to be `ready` or `partial`.
- Requires a known video size.
- Limits a composition to 64 clips.
- Creates a new row with `kind = composition`, `status = ready`, and `source = composition`.
- Builds the initial clip list.
- Copies the first clip's poster when one exists.
- Stores the composition project in `project_json`.

The library card shows the composition kind, the combined duration, and that copied poster.

## Stored model

The composition project has three parts:

```json
{
  "version": 1,
  "clips": [
    {
      "id": "clip-ulid",
      "takeId": "source-take-ulid",
      "trim": { "startMs": 0, "endMs": 12000 },
      "crop": { "top": 0, "right": 0, "bottom": 0, "left": 0 },
      "frame": {
        "background": "sample",
        "color": "",
        "color2": "#24140f",
        "chrome": "none",
        "padding": 0,
        "radius": 0.005,
        "shadow": true,
        "title": "Recording title"
      }
    }
  ],
  "aspect": "auto",
  "edit": {
    "version": 1,
    "trim": { "startMs": 0, "endMs": 0 },
    "crop": { "top": 0, "right": 0, "bottom": 0, "left": 0 },
    "zoom": [],
    "annotations": [],
    "frame": {},
    "time": { "holds": [], "speeds": [], "placeholders": [], "cutouts": [] }
  }
}
```

`clips` and `aspect` belong to the composition. `edit` is the same edit layer a single take uses
and applies to the whole composition timeline.

Saving a composition also updates the derived metadata used by the library:

- Outer width and height
- Combined duration
- Updated timestamp

The server validates that the project is an object, has at least one clip, has no empty trims, has a
known aspect, and stays within 16,384 pixels and 24 hours.

## Timeline and playback

The composition timeline is the ordered list of clips with usable source metadata. A clip with a
missing source or an empty trim is skipped in playback, but remains in the saved clip list until the
user removes it.

Each clip contributes:

```text
clipDuration = clip.trim.endMs - clip.trim.startMs
clipStart    = sum of previous clip durations
clipEnd      = clipStart + clipDuration
```

The editor maps an output-time position to:

1. The active clip (`compositionAt`).
2. The source time within that clip's trim (`compositionSourceTime`).
3. The composition-level edit layer, including zoom, annotations, freezes, speeds, placeholders, and
   cut outs.

Only the active clip's video element plays. The other videos are paused. This keeps memory and
decoder load manageable and prevents audio or timing drift from inactive sources.

## Canvas size

The composition content size is the bounding box of the cropped clips:

- Width: the widest cropped recording.
- Height: the tallest cropped recording.
- Both dimensions are rounded to even numbers.

Clips are never upscaled. A smaller recording keeps its native pixel size and sits centered on its
own background. A clip is only scaled down when padding or chrome would push it past the available
canvas.

`aspect = auto` keeps that native content size. A fixed aspect (`16:9`, `9:16`, `4:3`, `3:2`, `1:1`,
or `21:9`) extends the outer canvas around the content. Annotations and zoom stay attached to the
content rectangle, not to the extended background.

The `Size` control offers:

- `1080p`: fit the composition into a 1920×1080 box.
- `Native`: use the native composition size.

## 3D window view

A composition stores the tilt as a `view3d` annotation in its edit layer (`edit.annotations`). The
projection plane covers the composition content rectangle; the outer canvas is not projected. The
active clip window and the composition annotations are drawn into one layer and projected together,
while the per-clip background stays flat across the whole canvas. Every clip therefore shares the
same active pose; there are no per-clip angles or per-clip tilt annotations. See
[Animations and zoom](animations-and-zoom.md) for the render order.

## Per-clip layout

Each clip is placed with `compositionLayout()` in `web/src/lib/composition.ts`:

1. Compute the cropped source size.
2. Subtract the clip's padding from the canvas.
3. Size chrome from the clip's own cropped height; do not use the canvas height.
4. Compute a scale that is at most `1`.
5. Center the window and body in the canvas.

The result is:

- A smaller clip looks smaller but still fills a sensible part of the canvas.
- A 540p clip gets a smaller title bar than a 1080p clip.
- Padding is stored per clip as output pixels, so different clips can have different insets.
- Corner radius is stored relative to the clip body height.

Crop and radius controls in the inspector are entered in pixels but stored as normalized values.

## Backgrounds

The default background mode is `sample`.

To sample a clip, the editor:

1. Loads the source in a hidden video element.
2. Seeks to 12%, 37%, 62%, and 87% of the clip's trimmed duration.
3. Downsamples each frame to 32×18 and averages its pixels.
4. Averages the four sample colors.
5. Darkens the result by mixing it 28% toward black.

The sampled color is stored in `frame.color`. The user can resample it, pick a solid color, or use a
gradient with `frame.color2`.

The background is painted across the whole composition canvas before the active clip is drawn. Each
clip therefore carries its own backdrop, even though all clips share one output canvas.

## Window chrome

Chrome is optional per clip:

- `none`
- `mac`
- `windows`
- `minimal`

Chrome height is capped at 10% of the native cropped clip height and at least 12 pixels before the
clip is scaled. The title is stored per clip and can be edited in the inspector.

Chrome is part of the rendered window. It is not the actual operating system window and has no
interactive behavior.

## Editing a composition

The composition opens in the same full-screen editor as a take:

- The left rail lists clips and timeline elements.
- The right inspector edits the selected clip or the selected annotation.
- The timeline shows clips plus the composition-level edit layer.
- Space plays and pauses. Arrow keys step one second.
- The Canvas inspector chooses the outer frame aspect.
- The clip inspector edits trim, crop, padding, radius, background, chrome, shadow, and title.

The composition's `edit` layer supports text, shapes, click rings, zoom, redactions, highlighter,
freezes, speeds, placeholders, and cut outs, exactly like a single take. These effects apply to the
whole composition timeline, not to one clip. Time-effect edits use the same exact overlay remap and
the same derived voiceover freeze as a single take; the remap is not a separate composition path,
and the derived hold is never written to the stored composition JSON.

## Export

Composition export uses the same two-stage pipeline as a take:

1. The browser renders the composition canvas in real time.
2. The local server finishes WebM or MP4.

The browser pass receives:

- The clip timeline and all source video elements.
- The composition edit layer.
- The output dimensions.
- A `contentRect` that maps annotations and zoom to the content area.
- A `paddingScale` so per-clip padding remains proportional when exporting at a different size.

The export switches the active clip as the output time crosses clip boundaries, seeks the new clip,
and keeps the other videos paused. Cut outs are applied by the server exactly as for a take.

## Missing clips

Compositions reference recordings by ID. Deleting a recording does not cascade into the
compositions that used it.

- The library keeps the composition.
- The editor reports the missing clip in the clip list.
- Playback skips it.
- The user can remove the missing clip and save the composition.

A source recording may be deleted for privacy or space; the composition project stays inspectable
and repairable.

## Limits

- At most 64 clips per composition.
- Composition duration is limited to 24 hours when saved.
- A composition can only reference takes, not other compositions.
- A source must be `ready` or `partial` and have a known video size.
- Deleting a composition removes its project and copied poster and leaves the source recordings
  untouched.

## Related documents

- [Editor and timeline](editor-and-timeline.md)
- [Animations and zoom](animations-and-zoom.md)
- [Export](export.md)
- [API and data](api-and-data.md)
