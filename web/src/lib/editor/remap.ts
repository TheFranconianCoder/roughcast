import type { Annotation, CutoutSegment, TakeProject, ZoomSegment } from '../types';
import { remapOutputTime, type TimeMap } from './time';

/**
 * Maps one output-time edge through the old and new time maps. Starts use the near side of a
 * freeze boundary and ends use the far side, so a range that touches a hold keeps its width.
 */
function remapEdge(
  oldMap: TimeMap,
  newMap: TimeMap,
  outputMs: number,
  afterHold: boolean,
): number {
  return remapOutputTime(oldMap, newMap, outputMs, afterHold);
}

/**
 * Applies the normalizer's minimum to a remapped non-voiceover range: at least 200 ms long and
 * inside the new output timeline. This mirrors the normalizer that runs on load so an in-session
 * remap produces the same result as a reload.
 */
function normalizeRange(
  startMs: number,
  endMs: number,
  outputDurationMs: number,
): { startMs: number; endMs: number } {
  let nextStart = Math.max(0, Math.round(startMs));
  let nextEnd = Math.max(0, Math.min(outputDurationMs, Math.round(endMs)));
  if (nextEnd < nextStart + 200) nextEnd = Math.min(outputDurationMs, nextStart + 200);
  if (nextEnd < nextStart + 200) nextStart = Math.max(0, nextEnd - 200);
  return { startMs: nextStart, endMs: nextEnd };
}

/**
 * Remaps every output-time overlay after a time effect changes the source-to-output mapping.
 *
 * The affected part of an overlay scales with the effect and its edges move, but the overlay's own
 * animation flanks (`enterMs`, `exitMs`, `staggerMs`, `rampMs`) never change. A generated voiceover
 * line keeps its spoken length and moves only its start; its end follows the audio rule
 * `max(startMs + 200, startMs + voiceDurationMs)` and is not clamped to the video content.
 */
export function remapProjectOverlays(
  project: TakeProject,
  oldMap: TimeMap,
  newMap: TimeMap,
): TakeProject {
  const outputDurationMs = newMap.outputDurationMs;
  const start = (value: number): number => Math.max(0, Math.round(value));
  const end = (value: number): number =>
    Math.max(0, Math.min(outputDurationMs, Math.round(value)));

  const annotations = project.annotations.map((annotation): Annotation => {
    if (
      annotation.type === 'text' &&
      annotation.voiceover === true &&
      (annotation.voiceDurationMs ?? 0) > 0
    ) {
      const startMs = start(remapEdge(oldMap, newMap, annotation.startMs, false));
      const durationMs = annotation.voiceDurationMs ?? 0;
      return {
        ...annotation,
        startMs,
        endMs: Math.max(startMs + 200, startMs + durationMs),
      };
    }
    return {
      ...annotation,
      ...normalizeRange(
        remapEdge(oldMap, newMap, annotation.startMs, false),
        remapEdge(oldMap, newMap, annotation.endMs, true),
        outputDurationMs,
      ),
    };
  });

  const zoom = project.zoom.map(
    (segment): ZoomSegment => ({
      ...segment,
      ...normalizeRange(
        remapEdge(oldMap, newMap, segment.startMs, false),
        remapEdge(oldMap, newMap, segment.endMs, true),
        outputDurationMs,
      ),
    }),
  );

  const cutouts = project.time.cutouts.map(
    (cutout): CutoutSegment => ({
      ...cutout,
      ...normalizeRange(
        remapEdge(oldMap, newMap, cutout.startMs, false),
        remapEdge(oldMap, newMap, cutout.endMs, true),
        outputDurationMs,
      ),
    }),
  );

  // A trim end of 0 is the full-timeline sentinel and stays untouched.
  const trim = {
    startMs: start(remapEdge(oldMap, newMap, project.trim.startMs, false)),
    endMs:
      project.trim.endMs === 0
        ? 0
        : end(remapEdge(oldMap, newMap, project.trim.endMs, true)),
  };

  return {
    ...project,
    annotations,
    zoom,
    trim,
    time: { ...project.time, cutouts },
  };
}
