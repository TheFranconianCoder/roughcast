# Troubleshooting

Roughcast is intentionally local and small. Most failures are caused by browser capture limits,
missing optional tools, or a tab that was closed or throttled.

## First checks

1. Is the Go server running? Open `http://127.0.0.1:47801/api/v1/health`.
2. Does `GET /api/v1/system` report the expected version, ffmpeg, and TTS status?
3. Is the recording tab still open?
4. Does the data directory have free disk space?
5. If using optional features, are ffmpeg and the TTS engine on `PATH` or passed explicitly?

## Common problems

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| No recording starts | Browser lacks `getDisplayMedia`, or the user canceled the picker | Use current Chrome or Edge; choose a window or monitor |
| Source picker does not appear | Page is not a secure context | Use `http://127.0.0.1:47801` or localhost |
| Recording stops early | Tab closed, browser throttled, or display track ended | Keep the tab visible; recover the take |
| Take stays `recording` | The tab or server stopped before completion | Use **Recover** or restart the server |
| Take is `failed` | No chunk reached the server | The recording cannot be recovered |
| Upload error in the recorder | Server unreachable or chunk rejected | Keep the tab open; download the local copy |
| Export hangs | Tab hidden or throttled; decoder stalled | Keep the tab visible, reduce length, retry |
| MP4 is not offered | ffmpeg not found | Install ffmpeg or pass `--ffmpeg` |
| Cut outs cannot be exported | ffmpeg not available | Install ffmpeg |
| Voiceover is unavailable | No usable local TTS engine or AssemblyAI key | Install eSpeak NG or Piper, or configure AssemblyAI, then check Settings |
| Voiceover export fails | ffmpeg missing | Install ffmpeg |
| Piper is detected but fails | Missing model or model JSON | Pass `--tts-model voice.onnx`; keep `voice.onnx.json` beside it |
| eSpeak fails with missing data | Bundled engine without data path | Pass `--tts-data /path/to/espeak-ng-data` |
| Window capture freezes on Wayland | Occluded window source | Record a monitor instead |
| Faint vertical seams in the 3D view | WebGL unavailable, so the Canvas 2D strip fallback is active | Enable browser hardware acceleration to restore the exact single-pass warp |
| Duration shows `Infinity` | Browser WebM lacks a duration | Roughcast uses take metadata; finished exports are patched |
| PWA opens offline but library is empty | Service worker cached only the shell | Start the local server; API data is not cached |
| Port is already in use | Another Roughcast or service uses `47801` | Use `--addr` or stop the other process |
| Control shortcut does nothing | Server not running, wrong data directory, or missing token | Check `control.json` and `control.token`; pass `--data-dir` if customized |

## Recovering an interrupted take

A take can remain `recording` after a crash or closed tab.

- On restart, the server finalizes `recording` takes automatically.
- If chunks exist, the take becomes `partial`.
- If no chunks exist, the take becomes `failed` and stays in the library.
- The Library and Player also offer **Recover**, which calls
  `POST /api/v1/takes/{id}/finalize`.

A partial take may be missing its tail. If the WebM initialization segment never arrived, the file
may not be playable at all.

## Upload failures

The recorder uploads sequentially and retries each chunk three times. If the retries fail:

- The take remains in `recording`.
- The browser keeps the blobs in memory.
- The recorder offers a local download of the partial WebM.

Download that file before closing the tab. Restarting the server and pressing **Recover** may still
finalize the chunks that reached disk.

## Export failures

Export runs in real time in the browser. It is sensitive to hidden or throttled tabs.

- Keep the Roughcast tab visible.
- Do not minimize the window during the canvas pass.
- Avoid long exports on battery-saver or heavily loaded machines.
- If the video stops advancing for four seconds, export fails with a stall message.
- If the canvas produces no frames, export fails rather than writing an empty file.

MP4 and cut outs require ffmpeg. WebM without cut outs and without voiceover works with the native
duration patch and no external tools.

## ffmpeg

Roughcast looks for `ffmpeg` on `PATH`. Override it with:

```bash
roughcast --ffmpeg /path/to/ffmpeg
```

or set `ROUGHCAST_FFMPEG`.

With ffmpeg:

- MP4 uses H.264.
- WebM is remuxed with stream copy when possible.
- Cut outs are applied with `trim`/`concat`.
- Voiceover is muxed as Opus or AAC.

Without ffmpeg:

- WebM still exports.
- The duration header is patched natively.
- MP4, cut outs, and voiceover muxing are disabled.

## Voiceover

Check the start log or Settings for the detected provider, engine, binary, model, region, language,
and default voice. The same diagnostics are available from `GET /api/v1/system`:

- `tts`
- `ttsProvider`
- `ttsEngine`
- `ttsBinary`
- `ttsModel`
- `ttsVoice`
- `ttsLanguage`
- `ttsRegion`
- `ttsSupportsRate`
- `ttsError`

Common local causes:

- No engine on `PATH`.
- Piper selected without a model.
- Piper model JSON missing.
- Invalid eSpeak data directory.
- macOS `say` without ffmpeg for AIFF conversion.
- Text longer than 2,000 characters.

Common AssemblyAI causes:

- `AssemblyAI is selected but ASSEMBLYAI_API_KEY ... is not set`: set `ASSEMBLYAI_API_KEY` or
  `--assemblyai-api-key`.
- `AssemblyAI rejected the API key` (401/403): the key is invalid or revoked.
- `AssemblyAI reports a billing or credit problem` (402): add credit to the account.
- `AssemblyAI region must be us or eu`: fix `--assemblyai-region`.
- `AssemblyAI language ... is not supported`: use one of the six supported languages.
- `AssemblyAI responded with 429 ... (retry after Ns)`: the account is rate limited; wait and
  regenerate. There is no automatic retry.
- `AssemblyAI responded with 503`: an upstream failure; regenerate later.
- `voice_not_found ... (param voice_id)`: the slug or ID is wrong, the voice was deleted, or it was
  created in the other data zone. Use the exact lowercase slug or UUID and set
  `--assemblyai-region us|eu` to the zone of the voice.

Cached audio keeps playing and exporting offline. If a line is not in the cache and the provider is
unreachable, `POST /voiceovers` returns `409`; regenerate the line while online, then export. If the
editor generated a voice line but the audio is missing, the cache file may have been removed;
reopening the project regenerates it when a provider is available.

## Browser and platform limits

- The system cursor is recorded as pixels and cannot be removed by the page.
- There is no automatic click detection.
- There is no microphone, system audio, or camera capture.
- Wayland window capture may fail or freeze for occluded windows.
- Chrome may throttle background tabs. Chunks are uploaded eagerly, but a fully suspended tab cannot
  keep recording.
- The raw capture is already compressed. Maximum export quality cannot recover detail lost during
  recording.

## Data and backup

The database alone is not a complete backup. Copy the entire data directory after stopping the
server:

```text
roughcast.db
takes/
voice/
control.token
```

`control.json` is runtime state and is removed on shutdown.

Deleting a recording removes its media and project. Compositions that referenced it keep a missing
clip entry. Deleting a composition does not delete its source recordings.

## Control shortcut

`roughcast ctl stop` reads `control.json` and `control.token` from the data directory. If the
shortcut does nothing:

- Confirm the server is running.
- Confirm the shortcut uses the same data directory as the server.
- Confirm `control.json` exists while the server runs.
- Check that `control.token` is readable by the user running the command.

The tray sends the same stop command without HTTP and can be used as a quick check.

## Related documents

- [Recording](recording.md)
- [Export](export.md)
- [Voiceover](voiceover.md)
- [API and data](api-and-data.md)
