import type { CutoutSegment } from '../types';

export interface KeptRange {
  startMs: number;
  endMs: number;
}

/**
 * Returns the timeline ranges that remain after the cut out markers are removed from the export
 * range. Cut outs outside the range are ignored; overlapping markers are merged.
 */
export function keptRanges(
  cutouts: CutoutSegment[],
  startMs: number,
  endMs: number,
): KeptRange[] {
  const start = Math.max(0, Math.min(startMs, endMs));
  const end = Math.max(start, Math.max(startMs, endMs));
  if (end <= start + 1) return [];

  const cuts: Array<{ startMs: number; endMs: number }> = [];
  for (const cutout of cutouts) {
    const cutStart = Math.max(start, cutout.startMs);
    const cutEnd = Math.min(end, cutout.endMs);
    if (cutEnd > cutStart + 1) cuts.push({ startMs: cutStart, endMs: cutEnd });
  }
  cuts.sort((a, b) => a.startMs - b.startMs);
  const merged: Array<{ startMs: number; endMs: number }> = [];
  for (const cut of cuts) {
    const last = merged[merged.length - 1];
    if (last && cut.startMs <= last.endMs + 0.001) {
      last.endMs = Math.max(last.endMs, cut.endMs);
    } else {
      merged.push({ ...cut });
    }
  }

  const kept: KeptRange[] = [];
  let cursor = start;
  for (const cut of merged) {
    if (cut.startMs > cursor) kept.push({ startMs: cursor, endMs: cut.startMs });
    cursor = Math.max(cursor, cut.endMs);
    if (cursor >= end) break;
  }
  if (cursor < end) kept.push({ startMs: cursor, endMs: end });
  return kept;
}

/** Export duration after the cut out markers are removed. */
export function keptDuration(
  cutouts: CutoutSegment[],
  startMs: number,
  endMs: number,
): number {
  return keptRanges(cutouts, startMs, endMs).reduce(
    (sum, range) => sum + (range.endMs - range.startMs),
    0,
  );
}
