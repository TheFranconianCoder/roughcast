<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte';
  import { onControlCommand } from '../lib/control-events';
  import { formatDuration, sourceLabel } from '../lib/format';
  import { RecorderSession } from '../lib/recorder';
  import { navigate } from '../lib/router.svelte';
  import type { CaptureEngineOption, RecorderSnapshot } from '../lib/types';
  import BackIcon from './ui/BackIcon.svelte';
  import Dropdown, { type DropdownOption } from './ui/Dropdown.svelte';

  type Quality = '1080p' | '1440p' | 'native';

  const hasMediaRecorder =
    typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function';
  const hasWebCodecs =
    typeof window !== 'undefined' &&
    typeof (globalThis as unknown as { MediaStreamTrackProcessor?: unknown })
      .MediaStreamTrackProcessor === 'function' &&
    typeof (globalThis as unknown as { VideoEncoder?: unknown }).VideoEncoder === 'function';
  const supported =
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getDisplayMedia === 'function' &&
    (hasMediaRecorder || hasWebCodecs);

  const QUALITY_OPTIONS: DropdownOption[] = [
    { value: '1080p', label: '1080p' },
    { value: '1440p', label: '1440p' },
    { value: 'native', label: 'Native' },
  ];
  const FPS_OPTIONS: DropdownOption[] = [
    { value: '30', label: '30 fps' },
    { value: '60', label: '60 fps' },
  ];
  const COUNTDOWN_OPTIONS: DropdownOption[] = [
    { value: '0', label: 'Off' },
    { value: '3', label: '3 seconds' },
    { value: '5', label: '5 seconds' },
    { value: '10', label: '10 seconds' },
  ];
  const BITRATE_OPTIONS: DropdownOption[] = [
    { value: 'standard', label: 'Standard' },
    { value: 'high', label: 'High' },
    { value: 'maximum', label: 'Maximum' },
  ];
  const ENGINE_OPTIONS: DropdownOption[] = [
    { value: 'auto', label: 'Auto (Master)' },
    { value: 'webcodecs', label: 'Master (WebCodecs)' },
    { value: 'media', label: 'Compatible (MediaRecorder)' },
  ];
  type BitrateQuality = 'standard' | 'high' | 'maximum';

  const initialSnapshot: RecorderSnapshot = {
    phase: 'idle',
    elapsedMs: 0,
    uploadedChunks: 0,
    pendingChunks: 0,
    takeId: '',
    source: '',
    width: 0,
    height: 0,
    fps: 0,
    mime: '',
    engine: '',
    error: '',
  };

  let title = $state('');
  let quality = $state<Quality>('1080p');
  let fps = $state(30);
  let bitrateQuality = $state<BitrateQuality>('high');
  let engine = $state<CaptureEngineOption>(hasWebCodecs ? 'auto' : 'media');
  let countdown = $state(3);
  let snapshot = $state<RecorderSnapshot>({ ...initialSnapshot });
  let error = $state('');
  let starting = $state(false);
  let countdownLeft = $state(0);
  let previewEl = $state<HTMLVideoElement | undefined>(undefined);
  let previewSize = $state<{ width: number; height: number } | null>(null);
  let session = $state.raw<RecorderSession | null>(null);
  let countdownTimer: number | null = null;
  let offControl: (() => void) | null = null;

  const previewVisible = $derived(snapshot.source !== 'monitor');
  const useWebCodecs = $derived(hasWebCodecs && engine !== 'media');
  const previewAspect = $derived(
    previewSize && previewSize.width > 0 && previewSize.height > 0
      ? previewSize.width / previewSize.height
      : snapshot.width > 0 && snapshot.height > 0
        ? snapshot.width / snapshot.height
        : 16 / 9,
  );

  function readPreviewSize(event: Event): void {
    const video = event.currentTarget as HTMLVideoElement;
    if (video.videoWidth > 0 && video.videoHeight > 0) {
      previewSize = { width: video.videoWidth, height: video.videoHeight };
    }
  }

  function qualitySettings(): { maxWidth: number; maxHeight: number; bitrate: number } {
    const dimensions =
      quality === 'native'
        ? { width: 3840, height: 2160, maxWidth: 0, maxHeight: 0 }
        : quality === '1440p'
          ? { width: 2560, height: 1440, maxWidth: 2560, maxHeight: 1440 }
          : { width: 1920, height: 1080, maxWidth: 1920, maxHeight: 1080 };
    const bitsPerPixel = useWebCodecs
      ? 1
      : bitrateQuality === 'maximum'
        ? 0.8
        : bitrateQuality === 'high'
          ? 0.4
          : 0.2;
    const bitrate = Math.min(
      useWebCodecs ? 300_000_000 : 120_000_000,
      Math.max(
        useWebCodecs ? 40_000_000 : 8_000_000,
        Math.round(dimensions.width * dimensions.height * fps * bitsPerPixel),
      ),
    );
    return { maxWidth: dimensions.maxWidth, maxHeight: dimensions.maxHeight, bitrate };
  }

  const captureMbps = $derived(Math.round(qualitySettings().bitrate / 1_000_000));

  function clearCountdown(): void {
    if (countdownTimer !== null) {
      window.clearInterval(countdownTimer);
      countdownTimer = null;
    }
    countdownLeft = 0;
  }

  async function start(): Promise<void> {
    if (!supported || starting) return;
    clearCountdown();
    error = '';
    starting = true;
    const settings = qualitySettings();
    const next = new RecorderSession(
      {
        title: title.trim() || undefined,
        fps,
        maxWidth: settings.maxWidth,
        maxHeight: settings.maxHeight,
        bitrate: settings.bitrate,
        engine,
      },
      (state) => {
        snapshot = state;
        if (state.error) error = state.error;
      },
      (take) => {
        session = null;
        snapshot = { ...initialSnapshot };
        navigate(`/take/${take.id}/edit`);
      },
      (message) => {
        error = message;
      },
    );
    session = next;
    try {
      await next.prepare();
      await tick();
      if (previewEl && next.displayStream) {
        previewEl.srcObject = next.displayStream;
        await previewEl.play().catch(() => undefined);
        if (previewEl.videoWidth > 0 && previewEl.videoHeight > 0) {
          previewSize = { width: previewEl.videoWidth, height: previewEl.videoHeight };
        }
      }
      if (countdown > 0) {
        countdownLeft = countdown;
        countdownTimer = window.setInterval(() => {
          countdownLeft -= 1;
          if (countdownLeft <= 0) {
            clearCountdown();
            next.start();
          }
        }, 1000);
      } else {
        next.start();
      }
    } catch {
      // The session has already emitted the error.
    } finally {
      starting = false;
    }
  }

  async function stop(): Promise<void> {
    clearCountdown();
    if (!session) return;
    await session.stop();
  }

  async function cancel(): Promise<void> {
    clearCountdown();
    if (!session) return;
    await session.cancel();
    session = null;
    snapshot = { ...initialSnapshot };
    error = '';
    previewSize = null;
    if (previewEl) previewEl.srcObject = null;
  }

  function pause(): void {
    session?.pause();
  }

  function resume(): void {
    session?.resume();
  }

  function downloadLocal(): void {
    session?.downloadLocal();
  }

  function phaseLabel(): string {
    if (countdownLeft > 0) return 'Starting';
    switch (snapshot.phase) {
      case 'requesting':
        return 'Waiting for picker';
      case 'ready':
        return 'Ready';
      case 'recording':
        return 'Recording';
      case 'paused':
        return 'Paused';
      case 'stopping':
        return 'Saving';
      case 'done':
        return 'Saved';
      case 'error':
        return 'Error';
      default:
        return 'Ready';
    }
  }

  function onBeforeUnload(event: BeforeUnloadEvent): void {
    if (snapshot.phase === 'recording' || snapshot.phase === 'paused') {
      event.preventDefault();
      event.returnValue = '';
    }
  }

  onMount(() => {
    window.addEventListener('beforeunload', onBeforeUnload);
    offControl = onControlCommand((command) => {
      if (!session) return;
      if (command === 'stop') {
        if (countdownLeft > 0) void cancel();
        else void stop();
      } else if (command === 'pause') {
        pause();
      } else if (command === 'resume') {
        resume();
      }
    });
  });

  onDestroy(() => {
    window.removeEventListener('beforeunload', onBeforeUnload);
    offControl?.();
    clearCountdown();
    session?.dispose();
  });
