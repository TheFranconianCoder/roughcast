<script lang="ts">
  import { tick } from 'svelte';

  export interface DropdownOption {
    value: string;
    label: string;
    group?: string;
    style?: string;
  }

  let {
    value,
    options,
    onSelect,
    ariaLabel = 'Select',
    align = 'left',
    compact = false,
    full = false,
  }: {
    value: string;
    options: DropdownOption[];
    onSelect: (value: string) => void;
    ariaLabel?: string;
    align?: 'left' | 'right';
    compact?: boolean;
    full?: boolean;
  } = $props();

  const uid = `dd-${Math.random().toString(36).slice(2)}`;
  let container: HTMLDivElement | undefined;
  let triggerEl: HTMLButtonElement | undefined;
  let open = $state(false);
  let activeIndex = $state(-1);
  let menuStyle = $state('');

  const selected = $derived(options.find((option) => option.value === value) ?? options[0]);

  function revealSelected(): void {
    void tick().then(() => {
      const chosen =
        container?.querySelector<HTMLElement>('.dropdown-option.selected') ??
        container?.querySelector<HTMLElement>('.dropdown-option.active');
      chosen?.scrollIntoView({ block: 'nearest' });
    });
  }

  function openMenu(): void {
    activeIndex = Math.max(
      0,
      options.findIndex((option) => option.value === value),
    );
    const rect = triggerEl?.getBoundingClientRect();
    if (rect) {
      const viewportHeight = window.innerHeight;
      const viewportWidth = window.innerWidth;
      const openUp = viewportHeight - rect.bottom < 250 && rect.top > viewportHeight - rect.bottom;
      const minWidth = Math.max(rect.width, 11 * 16);
      const horizontal =
        align === 'right'
          ? `right:${Math.max(8, viewportWidth - rect.right)}px;left:auto;`
          : `left:${Math.max(8, Math.min(rect.left, viewportWidth - minWidth - 8))}px;right:auto;`;
      const vertical = openUp
        ? `bottom:${viewportHeight - rect.top + 4}px;top:auto;max-height:${Math.max(120, rect.top - 12)}px;`
        : `top:${rect.bottom + 4}px;bottom:auto;max-height:${Math.max(120, viewportHeight - rect.bottom - 12)}px;`;
      menuStyle = `${horizontal}${vertical}min-width:${minWidth}px;`;
    }
    open = true;
    revealSelected();
  }

  function closeMenu(): void {
    open = false;
    triggerEl?.focus();
  }

  function choose(option: DropdownOption): void {
    onSelect(option.value);
    closeMenu();
  }

  function toggle(): void {
    if (open) closeMenu();
    else openMenu();
  }

  $effect(() => {
    if (!open) return;
    const close = () => {
      open = false;
    };
    const onScroll = (event: Event) => {
      if (!container?.contains(event.target as Node)) open = false;
    };
    window.addEventListener('resize', close);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', onScroll, true);
    };
  });

  function onKeydown(event: KeyboardEvent): void {
    event.stopPropagation();
    if (!open) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openMenu();
      }
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (options.length === 0) return;
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      activeIndex = (activeIndex + delta + options.length) % options.length;
      revealSelected();
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      const option = options[activeIndex];
      if (option) choose(option);
      return;
    }
    if (event.key === 'Tab') open = false;
  }
</script>

<div class="dropdown" class:compact class:full bind:this={container}>
  <button
    bind:this={triggerEl}
    type="button"
    class="dropdown-trigger"
    aria-haspopup="listbox"
    aria-expanded={open}
    aria-controls={`${uid}-menu`}
    aria-label={ariaLabel}
    onclick={toggle}
    onkeydown={onKeydown}
  >
    <span class="dropdown-value" style={selected?.style}>{selected?.label ?? '—'}</span>
    <span class="chevron" aria-hidden="true">⌄</span>
  </button>

  {#if open}
    <div class="dropdown-scrim" aria-hidden="true" onpointerdown={() => (open = false)}></div>
    <div
      id={`${uid}-menu`}
      class="dropdown-menu"
      role="listbox"
      aria-label={ariaLabel}
      tabindex="-1"
      style={menuStyle}
    >
      {#each options as option, index (option.value)}
        {#if option.group && (index === 0 || options[index - 1]?.group !== option.group)}
          <div class="dropdown-group">{option.group}</div>
        {/if}
        <button
          id={`${uid}-${index}`}
          type="button"
          class="dropdown-option"
          class:active={index === activeIndex}
          class:selected={option.value === value}
          role="option"
          aria-selected={option.value === value}
          style={option.style}
          onmouseenter={() => (activeIndex = index)}
          onclick={() => choose(option)}
        >
          <span>{option.label}</span>
          {#if option.value === value}
            <span class="check" aria-hidden="true">✓</span>
          {/if}
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .dropdown {
    position: relative;
    display: inline-block;
    min-width: 6.5rem;
  }

  .dropdown.full {
    display: block;
    width: 100%;
    min-width: 0;
  }

  .dropdown-trigger {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    width: 100%;
    min-height: 2rem;
    padding: 0.28rem 0.45rem;
    border: 1px solid var(--line);
    border-radius: 7px;
    background: var(--bg-soft);
    color: var(--text);
    font-size: 0.78rem;
    text-align: left;
  }

  .dropdown-trigger:hover {
    border-color: var(--faint);
  }

  .dropdown-trigger:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }

  .compact .dropdown-trigger {
    min-height: 1.85rem;
    padding: 0.18rem 0.35rem;
    font-size: 0.72rem;
  }

  .dropdown-value {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }

  .chevron {
    flex-shrink: 0;
    color: var(--faint);
    font-size: 0.8rem;
    line-height: 1;
    transform: translateY(-1px);
  }

  .dropdown-scrim {
    position: fixed;
    inset: 0;
    z-index: 50;
  }

  .dropdown-menu {
    position: fixed;
    z-index: 51;
    overflow-y: auto;
    padding: 0.25rem;
    border: 1px solid var(--line);
    border-radius: 9px;
    background: var(--panel);
    box-shadow: var(--shadow);
    scrollbar-width: thin;
    scrollbar-color: var(--line) transparent;
  }

  .dropdown-group {
    padding: 0.4rem 0.45rem 0.2rem;
    color: var(--faint);
    font-size: 0.6rem;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  .dropdown-option {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    width: 100%;
    padding: 0.38rem 0.45rem;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--muted);
    font-size: 0.8rem;
    text-align: left;
    white-space: nowrap;
  }

  .dropdown-option:hover,
  .dropdown-option.active {
    background: var(--bg-soft);
    color: var(--text);
  }

  .dropdown-option.selected {
    color: var(--accent-soft);
  }

  .dropdown-option .check {
    color: var(--accent);
    font-size: 0.75rem;
  }
</style>
