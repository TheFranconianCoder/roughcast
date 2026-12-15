<script lang="ts">
  import { onMount } from 'svelte';
  import Library from './components/Library.svelte';
  import Recorder from './components/Recorder.svelte';
  import Player from './components/Player.svelte';
  import Editor from './components/Editor.svelte';
  import Settings from './components/Settings.svelte';
  import ConfirmDialog from './components/ui/ConfirmDialog.svelte';
  import PromptDialog from './components/ui/PromptDialog.svelte';
  import { connectControlEvents } from './lib/control-events';
  import { loadFonts } from './lib/fonts';
  import { route } from './lib/router.svelte';

  interface InstallPrompt extends Event {
    prompt: () => Promise<void>;
    userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  }

  let installPrompt = $state<InstallPrompt | null>(null);
  let installed = $state(false);

  onMount(() => {
    void loadFonts();
    const disconnectControl = connectControlEvents();

    installed = window.matchMedia('(display-mode: standalone)').matches;
    const onBeforeInstall = (event: Event) => {
      event.preventDefault();
      installPrompt = event as InstallPrompt;
    };
    const onInstalled = () => {
      installed = true;
      installPrompt = null;
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
      disconnectControl();
    };
  });

  async function install(): Promise<void> {
    if (!installPrompt) return;
    await installPrompt.prompt();
    await installPrompt.userChoice;
    installPrompt = null;
  }

  const current = $derived(route());

  function active(name: string): 'page' | undefined {
    return current.name === name ? 'page' : undefined;
  }
</script>

{#if current.name === 'edit' || current.name === 'composition'}
  <Editor id={current.id} />
{:else}
  <div class="app-shell">
    <header class="site-header">
      <a class="brand" href="#/" aria-label="Roughcast home">
        roughcast <span>local screencast studio</span>
      </a>
      <nav class="site-nav" aria-label="Main navigation">
        <a href="#/" aria-current={active('library')}>Library</a>
        <a href="#/record" aria-current={active('record')}>Record</a>
        <a href="#/settings" aria-current={active('settings')}>Settings</a>
      </nav>
    </header>

    <div class="app-scroll">
      <main class="main">
        {#if current.name === 'library'}
          <Library />
        {:else if current.name === 'record'}
          <Recorder />
        {:else if current.name === 'settings'}
          <Settings />
        {:else if current.name === 'take'}
          <Player id={current.id} />
        {:else}
          <Library />
        {/if}
      </main>

      <footer class="main" style="padding-top:0;padding-bottom:2rem;color:var(--faint);font-size:0.78rem">
        <div class="row">
          <span>Roughcast runs entirely on this machine. Your recordings are never uploaded.</span>
          <span class="spacer"></span>
          {#if installed}
            <span class="install-state">Installed app</span>
          {:else if installPrompt}
            <button class="btn btn-ghost btn-sm" onclick={install}>Install app</button>
          {/if}
        </div>
      </footer>
    </div>
  </div>
{/if}

<ConfirmDialog />
<PromptDialog />