</script>

<div class="page-head">
  <div>
    <span class="eyebrow">Capture</span>
    <h1>New recording</h1>
    <p>
      Record a window or a monitor. The system cursor is part of the video; audio and camera are
      not recorded in this version.
    </p>
  </div>
  <a class="btn" href="#/"><BackIcon size={14} /> Library</a>
</div>

{#if !supported}
  <div class="notice error">
    <strong>This browser cannot record the screen.</strong>
    Use a current Chrome or Edge on the local machine.
  </div>
{:else if !session}
  <div class="record-grid">
    <section class="panel setup">
      <div class="setup-head">
        <span class="eyebrow">Setup</span>
        <h2>What should be recorded?</h2>
        <p class="muted">
          Window capture keeps this UI out of the video. Monitor capture is for flows across apps;
          switch away during the countdown.
        </p>
      </div>

      <div class="field">
        <label for="title">Title <span class="faint">(optional)</span></label>
        <input id="title" class="input" bind:value={title} placeholder="Untitled recording" maxlength="200" />
      </div>

      <div class="form-row">
        {#if hasWebCodecs}
          <div class="field">
            <span class="field-label">Capture engine</span>
            <Dropdown full value={engine} options={ENGINE_OPTIONS} ariaLabel="Capture engine" onSelect={(value) => (engine = value as CaptureEngineOption)} />
          </div>
        {/if}
        <div class="field">
          <span class="field-label">Resolution</span>
          <Dropdown full value={quality} options={QUALITY_OPTIONS} ariaLabel="Capture resolution" onSelect={(value) => (quality = value as Quality)} />
        </div>
        <div class="field">
          <span class="field-label">Frame rate</span>
          <Dropdown full value={String(fps)} options={FPS_OPTIONS} ariaLabel="Capture frame rate" onSelect={(value) => (fps = Number(value))} />
        </div>
        {#if !useWebCodecs}
          <div class="field">
            <span class="field-label">Bitrate</span>
            <Dropdown full value={bitrateQuality} options={BITRATE_OPTIONS} ariaLabel="Capture bitrate" onSelect={(value) => (bitrateQuality = value as BitrateQuality)} />
          </div>
        {/if}
        <div class="field">
          <span class="field-label">Countdown</span>
          <Dropdown full value={String(countdown)} options={COUNTDOWN_OPTIONS} ariaLabel="Countdown" onSelect={(value) => (countdown = Number(value))} />
        </div>
      </div>
      <p class="hint">
        {#if useWebCodecs}
          WebCodecs master: near-lossless VP9/AV1 at about {captureMbps} Mbps, with duplicate
          frames skipped. Files are much larger than compatible captures.
        {:else}
          High is the default: roughly 25 Mbps at 1080p30, 50 Mbps at 1080p60 or 1440p30.
          Maximum roughly doubles it. Higher bitrate means larger files and more encoder load.
        {/if}
      </p>

      {#if error}
        <div class="notice error"><strong>Could not start.</strong> {error}</div>
      {/if}

      <div class="row">
        <button class="btn btn-primary" onclick={() => void start()} disabled={starting}>
          {starting ? 'Waiting…' : 'Choose source & record'}
        </button>
        <span class="hint">Chrome asks which window or screen to share.</span>
      </div>
    </section>

    <aside class="panel tips">
      <span class="eyebrow">Before you start</span>
      <ul>
        <li><strong>Window</strong> is the cleanest source: this page stays outside the frame.</li>
        <li><strong>Monitor</strong>: use the countdown to switch to the app; stop with the desktop shortcut or switch back and trim the tail.</li>
        <li>A recording is uploaded in 2-second chunks. Keep this tab open.</li>
        <li>Capture defaults to a high bitrate so text survives the export. Use Maximum for difficult content; the editor has a separate export quality setting.</li>
        <li><strong>Master</strong> uses WebCodecs for near-lossless quality and skips duplicate frames. Files are much larger; Compatible stays on MediaRecorder.</li>
        <li>The real cursor is recorded. Roughcast cannot hide or smooth it afterwards.</li>
      </ul>
      <div class="shortcut">
        <span class="field-label">Stop shortcut</span>
        <code>roughcast ctl stop</code>
        <p class="hint">Bind this command to a desktop shortcut to stop without appearing in the video.</p>
      </div>
    </aside>
  </div>
{:else}
  <div class="record-grid active">
    <section class="panel stage">
      <div class="stage-head">
        <div class="row">
          <span class="badge {snapshot.phase === 'error' ? 'failed' : 'recording'}">
            {phaseLabel()}
          </span>
          <span class="mono timer">{formatDuration(snapshot.elapsedMs)}</span>
        </div>
        <div class="row">
          {#if snapshot.phase === 'recording'}
            <button class="btn btn-sm" onclick={pause}>Pause</button>
          {:else if snapshot.phase === 'paused'}
            <button class="btn btn-sm" onclick={resume}>Resume</button>
          {/if}
          {#if snapshot.phase === 'recording' || snapshot.phase === 'paused'}
            <button class="btn btn-sm btn-primary" onclick={() => void stop()}>Stop & save</button>
          {:else if snapshot.phase === 'ready'}
            <button class="btn btn-sm" onclick={() => void cancel()}>Cancel</button>
          {:else if snapshot.phase === 'stopping'}
            <span class="hint">Saving chunks…</span>
          {:else if snapshot.phase === 'error' || snapshot.phase === 'requesting'}
            <button class="btn btn-sm" onclick={() => void cancel()}>
              {snapshot.phase === 'requesting' ? 'Cancel request' : 'Discard & try again'}
            </button>
          {/if}
        </div>
      </div>

      {#if previewVisible}
        <div class="preview" style={`--preview-aspect:${previewAspect}`}>
          <video
            bind:this={previewEl}
            muted
            playsinline
            onloadedmetadata={readPreviewSize}
            onresize={readPreviewSize}
          ></video>
          {#if countdownLeft > 0}
            <div class="countdown"><span>{countdownLeft}</span><small>Switch to the app now</small></div>
          {/if}
        </div>
      {:else}
        <div class="monitor-stage">
          {#if countdownLeft > 0}
            <div class="countdown large"><span>{countdownLeft}</span><small>Switch to the app now</small></div>
          {:else}
            <div class="monitor-copy">
              <span class="eyebrow">Monitor capture</span>
              <h2>Recording the screen</h2>
              <p class="muted">
                This page is part of the monitor and therefore part of the video. Use the countdown
                to switch away, and stop with <code class="mono">roughcast ctl stop</code>.
              </p>
            </div>
          {/if}
        </div>
      {/if}

      <div class="stage-meta">
        <span>{sourceLabel(snapshot.source)}</span>
        <span>·</span>
        <span>{snapshot.width && snapshot.height ? `${snapshot.width}×${snapshot.height}` : 'video'}</span>
        <span>·</span>
        <span>{snapshot.fps || fps} fps</span>
        <span>·</span>
        <span>{snapshot.mime || 'WebM'}</span>
        <span>·</span>
        <span>{snapshot.engine === 'webcodecs' ? 'WebCodecs master' : snapshot.engine === 'media' ? 'MediaRecorder' : 'engine'}</span>
      </div>
    </section>

    <aside class="panel status">
      <span class="eyebrow">Upload</span>
      <div class="upload-stats">
        <div><strong>{snapshot.uploadedChunks}</strong><span>chunks stored</span></div>
        <div><strong>{snapshot.pendingChunks}</strong><span>in flight</span></div>
      </div>
      <p class="hint">Keep this tab open until the take is saved. Chunks survive a closed tab as a recoverable partial.</p>

      <hr />

      <div class="shortcut">
        <span class="field-label">Desktop shortcut</span>
        <code>roughcast ctl stop</code>
        <p class="hint">Set this as a global shortcut in GNOME/KDE to stop cleanly while another app is focused.</p>
      </div>

      {#if error}
        <div class="notice error" style="margin-top:1rem">
          <span><strong>Upload problem.</strong> {error}</span>
        </div>
        {#if session?.hasLocalCopy}
          <button class="btn btn-sm" style="margin-top:0.6rem" onclick={downloadLocal}>
            Download local copy
          </button>
        {/if}
      {/if}
    </aside>
  </div>
{/if}

<style>
  .record-grid {
    display: grid;
    grid-template-columns: minmax(0, 1.55fr) minmax(280px, 0.8fr);
    gap: 1.1rem;
    align-items: start;
  }

  .record-grid.active {
    grid-template-columns: minmax(0, 1.7fr) minmax(260px, 0.7fr);
  }

  .setup,
  .tips,
  .stage,
  .status {
    padding: 1.3rem;
  }

  .setup {
    display: grid;
    gap: 1.1rem;
  }

  .setup-head h2 {
    margin-top: 0.15rem;
  }

  .setup-head p {
    margin-top: 0.35rem;
    font-size: 0.9rem;
  }

  .form-row {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(8.5rem, 1fr));
    gap: 0.65rem;
  }

  .tips ul {
    margin: 0.8rem 0 0;
    padding-left: 1.1rem;
    color: var(--muted);
    font-size: 0.9rem;
    display: grid;
    gap: 0.55rem;
  }

  .tips strong {
    color: var(--text);
  }

  .shortcut {
    margin-top: 1.2rem;
    padding: 0.8rem;
    border: 1px solid var(--line-soft);
    border-radius: 9px;
    background: var(--bg-soft);
  }

  .shortcut code {
    display: block;
    margin: 0.35rem 0;
    color: var(--accent-soft);
    font-family: var(--font-mono);
    font-size: 0.82rem;
  }

  .stage {
    display: grid;
    gap: 0.85rem;
    padding: 1rem;
  }

  .stage-head {
    display: flex;
    justify-content: space-between;
    gap: 1rem;
    align-items: center;
    flex-wrap: wrap;
  }

  .timer {
    font-size: 1.15rem;
    color: var(--text);
    letter-spacing: 0.02em;
  }

  .preview {
    /* The card follows the captured frame instead of forcing 16:9. A square window gets a square
       preview; a tall window is limited by the available height rather than cropped. */
    --preview-aspect: 1.7778;
    width: min(100%, calc(68vh * var(--preview-aspect)));
    max-height: 68vh;
    aspect-ratio: var(--preview-aspect);
    margin-inline: auto;
    position: relative;
    overflow: hidden;
    border-radius: 9px;
    border: 1px solid var(--line-soft);
    background: #000;
    display: grid;
    place-items: center;
  }

  .preview video {
    width: 100%;
    height: 100%;
    object-fit: contain;
    display: block;
  }

  .monitor-stage {
    min-height: 18rem;
    display: grid;
    place-items: center;
    border-radius: 9px;
    border: 1px dashed var(--line);
    background:
      radial-gradient(500px 250px at 50% 40%, var(--accent-dim), transparent 70%),
      var(--bg-soft);
    text-align: center;
    padding: 2rem;
  }

  .monitor-copy {
    max-width: 48ch;
  }

  .monitor-copy h2 {
    margin: 0.3rem 0 0.45rem;
  }

  .countdown {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    align-content: center;
    gap: 0.35rem;
    background: rgba(4, 6, 9, 0.58);
    backdrop-filter: blur(3px);
  }

  .countdown span {
    font-family: var(--font-serif);
    font-size: clamp(4rem, 12vw, 8rem);
    line-height: 1;
    color: #fff;
  }

  .countdown small {
    color: rgba(255, 255, 255, 0.72);
    font-size: 0.9rem;
  }

  .countdown.large {
    position: static;
    background: transparent;
    backdrop-filter: none;
  }

  .countdown.large span {
    color: var(--accent);
  }

  .countdown.large small {
    color: var(--muted);
  }

  .stage-meta {
    display: flex;
    gap: 0.35rem;
    flex-wrap: wrap;
    color: var(--faint);
    font-size: 0.78rem;
  }

  .status {
    display: grid;
    gap: 0.8rem;
  }

  .upload-stats {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 0.6rem;
  }

  .upload-stats div {
    padding: 0.65rem;
    border: 1px solid var(--line-soft);
    border-radius: 9px;
    background: var(--bg-soft);
  }

  .upload-stats strong {
    display: block;
    font-family: var(--font-mono);
    font-size: 1.3rem;
    font-weight: 400;
  }

  .upload-stats span {
    color: var(--faint);
    font-size: 0.72rem;
  }

  .status hr {
    width: 100%;
    border: 0;
    border-top: 1px solid var(--line-soft);
    margin: 0.2rem 0;
  }

  @media (max-width: 1100px) {
    .form-row {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }

  @media (max-width: 860px) {
    .record-grid,
    .record-grid.active {
      grid-template-columns: 1fr;
    }

    .form-row {
      grid-template-columns: 1fr;
    }
  }
</style>
