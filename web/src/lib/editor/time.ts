import type { HoldSegment, PlaceholderSegment, SpeedSegment, TakeProject } from '../types';

const SAMPLE_MS = 20;

export interface TimePoint {
  outMs: number;
  sourceMs: number;
}

export interface TimedHold extends HoldSegment {
  outStartMs: number;
  outEndMs: number;
}

export interface TimedPlaceholder extends PlaceholderSegment {
  outStartMs: number;
  outEndMs: number;
}

export interface TimedSpeed extends SpeedSegment {
  outStartMs: number;
  outEndMs: number;
}

export interface TimeMap {
  points: TimePoint[];
  holds: TimedHold[];
  placeholders: TimedPlaceholder[];
  speeds: TimedSpeed[];
  sourceDurationMs: number;
  outputDurationMs: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function smoothstep(value: number): number {
  const x = clamp(value, 0, 1);
  return x * x * (3 - 2 * x);
}

/** Instantaneous playback speed at a source-video timestamp, including the smooth ramps. */
export function speedAtSource(project: Pick<TakeProject, 'time'>, sourceMs: number): number {
  let speed = 1;
  let started = -Infinity;
  for (const segment of project.time.speeds) {
    if (segment.startMs <= sourceMs && sourceMs <= segment.endMs && segment.startMs >= started) {
      const half = Math.max(1, (segment.endMs - segment.startMs) / 2);
      const ramp = clamp(segment.rampMs, 0, half);
      let blend = 1;
      if (ramp > 0 && sourceMs < segment.startMs + ramp) {
        blend = smoothstep((sourceMs - segment.startMs) / ramp);
      } else if (ramp > 0 && sourceMs > segment.endMs - ramp) {
        blend = smoothstep((segment.endMs - sourceMs) / ramp);
      }
      speed = 1 + (segment.speed - 1) * blend;
      started = segment.startMs;
    }
  }
  return Math.min(10, Math.max(0.1, speed));
}

interface TimeInsert {
  kind: 'hold' | 'placeholder';
  id: string;
  atMs: number;
  durationMs: number;
}

/** Builds the source-to-output mapping with freezes, placeholders and speeds. */
export function buildTimeMap(
  project: Pick<TakeProject, 'time'>,
  sourceDurationMs: number,
): TimeMap {
  const duration = Math.max(0, sourceDurationMs);
  const holds = (project.time.holds ?? [])
    .filter((hold) => hold.durationMs > 0 && hold.atMs >= 0 && hold.atMs <= duration)
    .slice()
    .sort((a, b) => a.atMs - b.atMs);
  const placeholders = (project.time.placeholders ?? [])
    .filter(
      (placeholder) =>
        placeholder.durationMs > 0 && placeholder.atMs >= 0 && placeholder.atMs <= duration,
    )
    .slice()
    .sort((a, b) => a.atMs - b.atMs);

  const inserts: TimeInsert[] = [
    ...holds.map(
      (hold): TimeInsert => ({
        kind: 'hold',
        id: hold.id,
        atMs: hold.atMs,
        durationMs: hold.durationMs,
      }),
    ),
    ...placeholders.map(
      (placeholder): TimeInsert => ({
        kind: 'placeholder',
        id: placeholder.id,
        atMs: placeholder.atMs,
        durationMs: placeholder.durationMs,
      }),
    ),
  ].sort((a, b) => a.atMs - b.atMs || a.kind.localeCompare(b.kind));

  const points: TimePoint[] = [{ outMs: 0, sourceMs: 0 }];
  const timedHolds: TimedHold[] = [];
  const timedPlaceholders: TimedPlaceholder[] = [];
  let source = 0;
  let out = 0;
  let insertIndex = 0;

  const applyInserts = () => {
    while (insertIndex < inserts.length && inserts[insertIndex].atMs <= source + 0.001) {
      const insert = inserts[insertIndex];
      insertIndex += 1;
      points.push({ outMs: out, sourceMs: source });
      const outStartMs = out;
      out += insert.durationMs;
      points.push({ outMs: out, sourceMs: source });
      if (insert.kind === 'hold') {
        timedHolds.push({
          id: insert.id,
          atMs: source,
          durationMs: insert.durationMs,
          outStartMs,
          outEndMs: out,
        });
      } else {
        timedPlaceholders.push({
          id: insert.id,
          atMs: source,
          durationMs: insert.durationMs,
          outStartMs,
          outEndMs: out,
        });
      }
    }
  };

  applyInserts();
  while (source < duration - 0.001) {
    let next = Math.min(duration, source + SAMPLE_MS);
    const pendingInsert = inserts[insertIndex];
    if (pendingInsert && pendingInsert.atMs > source && pendingInsert.atMs < next) {
      next = pendingInsert.atMs;
    }
    if (next > source) {
      const delta = next - source;
      const speed = speedAtSource(project, source + delta / 2);
      out += delta / speed;
      source = next;
      points.push({ outMs: out, sourceMs: source });
    }
    applyInserts();
  }
  // An insert exactly at the source end lands after the sampling loop, so apply it once more.
  applyInserts();

  const map: TimeMap = {
    points,
    holds: timedHolds,
    placeholders: timedPlaceholders,
    speeds: [],
    sourceDurationMs: duration,
    outputDurationMs: out,
  };
  map.speeds = project.time.speeds.map((segment) => ({
    ...segment,
    outStartMs: outputTimeAt(map, segment.startMs, false),
    outEndMs: outputTimeAt(map, segment.endMs, true),
  }));
  return map;
}

/** Returns the source-video timestamp shown at an output-timeline timestamp. */
export function sourceTimeAt(map: TimeMap, outputMs: number): number {
  const points = map.points;
  if (points.length === 0) return 0;
  const target = clamp(outputMs, 0, map.outputDurationMs);
  if (target <= points[0].outMs) return points[0].sourceMs;
  const last = points[points.length - 1];
  if (target >= last.outMs) return last.sourceMs;

  let lo = 0;
  let hi = points.length - 1;
  let index = points.length - 1;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (points[mid].outMs < target) lo = mid + 1;
    else {
      index = mid;
      hi = mid - 1;
    }
  }
  const before = points[Math.max(0, index - 1)];
  const after = points[index];
  if (after.outMs <= before.outMs) return after.sourceMs;
  const ratio = (target - before.outMs) / (after.outMs - before.outMs);
  return before.sourceMs + (after.sourceMs - before.sourceMs) * ratio;
}

