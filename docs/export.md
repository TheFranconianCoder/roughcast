# Export

Export turns the editable project into a new video file. The raw take stays untouched. Roughcast
renders the project in the browser in real time, then asks the local server to finish the file.

The process is deliberately simple:

1. The browser draws the project to an offscreen canvas.
2. `canvas.captureStream()` and `MediaRecorder` record that canvas to WebM.
3. The WebM blob is posted to `POST /api/v1/export`.
4. The server applies cut outs, remuxes or re-encodes, and optionally muxes voiceover audio.
5. The finished file is returned as a download.

## Browser render pass

The export canvas size is computed by `outputDimensions()` in `web/src/lib/project.ts`.

| Size | Behavior |
| --- | --- |
| `1080p` (default) | Fits the project into a 1920×1080 box, preserving the cropped or framed aspect |
| `Native` | Uses the cropped source size and extends the other dimension when a fixed frame aspect is set |

Dimensions are rounded to even numbers for video encoders. A portrait or unusual window keeps its
height under 1080 in `1080p` mode.

The export frame rate is 30 or 60 fps. The browser captures the same canvas that the preview uses,
including:

- Crop and frame layout
- Background, padding, radius, shadow, and window chrome
- Zoom and annotations
- The timed 3D window tilt (a `view3d` annotation), projected by the same renderer as the preview
- Redactions, highlights, text effects, shapes, and rings

The 3D window view is a `view3d` annotation baked into the export because preview and export call
the same canvas renderer. There is no separate projection pass; if the preview shows a tilt at a
given output time, the exported file is produced from those same pixels, and a range outside the
annotation exports flat. Both preview and export composite the prepared window layer through the
same single projective WebGL warp, so a tilted frame has no strip seams in either. When WebGL is
unavailable both fall back to the Canvas 2D strip warp and stay identical to each other.

The browser records at a target bitrate derived from the output size and frame rate:

| Quality | Bits per pixel | Approximate rate at 1920×1080, 30 fps |
| --- | --- | --- |
| Standard | 0.18 | 11.2 Mbps |
| High (default) | 0.35 | 21.8 Mbps |
| Maximum | 0.75 | 46.7 Mbps |

The value is clamped to 8–120 Mbps. This is the bitrate for the intermediate WebM, not necessarily
the final MP4 bitrate.

### Real-time constraints

The render pass runs at wall-clock speed. A ten-second trimmed range takes about ten seconds to
render, even if cut outs will remove most of it. Keep the tab visible and do not throttle it.

The export loop:

1. Seeks the source video to the trim start.
2. Starts the canvas recorder.
3. Advances an output time from `performance.now()`.
4. Synchronizes the video, speed, freezes, and placeholders to that time.
5. Redraws the canvas every animation frame.
6. Stops at the trim end.

If the video stops advancing for more than four seconds, the export fails with a message instead of
producing a stalled file. An export that produces no frames also fails.

## Cut outs

Cut outs are output-time ranges that the server removes after the browser pass. They are passed as a
comma-separated list:

```text
cuts=1200-3400,9000-12500
```

Ranges are clamped to the exported duration, merged when they overlap or touch, and converted into
kept ranges. The server builds a filter graph:

```text
[0:v]trim=start=...:end=...,setpts=PTS-STARTPTS[v0];
[0:v]trim=start=...:end=...,setpts=PTS-STARTPTS[v1];
[v0][v1]concat=n=2:v=1:a=0[cat]
```

If the cut outs remove the entire file, the request fails with `400`.

Cut outs require ffmpeg. Without ffmpeg, the export is still possible, but the cut outs cannot be
applied.

## Formats and server finishing

The server chooses one of four paths based on format, cut outs, and voiceover.

### MP4

MP4 always requires ffmpeg.

