import { FRAME_ASPECT_RATIOS, clamp, newId, normalizeCrop } from './project';
import type {
  CompositionBackground,
  CompositionClip,
  CompositionClipFrame,
  CompositionProject,
  CropSettings,
  FrameAspect,
  WindowChrome,
} from './types';

/** The metadata a composition needs from a recording. */
export interface CompositionSource {
  id: string;
  title: string;
  width: number;
  height: number;
  durationMs: number;
}

export interface TimedCompositionClip {
  clip: CompositionClip;
  source: CompositionSource;
  index: number;
  startMs: number;
  endMs: number;
  durationMs: number;
}

export interface CompositionTimeline {
  clips: TimedCompositionClip[];
  durationMs: number;
}

export interface CompositionLayout {
  body: { x: number; y: number; width: number; height: number };
  window: { x: number; y: number; width: number; height: number };
  chromeHeight: number;
  radius: number;
  scale: number;
}

const BACKGROUNDS: CompositionBackground[] = ['sample', 'solid', 'gradient'];
const CHROMES: WindowChrome[] = ['none', 'mac', 'windows', 'minimal'];

export function defaultCompositionFrame(source: CompositionSource): CompositionClipFrame {
  return {
    background: 'sample',
    color: '',
    color2: '#24140f',
    chrome: 'none',
    padding: 0,
    radius: 0.005,
    shadow: true,
    title: source.title,
  };
}

export function defaultCompositionClip(source: CompositionSource): CompositionClip {
  return {
    id: newId(),
    takeId: source.id,
    trim: { startMs: 0, endMs: Math.max(0, source.durationMs) },
    crop: { top: 0, right: 0, bottom: 0, left: 0 },
    frame: defaultCompositionFrame(source),
  };
}

export function normalizeCompositionClip(
  raw: unknown,
  source: CompositionSource | undefined,
): CompositionClip | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const takeId = typeof value.takeId === 'string' ? value.takeId.trim() : '';
  if (!takeId) return null;

  const duration = Math.max(0, source?.durationMs ?? 0);
  const trimValue = (value.trim ?? {}) as Record<string, unknown>;
  const rawStart = number(trimValue.startMs, 0);
  const fallbackEnd = duration > 0 ? duration : rawStart + 1;
  const rawEnd = number(trimValue.endMs, fallbackEnd);
  let startMs = clamp(rawStart, 0, duration > 0 ? duration : rawEnd);
  let endMs = clamp(rawEnd, 0, duration > 0 ? duration : rawEnd);
  if (endMs <= startMs) {
    startMs = 0;
    endMs = duration > 0 ? duration : startMs + 1;
  }

  const frameValue = (value.frame ?? {}) as Record<string, unknown>;
  const background = BACKGROUNDS.includes(frameValue.background as CompositionBackground)
    ? (frameValue.background as CompositionBackground)
    : 'sample';
  const frame: CompositionClipFrame = {
    background,
    color: text(frameValue.color, ''),
    color2: text(frameValue.color2, '#24140f'),
    chrome: CHROMES.includes(frameValue.chrome as WindowChrome)
      ? (frameValue.chrome as WindowChrome)
      : 'none',
    padding: clamp(number(frameValue.padding, 0), 0, 2000),
    radius: clamp(number(frameValue.radius, 0.005), 0, 0.08),
    shadow: typeof frameValue.shadow === 'boolean' ? frameValue.shadow : true,
    title: text(frameValue.title, source?.title ?? '').slice(0, 120),
  };

  return {
    id: text(value.id, newId()),
    takeId,
    trim: { startMs, endMs },
    crop: normalizeCrop(value.crop),
    frame,
  };
}

/** Normalizes a stored composition against the recordings it references. */
export function normalizeCompositionProject(
  raw: unknown,
  sources: Record<string, CompositionSource>,
): CompositionProject {
  if (!raw || typeof raw !== 'object') return { version: 1, clips: [] };
  const value = raw as Record<string, unknown>;
  const clips = Array.isArray(value.clips)
    ? value.clips
        .map((item) => {
          const takeId =
            item && typeof item === 'object'
              ? text((item as Record<string, unknown>).takeId, '')
              : '';
          return normalizeCompositionClip(item, sources[takeId]);
        })
        .filter((clip): clip is CompositionClip => clip !== null)
    : [];
  const aspect =
    value.aspect === 'auto' ||
    (typeof value.aspect === 'string' && value.aspect in FRAME_ASPECT_RATIOS)
      ? (value.aspect as FrameAspect)
      : 'auto';
  return { version: 1, clips, aspect };
}

/** Clips that can actually play, in order, with their output-time ranges. */
export function compositionTimeline(
  project: Pick<CompositionProject, 'clips'>,
  sources: Record<string, CompositionSource>,
): CompositionTimeline {
  const clips: TimedCompositionClip[] = [];
  let cursor = 0;
  for (let index = 0; index < project.clips.length; index += 1) {
    const clip = project.clips[index];
    const source = sources[clip.takeId];
    if (!source) continue;
    const duration = Math.max(0, clip.trim.endMs - clip.trim.startMs);
    if (duration <= 0) continue;
    clips.push({
      clip,
      source,
      index,
      startMs: cursor,
      endMs: cursor + duration,
      durationMs: duration,
    });
    cursor += duration;
  }
  return { clips, durationMs: cursor };
}

