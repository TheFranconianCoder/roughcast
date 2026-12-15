<script lang="ts">
  import { tick } from 'svelte';
  import { promptDialog, settlePrompt } from '../../lib/dialogs.svelte';

  const request = $derived(promptDialog.request);
  let panel = $state<HTMLDivElement | undefined>(undefined);
  let input = $state<HTMLInputElement | undefined>(undefined);
  let value = $state('');
  let previousFocus: HTMLElement | null = null;

  $effect(() => {
    const current = promptDialog.request;
    if (!current) return;
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    value = current.value;
    void tick().then(() => {
      input?.focus();
      input?.select();
    });

    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        settlePrompt(null);
        return;
      }
      if (event.key !== 'Tab' || !panel) return;
      const focusable = panel.querySelectorAll<HTMLElement>(
        'input:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      previousFocus?.focus?.();
    };
  });

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    settlePrompt(value);
  }
</script>

{#if request}
  <div class="prompt-overlay">
    <button
      class="prompt-backdrop"
      aria-label="Cancel"
      onclick={() => settlePrompt(null)}
    ></button>
    <div
      class="prompt-dialog"
      bind:this={panel}
      role="dialog"
      aria-modal="true"
      aria-labelledby="prompt-title"
      aria-describedby={request.message ? 'prompt-message' : undefined}
    >
      <form onsubmit={submit}>
        <h2 id="prompt-title">{request.title}</h2>
        {#if request.message}
          <p id="prompt-message">{request.message}</p>
        {/if}
        <label class="prompt-field">
          <span>{request.inputLabel ?? 'Title'}</span>
          <input bind:this={input} bind:value class="input" type="text" maxlength="200" />
        </label>
        <div class="prompt-actions">
          <button type="button" class="btn" onclick={() => settlePrompt(null)}>
            {request.cancelLabel ?? 'Cancel'}
          </button>
          <button type="submit" class="btn btn-primary">
            {request.confirmLabel ?? 'Save'}
          </button>
        </div>
      </form>
    </div>
  </div>
{/if}

<style>
  .prompt-overlay {
    position: fixed;
    inset: 0;
    z-index: 80;
    display: grid;
    place-items: center;
    padding: 1rem;
  }

  .prompt-backdrop {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    padding: 0;
    border: 0;
    background: rgba(3, 5, 8, 0.68);
    backdrop-filter: blur(4px);
  }

  .prompt-dialog {
    position: relative;
    width: min(440px, calc(100vw - 2rem));
    margin: 0;
    padding: 1.1rem 1.2rem 1rem;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--panel);
    box-shadow: var(--shadow);
    animation: prompt-in 140ms ease-out;
  }

  h2 {
    margin: 0;
    font-size: 1.08rem;
    font-weight: 600;
    letter-spacing: -0.01em;
  }

  p {
    margin: 0.45rem 0 0;
    color: var(--muted);
    font-size: 0.88rem;
    line-height: 1.55;
  }

  .prompt-field {
    display: grid;
    gap: 0.35rem;
    margin-top: 0.95rem;
  }

  .prompt-field span {
    color: var(--muted);
    font-size: 0.76rem;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }

  .prompt-actions {
    display: flex;
    justify-content: flex-end;
    gap: 0.5rem;
    margin-top: 1.15rem;
  }

  @keyframes prompt-in {
    from {
      opacity: 0;
      transform: translateY(6px) scale(0.985);
    }
    to {
      opacity: 1;
      transform: translateY(0) scale(1);
    }
  }
</style>