- Video: H.264 (`libx264`), `-preset medium`, `-pix_fmt yuv420p`, `-movflags +faststart`
- CRF: `23` for Standard, `20` for High, `17` for Maximum
- Audio: AAC at 160 kbps when a voiceover is present; `-an` otherwise
- Dimensions are rounded to even values with `scale=trunc(iw/2)*2:trunc(ih/2)*2`

MP4 is the default format when ffmpeg is available.

### WebM with cut outs or voiceover

This path re-encodes the video with `libvpx-vp9`:

- CRF: `34` for Standard, `28` for High, `24` for Maximum
- `-b:v 0`, `-row-mt 1`, `-cpu-used 4`
- Audio: Opus at 128 kbps when a voiceover is present

The cut filter and the audio filter are combined in one filter graph.

### WebM without cut outs or voiceover, with ffmpeg

The server remuxes the browser WebM with stream copy:

```text
ffmpeg -i input.webm -map 0:v:0 -c copy -f webm
```

This adds a cue index without re-encoding video. The browser's VP9 stream is preserved.

### WebM without cut outs or voiceover, without ffmpeg

The server patches the WebM duration header natively with `internal/webm`. This produces a playable
WebM with a correct displayed length and requires no external binary.

## Voiceover muxing

If the project contains text annotations marked as voiceover, the editor first creates a voiceover
job:

1. Filter voiceover annotations that overlap the trim range.
2. Convert each annotation to a segment with text, voice, rate, volume, cached `key`, and the
   `offsetMs` hidden by the trim start.
3. Reuse a segment's cached key when the WAV exists, and ask the configured TTS provider for each
   missing or stale line. The server caches WAV files by a provider-scoped content hash.
4. Store a job JSON in the data directory with the WAV path, start time, offset, duration, and
   volume.

The export request then includes the job ID. The server adds each WAV as an ffmpeg input and builds
an audio graph:

- Resample to 48 kHz.
- When an offset is set, skip the trimmed head with `atrim=start=...` and reset timestamps with
  `asetpts=PTS-STARTPTS`, so a line that starts before the trim start keeps the same preview/export
  offset.
- Delay each segment to its output timestamp with `adelay`.
- Apply per-segment volume.
- Mix all segments with `amix`.
- Trim or pad to the exported duration.
- When cut outs exist, split the mixed audio, trim each kept range, and concatenate it to match the
  video cuts.

TTS audio is never speed-adjusted: the graph contains no `atempo`, and the editor never changes the
audio `playbackRate`. Project speed only remaps the voiceover start. The export duration includes the
implicit held-frame tail for voiceover lines longer than the video, so the full audio is audible.

Voiceover export requires ffmpeg, but a live TTS engine is required only for lines that still need
synthesis. A job built from cached keys exports without a key or network. Without ffmpeg, export
stops with a clear error before rendering starts.

## Export errors

Common failures and their causes:

| Message | Cause |
| --- | --- |
| `MP4 export needs ffmpeg on this machine.` | MP4 selected but no ffmpeg |
| `Cut outs need ffmpeg on this machine.` | Cut out markers present but no ffmpeg |
| `Voiceover export needs ffmpeg on this machine.` | Voiceover present but no ffmpeg |
| `The video stopped advancing.` | Tab hidden, throttled, or decoder stalled |
| `The export produced no video frames.` | Canvas capture produced an empty blob |
| `ffmpeg could not create the MP4` | Invalid input, unsupported codec, or disk/tool error |

Temporary input and output files live under the server's temp directory and are removed after the
response.

## Output metadata

Every finished file receives a duration:

- Native WebM: the duration element is patched by `internal/webm`.
- ffmpeg WebM/MP4: ffmpeg writes the container metadata.
- The editor still uses the take's recorded `durationMs` for project timing, because browser WebM
  files can report `Infinity`.

## Related documents

- [Animations and zoom](animations-and-zoom.md)
- [Editor and timeline](editor-and-timeline.md)
- [Voiceover](voiceover.md)
- [Troubleshooting](troubleshooting.md)
