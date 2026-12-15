# 0007 — Edge links are follower constraints on overlays only

**Status:** accepted

**Date:** 2026-12-01

## Context

Aligning an element to another element is a frequent editing step. An alignment that is only a
one-shot move is stale as soon as either element changes, and a speed change rewrites the output
timeline for everything after it. The editor therefore needs a way to keep two edges aligned over
time. A general constraint solver would be a second time model and would fight the existing
`buildTimeMap()` mapping.

## Decision

- A link stores one follower edge (`start` or `end`) and one target edge (`start` or `end`). All
  four combinations are allowed and persisted in `TakeProject.links`.
- A **start** link is a move constraint: the follower's start follows the target edge and its
  current length is preserved, so the end shifts with it. An **end** link is a trim constraint: the
  start stays and the end follows the target edge, changing the length.
- Followers are limited to overlay elements: annotations, zoom segments and cut outs. Their edge is
  a plain output-time value, so applying a link never changes the time map.
- Holds, placeholders and speed ranges can be **targets** but not followers. Moving a freeze or
  speed range changes the source-to-output mapping for every later element, so a follower must not
  feed back into that mapping.
- A link is rejected when, together with the follower's existing links, it would not keep the start
  before the end or would push an edge past the timeline end. The sidebar disables the option and
  the commit path re-checks it.
- Links are resolved after loading and after every project change, in at most four passes to
  resolve chains. A missing target drops its link. A cycle created in the UI is rejected before it
  is stored.
- A linked edge is not editable in the inspector; the user unlinks first. The Duration field is
  disabled while the end is linked, because length changes move the end by definition.
- A time effect that is the follower of a reference alignment is aligned once. The sidebar does not
  create a link for it.

## Consequences

- Moving a linked target keeps the follower aligned without a second renderer or a solver.
- Aligning a speed range to the playhead goes through `patchSpeed()`, because only that path knows
  how to shift the overlays that follow the changed span. A start alignment also moves the speed end
  so the range keeps its source length; an end alignment trims it.
- Two links that demand conflicting edges (for example both edges pinned to different targets) can
  still force a minimum duration on the free edge. A start link is applied as a move and an end link
  as a trim, so the outcome of a conflict is visible and predictable rather than an invisible
  constraint failure.
- Adding another follower kind requires proving that it cannot change the time map. A speed range
  cannot satisfy that rule.
