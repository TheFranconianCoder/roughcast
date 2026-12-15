# 0006 — One SQLite connection, and one mutex for finalization

**Status:** accepted

**Date:** 2026-11-29

## Context

SQLite allows many readers but one writer. `database/sql` pools connections by default, so a write
in one goroutine and another write in another goroutine can hit `SQLITE_BUSY` under load, and
`modernc.org/sqlite` surfaces that as a lock error rather than a retry. The app is a single-user
loopback server with short transactions.

## Decision

- Open SQLite with WAL journaling, a 5 s busy timeout and foreign keys on.
- Set `SetMaxOpenConns(1)`: the process serializes all access through one connection. There is no
  connection pool and no second writer.
- Serialize chunk finalization and take deletion with a store mutex, so two requests cannot
  concatenate the same chunk directory or delete a take while it is being finished.
- Keep transactions short and never hold them across subprocess calls (ffmpeg, TTS).

## Consequences

- There are no write-lock surprises and no retry loop for `SQLITE_BUSY`.
- A long query blocks other requests. That is acceptable for one user and a local UI, and it is
  the reason slow work (TTS, ffmpeg) runs outside a transaction.
- Adding a second writer or a background job that writes must revisit this ADR; raising
  `SetMaxOpenConns` alone is not the fix.
- The database is metadata, not media. A take row and its directory are changed together by the
  store; nothing rebuilds a raw file from a row.
