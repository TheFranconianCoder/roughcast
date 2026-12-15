<script lang="ts">
  import { onMount } from 'svelte';
  import { api, takePosterUrl } from '../lib/api';
  import { confirm, promptText } from '../lib/dialogs.svelte';
  import { formatBytes, formatDate, formatDuration, sourceLabel } from '../lib/format';
  import { navigate } from '../lib/router.svelte';
  import type { Take } from '../lib/types';

  let takes = $state<Take[]>([]);
  let loading = $state(true);
  let error = $state('');
  let busy = $state<string | null>(null);
  let selected = $state<string[]>([]);
  let combining = $state(false);

  async function load(): Promise<void> {
    loading = true;
    error = '';
    try {
      const result = await api.listTakes();
      takes = result.takes;
      selected = selected.filter((id) => result.takes.some((take) => take.id === id));
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      loading = false;
    }
  }

  async function remove(take: Take): Promise<void> {
    const question =
      take.kind === 'composition'
        ? `Delete the composition "${take.title}"? This cannot be undone.`
        : `Delete "${take.title}" and its recording? This cannot be undone.`;
    const confirmed = await confirm({
      title: take.kind === 'composition' ? 'Delete composition?' : 'Delete recording?',
      message: question,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!confirmed) return;
    busy = take.id;
    try {
      await api.deleteTake(take.id);
      takes = takes.filter((item) => item.id !== take.id);
      selected = selected.filter((id) => id !== take.id);
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      busy = null;
    }
  }

  async function rename(take: Take): Promise<void> {
    const title = await promptText({
      title: take.kind === 'composition' ? 'Rename composition' : 'Rename recording',
      value: take.title,
      inputLabel: take.kind === 'composition' ? 'Composition title' : 'Recording title',
      confirmLabel: 'Rename',
    });
    if (!title || title.trim() === take.title) return;
    busy = take.id;
    try {
      const updated = await api.updateTitle(take.id, title);
      takes = takes.map((item) => (item.id === updated.id ? { ...item, ...updated } : item));
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      busy = null;
    }
  }

  async function recover(take: Take): Promise<void> {
    busy = take.id;
    try {
      const updated = await api.finalizeTake(take.id);
      takes = takes.map((item) => (item.id === updated.id ? { ...item, ...updated } : item));
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      busy = null;
    }
  }

  function toggle(take: Take): void {
    if (take.kind === 'composition') return;
    selected = selected.includes(take.id)
      ? selected.filter((id) => id !== take.id)
      : [...selected, take.id];
  }

  function selectedOrder(take: Take): number {
    return selected.indexOf(take.id) + 1;
  }

  async function combine(): Promise<void> {
    if (selected.length < 2 || combining) return;
    combining = true;
    error = '';
    try {
      const composition = await api.createComposition({
        title: `Composition · ${selected.length} recordings`,
        takeIds: selected,
      });
      navigate(`/composition/${composition.id}`);
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      combining = false;
    }
  }

  onMount(() => {
    void load();
  });
</script>

<div class="page-head">
  <div>
    <span class="eyebrow">Your local archive</span>
    <h1>Recordings</h1>
    <p>
      Every take stays on this machine. Open one to edit the cut, zoom, and annotations, select two
      or more to staple them into a composition, or start a new screen recording.
    </p>
  </div>
  <div class="row">
    <button class="btn" onclick={() => void load()} disabled={loading}>Refresh</button>
    <a class="btn btn-primary" href="#/record">New recording</a>
  </div>
</div>

{#if selected.length > 0}
  <div class="combine-bar panel">
    <span>
      <strong>{selected.length}</strong>
      {selected.length === 1 ? 'recording selected' : 'recordings selected, in this order'}
    </span>
    <span class="hint">The numbers on the cards set the sequence.</span>
    <span class="spacer"></span>
    <button class="btn btn-sm" onclick={() => (selected = [])} disabled={combining}>Clear</button>
    <button
      class="btn btn-sm btn-primary"
      onclick={() => void combine()}
      disabled={selected.length < 2 || combining}
    >
      {combining ? 'Combining…' : 'Combine into composition'}
    </button>
  </div>
{/if}

{#if error}
  <div class="notice error" style="margin-bottom:1rem">
    <strong>Something went wrong.</strong> {error}
  </div>
{/if}

{#if loading}
  <div class="empty"><p>Loading recordings…</p></div>
{:else if takes.length === 0}
  <div class="empty">
    <div>
      <span class="eyebrow">Nothing recorded yet</span>
      <h2>Start with a window</h2>
      <p style="max-width:46ch;margin:0.5rem auto 1.2rem">
        Window capture keeps the editor out of the video. You can record a whole monitor too, but
        then switch away during the countdown and stop with the local shortcut.
      </p>
      <a class="btn btn-primary" href="#/record">Record a screencast</a>
    </div>
  </div>
{:else}
  <div class="library-grid">
    {#each takes as take (take.id)}
      <article class="take-card" class:busy={busy === take.id} class:selected={selected.includes(take.id)}>
        {#if take.kind !== 'composition'}
          <button
            class="select-toggle"
            class:on={selected.includes(take.id)}
            aria-pressed={selected.includes(take.id)}
            title={selected.includes(take.id) ? 'Remove from composition' : 'Select for a composition'}
            onclick={() => toggle(take)}
          >
            {#if selected.includes(take.id)}
              {selectedOrder(take)}
            {:else}
              <span aria-hidden="true">+</span>
            {/if}
          </button>
        {/if}
        <a class="take-link" href={take.kind === 'composition' ? `#/composition/${take.id}` : `#/take/${take.id}`}>
          <div class="poster">
            {#if take.hasPoster}
              <img src={takePosterUrl(take)} alt="" loading="lazy" />
            {:else}
              <div class="poster-fallback" aria-hidden="true">
                <svg viewBox="0 0 120 70" width="100%" height="100%">
                  <path
                    d="M12 44c5-19 26-29 45-21 18 8 19 29 2 37-16 7-38 2-41-9-3-9 8-16 23-16 13 0 24 5 28 12"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2.4"
                    stroke-linecap="round"
                  />
                  <circle cx="82" cy="24" r="4" fill="currentColor" />
                </svg>
              </div>
            {/if}
            {#if take.kind === 'composition'}
              <span class="badge composition poster-badge">Composition</span>
            {:else}
              <span class="badge {take.status} poster-badge">{take.status}</span>
            {/if}
            <span class="duration">{take.durationMs ? formatDuration(take.durationMs) : '—'}</span>
          </div>
          <div class="take-body">
            <div class="take-title-row">
              <h3>{take.title}</h3>
            </div>
            <div class="take-meta">
              <span>{sourceLabel(take.source)}</span>
              <span>·</span>
              <span>{take.width && take.height ? `${take.width}×${take.height}` : 'Video'}</span>
              {#if take.kind !== 'composition'}
                <span>·</span>
                <span>{formatBytes(take.sizeBytes)}</span>
              {/if}
            </div>
            <div class="take-date">{formatDate(take.createdAt)}</div>
          </div>
        </a>
        <div class="take-actions">
          <a
            class="btn btn-sm"
            href={take.kind === 'composition' ? `#/composition/${take.id}` : `#/take/${take.id}/edit`}
          >Edit</a>
          {#if take.kind !== 'composition' && (take.status === 'recording' || take.status === 'failed')}
            <button class="btn btn-sm" onclick={() => void recover(take)} disabled={busy === take.id}>
              Recover
            </button>
          {/if}
          <button class="btn btn-sm" onclick={() => void rename(take)} disabled={busy === take.id}>
            Rename
          </button>
          <span class="spacer"></span>
          <button class="btn btn-sm btn-danger" onclick={() => void remove(take)} disabled={busy === take.id}>
            Delete
          </button>
        </div>
      </article>
    {/each}
  </div>
{/if}

<style>
  .library-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
    gap: 1.1rem;
  }

  .combine-bar {
    display: flex;
    align-items: center;
    gap: 0.7rem;
    flex-wrap: wrap;
    margin-bottom: 1rem;
    padding: 0.65rem 0.8rem;
    background: color-mix(in srgb, var(--accent) 7%, var(--panel));
    border-color: color-mix(in srgb, var(--accent) 26%, var(--line));
  }

  .take-card {
    position: relative;
    display: flex;
    flex-direction: column;
    height: 100%;
    overflow: hidden;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--panel);
    box-shadow: var(--shadow);
    transition: border-color 160ms ease, box-shadow 160ms ease;
  }

  .take-card:hover {
    border-color: color-mix(in srgb, var(--accent) 58%, var(--line));
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent) 18%, transparent), var(--shadow);
  }

  .take-card.selected {
    border-color: var(--accent);
    box-shadow: 0 0 0 2px var(--accent-dim), var(--shadow);
  }

  .select-toggle {
    position: absolute;
    top: 0.55rem;
    left: 0.55rem;
    z-index: 2;
    display: grid;
    place-items: center;
    width: 1.7rem;
    height: 1.7rem;
    padding: 0;
    border: 1px solid rgba(255, 255, 255, 0.28);
    border-radius: 50%;
    background: rgba(8, 10, 13, 0.72);
    color: #fff;
    font-family: var(--font-mono);
    font-size: 0.82rem;
    font-weight: 600;
    backdrop-filter: blur(6px);
  }

  .select-toggle:hover {
    border-color: var(--accent-soft);
    background: rgba(8, 10, 13, 0.9);
  }

  .select-toggle.on {
    border-color: transparent;
    background: var(--accent);
    color: #1a0b05;
  }

  .take-card.busy {
    opacity: 0.55;
    pointer-events: none;
  }

  .take-link {
    display: flex;
    flex: 1;
    flex-direction: column;
  }

  .poster {
    position: relative;
    aspect-ratio: 16 / 9;
    overflow: hidden;
    background: #080a0d;
    border-bottom: 1px solid var(--line-soft);
  }

  /* Show the whole cover. A square or portrait recording keeps its aspect and sits on the dark
     poster area instead of being cropped to 16:9. */
  .poster img {
    width: 100%;
    height: 100%;
    object-fit: contain;
    display: block;
  }

  .poster-fallback {
    width: 100%;
    height: 100%;
    padding: 1.2rem 2.4rem;
    color: var(--accent);
    background:
      linear-gradient(135deg, rgba(255, 107, 61, 0.08), transparent 45%),
      linear-gradient(315deg, rgba(125, 211, 252, 0.06), transparent 45%),
      var(--bg-soft);
    opacity: 0.9;
  }

  .poster-badge {
    position: absolute;
    top: 0.55rem;
    right: 0.55rem;
    z-index: 2;
    background: rgba(8, 10, 13, 0.76);
    backdrop-filter: blur(6px);
  }

  .duration {
    position: absolute;
    right: 0.6rem;
    bottom: 0.55rem;
    padding: 0.12rem 0.45rem;
    border-radius: 6px;
    background: rgba(0, 0, 0, 0.66);
    color: #fff;
    font-family: var(--font-mono);
    font-size: 0.72rem;
  }

  .take-body {
    flex: 1;
    padding: 0.9rem 1rem 0.55rem;
  }

  .take-title-row {
    display: flex;
    align-items: flex-start;
    gap: 0.5rem;
  }

  .take-title-row h3 {
    font-size: 1.02rem;
    line-height: 1.3;
    overflow: hidden;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
  }

  .take-meta {
    display: flex;
    gap: 0.35rem;
    flex-wrap: wrap;
    margin-top: 0.4rem;
    color: var(--muted);
    font-size: 0.78rem;
  }

  .take-date {
    margin-top: 0.25rem;
    color: var(--faint);
    font-size: 0.76rem;
  }

  .take-actions {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    margin-top: auto;
    padding: 0.55rem 1rem 0.85rem;
    flex-wrap: wrap;
  }
</style>
