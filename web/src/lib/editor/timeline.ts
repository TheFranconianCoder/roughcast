import type { Annotation, TakeProject } from '../types';
import type { TimeMap } from './time';
import { IMPLICIT_VOICEOVER_FREEZE_ID } from './voiceover-tail';

export type TimelineKind =
  | 'zoom'
  | 'annotation'
  | 'hold'
  | 'speed'
  | 'placeholder'
  | 'cutout';

export interface TimelineEntry {
  id: string;
  kind: TimelineKind;
  type: string;
  label: string;
  startMs: number;
  endMs: number;
  row: number;
}

export interface PackedTimeline {
  entries: TimelineEntry[];
  rows: number;
}

function collapse(value: string, max = 34): string {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text || 'Text';
}

export function annotationLabel(annotation: Annotation): string {
  switch (annotation.type) {
    case 'text':
      return annotation.voiceover
        ? `Voice: ${collapse(annotation.text, 28)}`
        : collapse(annotation.text);
    case 'line':
      return 'Line';
    case 'arrow':
      return 'Arrow';
    case 'rect':
      return 'Box';
    case 'ellipse':
      return 'Circle';
    case 'ring':
      return 'Click ring';
    case 'redact':
      return annotation.effect === 'pixelate' ? 'Pixel area' : 'Blur area';
    case 'highlight':
      return 'Highlighter';
    case 'view3d':
      return '3D view';
    default:
      return 'Annotation';
  }
}

/**
 * Places every timeline item on the first free lane. Overlapping items therefore stay visible
 * instead of covering each other; identical time ranges get their own rows.
 *
 * The timeline is read-only: bars cannot be dragged or resized there. Timing and alignment are
 * edited in the inspector and the element sidebar, so no lane pinning is needed between pointer
 * events.
 */
export function packTimeline(
  project: TakeProject,
  timeMap?: TimeMap,
): PackedTimeline {
  const holdEntries = timeMap
    ? timeMap.holds
        .filter((hold) => hold.id !== IMPLICIT_VOICEOVER_FREEZE_ID)
        .map((hold) => ({
          id: hold.id,
          kind: 'hold' as const,
          type: 'hold',
          label: `Freeze ${((hold.outEndMs - hold.outStartMs) / 1000).toFixed(1)}s`,
          startMs: hold.outStartMs,
          endMs: hold.outEndMs,
        }))
    : [];
  const speedEntries = timeMap
    ? timeMap.speeds.map((segment) => ({
        id: segment.id,
        kind: 'speed' as const,
        type: 'speed',
        label: `Speed ${segment.speed.toFixed(2)}×`,
        startMs: segment.outStartMs,
        endMs: segment.outEndMs,
      }))
    : [];
  const placeholderEntries = timeMap
    ? timeMap.placeholders.map((placeholder) => ({
        id: placeholder.id,
        kind: 'placeholder' as const,
        type: 'placeholder',
        label: `Placeholder ${((placeholder.outEndMs - placeholder.outStartMs) / 1000).toFixed(1)}s`,
        startMs: placeholder.outStartMs,
        endMs: placeholder.outEndMs,
      }))
    : [];
  const cutoutEntries = project.time.cutouts.map((cutout) => ({
    id: cutout.id,
    kind: 'cutout' as const,
    type: 'cutout',
    label: `Cut ${((cutout.endMs - cutout.startMs) / 1000).toFixed(1)}s`,
    startMs: cutout.startMs,
    endMs: cutout.endMs,
  }));
  const raw: Array<Omit<TimelineEntry, 'row'>> = [
    ...holdEntries,
    ...speedEntries,
    ...placeholderEntries,
    ...cutoutEntries,
    ...project.zoom.map((segment) => ({
      id: segment.id,
      kind: 'zoom' as const,
      type: 'zoom',
      label: `Zoom ${segment.scale.toFixed(1)}×`,
      startMs: segment.startMs,
      endMs: segment.endMs,
    })),
    ...project.annotations.map((annotation) => ({
      id: annotation.id,
      kind: 'annotation' as const,
      type: annotation.type,
      label: annotationLabel(annotation),
      startMs: annotation.startMs,
      endMs: annotation.endMs,
    })),
  ].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs || a.id.localeCompare(b.id));

  const laneEnds: number[] = [];
  let rows = 0;
  const entries: TimelineEntry[] = raw.map((item) => {
    let row = laneEnds.findIndex((end) => end <= item.startMs);
    if (row === -1) {
      row = laneEnds.length;
      laneEnds.push(item.endMs);
    } else {
      laneEnds[row] = item.endMs;
    }
    rows = Math.max(rows, row + 1);
    return { ...item, row };
  });

  return { entries, rows };
}
