# 0005 — Loopback by default, and a token for the control channel

**Status:** accepted

**Date:** 2026-11-29

## Context

The app is a desktop tool, not a service. Its HTTP API can create takes, read media and export
files. A web page in the user's browser can reach `127.0.0.1` too, so "it runs locally" is not by
itself a security boundary. The control channel also has to be callable from a desktop shortcut
(`roughcast ctl stop`) without a browser at all.

## Decision

- The server binds `127.0.0.1:47801` by default. Binding `--addr` to another interface is an
  explicit trust decision; the app has no login.
- API responses use `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.
- Requests with a non-empty `Origin` are accepted only from `127.0.0.1`, `localhost` or `::1`.
  This keeps the Vite dev server working on another local port and rejects cross-site writes.
- The control endpoints require the persistent token from `control.token` in the
  `X-Roughcast-Token` header. It is 32 random bytes, compared in constant time, and the CLI and the
  tray are the only producers.
- `control.json` publishes the resolved URL and token while the server runs and is removed on
  shutdown; `control.token` persists so a shortcut survives a restart.
- The tray sends the same command in-process, without HTTP.

## Consequences

- A random web page cannot stop or pause a recording, even though it can reach the loopback port.
- The rest of the API relies on loopback plus the origin check, not on a token. A wider bind exposes
  it. Documentation must say so rather than imply authentication.
- The token is a bearer secret on disk with user permissions; it is not a multi-user credential.
- The dev origin allowlist is a fixed set of loopback names, not a CORS policy that trusts the
  network.
