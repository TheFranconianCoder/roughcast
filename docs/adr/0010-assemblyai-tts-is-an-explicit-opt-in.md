# ADR 0010: AssemblyAI TTS is an explicit, server-side opt-in

## Status

Accepted (2026-12-05)

## Context

Roughcast is local-first, and its documented non-goal was "no cloud TTS". AssemblyAI now offers a
text-to-speech HTTP API with US and EU hosts. Using it sends the spoken text to a third party,
requires an account key, and bills per character. The product still needs a usable voiceover path
without an account, so a cloud provider must never become the default or a silent fallback.

The AssemblyAI API accepts only `speed = 1` for speech synthesis. Its output must not be
time-stretched by the project speed, and voiceover length is the natural length of the generated
audio.

## Rules & Solutions

- **Local remains the default ->** `--tts-provider` defaults to `local`. The existing espeak-ng,
  Piper, and macOS `say` detection is unchanged.
- **AssemblyAI is explicit opt-in ->** The provider is `assemblyai` only when the flag or
  `ROUGHCAST_TTS_PROVIDER` selects it. There is no auto-detection and no fallback from local to
  cloud or from cloud to local.
- **The key stays on the server ->** The key comes from `ASSEMBLYAI_API_KEY` or
  `--assemblyai-api-key`. It is never sent to the browser, written to project JSON, exposed by
  `/api/v1/system`, or logged.
- **Voice and language are server settings ->** `--tts-voice` is the global `voice_id` and
  `--tts-language` is the global language. Per-annotation `voice` and `voiceRate` are ignored for
  AssemblyAI, and the editor hides those controls for this provider.
- **Region is explicit ->** `--assemblyai-region us|eu` selects `tts.us.assemblyai.com` or
  `tts.eu.assemblyai.com`. The default is `eu`.
- **The cache is provider-scoped and offline-usable ->** The cache key includes the provider, host,
  voice, language, and text. Cached WAVs are served and exported without a key or network. Voiceover
  jobs accept the editor's existing `voiceKey`, so a cached line never needs a new request.
- **No automatic retries ->** Upstream errors surface with the AssemblyAI `code`, `request_id`, and
  `retry_after_seconds`. The user can regenerate. Automatic retries could double-bill a request
  whose audio was already produced.
- **No speed coupling ->** The API's only accepted `speed` value is `1`; the server never applies
  `atempo` or `playbackRate` to TTS audio. Project speed only remaps the voiceover start
  (ADR 0009).
- **Privacy copy is part of the feature ->** `AGENTS.md`, `README.md`, Settings, and
  `docs/voiceover.md` state that text leaves the machine only when AssemblyAI is configured.

## Consequences

- A user without an AssemblyAI account keeps the local path and has no TTS network egress.
- A user who enables AssemblyAI accepts that spoken text is sent to AssemblyAI and billed.
- Cached AssemblyAI audio remains usable offline, but new lines fail with a clear configuration or
  network error.
- Switching providers does not rewrite existing `voiceKey` values. Old audio keeps playing until the
  line is regenerated.
