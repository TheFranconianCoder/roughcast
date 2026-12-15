/**
 * One control event stream for the whole app.
 *
 * The server's `/api/v1/control/events` is a command channel with a heartbeat.
 * Keeping one connection open for the whole SPA also keeps a Portier-managed
 * backend active while the PWA is open: Portier counts a live SSE request as
 * activity and does not idle-stop the app. The Recorder subscribes to the
 * commands instead of opening a second stream of its own.
 */
type ControlListener = (command: string) => void;

let source: EventSource | null = null;
let refs = 0;
const listeners = new Set<ControlListener>();

export function connectControlEvents(): () => void {
  refs += 1;
  if (!source) {
    source = new EventSource('/api/v1/control/events');
    source.addEventListener('command', (event) => {
      try {
        const data = JSON.parse((event as MessageEvent).data) as { command?: string };
        if (!data.command) return;
        for (const listener of listeners) listener(data.command);
      } catch {
        // Ignore malformed control frames; the stream reconnects on its own.
      }
    });
  }
  return () => {
    refs -= 1;
    if (refs > 0) return;
    refs = 0;
    source?.close();
    source = null;
  };
}

export function onControlCommand(listener: ControlListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
