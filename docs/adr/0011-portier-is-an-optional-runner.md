# 0011 — Portier is an optional runner, not a dependency

Status: accepted

- The normal binary is unchanged. Portier is opt-in through `roughcast install`;
  without it Roughcast keeps its TCP server, tray, browser opening and PWA flow
  exactly as before.
- `roughcast install` registers by **name**, stores the pointer in
  `portier.json` in the data directory, and never treats the binary path as the
  identity. `uninstall` removes only the registration; takes stay.
- Portier mode starts `roughcast serve --data-dir … --socket …`. The socket mode
  is headless and never opens a browser. `POST /api/v1/quit` gives Portier a
  graceful stop; `/api/v1/status` reports `lifecycle` and `busy`.
- A mise installation uses the mise runner (`--mise --mise-tool`); Portier
  resolves the version at each start and never stores the version path. Portier
  itself is installed from a concrete binary path.
- While the PWA is open, the SPA keeps one app-wide `/api/v1/control/events` SSE
  stream open. Portier counts that request as activity, so a lazy app is not
  idle-stopped under an open window. Closing the PWA ends the stream and lets
  the idle timeout stop the app.
- A recording makes `/api/v1/status` report `busy: true`; `roughcast restart`
  refuses then and requires `--force`. Restarting a recording would destroy the
  take.
- Consequences: Portier remains a separate supervisor and proxy; Roughcast does
  not grow a package manager, an autostart implementation or a PWA launcher.
  A managed origin is stable across restarts; changing it is a new PWA install.