/** Finds the clip under an output-time position. */
export function compositionAt(
  timeline: CompositionTimeline,
  timeMs: number,
): TimedCompositionClip | null {
  if (timeline.clips.length === 0) return null;
  const time = clamp(timeMs, 0, Math.max(0, timeline.durationMs - 0.001));
  for (const item of timeline.clips) {
    if (time < item.endMs || item === timeline.clips[timeline.clips.length - 1]) {
      return item;
    }
  }
  return null;
}

/** The source time inside a clip for an output-time position. */
export function compositionSourceTime(
  item: TimedCompositionClip,
  timeMs: number,
): number {
  const local = clamp(timeMs - item.startMs, 0, item.durationMs);
  return item.clip.trim.startMs + local;
}

export function croppedSourceSize(source: CompositionSource, crop: CropSettings): {
  width: number;
  height: number;
} {
  const width = Math.max(2, source.width * Math.max(0.05, 1 - crop.left - crop.right));
  const height = Math.max(2, source.height * Math.max(0.05, 1 - crop.top - crop.bottom));
  return { width, height };
}

/**
 * The composition canvas is the largest cropped recording. Nothing is upscaled, so a smaller
 * recording keeps its native pixels and sits on the background of its own clip.
 */
/** The native bounding box of all cropped clips, before a frame aspect extends the canvas. */
export function compositionContentDimensions(
  project: Pick<CompositionProject, 'clips'>,
  sources: Record<string, CompositionSource>,
): { width: number; height: number } {
  let width = 0;
  let height = 0;
  for (const clip of project.clips) {
    const source = sources[clip.takeId];
    if (!source || source.width <= 0 || source.height <= 0) continue;
    const size = croppedSourceSize(source, clip.crop);
    width = Math.max(width, size.width);
    height = Math.max(height, size.height);
  }
  if (width <= 0 || height <= 0) return { width: 1280, height: 720 };
  const even = (value: number) => Math.max(2, Math.floor(value / 2) * 2);
  return { width: even(width), height: even(height) };
}

export function compositionOutputDimensions(
  project: Pick<CompositionProject, 'clips' | 'aspect'>,
  sources: Record<string, CompositionSource>,
): { width: number; height: number } {
  const content = compositionContentDimensions(project, sources);
  let { width, height } = content;
  const aspect = project.aspect ?? 'auto';
  if (aspect !== 'auto') {
    const ratio = FRAME_ASPECT_RATIOS[aspect];
    const contentAspect = width / height;
    if (ratio >= contentAspect) width = height * ratio;
    else height = width / ratio;
  }
  const even = (value: number) => Math.max(2, Math.floor(value / 2) * 2);
  return { width: even(width), height: even(height) };
}

/**
 * Places one clip in the composition canvas. The recording stays at native size; chrome is sized
 * from that recording's own height, not from the canvas.
 */
export function compositionLayout(
  clip: CompositionClip,
  source: CompositionSource,
  width: number,
  height: number,
): CompositionLayout {
  const cropped = croppedSourceSize(source, clip.crop);
  const padding = Math.max(0, clip.frame.padding);
  const availableWidth = Math.max(1, width - padding * 2);
  const availableHeight = Math.max(1, height - padding * 2);
  const nativeChrome =
    clip.frame.chrome === 'none'
      ? 0
      : Math.min(cropped.height * 0.1, Math.max(12, cropped.height * 0.032));
  const scale = Math.min(
    1,
    availableWidth / cropped.width,
    availableHeight / (cropped.height + nativeChrome),
  );
  const bodyWidth = cropped.width * scale;
  const bodyHeight = cropped.height * scale;
  const chromeHeight = nativeChrome * scale;
  const windowWidth = bodyWidth;
  const windowHeight = bodyHeight + chromeHeight;
  const windowX = (width - windowWidth) / 2;
  const windowY = (height - windowHeight) / 2;
  return {
    body: { x: windowX, y: windowY + chromeHeight, width: bodyWidth, height: bodyHeight },
    window: { x: windowX, y: windowY, width: windowWidth, height: windowHeight },
    chromeHeight,
    radius: clamp(clip.frame.radius * bodyHeight, 0, Math.min(windowWidth, windowHeight) * 0.24),
    scale,
  };
}

/** The background is sampled per clip; an unsampled clip falls back to the app's dark canvas. */
export function compositionBackground(clip: CompositionClip): string {
  return clip.frame.color || '#0d1117';
}

/** A short description for the clip list. */
export function compositionCropLabel(crop: CropSettings): string {
  const parts = [
    crop.top > 0 ? `T ${Math.round(crop.top * 100)}%` : '',
    crop.right > 0 ? `R ${Math.round(crop.right * 100)}%` : '',
    crop.bottom > 0 ? `B ${Math.round(crop.bottom * 100)}%` : '',
    crop.left > 0 ? `L ${Math.round(crop.left * 100)}%` : '',
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'No crop';
}

function number(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function text(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}
