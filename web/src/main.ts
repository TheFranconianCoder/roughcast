import { mount } from 'svelte';
import App from './App.svelte';
import './app.css';
import { trackWindowControls } from './lib/window-controls';

// The installed PWA uses the platform's in-window controls. Apply the geometry before the first
// render, so the header never paints over them and then jumps aside.
trackWindowControls();

const app = mount(App, {
  target: document.getElementById('app')!,
});

// The service worker is only for the built PWA. In Vite dev it would cache hashed
// modules between reloads and hide edits.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  });
}

export default app;
