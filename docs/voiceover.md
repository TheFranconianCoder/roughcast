# Voiceover

Voiceover turns text annotations into spoken lines. The text stays in the element list and
timeline, but it is not drawn on the canvas when voiceover is enabled. The natural length of the
generated audio becomes the annotation's duration.

Two providers exist: **local** (the default) and **AssemblyAI** (an explicit server-side opt-in).
Local voices never leave the machine. AssemblyAI sends the spoken text to a third-party API and
bills per character; it is used only when the server is configured for it. The decision is recorded
in [ADR 0010](../adr/0010-assemblyai-tts-is-an-explicit-opt-in.md).

## Providers

| Provider | Selection | Audio leaves the machine |
| --- | --- | --- |
| Local | default `--tts-provider local` | No |
| AssemblyAI | `--tts-provider assemblyai` plus an API key | Yes, the spoken text |

Local detection order:

1. An explicitly configured binary wins.
2. If a voice model is configured, Piper is preferred.
3. Otherwise `espeak-ng`, then `espeak`, then `say`.
4. The selected binary must match a supported engine and have the required model or data files.

Piper needs both the `.onnx` model and its `.onnx.json` configuration. The maintained Piper is
[`OHF-Voice/piper1-gpl`](https://github.com/OHF-Voice/piper1-gpl); the original `rhasspy/piper` is
archived but uses the same CLI and voice format.

AssemblyAI has no auto-detection and no fallback from local to cloud or cloud to local. Its host is
selected from the region: `tts.us.assemblyai.com` or `tts.eu.assemblyai.com`.

## Configuration

| Flag | Environment | Default | Purpose |
| --- | --- | --- | --- |
| `--tts-provider` | `ROUGHCAST_TTS_PROVIDER` | `local` | `local` or `assemblyai` |
| `--tts` | `ROUGHCAST_TTS` | — | Local TTS binary |
| `--tts-model` | `ROUGHCAST_TTS_MODEL` | — | Piper voice model |
| `--tts-voice` | `ROUGHCAST_TTS_VOICE` | — | Local default voice or AssemblyAI `voice_id` |
| `--tts-data` | `ROUGHCAST_TTS_DATA` | — | eSpeak data directory |
| `--tts-language` | `ROUGHCAST_TTS_LANGUAGE` | `english` | AssemblyAI language |
| `--assemblyai-api-key` | `ASSEMBLYAI_API_KEY` | — | AssemblyAI key (server only) |
| `--assemblyai-region` | `ROUGHCAST_ASSEMBLYAI_REGION` | `eu` | `us` or `eu` |

The AssemblyAI language is one of `english`, `german`, `spanish`, `french`, `portuguese`, or
`italian`. The key is never sent to the browser, written to project JSON, exposed by
`GET /api/v1/system`, or logged.

When no engine or key is usable, the server records the reason in `ttsError` and exposes it through
`GET /api/v1/system`. The Settings page shows the same diagnostic instead of a generic failure.

## Marking a line

In the editor, select a text annotation and enable **Voiceover**. This sets `voiceover: true` and
`visible: false` by default. The annotation remains selectable and movable on the timeline. It is
removed from the canvas draw pass because invisible text has nothing to outline or paint.

A voice line stores:

| Field | Meaning |
| --- | --- |
| `voice` | Local engine voice name; ignored by AssemblyAI |
| `voiceRate` | Local rate multiplier, roughly `0.5..2`; hidden for AssemblyAI |
| `voiceVolume` | Playback and export volume |
| `voiceKey` | Cache key for the generated WAV |
| `voiceDurationMs` | Measured audio duration |

The server generates audio for the line after a short debounce. Changing the text, voice, or rate
schedules a new generation. For AssemblyAI the editor hides the voice and rate fields and shows the
server-configured voice, language, and region instead; only volume remains.

## Generation and cache

Generation goes through `POST /api/v1/tts` with text, voice, and rate.

The cache key is provider-scoped. Local engines hash:

```text
engine \0 binary \0 model \0 voice \0 rate \0 text
```

AssemblyAI hashes:

```text
assemblyai \0 baseURL \0 voice \0 language \0 text
```

The per-annotation voice and rate are not part of the AssemblyAI key, because the API only accepts
one global voice and speed 1. The resulting file is `voice/<key>.wav`. The cache is
content-addressed, so repeated lines or repeated exports do not re-run the engine and cached
AssemblyAI audio keeps playing and exporting offline, without a key or network.

At synthesis time the server:

1. Trims the text and rejects empty input.
2. Rejects text longer than 2000 characters.
3. For local engines, clamps the rate to `0.5..2` and uses the configured default voice.
4. Returns the cached WAV when it exists and has a valid duration.
5. Otherwise invokes the local engine or the AssemblyAI API, validates the WAV, and atomically
   renames the result into the cache.

Local engine behavior:

- eSpeak uses `-w` to write a WAV directly and sets words per minute from the rate.
- Piper uses `--output_file` and `--length_scale = 1 / rate`.
- macOS `say` writes AIFF, which is converted to 22.05 kHz mono WAV with ffmpeg.

AssemblyAI behavior:

- `POST /v1/speech` with `text`, optional `voice_id`, `language`, `container: "wav"`,
  `stream: false`, and `sample_rate: 24000`.
- The `Authorization` header carries the key. The WAV is downloaded buffered and validated before it
  enters the cache.
- WAV is deliberate: the cache stays lossless, the editor plays the file directly and the export
  muxes PCM with ffmpeg. MP3 would shrink the cache but add lossy encoding and encoder delay, so
  Roughcast does not request it.
- There is no `speed` field. Upstream errors carry the AssemblyAI `code`, `message`, `request_id`,
  `retryable`, and `retry_after_seconds`, but the server never retries automatically, because a
  retry could double-bill a request whose audio was already produced.

The editor stores `voiceKey` and `voiceDurationMs` in the annotation. The audio itself is served
from `GET /api/v1/tts/{key}`.

## Timing

When a line is generated, its annotation end is set to:

```text
endMs = max(startMs + 200, startMs + voiceDurationMs)
```

The natural spoken length therefore defines the visible timeline bar. A line is not cut to a fixed
slot, and a long sentence simply occupies a longer range. The minimum 200 ms prevents a zero-length
bar for very short utterances.

Voiceover audio is never time-stretched. The AssemblyAI API only accepts speed 1, and the server
never applies `atempo` or `playbackRate` to TTS audio. Project speed changes remap only the
voiceover start (see [ADR 0009](../adr/0009-time-effects-remap-overlay-edges.md)); the spoken length
and the entry and exit animation durations stay constant.

If a generated voiceover line outlasts the video content, an implicit freeze extends the effective
output so the audio is not cut while the last source frame stays on screen. The implicit hold is
derived at runtime, is never written to the stored project JSON, and is not a selectable timeline
bar. Only generated lines (`voiceDurationMs > 0`) extend the video; a line without audio does not.

## Playback

The editor keeps hidden `<audio>` elements for generated lines:

- Audio starts when the playhead enters the line's range.
- Audio seeks to `(playhead - annotation.startMs) / 1000` at normal speed.
- If the audio drifts more than 350 ms from the expected position, it is reseeked.
- Volume comes from `voiceVolume`.
- Audio pauses when the playhead leaves the range or playback stops.
- The implicit held-frame tail keeps the line audible after the video content ends.

This keeps preview audio aligned with the canvas during normal playback and scrubbing.

## Export muxing

Voiceover export is a two-part process.

### 1. Build the voiceover job

Before posting the video, the editor:

1. Collects text annotations with `voiceover: true` and non-empty text.
2. Keeps lines that overlap the trim range.
3. Converts each line to a segment with text, voice, rate, volume, cached `key`, an `offsetMs` for
   the part hidden by the trim start, and a start time relative to the trim.
4. Calls `POST /api/v1/voiceovers`.

The server uses a segment's cached `key` directly when the WAV exists, and synthesizes only a
missing or stale line. A job can therefore be built entirely from cached keys when no engine or API
key is available; a line that is neither cached nor synthesizable returns `409`. The server computes
the job duration from the audible part after the offset, and writes `voice/jobs/<ulid>.json` with
absolute WAV paths, start times, offsets, durations, and volumes.

The export duration includes the implicit held-frame tail, so a voiceover line longer than the video
is not cut.

### 2. Mux during export

The export request includes `voiceover=<job-id>`. The server:

1. Loads the job JSON.
2. Validates the ID and every segment.
3. Adds each WAV as an ffmpeg input.
4. Resamples to 48 kHz.
5. When `offsetMs` is set, trims the audio start with `atrim=start=...` and resets timestamps with
   `asetpts=PTS-STARTPTS`.
6. Delays each segment to its output start with `adelay`.
7. Applies per-segment volume.
8. Mixes with `amix` when there is more than one line.
9. Pads and trims the mix to the export duration.
10. When cut outs exist, splits the mix, trims each kept range, and concatenates it in the same order
    as the video cuts.

The voice filter never contains `atempo`. With no cuts it uses `aresample`, `adelay`, `volume`,
`amix`, `apad`, `atrim`, and `asetpts` only.

The job file is removed after the export response completes or fails.

Voiceover export requires ffmpeg. Without ffmpeg, the editor refuses the export before rendering
starts, because the audio could not be muxed. A live TTS engine is required only for lines that
still need synthesis; lines with cached audio export without one.

## Failure modes

| Symptom | Cause |
| --- | --- |
| Voiceover disabled in Settings | No usable engine or provider |
| `AssemblyAI is selected but ASSEMBLYAI_API_KEY ... is not set` | Provider set without a key |
| `AssemblyAI rejected the API key` | Invalid or revoked key |
| `AssemblyAI reports a billing or credit problem` | Out of credit |
| `AssemblyAI region must be us or eu` | Invalid region |
| `AssemblyAI language ... is not supported` | Unsupported language |
| `AssemblyAI responded with 429` | Rate limit; the message hints the retry delay |
| AssemblyAI voice not found (`voice_not_found`, param `voice_id`) | Wrong slug or ID, deleted voice, or a voice created in the other data zone; check `--tts-voice` and `--assemblyai-region` |
| AssemblyAI voice expired (`voice_expired`) | Cloned voice consent period ended |
| AssemblyAI voice not paired (`voice_not_paired`) | Cloned voice is not ready for the model yet |
| AssemblyAI invalid parameter (param `voice_id`) | Slug or UUID invalid, or longer than 64 characters |
| `a voiceover line is neither cached nor synthesizable` | Offline with an uncached line |
| `Piper voice model is configured ... but the piper binary was not found` | Model set without Piper |
| `Piper found ... but no voice model is configured` | Piper binary without a model |
| `eSpeak data directory not found` | Invalid `--tts-data` |
| `say needs ffmpeg to convert its audio` | macOS `say` selected without ffmpeg |
| Export refuses voiceover | ffmpeg missing, or a line needs synthesis with no engine |

Native `/v1/speech` errors put `code`, `message`, `param` and `request_id` at the top level, while the
OpenAI-compatible routes nest them under `error`. Roughcast parses both shapes and shows the code,
the offending field and the request ID. An unreadable body appears as a short snippet.

The start log prints the provider, region, language, and voice for AssemblyAI, or the detected local
engine details. It never prints the API key.

## Related documents

- [Editor and timeline](editor-and-timeline.md)
- [Export](export.md)
- [API and data](api-and-data.md)
- [Troubleshooting](troubleshooting.md)
- [ADR 0009](../adr/0009-time-effects-remap-overlay-edges.md)
- [ADR 0010](../adr/0010-assemblyai-tts-is-an-explicit-opt-in.md)
