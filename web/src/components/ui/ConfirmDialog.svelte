<script lang="ts">
  import { tick } from 'svelte';
  import { confirmDialog, settleConfirm } from '../../lib/dialogs.svelte';

  const request = $derived(confirmDialog.request);
  let panel = $state<HTMLDivElement | undefined>(undefined);
  let previousFocus: HTMLElement | null = null;

  $effect(() => {
    if (!request) return;
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    void tick().then(() => panel?.focus());

    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        settleConfirm(false);
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        settleConfirm(true);
        return;
      }
      if (event.key !== 'Tab' || !panel) return;
      const focusable = panel.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [tabindex]:not([tabindex="-1"])',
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
</script>

{#if request}
  <div class="confirm-overlay">
    <button
      class="confirm-backdrop"
      aria-label="Cancel"
      onclick={() => settleConfirm(false)}
    ></button>
    <div
      class="confirm-dialog"
      bind:this={panel}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="confirm-title"
      aria-describedby={request.message ? 'confirm-message' : undefined}
      tabindex="-1"
    >
      <h2 id="confirm-title">{request.title}</h2>
      {#if request.message}
        <p id="confirm-message">{request.message}</p>
      {/if}
      <div class="confirm-actions">
        <button class="btn" onclick={() => settleConfirm(false)}>
          {request.cancelLabel ?? 'Cancel'}
        </button>
        <button
          class="btn {request.danger ? 'btn-danger' : 'btn-primary'}"
          onclick={() => settleConfirm(true)}
        >
          {request.confirmLabel ?? 'Confirm'}
        </button>
      </div>
    </div>
  </div>
{/if}

<style>
  .confirm-overlay {
    position: fixed;
    inset: 0;
    z-index: 80;
    display: grid;
    place-items: center;
    padding: 1rem;
  }

  .confirm-backdrop {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    padding: 0;
    border: 0;
    background: rgba(3, 5, 8, 0.68);
    backdrop-filter: blur(4px);
  }

  .confirm-dialog {
    position: relative;
    width: min(440px, calc(100vw - 2rem));
    padding: 1.1rem 1.2rem 1rem;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--panel);
    box-shadow: var(--shadow);
    outline: none;
    animation: confirm-in 140ms ease-out;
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

  .confirm-actions {
    display: flex;
    justify-content: flex-end;
    gap: 0.5rem;
    margin-top: 1.15rem;
  }

  @keyframes confirm-in {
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
