# Recording

Roughcast records video only. The browser captures a window, monitor, or browser tab with
`navigator.mediaDevices.getDisplayMedia({ video, audio: false })`, encodes WebM in the page, and
uploads the bytes in order to the local server. Nothing is sent to a remote service.

## Recording flow

1. Open **Record** and choose quality, frame rate, countdown, bitrate preset, and capture engine.
2. Click **Choose source & record** and select a window (recommended) or monitor in the browser
   picker.
3. The browser opens the capture stream and reserves a take with `POST /api/v1/takes`. The server
   assigns a ULID and creates `takes/<ulid>/chunks/`.
4. During the countdown the preview is already visible. This is useful for monitor captures: the
   user can switch to the application that should be recorded.
5. Recording starts. The browser encodes frames, queues chunks, and uploads them sequentially.
6. On stop, the browser drains the queue, captures a poster, and calls
   `POST /api/v1/takes/{id}/complete`.
7. The server concatenates the chunks, writes the media file, patches the WebM duration when
   possible, and marks the take `ready`.

The take is reserved before the first chunk so a crash still leaves a visible library row.

## Capture settings

The recorder exposes these options:

| Option | Values | Notes |
| --- | --- | --- |
| Quality | 1080p, 1440p, native | Limits the requested track size. Native leaves the request unconstrained. |
| Frame rate | 30, 60 | Requested as `frameRate.ideal` and capped at `frameRate.max`. |
| Countdown | off, 3, 5, 10 seconds | The stream opens before the countdown, so the preview and source stay stable. |
| Bitrate | Standard, High, Maximum | Applies to the Compatible engine. Master uses its own near-lossless target. |
| Engine | Auto (Master), Master (WebCodecs), Compatible (MediaRecorder) | Auto falls back to Compatible when WebCodecs encoding is unavailable. |

The video dimensions come from the captured `<video>` element (`videoWidth` and `videoHeight`); the
track settings are not used. Track settings can report the requested constraint size while the
selected window has a different actual aspect. This is why a square window remains square even when
the track metadata claims 16:9.

The capture track uses `contentHint = "text"`, which asks the encoder to preserve text and line
detail. The encoder can ignore this hint.

## Capture engines

### Compatible: MediaRecorder

`MediaRecorder` records the display stream directly. The preferred MIME types are:

1. `video/webm;codecs=vp9`
2. `video/webm;codecs=vp8`
3. `video/webm`

The recorder calls `recorder.start(2000)`, so the browser emits a data chunk roughly every two
seconds. Each chunk is pushed to the upload queue.

Bitrate is computed from the requested output size and frame rate:

| Preset | Bits per pixel | Approximate rate at 1920×1080, 30 fps |
| --- | --- | --- |
| Standard | 0.2 | 12.4 Mbps |
| High | 0.4 | 24.9 Mbps |
| Maximum | 0.8 | 49.8 Mbps |

The result is clamped to 8–120 Mbps. These are capture targets; the encoder may use less than the
full rate for static content.

### Master: WebCodecs

The Master engine bypasses `MediaRecorder` and writes the WebM container in the page:

1. `MediaStreamTrackProcessor` exposes the video track as a stream of `VideoFrame` objects.
2. Each frame is drawn onto a canvas at the capture size.
3. A 128×72 downsample is hashed to detect duplicate frames.
4. Non-duplicate frames are added to a `CanvasSource` from `mediabunny`.
5. `Output` with a `WebMOutputFormat` writes an append-only byte stream.
6. The byte stream is converted to blobs and queued exactly like MediaRecorder chunks.

Codec selection is attempted in this order:

- At 30 fps or below: AV1, then VP9.
- Above 30 fps: VP9, then AV1.

The target bitrate is one bit per pixel per frame, clamped to 40–300 Mbps. That is roughly 62 Mbps
at 1080p30 and produces larger files than the Compatible presets. The benefit is fewer visible
compression artifacts on text-heavy screens.

Duplicate frames are skipped, but a keyframe is forced at least every two seconds. Skipping a frame
does not shorten the recording: the next encoded frame's timestamp covers the held duration.
Pausing ignores arriving frames and resets the timestamp base on resume, so paused time is not
added to the output.

