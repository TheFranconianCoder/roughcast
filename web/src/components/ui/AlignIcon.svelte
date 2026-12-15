<script lang="ts">
  let {
    kind,
  }: {
    kind: 'start' | 'end' | 'link-start' | 'link-end' | 'unlink';
  } = $props();
</script>

<svg viewBox="0 0 14 14" aria-hidden="true" focusable="false">
  {#if kind === 'start'}
    <path d="M2.5 1.5v11" />
    <path d="M11.5 7H5.2" />
    <path d="M7.4 4.6 5 7l2.4 2.4" />
  {:else if kind === 'end'}
    <path d="M11.5 1.5v11" />
    <path d="M2.5 7h6.3" />
    <path d="m6.6 4.6 2.4 2.4-2.4 2.4" />
  {:else if kind === 'link-start'}
    <path d="M2.5 1.5v11" />
    <path d="M12.5 7H5.4" />
    <path d="M7.6 4.6 5.2 7l2.4 2.4" />
    <circle cx="12" cy="7" r="1.1" />
  {:else if kind === 'link-end'}
    <path d="M11.5 1.5v11" />
    <path d="M1.5 7h7.1" />
    <path d="m6.4 4.6 2.4 2.4-2.4 2.4" />
    <circle cx="2" cy="7" r="1.1" />
  {:else}
    <path d="M5.8 8.2 4.3 9.7a2.1 2.1 0 0 1-3-3l1.5-1.5" />
    <path d="m8.2 5.8 1.5-1.5a2.1 2.1 0 0 1 3 3l-1.5 1.5" />
    <path d="M2.2 2.2 11.8 11.8" />
  {/if}
</svg>

<style>
  svg {
    display: block;
    width: 0.85rem;
    height: 0.85rem;
  }

  path {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.25;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  circle {
    fill: currentColor;
    stroke: none;
  }
</style>
