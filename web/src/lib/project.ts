import type {
  Annotation,
  CropSettings,
  CutoutSegment,
  EnterEffect,
  FrameAspect,
  FrameSettings,
  HighlightAnnotation,
  HoldSegment,
  PlaceholderSegment,
  RedactAnnotation,
  RedactEffect,
  RedactShape,
  RingAnnotation,
  ShapeAnnotation,
  ShapeKind,
  SpeedSegment,
  TakeProject,
  TextAnnotation,
  TimeEdge,
  TimeLink,
  TimeSettings,
  View3DAnnotation,
  View3DPose,
  ZoomSegment,
} from './types';
import { buildTimeMap, type TimeMap } from './editor/time';

/** Default entry animation duration. Deliberately calm rather than snappy. */
export const DEFAULT_ENTER_MS = 650;
/** Default exit animation duration. */
export const DEFAULT_EXIT_MS = 380;
export const MIN_ANIMATION_MS = 80;
export const MAX_ANIMATION_MS = 4000;
export const DEFAULT_ZOOM_RAMP_MS = 600;

export function newId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function defaultCrop(): CropSettings {
  return { top: 0, right: 0, bottom: 0, left: 0 };
}

export function defaultTime(): TimeSettings {
  return { holds: [], speeds: [], placeholders: [], cutouts: [] };
}

export function defaultFrame(): FrameSettings {
  return {
    enabled: false,
    aspect: 'auto',
    background: 'solid',
    color: '#0d1117',
    color2: '#24140f',
    padding: 0.06,
    radius: 0.005,
    chrome: 'none',
    shadow: true,
    title: '',
  };
}

/**
 * Default tilt angle of the 3D view annotation. A negative yaw looks at the window from the right,
 * so its right edge is the nearer edge in the projection.
 */
export const DEFAULT_VIEW3D_YAW = -8;
export const DEFAULT_VIEW3D_PITCH = 4;
export const MIN_VIEW3D_YAW = -30;
export const MAX_VIEW3D_YAW = 30;
export const MIN_VIEW3D_PITCH = -20;
export const MAX_VIEW3D_PITCH = 20;

export function defaultProject(): TakeProject {
  return {
    version: 1,
    trim: { startMs: 0, endMs: 0 },
    crop: defaultCrop(),
    zoom: [],
    annotations: [],
    frame: defaultFrame(),
    time: defaultTime(),
    links: [],
  };
}

export function normalizeCrop(raw: unknown): CropSettings {
  const crop = defaultCrop();
  if (!raw || typeof raw !== 'object') return crop;
  const value = raw as Record<string, unknown>;
  let top = clamp(num(value.top, 0), 0, 0.45);
  let bottom = clamp(num(value.bottom, 0), 0, 0.45);
  let left = clamp(num(value.left, 0), 0, 0.45);
  let right = clamp(num(value.right, 0), 0, 0.45);
  if (top + bottom > 0.9) {
    const factor = 0.9 / (top + bottom);
    top *= factor;
    bottom *= factor;
  }
  if (left + right > 0.9) {
    const factor = 0.9 / (left + right);
    left *= factor;
    right *= factor;
  }
  return { top, right, bottom, left };
}

/** The aspect ratio of the visible video after cropping. */
export function croppedAspect(
  take: { width: number; height: number },
  crop: CropSettings,
): number {
  const width = take.width > 0 ? take.width : 1920;
  const height = take.height > 0 ? take.height : 1080;
  const visibleWidth = Math.max(0.05, 1 - crop.left - crop.right);
  const visibleHeight = Math.max(0.05, 1 - crop.top - crop.bottom);
  return (width * visibleWidth) / (height * visibleHeight);
}

export const FRAME_ASPECT_RATIOS: Record<Exclude<FrameAspect, 'auto'>, number> = {
  '16:9': 16 / 9,
  '9:16': 9 / 16,
  '4:3': 4 / 3,
  '3:2': 3 / 2,
  '1:1': 1,
  '21:9': 21 / 9,
};

