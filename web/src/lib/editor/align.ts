import type { SpeedSegment, TakeProject, TimeEdge } from '../types';
import { buildTimeMap } from './time';

/**
 * Finds the source-time boundary that places a speed segment's output edge at `wantedOutputMs`.
 *
 * A speed edge lives in source time and changing it rewrites the output timeline, so converting the
 * requested output time through the current map is wrong: the new segment changes the mapping that
 * produced the playhead. The output edge is monotonic in the source boundary, so a bounded binary
 * search over candidate maps is exact and easy to reason about.
 */
export function findSpeedBoundary(
  project: TakeProject,
  sourceDurationMs: number,
  segment: SpeedSegment,
  edge: TimeEdge,
  wantedOutputMs: number,
): number {
  const field = edge === 'start' ? 'startMs' : 'endMs';
  const minSource = edge === 'start' ? 0 : segment.startMs + 100;
  const maxSource =
    edge === 'start' ? Math.max(0, segment.endMs - 100) : Math.max(0, sourceDurationMs);
  if (maxSource <= minSource) return segment[field];

  return searchBoundary(project, sourceDurationMs, segment, edge, wantedOutputMs, minSource, maxSource);
}

/**
 * Moves a speed range so its output start lands on `wantedOutputMs` while keeping its source length.
 * A start alignment is a move, not a trim, so the end shifts by the same source delta.
 */
export function findSpeedStartPreservingLength(
  project: TakeProject,
  sourceDurationMs: number,
  segment: SpeedSegment,
  wantedOutputMs: number,
): { startMs: number; endMs: number } {
  const duration = Math.max(0, sourceDurationMs);
  const length = Math.min(duration, Math.max(100, segment.endMs - segment.startMs));
  const maxStart = Math.max(0, duration - length);
  if (maxStart <= 0) {
    return { startMs: 0, endMs: Math.min(duration, length) };
  }
  const startMs = searchBoundary(
    project,
    duration,
    segment,
    'start',
    wantedOutputMs,
    0,
    maxStart,
    (candidate) => ({ startMs: candidate, endMs: Math.min(duration, candidate + length) }),
  );
  return { startMs, endMs: Math.min(duration, startMs + length) };
}

function searchBoundary(
  project: TakeProject,
  sourceDurationMs: number,
  segment: SpeedSegment,
  edge: TimeEdge,
  wantedOutputMs: number,
  minSource: number,
  maxSource: number,
  applyRange: (candidate: number) => Pick<SpeedSegment, 'startMs' | 'endMs'> = (
    candidate,
  ) =>
    edge === 'start'
      ? { startMs: candidate, endMs: segment.endMs }
      : { startMs: segment.startMs, endMs: candidate },
): number {
  let lo = minSource;
  let hi = maxSource;
  let best = edge === 'start' ? segment.startMs : segment.endMs;
  let bestDelta = Number.POSITIVE_INFINITY;
  // 20 halvings resolve a typical recording to a few milliseconds without a perceptible pause.
  for (let step = 0; step < 20; step += 1) {
    const mid = (lo + hi) / 2;
    const candidate = Math.round(mid);
    const range = applyRange(candidate);
    const draft: TakeProject = {
      ...project,
      time: {
        ...project.time,
        speeds: project.time.speeds.map((item) =>
          item.id === segment.id ? { ...item, ...range } : item,
        ),
      },
    };
    const timed = buildTimeMap(draft, sourceDurationMs).speeds.find(
      (item) => item.id === segment.id,
    );
    if (!timed) return edge === 'start' ? segment.startMs : segment.endMs;
    const actual = edge === 'start' ? timed.outStartMs : timed.outEndMs;
    const delta = actual - wantedOutputMs;
    if (Math.abs(delta) < Math.abs(bestDelta)) {
      bestDelta = delta;
      best = candidate;
    }
    if (delta < 0) lo = mid;
    else hi = mid;
  }
  return best;
}
