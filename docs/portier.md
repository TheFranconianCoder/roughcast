# Portier integration (optional)

Roughcast runs standalone without Portier. The integration is an opt-in choice:
Portier provides a stable origin, starts `roughcast serve` on demand and proxies it
over a Unix socket. The normal binary, the tray and the standalone TCP server
are unchanged.

## Requirements

- The `portier` CLI on `PATH`.
- An installed Roughcast binary; a `go run` temporary build is not supported.
- An installed Portier agent (`portier install`).

`roughcast install` fails with a clear message when Portier is missing. It does
not install Portier.

## Commands

```bash
roughcast install      # register this installation with Portier
roughcast uninstall    # remove the registration; takes are kept
roughcast status       # registration, running state, update hint
roughcast restart      # restart the Portier-managed instance
```

Flags:

```text
--name NAME        portier registration name (default: roughcast)
--data-dir DIR     data directory (default: the usual per-user path)
--mode lazy|eager  start behavior (default: lazy)
--mise             run through `mise exec`
--mise-tool NAME   mise executable name (default: --name)
--mise-dir DIR     mise config directory (optional)
--mise-bin PATH    mise binary (optional)
--no-open          do not open the URL after registration
```

`--force` on `restart` restarts even while a recording is in progress.

## Identity

Portier registers an app by its **name**, independent of its binary path. The name is
independent of the mise tool name:

```text
roughcast install --name roughcast --mise --mise-tool tk
```

After a successful registration, `roughcast install` writes
`<data-dir>/portier.json`:

```json
{
  "name": "roughcast",
  "origin": "http://127.0.0.231:41001",
  "registered_at": "2026-12-13T…"
}
```

`status`, `restart` and `uninstall` read this pointer. If it is missing, they
default to `roughcast`; `--name` overrides it. Multiple data directories can
hold multiple registrations, each with its own name and origin.

## What Portier starts

In Portier mode Roughcast listens on a Unix socket instead of a TCP port:

```text
roughcast serve --data-dir <data-dir> --socket /run/user/…/roughcast.sock
```

There is no tray and no browser opening in this mode. Portier holds the public
origin, proxies HTTP and keeps the origin stable across restarts. Roughcast
holds an exclusive lock next to the socket and refuses to start when a live
listener already answers there, so a stale Portier supervisor or a manual
start cannot silently take over the path.

While the PWA is open, the app keeps one `/api/v1/control/events` SSE stream
open. Portier counts that live request as activity, so a `lazy` app is not
idle-stopped under an open window. Closing the PWA ends the stream; after
`idle_timeout` Portier stops the app. The stream is app-wide; the Recorder
subscribes to the same connection for stop/pause/resume commands. The Settings
page shows the origin the window was opened from; `/api/v1/system` also reports
`outerOrigin` from the `PORTIER_ORIGIN` environment for other callers. The app's
`/api/v1/status` reports `lifecycle`, `version` and `busy`; `/api/v1/quit`
shuts it down gracefully.

## Updates and restarts

- `lazy` (default): after `mise upgrade` or a new binary, closing the PWA and
  waiting for the idle stop is enough; the next open starts the new version.
- `eager`: run `roughcast restart` after the update.
- `roughcast restart` refuses while a recording is in progress (`busy: true` in
  `/api/v1/status`); use `--force` only when you are sure.
- The origin is preserved across re-registration, so the installed PWA keeps
  working.
- `roughcast install` is idempotent; re-running it updates the registration and
  preserves the origin.

## Uninstall

`roughcast uninstall` removes the Portier registration and the local
`portier.json` pointer. It does not delete takes, the data directory or the
installed PWA. Remove the PWA from the browser separately.

## Standalone mode

`roughcast` without arguments still starts the TCP server on
`127.0.0.1:47801`, opens the browser and shows the tray. `roughcast install`
refuses while such a standalone instance is running, because Portier would
start a second process on the same take store. Close the window/tray first.
