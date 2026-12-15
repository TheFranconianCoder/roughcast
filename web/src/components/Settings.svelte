<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from '../lib/api';
  import BackIcon from './ui/BackIcon.svelte';

  let system = $state<Record<string, unknown> | null>(null);
  let error = $state('');

  // The window's own origin is the address the app was actually opened at:
  // standalone loopback, a Portier origin, or a reverse proxy.
  const origin = typeof window === 'undefined' ? '' : window.location.origin;

  const supported =
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getDisplayMedia === 'function' &&
    typeof MediaRecorder !== 'undefined';

  onMount(async () => {
    try {
      system = await api.getSystem();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }
  });

  function formatChunk(value: unknown): string {
    if (typeof value !== 'number' || value <= 0) return '—';
    return `${Math.round(value / (1024 * 1024))} MB`;
  }
</script>

<div class="page-head">
  <div>
    <span class="eyebrow">Settings</span>
    <h1>Studio setup</h1>
    <p>Roughcast is local-first. There is no account and no hidden upload path. Voiceover is local by default; spoken text leaves this machine only when AssemblyAI is configured.</p>
  </div>
  <a class="btn" href="#/"><BackIcon size={14} /> Library</a>
</div>

{#if error}
  <div class="notice error" style="margin-bottom:1rem">{error}</div>
{/if}

<div class="settings-grid">
  <section class="panel">
    <span class="eyebrow">Capabilities</span>
    <h2>Browser & server</h2>
    <dl>
      <div><dt>Screen capture</dt><dd>{supported ? 'available' : 'not available'}</dd></div>
      <div><dt>Roughcast version</dt><dd>{String(system?.version ?? '—')}</dd></div>
      {#if typeof system?.outerOrigin === 'string' && system.outerOrigin}
        <div><dt>Portier origin</dt><dd>{system.outerOrigin}</dd></div>
      {/if}
      <div><dt>Recording mode</dt><dd>video only</dd></div>
      <div><dt>MP4 export</dt><dd>{system?.ffmpeg === true ? 'ffmpeg ready' : 'not available'}</dd></div>
      <div><dt>Voiceover</dt><dd>{system?.tts === true ? `${String(system?.ttsEngine || 'TTS')} ready` : 'not available'}</dd></div>
      <div><dt>Voice provider</dt><dd>{String(system?.ttsProvider ?? 'local')}</dd></div>
      <div><dt>AssemblyAI region</dt><dd>{system?.ttsProvider === 'assemblyai' ? String(system?.ttsRegion || '—').toUpperCase() : '—'}</dd></div>
      <div><dt>AssemblyAI language</dt><dd>{system?.ttsProvider === 'assemblyai' ? String(system?.ttsLanguage || '—') : '—'}</dd></div>
      <div><dt>Voice</dt><dd>{String(system?.ttsVoice || 'engine default')}</dd></div>
      <div><dt>Chunk limit</dt><dd>{formatChunk(system?.maxChunkBytes)}</dd></div>
    </dl>
    <p class="hint">
      WebM export works without extra tools. MP4 and voiceover export need ffmpeg. Voiceover is local
      by default; spoken text leaves this machine only when AssemblyAI is configured.
    </p>
  </section>

  <section class="panel">
    <span class="eyebrow">Install</span>
    <h2>Run it as an app</h2>
    <p class="muted">
      Roughcast is an installable PWA. In Chrome or Edge, use the install icon in the address bar
      (or the <strong>Install app</strong> button in the footer) to open it in its own window. The
      installed window uses the app header as its title bar, with the platform's window controls in
      the top-right corner.
    </p>
    <code class="command">{origin}</code>
    <p class="hint">
      That is the origin this window was opened from. Loopback is a secure context, so a local
      install needs no HTTPS; a remote install does. The UI shell is cached for offline opening;
      recordings and exports still need the server.
    </p>
  </section>

  <section class="panel">
    <span class="eyebrow">Global stop</span>
    <h2>Stop without appearing in the video</h2>
    <p class="muted">
      While a monitor is being recorded, switching back to this tab is part of the video. Bind a
      desktop shortcut to the local command instead:
    </p>
    <code class="command">roughcast ctl stop</code>
    <p class="hint">
      GNOME: Settings → Keyboard → Custom Shortcuts. KDE: System Settings → Shortcuts → Add Command.
      The command reads the running server address and token from the data directory, so it works
      without arguments.
    </p>
  </section>

  <section class="panel">
    <span class="eyebrow">Honest limits</span>
    <h2>What this version does not do</h2>
    <ul>
      <li>No microphone, system audio, or camera. The only audio is generated TTS voiceover.</li>
      <li>No automatic cursor styling: the system cursor is recorded as-is and cannot be removed.</li>
      <li>No automatic click detection. Click rings can be placed manually in the editor.</li>
      <li>No cloud rendering. Exports render in this tab; WebM is finished locally, and MP4 uses the optional ffmpeg binary.</li>
    </ul>
  </section>

  <section class="panel">
    <span class="eyebrow">Workflow</span>
    <h2>Window first</h2>
    <p class="muted">
      Window capture is the cleanest source because the library stays outside the recorded frame.
      For multi-app flows, record a monitor, use the countdown to switch, and trim the head and tail.
    </p>
    <p class="hint">
      Keep the recording tab open. Chunks are written to disk continuously; a closed tab leaves a
      recoverable partial take.
    </p>
  </section>
</div>

{#if system?.tts === true}
  <div class="engine">
    <span><span class="engine-label">Voiceover provider</span>{String(system?.ttsProvider || system?.ttsEngine || '—')}</span>
    {#if system?.ttsProvider === 'assemblyai'}
      <span><span class="engine-label">Region</span><code>{String(system?.ttsRegion || '—')}</code></span>
      <span><span class="engine-label">Language</span><code>{String(system?.ttsLanguage || '—')}</code></span>
      <span><span class="engine-label">Voice</span><code>{String(system?.ttsVoice || '—')}</code></span>
    {:else}
      {#if system?.ttsModel}
        <span><span class="engine-label">Model</span><code>{String(system.ttsModel)}</code></span>
      {/if}
      {#if system?.ttsBinary}
        <span><span class="engine-label">Binary</span><code>{String(system.ttsBinary)}</code></span>
      {/if}
    {/if}
  </div>
  {#if system?.ttsProvider === 'assemblyai'}
    <p class="privacy">
      AssemblyAI is configured on the server. Spoken text is sent to AssemblyAI and billed per
      character; the API key never leaves the server. Cached audio keeps playing offline.
    </p>
  {/if}
{:else if system?.ttsError}
  <p class="engine-error">{String(system.ttsError)}</p>
{/if}

<style>
  .settings-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(290px, 1fr));
    gap: 1rem;
    align-items: start;
  }

  .panel {
    padding: 1.25rem;
  }

  .panel h2 {
    margin: 0.3rem 0 0.8rem;
  }

  dl {
    display: grid;
    gap: 0.55rem;
    margin: 0;
  }

  dl div {
    display: flex;
    justify-content: space-between;
    gap: 1rem;
    border-bottom: 1px solid var(--line-soft);
    padding-bottom: 0.5rem;
  }

  dt {
    color: var(--muted);
    font-size: 0.82rem;
  }

  dd {
    margin: 0;
    text-align: right;
    font-size: 0.84rem;
  }

  ul {
    margin: 0;
    padding-left: 1.1rem;
    display: grid;
    gap: 0.5rem;
    color: var(--muted);
    font-size: 0.9rem;
  }

  .command {
    display: block;
    margin: 0.8rem 0;
    padding: 0.7rem 0.8rem;
    border: 1px solid var(--line);
    border-radius: 9px;
    background: var(--bg-soft);
    color: var(--accent-soft);
    font-family: var(--font-mono);
    font-size: 0.84rem;
  }

  .engine {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem 1.75rem;
    margin-top: 1.25rem;
    color: var(--text);
    font-size: 0.78rem;
  }

  .engine-label {
    margin-right: 0.4rem;
    color: var(--muted);
    font-size: 0.68rem;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  .engine code {
    color: var(--text);
    font-family: var(--font-mono);
    overflow-wrap: anywhere;
  }

  .engine-error {
    margin: 1.25rem 0 0;
    color: #fbbf24;
    font-size: 0.8rem;
    line-height: 1.45;
    overflow-wrap: anywhere;
  }

  .privacy {
    margin: 0.9rem 0 0;
    color: var(--muted);
    font-size: 0.8rem;
    line-height: 1.5;
  }

  dl + .hint,
  .muted + .hint {
    margin-top: 0.9rem;
  }
</style>
