import type { HoldSegment, TakeProject } from '../types';
import { buildTimeMap } from './time';

/** Reserved ID for the derived freeze that carries voiceover audio past the last source frame. */
export const IMPLICIT_VOICEOVER_FREEZE_ID = 'implicit-voiceover-freeze';

export interface VoiceoverTail {
  /** The project with an implicit hold and an extended trim end, or the input when no tail is needed. */
  project: TakeProject;
  /** The effective output duration after the tail is applied. */
  durationMs: number;
  /** Whether an implicit tail was added. */
  extended: boolean;
}

/**
 * Derives an effective project whose output extends far enough for generated voiceover audio that
 * outlasts the video content. The implicit freeze holds the last source frame for the overhang and
 * is never written back to the stored project.
 */
export function withVoiceoverTail(project: TakeProject, sourceDurationMs: number): VoiceoverTail {
  const map = buildTimeMap({ time: project.time }, sourceDurationMs);
  const currentOutputMs = map.outputDurationMs;
  const trimStart = project.trim.startMs;
  const trimEnd = project.trim.endMs > 0 ? project.trim.endMs : currentOutputMs;

  let maxEndMs = 0;
  for (const annotation of project.annotations) {
    if (annotation.type !== 'text' || annotation.voiceover !== true) continue;
    if ((annotation.voiceDurationMs ?? 0) <= 0) continue;
    if (annotation.endMs <= trimStart || annotation.startMs >= trimEnd) continue;
    if (annotation.endMs > maxEndMs) maxEndMs = annotation.endMs;
  }

  if (maxEndMs <= currentOutputMs) {
    return { project, durationMs: currentOutputMs, extended: false };
  }

  const overhangMs = Math.round(maxEndMs - currentOutputMs);
  if (overhangMs <= 0) {
    return { project, durationMs: currentOutputMs, extended: false };
  }
  const otherHolds = project.time.holds.filter(
    (hold) => hold.id !== IMPLICIT_VOICEOVER_FREEZE_ID,
  );
  const hold: HoldSegment = {
    id: IMPLICIT_VOICEOVER_FREEZE_ID,
    atMs: Math.max(0, sourceDurationMs),
    durationMs: overhangMs,
  };
  const effective: TakeProject = {
    ...project,
    time: {
      ...project.time,
      holds: [...otherHolds, hold].sort((a, b) => a.atMs - b.atMs),
    },
  };
  const effectiveMap = buildTimeMap({ time: effective.time }, sourceDurationMs);
  return {
    project: { ...effective, trim: { ...effective.trim, endMs: Math.round(effectiveMap.outputDurationMs) } },
    durationMs: effectiveMap.outputDurationMs,
    extended: true,
  };
}
