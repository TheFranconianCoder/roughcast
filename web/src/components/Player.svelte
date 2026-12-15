<script lang="ts">
  import { api, takeMediaUrl, takePosterUrl } from '../lib/api';
  import BackIcon from './ui/BackIcon.svelte';
  import { formatBytes, formatDate, formatDuration, sourceLabel } from '../lib/format';
  import type { Take } from '../lib/types';

  let { id }: { id: string } = $props();
  let take = $state<Take | null>(null);
  let loading = $state(true);
  let error = $state('');
  let loadedId = $state('');

  async function load(): Promise<void> {
    loading = true;
    error = '';
    try {
      take = await api.getTake(id);
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      loading = false;
    }
  }

  async function recover(): Promise<void> {
    if (!take) return;
    try {
      take = await api.finalizeTake(take.id);
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }
  }

  $effect(() => {
    if (loadedId !== id) {
      loadedId = id;
      void load();
    }
  });
</script>

{#if loading}
  <div class="empty"><p>Loading recording…</p></div>
{:else if error}
  <div class="notice error"><strong>Could not open the take.</strong> {error}</div>
{:else if take}
  <div class="page-head">
    <div>
      <span class="eyebrow">{take.kind === 'composition' ? 'Composition' : 'Recording'}</span>
      <h1>{take.title}</h1>
      <p>
        {sourceLabel(take.source)} · {formatDate(take.createdAt)}
        {#if take.kind !== 'composition'} · {formatBytes(take.sizeBytes)}{/if}
        {#if take.width && take.height} · {take.width}×{take.height}{/if}
      </p>
    </div>
    <div class="row">
      <a class="btn" href="#/"><BackIcon size={14} /> Library</a>
      {#if take.kind === 'composition'}
        <a class="btn btn-primary" href={`#/composition/${take.id}`}>Open composition</a>
      {:else}
        <a class="btn btn-primary" href={`#/take/${take.id}/edit`}>Edit</a>
      {/if}
    </div>
  </div>

  {#if take.kind === 'composition'}
    <div class="empty">
      <div>
        <span class="eyebrow">Composition</span>
        <h2>This item is built from several recordings</h2>
        <p class="hint" style="margin:0.5rem auto 1rem;max-width:46ch">
          Open the composition to play it, reorder the clips, or adjust each clip’s trim, crop,
          background and window chrome.
        </p>
        <a class="btn btn-primary" href={`#/composition/${take.id}`}>Open composition</a>
      </div>
    </div>
  {:else}

  {#if take.status === 'partial' || take.status === 'recording'}
    <div class="notice warn" style="margin-bottom:1rem">
      <span>
        <strong>This take is not finished.</strong>
        The tab or server stopped before the final chunk arrived. You can try to recover the media,
        but the tail may be missing.
      </span>
      <button class="btn btn-sm" style="margin-left:auto" onclick={() => void recover()}>Recover</button>
    </div>
  {/if}

  <div class="player-grid">
    <section class="panel player">
      <video controls preload="metadata" src={takeMediaUrl(take.id)} poster={take.hasPoster ? takePosterUrl(take) : undefined}>
        <track kind="captions" />
      </video>
    </section>
    <aside class="panel details">
      <span class="eyebrow">Details</span>
      <dl>
        <div><dt>Status</dt><dd><span class="badge {take.status}">{take.status}</span></dd></div>
        <div><dt>Duration</dt><dd>{take.durationMs ? formatDuration(take.durationMs) : 'unknown'}</dd></div>
        <div><dt>Resolution</dt><dd>{take.width && take.height ? `${take.width}×${take.height}` : 'unknown'}</dd></div>
        <div><dt>Frame rate</dt><dd>{take.fps ? `${take.fps} fps` : 'unknown'}</dd></div>
        <div><dt>Format</dt><dd class="mono">{take.mime}</dd></div>
        <div><dt>Size</dt><dd>{formatBytes(take.sizeBytes)}</dd></div>
      </dl>
      <div class="row" style="margin-top:1rem">
        <a class="btn btn-sm" href={takeMediaUrl(take.id)} download={`${take.title}.webm`}>Download raw</a>
      </div>
      <p class="hint" style="margin-top:0.8rem">
        The raw file is the untouched capture. Editing never modifies it.
      </p>
    </aside>
  </div>
  {/if}
{:else}
  <div class="empty"><p>Recording not found.</p></div>
{/if}

<style>
  .player-grid {
    display: grid;
    grid-template-columns: minmax(0, 1.7fr) minmax(260px, 0.65fr);
    gap: 1rem;
    align-items: start;
  }

  .player {
    overflow: hidden;
    background: #000;
  }

  .player video {
    display: block;
    width: 100%;
    max-height: 72vh;
    background: #000;
  }

  .details {
    padding: 1.2rem;
  }

  dl {
    display: grid;
    gap: 0.65rem;
    margin: 0.8rem 0 0;
  }

  dl div {
    display: flex;
    justify-content: space-between;
    gap: 1rem;
    border-bottom: 1px solid var(--line-soft);
    padding-bottom: 0.55rem;
  }

  dt {
    color: var(--muted);
    font-size: 0.8rem;
  }

  dd {
    margin: 0;
    text-align: right;
    font-size: 0.84rem;
  }

  @media (max-width: 860px) {
    .player-grid {
      grid-template-columns: 1fr;
    }
  }
</style>