## Upload protocol

The browser uploads chunks one at a time to preserve order. Uploads are sequential because the
server appends by sequence number and the final file is a concatenation of those chunks.

- Endpoint: `PUT /api/v1/takes/{id}/chunks/{seq}`
- Body: raw bytes with `Content-Type: application/octet-stream`
- Server limit: 64 MiB per chunk by default (`maxChunkBytes`)
- Storage: a temporary file is written and synced, then renamed to `chunks/<seq>.part`
- Idempotency: re-uploading the same sequence replaces the previous chunk

A failed upload is retried three times with a short linear backoff. If all attempts fail, the
uploader stops, keeps the browser-side blobs, and shows the local download action. The take stays in
`recording` state until the user completes or recovers it.

Chunks are written eagerly because Chrome may throttle a background recorder tab. Keeping the tab
open is still recommended for long takes.

## Pause and resume

The recorder supports pause and resume through the same control channel as stop.

- **MediaRecorder:** calls `pause()` and `resume()` on the browser recorder.
- **WebCodecs:** ignores frames while paused, then resets the frame timestamp base on resume.
- Elapsed time excludes paused intervals in both engines.

## Completion

On stop, the browser:

1. Stops the capture tracks.
2. Waits for the upload queue to drain.
3. Draws a 640-pixel-wide JPEG poster from the captured canvas or video.
4. Uploads the poster with `PUT /api/v1/takes/{id}/poster`.
5. Calls `POST /api/v1/takes/{id}/complete` with MIME type, width, height, frame rate, and duration.

The server then:

1. Reads every `*.part` file in the chunk directory in lexical sequence order.
2. Concatenates them into a temporary file in the take directory.
3. Renames the temporary file to `raw.webm` or `raw.mp4`.
4. Removes the chunk directory.
5. Patches the WebM `Duration` header when the MIME type is WebM and a duration is known.
6. Stores size, dimensions, frame rate, duration, and status `ready`.

The duration patch is native Go code in `internal/webm`. It does not require ffmpeg. Players such as
VLC can therefore show a length even though the browser streamed the file without a duration.

## Recovery

A take can be left in `recording` when the tab closes, the server stops, or the network path to the
server disappears.

- On startup, `Store.Recover` finds every take with status `recording`.
- If chunks exist, they are finalized and the take becomes `partial`.
- If no chunks exist, the take becomes `failed` but stays visible in the library.
- The Library and Player also expose a **Recover** action that calls
  `POST /api/v1/takes/{id}/finalize` for a specific take.

A partial take contains only the chunks that reached disk. The tail may be missing. The raw media is
still playable if the WebM stream contains a usable initialization segment.

## Stop shortcut and control channel

The control CLI reads `control.json` and `control.token` from the data directory and posts a command
to the running server. The server broadcasts the command over Server-Sent Events to every connected
recording tab.

```bash
roughcast ctl stop
roughcast ctl pause
roughcast ctl resume
```

The tray sends the same stop command in-process. This matters for monitor recordings: switching
back to the Roughcast tab would otherwise be captured in the video.

The SSE endpoint sends a `ready` event on connect, `command` events for commands, and a comment
ping every 20 seconds. Slow subscribers are skipped; a recorder that cannot keep up with a stop
command is already unhealthy, and blocking the CLI would not help.

## Recording limits

- No microphone, system audio, or camera. The only audio Roughcast can produce is generated TTS
  voiceover in the editor.
- The system cursor is part of the captured pixels. A browser cannot remove or restyle it.
- Automatic click detection is not possible with browser-only screen capture. Click rings are
  placed manually.
- Wayland window capture can freeze or go black for occluded windows. Recording a monitor is the
  fallback.
- The raw capture is compressed. Export quality cannot recover detail that was already lost during
  recording.

## Related documents

- [Architecture](architecture.md)
- [Editor and timeline](editor-and-timeline.md)
- [API and data](api-and-data.md)
- [Troubleshooting](troubleshooting.md)