/**
 * Returns the output-timeline timestamp for a source-video timestamp. `afterHold` selects the end
 * of a freeze when the source timestamp is exactly the held frame.
 */
export function outputTimeAt(
  map: TimeMap,
  sourceMs: number,
  afterHold = false,
): number {
  const points = map.points;
  if (points.length === 0) return 0;
  const target = clamp(sourceMs, 0, map.sourceDurationMs);
  if (target <= points[0].sourceMs) return points[0].outMs;
  const last = points[points.length - 1];
  if (target >= last.sourceMs) return last.outMs;

  let lo = 0;
  let hi = points.length - 1;
  let index = points.length - 1;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (points[mid].sourceMs < target) lo = mid + 1;
    else {
      index = mid;
      hi = mid - 1;
    }
  }
  if (Math.abs(points[index].sourceMs - target) < 0.001) {
    let end = index;
    while (end + 1 < points.length && Math.abs(points[end + 1].sourceMs - target) < 0.001) {
      end += 1;
    }
    return afterHold ? points[end].outMs : points[index].outMs;
  }
  const before = points[Math.max(0, index - 1)];
  const after = points[index];
  if (after.sourceMs <= before.sourceMs) return after.outMs;
  const ratio = (target - before.sourceMs) / (after.sourceMs - before.sourceMs);
  return before.outMs + (after.outMs - before.outMs) * ratio;
}

/**
 * Converts an output-timeline timestamp from an old map to a new map by first resolving the source
 * timestamp with the old map and then resolving the output timestamp with the new map. `afterHold`
 * selects the far side of a freeze boundary so a range that touches a hold does not collapse.
 */
export function remapOutputTime(
  oldMap: TimeMap,
  newMap: TimeMap,
  outputMs: number,
  afterHold = false,
): number {
  const sourceMs = sourceTimeAt(oldMap, outputMs);
  return outputTimeAt(newMap, sourceMs, afterHold);
}

/** True while the output timeline is inside a freeze segment. */
export function isHoldAt(map: TimeMap, outputMs: number): boolean {
  return map.holds.some((hold) => outputMs >= hold.outStartMs && outputMs < hold.outEndMs);
}

/** True while the output timeline is inside a background placeholder. */
export function isPlaceholderAt(map: TimeMap, outputMs: number): boolean {
  return map.placeholders.some(
    (placeholder) => outputMs >= placeholder.outStartMs && outputMs < placeholder.outEndMs,
  );
}

/** True when the source video should stay paused: freezes and background placeholders. */
export function isFrozenAt(map: TimeMap, outputMs: number): boolean {
  return isHoldAt(map, outputMs) || isPlaceholderAt(map, outputMs);
}
