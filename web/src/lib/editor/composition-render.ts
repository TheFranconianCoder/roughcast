import {
  compositionAt,
  compositionBackground,
  compositionLayout,
  compositionSourceTime,
  type CompositionSource,
  type CompositionTimeline,
  type TimedCompositionClip,
} from '../composition';
import { activeView3D, activeZoom } from '../project';
import type { CompositionClip, TakeProject } from '../types';
import {
  compositePreparedLayer,
  drawChrome,
  prepareProjectedLayer,
  roundRect,
  transformedRect,
  zoomTransform,
} from './frame';
import { drawAnnotations } from './render';
import { isPlaceholderAt, sourceTimeAt, type TimeMap } from './time';
import { buildProjectView3DProjection } from './view3d';

/** Paints the per-clip backdrop across the whole composition canvas. */
export function drawCompositionBackground(
  ctx: CanvasRenderingContext2D,
  clip: CompositionClip,
  width: number,
  height: number,
): void {
  if (clip.frame.background === 'gradient') {
    const gradient = ctx.createLinearGradient(0, 0, width, height);
    gradient.addColorStop(0, compositionBackground(clip));
    gradient.addColorStop(1, clip.frame.color2 || '#24140f');
    ctx.fillStyle = gradient;
  } else {
    ctx.fillStyle = compositionBackground(clip);
  }
  ctx.fillRect(0, 0, width, height);
}

/**
 * Draws one clip into the composition canvas. The recording keeps its own pixel size (unless
 * chrome would push it past the canvas), so a smaller recording sits on its own background
 * instead of being stretched.
 */
export function renderCompositionClip(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement | null,
  source: CompositionSource,
  clip: CompositionClip,
  width: number,
  height: number,
): void {
  ctx.save();
  const layout = compositionLayout(clip, source, width, height);
  const { window, body, chromeHeight, radius } = layout;

  if (clip.frame.shadow) {
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.48)';
    ctx.shadowBlur = Math.max(10, body.height * 0.038);
    ctx.shadowOffsetY = body.height * 0.016;
    ctx.fillStyle = 'rgba(5, 7, 10, 0.55)';
    roundRect(ctx, window, radius);
    ctx.fill();
    ctx.restore();
  }

  ctx.save();
  roundRect(ctx, window, radius);
  ctx.clip();
  ctx.fillStyle = '#0b0d10';
  ctx.fillRect(window.x, window.y, window.width, window.height);

  drawVideoBody(ctx, video, clip, source, body);
  drawChrome(ctx, clip.frame, window, chromeHeight, Math.max(1, body.height));
  ctx.restore();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.11)';
  ctx.lineWidth = Math.max(1, body.height / 1080);
  roundRect(ctx, window, radius);
  ctx.stroke();
  ctx.restore();
}