/** The aspect ratio of the outer canvas: the crop unless a frame aspect is set. */
export function frameOuterAspect(
  take: { width: number; height: number },
  crop: CropSettings,
  frame: FrameSettings,
): number {
  if (!frame.enabled || frame.aspect === 'auto') return croppedAspect(take, crop);
  return FRAME_ASPECT_RATIOS[frame.aspect] ?? croppedAspect(take, crop);
}

export function normalizeFrame(raw: unknown): FrameSettings {
  const frame = defaultFrame();
  if (!raw || typeof raw !== 'object') return frame;
  const value = raw as Record<string, unknown>;
  const aspect =
    value.aspect === 'auto' || (typeof value.aspect === 'string' && value.aspect in FRAME_ASPECT_RATIOS)
      ? (value.aspect as FrameAspect)
      : frame.aspect;
  return {
    enabled: bool(value.enabled, frame.enabled),
    aspect,
    background: value.background === 'gradient' ? 'gradient' : 'solid',
    color: str(value.color, frame.color),
    color2: str(value.color2, frame.color2),
    padding: clamp(num(value.padding, frame.padding), 0, 0.2),
    radius: clamp(num(value.radius, frame.radius), 0, 0.08),
    chrome:
      value.chrome === 'mac' || value.chrome === 'windows' || value.chrome === 'minimal'
        ? value.chrome
        : 'none',
    shadow: bool(value.shadow, frame.shadow),
    title: str(value.title, frame.title).slice(0, 120),
  };
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

function num(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function str(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function normalizeTimeRange(
  start: unknown,
  end: unknown,
  durationMs: number,
): { startMs: number; endMs: number } {
  const max = Math.max(0, durationMs);
  let startMs = clamp(num(start, 0), 0, max);
  let endMs = clamp(num(end, 0), 0, max);
  if (endMs <= startMs + 100) {
    endMs = max;
  }
  if (max === 0) {
    startMs = 0;
    endMs = 0;
  }
  return { startMs, endMs };
}

function normalizeZoom(raw: unknown, durationMs: number): ZoomSegment | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const range = normalizeTimeRange(value.startMs, value.endMs, durationMs);
  if (range.endMs <= range.startMs) return null;
  return {
    id: str(value.id, newId()),
    startMs: range.startMs,
    endMs: range.endMs,
    scale: clamp(num(value.scale, 1.6), 1, 3),
    x: clamp(num(value.x, 0.5), 0, 1),
    y: clamp(num(value.y, 0.5), 0, 1),
    ease:
      value.ease === 'linear' || value.ease === 'in' || value.ease === 'out'
        ? (value.ease as 'linear' | 'in' | 'out')
        : 'inOut',
    rampMs: clamp(num(value.rampMs, DEFAULT_ZOOM_RAMP_MS), 0, MAX_ANIMATION_MS),
  };
}

const SHAPES: ShapeKind[] = ['line', 'arrow', 'rect', 'ellipse'];
const ENTERS: EnterEffect[] = [
  'rise',
  'pop',
  'typewriter',
  'fade',
  'blur',
  'wipe',
  'bounce',
  'slide-left',
  'slide-right',
  'zoom-in',
];

function normalizeAnnotation(raw: unknown, durationMs: number): Annotation | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const type = str(value.type, '');
  const range = normalizeTimeRange(value.startMs, value.endMs, durationMs);
  if (range.endMs <= range.startMs) return null;
  const base = {
    id: str(value.id, newId()),
    startMs: range.startMs,
    endMs: range.endMs,
    enterMs: clamp(num(value.enterMs, DEFAULT_ENTER_MS), MIN_ANIMATION_MS, MAX_ANIMATION_MS),
    exitMs: clamp(num(value.exitMs, DEFAULT_EXIT_MS), MIN_ANIMATION_MS, MAX_ANIMATION_MS),
  };

  if (type === 'view3d') {
    const annotation: View3DAnnotation = {
      ...base,
      type: 'view3d',
      // Non-finite angles fall back to the gentle default rather than the flat pose.
      yaw: clamp(num(value.yaw, DEFAULT_VIEW3D_YAW), MIN_VIEW3D_YAW, MAX_VIEW3D_YAW),
      pitch: clamp(num(value.pitch, DEFAULT_VIEW3D_PITCH), MIN_VIEW3D_PITCH, MAX_VIEW3D_PITCH),
    };
    return annotation;
  }

  if (type === 'text') {
    const text = str(value.text, 'Text');
    const annotation: TextAnnotation = {
      ...base,
      type: 'text',
      text: text.slice(0, 2000),
      x: clamp(num(value.x, 0.12), 0, 1),
      y: clamp(num(value.y, 0.12), 0, 1),
      font: str(value.font, 'Dancing Script'),
      size: clamp(num(value.size, 0.075), 0.01, 0.3),
      color: str(value.color, '#f6f1e7'),
      enter: ENTERS.includes(value.enter as EnterEffect) ? (value.enter as EnterEffect) : 'rise',
      stagger: bool(value.stagger, true),
      staggerMs: clamp(num(value.staggerMs, 0), 0, MAX_ANIMATION_MS),
      background: bool(value.background, true),
      align: value.align === 'center' ? 'center' : 'left',
      voiceover: bool(value.voiceover, false),
      visible: bool(value.visible, true),
      voice: str(value.voice, '').slice(0, 80),
      voiceRate: clamp(num(value.voiceRate, 1), 0.5, 2),
      voiceVolume: clamp(num(value.voiceVolume, 1), 0, 2),
      voiceKey: str(value.voiceKey, ''),
      voiceDurationMs: Math.max(0, num(value.voiceDurationMs, 0)),
    };
    // A generated voiceover end follows its audio and is not clamped to the video content: the
    // implicit tail carries the overhang so the saved end survives a reload.
    const voiceDurationMs = annotation.voiceDurationMs ?? 0;
    if (annotation.voiceover && voiceDurationMs > 0) {
      annotation.endMs = Math.max(annotation.startMs + 200, annotation.startMs + voiceDurationMs);
    }
    return annotation;
  }

  if (SHAPES.includes(type as ShapeKind)) {
    const annotation: ShapeAnnotation = {
      ...base,
      type: type as ShapeKind,
      x1: clamp(num(value.x1, 0.2), 0, 1),
      y1: clamp(num(value.y1, 0.2), 0, 1),
      x2: clamp(num(value.x2, 0.5), 0, 1),
      y2: clamp(num(value.y2, 0.5), 0, 1),
      color: str(value.color, '#ff6b3d'),
      width: clamp(num(value.width, 4), 1, 24),
      fill: bool(value.fill, false),
      enter:
        value.enter === 'fade' || value.enter === 'pop'
          ? (value.enter as 'fade' | 'pop')
          : 'draw',
    };
    return annotation;
  }

  if (type === 'ring') {
    const annotation: RingAnnotation = {
      ...base,
      type: 'ring',
      x: clamp(num(value.x, 0.5), 0, 1),
      y: clamp(num(value.y, 0.5), 0, 1),
      radius: clamp(num(value.radius, 0.045), 0.005, 0.3),
      color: str(value.color, '#ff6b3d'),
      width: clamp(num(value.width, 4), 1, 24),
    };
    return annotation;
  }

  if (type === 'redact') {
    const shape: RedactShape = value.shape === 'ellipse' ? 'ellipse' : 'rect';
    const effect: RedactEffect = value.effect === 'pixelate' ? 'pixelate' : 'blur';
    const annotation: RedactAnnotation = {
      ...base,
      type: 'redact',
      shape,
      effect,
      x1: clamp(num(value.x1, 0.3), 0, 1),
      y1: clamp(num(value.y1, 0.3), 0, 1),
      x2: clamp(num(value.x2, 0.6), 0, 1),
      y2: clamp(num(value.y2, 0.6), 0, 1),
      strength: clamp(num(value.strength, 0.02), 0.002, 0.08),
      softness: clamp(num(value.softness, 0.012), 0, 0.04),
    };
    return annotation;
  }

  if (type === 'highlight') {
    const annotation: HighlightAnnotation = {
      ...base,
      type: 'highlight',
      x1: clamp(num(value.x1, 0.2), 0, 1),
      y1: clamp(num(value.y1, 0.2), 0, 1),
      x2: clamp(num(value.x2, 0.6), 0, 1),
      y2: clamp(num(value.y2, 0.3), 0, 1),
      color: str(value.color, '#ffe066'),
      opacity: clamp(num(value.opacity, 0.35), 0.05, 0.9),
    };
    return annotation;
  }

  if (type === 'placeholder' || type === 'cutout') {
    // These were spatial annotations in an earlier draft; timing placeholders and cutouts live in
    // `project.time` now. Drop legacy records instead of drawing them.
    return null;
  }

  return null;
}

/** Normalizes anything that came back from the API into a safe editor project. */
function normalizeTime(raw: unknown, sourceDurationMs: number): TimeSettings {
  const time = defaultTime();
  if (!raw || typeof raw !== 'object') return time;
  const value = raw as Record<string, unknown>;
  const duration = Math.max(0, sourceDurationMs);
  if (Array.isArray(value.holds)) {
    time.holds = value.holds
      .map((item): HoldSegment | null => {
        if (!item || typeof item !== 'object') return null;
        const hold = item as Record<string, unknown>;
        const atMs = clamp(num(hold.atMs, 0), 0, duration);
        const durationMs = clamp(num(hold.durationMs, 2500), 100, 60_000);
        return {
          id: str(hold.id, newId()),
          atMs,
          durationMs,
        };
      })
      .filter((item): item is HoldSegment => item !== null)
      .sort((a, b) => a.atMs - b.atMs);
  }
  if (Array.isArray(value.speeds)) {
    time.speeds = value.speeds
      .map((item): SpeedSegment | null => {
        if (!item || typeof item !== 'object') return null;
        const speed = item as Record<string, unknown>;
        const startMs = clamp(num(speed.startMs, 0), 0, duration);
        const endMs = clamp(num(speed.endMs, 0), 0, duration);
        if (endMs <= startMs + 100) return null;
        return {
          id: str(speed.id, newId()),
          startMs,
          endMs,
          speed: clamp(num(speed.speed, 2), 0.1, 10),
          rampMs: clamp(num(speed.rampMs, 600), 0, 4000),
        };
      })
      .filter((item): item is SpeedSegment => item !== null)
      .sort((a, b) => a.startMs - b.startMs);
  }
  if (Array.isArray(value.placeholders)) {
    time.placeholders = value.placeholders
      .map((item): PlaceholderSegment | null => {
        if (!item || typeof item !== 'object') return null;
        const placeholder = item as Record<string, unknown>;
        const atMs = clamp(num(placeholder.atMs, 0), 0, duration);
        const durationMs = clamp(num(placeholder.durationMs, 2000), 100, 60_000);
        return {
          id: str(placeholder.id, newId()),
          atMs,
          durationMs,
        };
      })
      .filter((item): item is PlaceholderSegment => item !== null)
      .sort((a, b) => a.atMs - b.atMs);
  }
  if (Array.isArray(value.cutouts)) {
    time.cutouts = value.cutouts
      .map((item): CutoutSegment | null => {
        if (!item || typeof item !== 'object') return null;
        const cutout = item as Record<string, unknown>;
        // Cut outs are timeline markers for the export. They do not affect the timeline, so
        // normalizeProject clamps them to the composed output duration afterwards.
        const startMs = Math.max(0, num(cutout.startMs, 0));
        const endMs = Math.max(0, num(cutout.endMs, 0));
        if (endMs <= startMs + 100) return null;
        return {
          id: str(cutout.id, newId()),
          startMs,
          endMs,
        };
      })
      .filter((item): item is CutoutSegment => item !== null)
      .sort((a, b) => a.startMs - b.startMs);
  }
  return time;
}

const TIME_EDGES: TimeEdge[] = ['start', 'end'];

function normalizeLinks(raw: unknown): TimeLink[] {
  if (!Array.isArray(raw)) return [];
  const links: TimeLink[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const value = item as Record<string, unknown>;
    const followerId = str(value.followerId, '');
    const targetId = str(value.targetId, '');
    const followerEdge = value.followerEdge;
    const targetEdge = value.targetEdge;
    if (!followerId || !targetId || followerId === targetId) continue;
    if (
      !TIME_EDGES.includes(followerEdge as TimeEdge) ||
      !TIME_EDGES.includes(targetEdge as TimeEdge)
    ) {
      continue;
    }
    // One link per follower edge. The last declaration wins.
    const key = `${followerId}:${String(followerEdge)}`;
    const existing = links.findIndex((link) => `${link.followerId}:${link.followerEdge}` === key);
    const link: TimeLink = {
      id: str(value.id, newId()),
      followerId,
      followerEdge: followerEdge as TimeEdge,
      targetId,
      targetEdge: targetEdge as TimeEdge,
    };
    if (existing >= 0) {
      links[existing] = link;
    } else {
      links.push(link);
    }
  }
  return links;
}

interface OutputEdges {
  startMs: number;
  endMs: number;
}

/** Output-time edges for every timeline element, keyed by ID. */
function outputEdges(project: TakeProject, map: TimeMap): Map<string, OutputEdges> {
  const edges = new Map<string, OutputEdges>();
  for (const annotation of project.annotations) {
    edges.set(annotation.id, { startMs: annotation.startMs, endMs: annotation.endMs });
  }
  for (const segment of project.zoom) {
    edges.set(segment.id, { startMs: segment.startMs, endMs: segment.endMs });
  }
  for (const cutout of project.time.cutouts) {
    edges.set(cutout.id, { startMs: cutout.startMs, endMs: cutout.endMs });
  }
  for (const hold of map.holds) {
    edges.set(hold.id, { startMs: hold.outStartMs, endMs: hold.outEndMs });
  }
  for (const placeholder of map.placeholders) {
    edges.set(placeholder.id, { startMs: placeholder.outStartMs, endMs: placeholder.outEndMs });
  }
  for (const speed of map.speeds) {
    edges.set(speed.id, { startMs: speed.outStartMs, endMs: speed.outEndMs });
  }
  return edges;
}

function applyOutputEdge(
  item: OutputEdges,
  edge: TimeEdge,
  value: number,
  durationMs: number,
  preserveLength = false,
): OutputEdges {
  const max = Math.max(0, durationMs);
  let startMs = item.startMs;
  let endMs = item.endMs;
  if (edge === 'start') {
    if (preserveLength) {
      // Aligning a start is a move, not a trim: the element keeps its length.
      const length = Math.min(max, Math.max(200, endMs - startMs));
      startMs = clamp(Math.round(value), 0, Math.max(0, max - length));
      endMs = Math.min(max, startMs + length);
    } else {
      startMs = clamp(Math.round(value), 0, max);
      if (endMs < startMs + 200) endMs = Math.min(max, startMs + 200);
      if (endMs < startMs + 200) startMs = Math.max(0, endMs - 200);
    }
  } else {
    // Aligning an end keeps the start and changes the length.
    const minimumEnd = Math.min(max, startMs + 200);
    endMs = clamp(Math.round(value), minimumEnd, max);
    if (endMs < startMs + 200) startMs = Math.max(0, endMs - 200);
  }
  return { startMs, endMs };
}

/**
 * Applies every persistent edge link. Only overlay elements (annotations, zoom segments and cut
 * outs) can follow another edge: moves are pure output-time updates and never change the time map.
 * Time effects are read as targets but not as followers, because moving them would change every
 * other mapping. Missing targets drop their link, and a bounded number of passes resolves chains.
 */
export function resolveLinks(project: TakeProject, map: TimeMap): TakeProject {
  const links = project.links ?? [];
  if (links.length === 0) return project;

  const followerIds = new Set<string>([
    ...project.annotations.map((item) => item.id),
    ...project.zoom.map((item) => item.id),
    ...project.time.cutouts.map((item) => item.id),
  ]);
  let candidates = links.filter(
    (link) => followerIds.has(link.followerId) && link.followerId !== link.targetId,
  );
  if (candidates.length === 0) return { ...project, links: [] };

  let annotations = project.annotations;
  let zoom = project.zoom;
  let cutouts = project.time.cutouts;
  let edges = outputEdges({ ...project, annotations, zoom, time: { ...project.time, cutouts } }, map);
  candidates = candidates.filter((link) => edges.has(link.targetId));
  if (candidates.length === 0) return { ...project, links: [] };

  // Chains are resolved in order; four passes cover nested references with room to spare.
  for (let pass = 0; pass < 4; pass += 1) {
    let changed = false;
    for (const link of candidates) {
      const target = edges.get(link.targetId);
      if (!target) continue;
      const wanted = link.targetEdge === 'start' ? target.startMs : target.endMs;
      const annotation = annotations.find((item) => item.id === link.followerId);
      if (annotation) {
        const next = applyOutputEdge(
          annotation,
          link.followerEdge,
          wanted,
          map.outputDurationMs,
          link.followerEdge === 'start',
        );
        if (next.startMs !== annotation.startMs || next.endMs !== annotation.endMs) {
          annotations = annotations.map((item) =>
            item.id === annotation.id ? { ...item, ...next } : item,
          );
          changed = true;
        }
        continue;
      }
      const segment = zoom.find((item) => item.id === link.followerId);
      if (segment) {
        const next = applyOutputEdge(
          segment,
          link.followerEdge,
          wanted,
          map.outputDurationMs,
          link.followerEdge === 'start',
        );
        if (next.startMs !== segment.startMs || next.endMs !== segment.endMs) {
          zoom = zoom.map((item) => (item.id === segment.id ? { ...item, ...next } : item));
          changed = true;
        }
        continue;
      }
      const cutout = cutouts.find((item) => item.id === link.followerId);
      if (cutout) {
        const next = applyOutputEdge(
          cutout,
          link.followerEdge,
          wanted,
          map.outputDurationMs,
          link.followerEdge === 'start',
        );
        if (next.startMs !== cutout.startMs || next.endMs !== cutout.endMs) {
          cutouts = cutouts.map((item) => (item.id === cutout.id ? { ...item, ...next } : item));
          changed = true;
        }
      }
    }
    if (!changed) break;
    edges = outputEdges({ ...project, annotations, zoom, time: { ...project.time, cutouts } }, map);
  }

  const live = new Set(edges.keys());
  const remaining = candidates.filter((link) => live.has(link.targetId));
  return {
    ...project,
    annotations,
    zoom,
    time: { ...project.time, cutouts },
    links: remaining,
  };
}

export function normalizeProject(raw: unknown, durationMs: number): TakeProject {
  const fallback = defaultProject();
  if (!raw || typeof raw !== 'object') {
    fallback.trim.endMs = durationMs;
    return fallback;
  }
  const value = raw as Record<string, unknown>;
  const time = normalizeTime(value.time, durationMs);
  const map = buildTimeMap({ time }, durationMs);
  const timelineDuration = map.outputDurationMs;
  const trimValue = (value.trim ?? {}) as Record<string, unknown>;
  const trim = normalizeTimeRange(trimValue.startMs, trimValue.endMs, timelineDuration);
  time.cutouts = time.cutouts
    .map((cutout) => ({
      ...cutout,
      startMs: clamp(cutout.startMs, 0, timelineDuration),
      endMs: clamp(cutout.endMs, 0, timelineDuration),
    }))
    .filter((cutout) => cutout.endMs > cutout.startMs + 100)
    .sort((a, b) => a.startMs - b.startMs);
  const zoom = Array.isArray(value.zoom)
    ? value.zoom
        .map((item) => normalizeZoom(item, timelineDuration))
        .filter((item): item is ZoomSegment => item !== null)
    : [];
  const annotations = Array.isArray(value.annotations)
    ? value.annotations
        .map((item) => normalizeAnnotation(item, timelineDuration))
        .filter((item): item is Annotation => item !== null)
    : [];
  const project: TakeProject = {
    version: 1,
    trim,
    crop: normalizeCrop(value.crop),
    zoom: zoom.sort((a, b) => a.startMs - b.startMs),
    annotations: annotations.sort((a, b) => a.startMs - b.startMs),
    frame: normalizeFrame(value.frame),
    time,
    links: normalizeLinks(value.links),
  };
  return resolveLinks(project, map);
}

export interface ZoomState {
  scale: number;
  x: number;
  y: number;
}

const IDENTITY_ZOOM: ZoomState = { scale: 1, x: 0.5, y: 0.5 };

function easedZoomWeight(segment: ZoomSegment, timeMs: number): number {
  const length = Math.max(1, segment.endMs - segment.startMs);
  const ramp = Math.min(segment.rampMs ?? DEFAULT_ZOOM_RAMP_MS, length / 2);
  let progress = 1;
  if (timeMs < segment.startMs + ramp) {
    progress = (timeMs - segment.startMs) / ramp;
  } else if (timeMs > segment.endMs - ramp) {
    progress = (segment.endMs - timeMs) / ramp;
  }
  const t = clamp(progress, 0, 1);
  if (segment.ease === 'linear') return t;
  if (segment.ease === 'in') return t * t;
  if (segment.ease === 'out') return 1 - (1 - t) * (1 - t);
  return smoothstep(t);
}

/**
 * Returns the zoom state for a point on the timeline. Overlapping segments of the same kind
 * cross-fade: they are folded in start order (stable by array index on a tie), each one lerping
 * the state toward its target by its own eased ramp. A single segment is unchanged, and the fold
 * starts from the identity state.
 */
export function activeZoom(project: TakeProject, timeMs: number): ZoomState {
  const active = project.zoom
    .map((segment, index) => ({ segment, index }))
    .filter(
      ({ segment }) => segment.startMs <= timeMs && timeMs <= segment.endMs,
    )
    .sort(
      (a, b) => a.segment.startMs - b.segment.startMs || a.index - b.index,
    );
  if (active.length === 0) return IDENTITY_ZOOM;

  let state: ZoomState = { ...IDENTITY_ZOOM };
  for (const { segment } of active) {
    const weight = easedZoomWeight(segment, timeMs);
    state = {
      scale: lerp(state.scale, segment.scale, weight),
      x: lerp(state.x, segment.x, weight),
      y: lerp(state.y, segment.y, weight),
    };
  }
  return state;
}

export function annotationActive(annotation: Annotation, timeMs: number): boolean {
  return annotation.startMs <= timeMs && timeMs <= annotation.endMs;
}

/**
 * Returns the tilt pose at a point on the timeline, or `null` when no `view3d` annotation contains
 * the playhead.
 *
 * Overlapping ranges of the same kind cross-fade: the active annotations are folded in start order
 * (stable by array index on a tie), each lerping the pose toward its angles by its own ramp weight.
 * A single range still ramps from flat; an overlapping range starts from the pose already on screen
 * and hands back to the older range on exit. Inside a range the folded pose is returned even when
 * it is exactly flat, so the renderer keeps the projected path across the edges.
 */
export function activeView3D(project: TakeProject, timeMs: number): View3DPose | null {
  const active: { annotation: View3DAnnotation; index: number }[] = [];
  project.annotations.forEach((annotation, index) => {
    if (
      annotation.type === 'view3d' &&
      annotation.startMs <= timeMs &&
      timeMs <= annotation.endMs
    ) {
      active.push({ annotation, index });
    }
  });
  if (active.length === 0) return null;
  active.sort(
    (a, b) => a.annotation.startMs - b.annotation.startMs || a.index - b.index,
  );

  let yaw = 0;
  let pitch = 0;
  for (const { annotation } of active) {
    const enter = smoothstep(
      (timeMs - annotation.startMs) / (annotation.enterMs ?? DEFAULT_ENTER_MS),
    );
    const exit = smoothstep(
      (annotation.endMs - timeMs) / (annotation.exitMs ?? DEFAULT_EXIT_MS),
    );
    const weight = clamp(Math.min(enter, exit), 0, 1);
    yaw = lerp(yaw, annotation.yaw, weight);
    pitch = lerp(pitch, annotation.pitch, weight);
  }
  return { yaw, pitch };
}

export function effectiveEnd(project: TakeProject, durationMs: number): number {
  const end = project.trim.endMs > 0 ? project.trim.endMs : durationMs;
  return clamp(end, 0, durationMs);
}

export function effectiveStart(project: TakeProject, durationMs: number): number {
  return clamp(project.trim.startMs, 0, Math.max(0, durationMs));
}

export function takeAspect(take: { width: number; height: number }): number {
  if (take.width > 0 && take.height > 0) return take.width / take.height;
  return 16 / 9;
}

/** Even output dimensions, capped at 1080p by default. */
export function outputDimensions(
  take: { width: number; height: number },
  mode: '1080p' | 'native',
  crop: CropSettings = defaultCrop(),
  frame?: FrameSettings,
): { width: number; height: number } {
  const visibleWidth = Math.max(0.05, 1 - crop.left - crop.right);
  const visibleHeight = Math.max(0.05, 1 - crop.top - crop.bottom);
  const contentAspect = croppedAspect(take, crop);
  const aspect = frame ? frameOuterAspect(take, crop, frame) : contentAspect;
  const even = (value: number) => Math.max(2, Math.floor(value / 2) * 2);

  if (mode === 'native' && take.width > 0 && take.height > 0) {
    const sourceWidth = Math.max(2, take.width * visibleWidth);
    const sourceHeight = Math.max(2, take.height * visibleHeight);
    if (Math.abs(aspect - contentAspect) < 0.0001) {
      return { width: even(sourceWidth), height: even(sourceHeight) };
    }
    // Keep the native size of the limiting dimension and extend the other to the outer aspect.
    if (aspect >= contentAspect) {
      const height = sourceHeight;
      return { width: even(height * aspect), height: even(height) };
    }
    const width = sourceWidth;
    return { width: even(width), height: even(width / aspect) };
  }

  let width = 1920;
  let height = Math.round(width / aspect);
  height = Math.max(2, Math.floor(height / 2) * 2);
  // Portrait or unusual windows keep their height under 1080.
  if (height > 1080) {
    const scale = 1080 / height;
    width = Math.round(width * scale);
    height = 1080;
  }
  return {
    width: Math.max(2, Math.floor(width / 2) * 2),
    height: Math.max(2, Math.floor(height / 2) * 2),
  };
}

export function slugify(value: string): string {
  return (
    value
      .replace(/ß/g, 'ss')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'roughcast'
  );
}