function drawVideoBody(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement | null,
  clip: CompositionClip,
  source: CompositionSource,
  body: { x: number; y: number; width: number; height: number },
): void {
  if (!video || video.readyState < 2 || video.videoWidth <= 0) {
    ctx.fillStyle = '#11151b';
    ctx.fillRect(body.x, body.y, body.width, body.height);
    if (source.title) {
      const size = Math.max(10, body.height * 0.028);
      ctx.fillStyle = 'rgba(236, 231, 220, 0.42)';
      ctx.font = `500 ${size}px Inter, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(source.title, body.x + body.width / 2, body.y + body.height / 2);
    }
    return;
  }

  const crop = clip.crop;
  const sourceWidth = Math.max(1, video.videoWidth * (1 - crop.left - crop.right));
  const sourceHeight = Math.max(1, video.videoHeight * (1 - crop.top - crop.bottom));
  ctx.drawImage(
    video,
    video.videoWidth * crop.left,
    video.videoHeight * crop.top,
    sourceWidth,
    sourceHeight,
    body.x,
    body.y,
    body.width,
    body.height,
  );
}

/** Averages a small downscale of the current video frame into a hex background colour. */
export function averageVideoColor(video: HTMLVideoElement): string | null {
  if (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) return null;
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 18;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  try {
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let red = 0;
    let green = 0;
    let blue = 0;
    const pixels = data.length / 4;
    for (let index = 0; index < data.length; index += 4) {
      red += data[index];
      green += data[index + 1];
      blue += data[index + 2];
    }
    return toHex(red / pixels, green / pixels, blue / pixels);
  } catch {
    // A tainted canvas or a decoder that is not ready yet has no usable average.
    return null;
  }
}

/** Blends the sampled colour toward the app's dark canvas so text and chrome stay readable. */
export function compositionBackdropColor(sampled: string): string {
  const rgb = parseHex(sampled);
  if (!rgb) return sampled;
  const mix = 0.28;
  return toHex(rgb[0] * (1 - mix), rgb[1] * (1 - mix), rgb[2] * (1 - mix));
}

function toHex(red: number, green: number, blue: number): string {
  const channel = (value: number) =>
    Math.max(0, Math.min(255, Math.round(value)))
      .toString(16)
      .padStart(2, '0');
  return `#${channel(red)}${channel(green)}${channel(blue)}`;
}

function parseHex(value: string): [number, number, number] | null {
  const match = /^#?([0-9a-f]{6})$/i.exec(value.trim());
  if (!match) return null;
  const number = Number.parseInt(match[1], 16);
  return [(number >> 16) & 255, (number >> 8) & 255, number & 255];
}


export interface CompositionRenderedFrame {
  item: TimedCompositionClip;
  sourceMs: number;
}

/**
 * Draws one composition frame, including the active clip, its background and chrome, zoom and all
 * annotations. The preview and the export use this same function; `paddingScale` lets an export at
 * a smaller canvas keep the per-clip padding proportional.
 */
export function renderCompositionTimelineFrame(
  ctx: CanvasRenderingContext2D,
  project: TakeProject,
  timeline: CompositionTimeline,
  videos: Record<string, HTMLVideoElement>,
  timeMs: number,
  width: number,
  height: number,
  timeMap: TimeMap,
  paddingScale = 1,
  contentRect?: { x: number; y: number; width: number; height: number },
): CompositionRenderedFrame | null {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const baseMs = sourceTimeAt(timeMap, timeMs);
  const item = compositionAt(timeline, baseMs);
  if (!item) {
    ctx.fillStyle = '#080a0d';
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
    return null;
  }

  const clip =
    paddingScale === 1
      ? item.clip
      : {
          ...item.clip,
          frame: { ...item.clip.frame, padding: item.clip.frame.padding * paddingScale },
        };
  drawCompositionBackground(ctx, clip, width, height);
  const content = contentRect ?? { x: 0, y: 0, width, height };
  const zoom = activeZoom(project, timeMs);
  const view3d = activeView3D(project, timeMs);
  const full = { x: 0, y: 0, width, height };
  const view = zoomTransform(full, content, zoom.scale, zoom.x, zoom.y);

  const drawLayer = (target: CanvasRenderingContext2D): void => {
    target.save();
    target.translate(view.translateX, view.translateY);
    target.scale(view.scale, view.scale);
    // A placeholder hides the clip but keeps its background and annotations on the output timeline.
    if (!isPlaceholderAt(timeMap, timeMs)) {
      renderCompositionClip(target, videos[item.clip.id] ?? null, item.source, clip, width, height);
    }
    const layout = compositionLayout(clip, item.source, width, height);
    target.save();
    target.translate(content.x, content.y);
    drawAnnotations(
      target,
      project.annotations,
      timeMs,
      content.width,
      content.height,
      {
        x: layout.body.x - content.x,
        y: layout.body.y - content.y,
        width: layout.body.width,
        height: layout.body.height,
      },
    );
    target.restore();
    target.restore();
  };

  if (view3d) {
    const projection = buildProjectView3DProjection(view3d, content, width, height);
    const clipLayout = compositionLayout(clip, item.source, width, height);
    const blur = Math.max(10, clipLayout.body.height * 0.038);
    const offset = clipLayout.body.height * 0.016;
    const padding = clip.frame.shadow ? blur + offset + 2 : 2;
    // The zoom scales the clip and annotations beyond the unzoomed content rectangle, so the layer
    // must cover the zoomed content for an edge zoom to fill the output.
    const zoomedContent = transformedRect(content, view);
    const prepared = prepareProjectedLayer(projection, zoomedContent, padding);
    if (prepared) {
      drawLayer(prepared.ctx);
      compositePreparedLayer(ctx, prepared);
    } else {
      drawLayer(ctx);
    }
  } else {
    drawLayer(ctx);
  }
  ctx.restore();
  return { item, sourceMs: compositionSourceTime(item, baseMs) };
}
