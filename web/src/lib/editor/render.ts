import { fontFamily } from '../fonts';
import {
  activeView3D,
  activeZoom,
  annotationActive,
  clamp,
  DEFAULT_ENTER_MS,
  DEFAULT_EXIT_MS,
  smoothstep,
} from '../project';
import type {
  Annotation,
  EnterEffect,
  HighlightAnnotation,
  RedactAnnotation,
  RingAnnotation,
  ShapeAnnotation,
  TakeProject,
  TextAnnotation,
  View3DPose,
} from '../types';
import {
  compositePreparedLayer,
  drawComposedFrame,
  drawFrameBackground,
  frameLayout,
  prepareProjectedLayer,
  transformedRect,
  zoomTransform,
} from './frame';
import { buildProjectView3DProjection } from './view3d';
import { roughArrowHead, roughEllipse, roughLine, roughRect, seededRandom } from './rough';
import { isPlaceholderAt, type TimeMap } from './time';

const ENTER_MS = DEFAULT_ENTER_MS;
const EXIT_MS = DEFAULT_EXIT_MS;

export function renderFrame(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement | null,
  project: TakeProject,
  timeMs: number,
  width: number,
  height: number,
  timeMap?: TimeMap,
): void {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const crop = project.crop;
  const contentAspect =
    video && video.videoWidth > 0 && video.videoHeight > 0
      ? (video.videoWidth * (1 - crop.left - crop.right)) /
        (video.videoHeight * (1 - crop.top - crop.bottom))
      : width / height;
  const view3d = activeView3D(project, timeMs);
  if (timeMap && isPlaceholderAt(timeMap, timeMs)) {
    drawFrameBackground(ctx, project.frame, width, height);
    drawPlaceholderAnnotations(ctx, project, timeMs, width, height, contentAspect, view3d);
    ctx.restore();
    return;
  }
  const zoom = activeZoom(project, timeMs);
  drawComposedFrame(
    ctx,
    project,
    width,
    height,
    (sceneCtx, rect) => {
      drawScene(sceneCtx, video, project, timeMs, rect.width, rect.height);
    },
    contentAspect,
    zoom,
    view3d,
  );
  ctx.restore();
}

/**
 * Placeholders show only the frame background, but annotations stay live on the output timeline.
 * They keep the body geometry and zoom of the video scene, so a caption does not jump between a
 * placeholder and the surrounding recording.
 */
function drawPlaceholderAnnotations(
  ctx: CanvasRenderingContext2D,
  project: TakeProject,
  timeMs: number,
  width: number,
  height: number,
  contentAspect: number,
  view3d: View3DPose | null,
): void {
  const layout = frameLayout(project, width, height, contentAspect);
  const zoom = activeZoom(project, timeMs);
  const view = zoomTransform(layout.window, layout.body, zoom.scale, zoom.x, zoom.y);

  if (view3d && layout.enabled) {
    const projection = buildProjectView3DProjection(view3d, layout.window, width, height);
    const zoomedWindow = transformedRect(layout.window, view);
    // A small overflow keeps text shadows and antialiased shape edges from being clipped.
    const prepared = prepareProjectedLayer(
      projection,
      zoomedWindow,
      Math.max(4, height * 0.04),
    );
    if (prepared) {
      drawAnnotationLayer(prepared.ctx, project, timeMs, layout, view);
      compositePreparedLayer(ctx, prepared);
      return;
    }
  }

  drawAnnotationLayer(ctx, project, timeMs, layout, view);
}

/** Draws only the annotation layer against the body geometry, with the zoom transform applied. */
function drawAnnotationLayer(
  ctx: CanvasRenderingContext2D,
  project: TakeProject,
  timeMs: number,
  layout: ReturnType<typeof frameLayout>,
  view: { scale: number; translateX: number; translateY: number },
): void {
  ctx.save();
  ctx.translate(view.translateX, view.translateY);
  ctx.scale(view.scale, view.scale);
  ctx.translate(layout.body.x, layout.body.y);
  drawAnnotations(ctx, project.annotations, timeMs, layout.body.width, layout.body.height);
  ctx.restore();
}

let rememberedFrame: HTMLCanvasElement | null = null;
let rememberedFrameSrc = '';

/** Keeps the last good video frame so a brief seek does not flash the background. */
function rememberVideoFrame(
  video: HTMLVideoElement,
  crop: TakeProject['crop'],
  width: number,
  height: number,
): void {
  const targetWidth = Math.max(2, Math.round(width));
  const targetHeight = Math.max(2, Math.round(height));
  const canvas = rememberedFrame ?? document.createElement('canvas');
  if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
    canvas.width = targetWidth;
    canvas.height = targetHeight;
  }
  const cacheCtx = canvas.getContext('2d');
  if (!cacheCtx) return;
  cacheCtx.drawImage(
    video,
    video.videoWidth * crop.left,
    video.videoHeight * crop.top,
    Math.max(1, video.videoWidth * (1 - crop.left - crop.right)),
    Math.max(1, video.videoHeight * (1 - crop.top - crop.bottom)),
    0,
    0,
    targetWidth,
    targetHeight,
  );
  rememberedFrame = canvas;
  rememberedFrameSrc = video.currentSrc;
}

function drawRememberedFrame(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement | null,
  width: number,
  height: number,
): boolean {
  if (!video || !rememberedFrame || rememberedFrameSrc !== video.currentSrc) return false;
  ctx.drawImage(rememberedFrame, 0, 0, width, height);
  return true;
}

function drawScene(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement | null,
  project: TakeProject,
  timeMs: number,
  width: number,
  height: number,
): void {
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#080a0d';
  ctx.fillRect(0, 0, width, height);

  if (video && video.readyState >= 2 && video.videoWidth > 0) {
    const crop = project.crop;
    const sourceWidth = Math.max(1, video.videoWidth * (1 - crop.left - crop.right));
    const sourceHeight = Math.max(1, video.videoHeight * (1 - crop.top - crop.bottom));
    ctx.drawImage(
      video,
      video.videoWidth * crop.left,
      video.videoHeight * crop.top,
      sourceWidth,
      sourceHeight,
      0,
      0,
      width,
      height,
    );
    rememberVideoFrame(video, crop, width, height);
  } else if (!drawRememberedFrame(ctx, video, width, height)) {
    ctx.fillStyle = '#11151b';
    ctx.fillRect(0, 0, width, height);
  }

  drawAnnotations(ctx, project.annotations, timeMs, width, height);
  ctx.restore();
}

/**
 * Draws every overlay on top of a video-sized surface. The editor and the composition editor share
 * this order: redactions first, then highlighter washes, then text and shapes.
 */
export function drawAnnotations(
  ctx: CanvasRenderingContext2D,
  annotations: Annotation[],
  timeMs: number,
  width: number,
  height: number,
  redactClip?: { x: number; y: number; width: number; height: number },
): void {
  ctx.save();
  // Redactions apply to the video first; every annotation then stays above them. A composition
  // passes the active clip body so the blur does not spill onto the background around it.
  ctx.save();
  if (redactClip) {
    ctx.beginPath();
    ctx.rect(redactClip.x, redactClip.y, redactClip.width, redactClip.height);
    ctx.clip();
  }
  for (const annotation of annotations) {
    if (annotation.type !== 'redact' || !annotationActive(annotation, timeMs)) continue;
    drawRedaction(ctx, annotation, timeMs, width, height);
  }
  ctx.restore();

  // Highlighter washes sit behind text and shapes so labels stay readable.
  for (const annotation of annotations) {
    if (annotation.type !== 'highlight' || !annotationActive(annotation, timeMs)) continue;
    drawHighlight(ctx, annotation, timeMs, width, height);
  }

  for (const annotation of annotations) {
    if (annotation.type === 'view3d') continue;
    if (annotation.type === 'redact' || annotation.type === 'highlight') continue;
    if (!annotationActive(annotation, timeMs)) continue;
    if (annotation.type === 'text') {
      if (annotation.visible === false) continue;
      drawText(ctx, annotation, timeMs, width, height);
    } else if (annotation.type === 'ring') {
      drawRing(ctx, annotation, timeMs, width, height);
    } else {
      drawShape(ctx, annotation, timeMs, width, height);
    }
  }
  ctx.restore();
}

function enterExit(annotation: Annotation, timeMs: number): { enter: number; alpha: number } {
  const enterMs = annotation.enterMs ?? ENTER_MS;
  const exitMs = annotation.exitMs ?? EXIT_MS;
  const enter = smoothstep((timeMs - annotation.startMs) / enterMs);
  const exit = smoothstep((annotation.endMs - timeMs) / exitMs);
  return { enter, alpha: Math.min(enter, exit) };
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    if (!paragraph.trim()) {
      lines.push('');
      continue;
    }
    let line = '';
    for (const word of paragraph.split(/\s+/)) {
      const candidate = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(candidate).width > maxWidth) {
        lines.push(line);
        line = word;
      } else {
        line = candidate;
      }
    }
    if (line) lines.push(line);
  }
  return lines.length ? lines : [''];
}

export interface TextLayout {
  size: number;
  lineHeight: number;
  lines: string[];
  widths: number[];
  blockWidth: number;
  blockHeight: number;
  x: number;
  y: number;
  originX: number;
  center: boolean;
  pad: number;
}

/** Measures the exact wrapped text block used by the renderer and the editor selection. */
export function layoutText(
  ctx: CanvasRenderingContext2D,
  annotation: TextAnnotation,
  width: number,
  height: number,
): TextLayout {
  const size = Math.max(8, annotation.size * height);
  const family = fontFamily(annotation.font);
  const lineHeight = size * 1.16;
  ctx.font = `600 ${size}px ${family}`;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';

  const maxWidth = width * 0.82;
  const lines = wrapText(ctx, annotation.text || ' ', maxWidth);
  const widths = lines.map((line) => ctx.measureText(line).width);
  const blockWidth = Math.max(1, ...widths);
  const blockHeight = Math.max(lineHeight, lines.length * lineHeight);
  const x = annotation.x * width;
  const y = annotation.y * height;
  const center = annotation.align === 'center';
  const originX = center ? x - blockWidth / 2 : x;
  const pad = size * 0.34;
  return { size, lineHeight, lines, widths, blockWidth, blockHeight, x, y, originX, center, pad };
}

interface EnterTransform {
  offsetX: number;
  offsetY: number;
  scale: number;
}

function enterTransform(effect: EnterEffect, progress: number, size: number): EnterTransform {
  let offsetX = 0;
  let offsetY = 0;
  let scale = 1;
  switch (effect) {
    case 'rise':
      offsetY = (1 - progress) * size * 0.26;
      break;
    case 'pop':
      scale = 0.96 + 0.04 * progress;
      break;
    case 'bounce':
      scale = 1 + 0.06 * Math.sin(progress * Math.PI);
      offsetY = (1 - progress) * size * 0.09;
      break;
    case 'blur':
      scale = 0.99 + 0.01 * progress;
      break;
    case 'slide-left':
      offsetX = (1 - progress) * size * 1.1;
      break;
    case 'slide-right':
      offsetX = -(1 - progress) * size * 1.1;
      break;
    case 'zoom-in':
      scale = 0.84 + 0.16 * progress;
      break;
    default:
      break;
  }
  return { offsetX, offsetY, scale };
}

/**
 * Timing for per-word staggering. The delay shrinks for long sentences so the last word still
 * finishes before the annotation starts to exit.
 */
export function staggerTiming(
  startMs: number,
  endMs: number,
  wordCount: number,
  enterMs = ENTER_MS,
  exitMs = EXIT_MS,
  staggerMs = 0,
): { delayMs: number; riseMs: number } {
  const available = Math.max(0, endMs - startMs - exitMs);
  const idealRise = clamp(enterMs * 0.55, 120, 360);
  const riseMs = Math.floor(Math.min(idealRise, Math.max(80, available)));
  const maxDelay = wordCount > 1 ? Math.max(0, (available - riseMs) / (wordCount - 1)) : 0;
  // 0 keeps the automatic step. A configured spread is the time from the first word start to the
  // last word start; it shrinks when the annotation is too short for it.
  const wantedDelay = staggerMs > 0 && wordCount > 1 ? staggerMs / (wordCount - 1) : 95;
  const delayMs = Math.floor(Math.max(0, Math.min(wantedDelay, maxDelay)));
  return { delayMs, riseMs };
}

function drawStaggeredWords(
  ctx: CanvasRenderingContext2D,
  annotation: TextAnnotation,
  layout: TextLayout,
  timeMs: number,
): void {
  const { size, lineHeight, lines, widths, x, y, center, originX } = layout;
  const wordCount = lines.reduce((sum, line) => sum + (line.match(/\S+/g)?.length ?? 0), 0);
  const { delayMs, riseMs } = staggerTiming(
    annotation.startMs,
    annotation.endMs,
    wordCount,
    annotation.enterMs ?? ENTER_MS,
    annotation.exitMs ?? EXIT_MS,
    annotation.staggerMs ?? 0,
  );
  const effect = annotation.enter;
  let wordIndex = 0;

  ctx.fillStyle = annotation.color;
  ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
  ctx.shadowBlur = size * 0.12;
  ctx.shadowOffsetY = size * 0.04;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const lineX = center ? x - widths[index] / 2 : originX;
    const lineTop = y + index * lineHeight;
    for (const match of line.matchAll(/\S+/g)) {
      const word = match[0];
      const start = match.index ?? 0;
      const wordX = lineX + ctx.measureText(line.slice(0, start)).width;
      const wordWidth = ctx.measureText(word).width;
      const elapsed = timeMs - annotation.startMs - wordIndex * delayMs;
      const local = smoothstep(elapsed / riseMs);
      wordIndex += 1;
      if (local <= 0.001) continue;

      const { offsetX, offsetY, scale } = enterTransform(effect, local, size);
      ctx.save();
      ctx.globalAlpha *= local;

      if (effect === 'blur' && local < 1) {
        ctx.filter = `blur(${Math.max(0.1, (1 - local) * size * 0.1)}px)`;
      }
      if (effect === 'wipe') {
        ctx.beginPath();
        ctx.rect(wordX, lineTop, Math.max(0.01, wordWidth) * smoothstep(local), lineHeight);
        ctx.clip();
      }

      const centerX = wordX + wordWidth / 2;
      const centerY = lineTop + lineHeight / 2;
      if (scale !== 1) {
        ctx.translate(centerX, centerY);
        ctx.scale(scale, scale);
        ctx.translate(-centerX, -centerY);
      }
      if (offsetX !== 0 || offsetY !== 0) ctx.translate(offsetX, offsetY);

      ctx.fillText(word, wordX, lineTop);
      ctx.restore();
    }
  }
}

function drawText(
  ctx: CanvasRenderingContext2D,
  annotation: TextAnnotation,
  timeMs: number,
  width: number,
  height: number,
): void {
  const { enter, alpha } = enterExit(annotation, timeMs);
  if (alpha <= 0.001) return;

  const layout = layoutText(ctx, annotation, width, height);
  const { size, lineHeight, lines, widths, blockWidth, blockHeight, x, y, center, originX, pad } =
    layout;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';

  const staggerWords = annotation.stagger && annotation.enter !== 'typewriter';

  ctx.save();
  ctx.globalAlpha *= alpha;

  if (staggerWords) {
    if (annotation.background) {
      const { riseMs } = staggerTiming(annotation.startMs, annotation.endMs, 1);
      const reveal = smoothstep((timeMs - annotation.startMs) / riseMs);
      ctx.save();
      ctx.globalAlpha *= reveal;
      ctx.fillStyle = 'rgba(7, 9, 13, 0.66)';
      roundRectPath(
        ctx,
        originX - pad,
        y - pad,
        blockWidth + pad * 2,
        blockHeight + pad * 2,
        size * 0.18,
      );
      ctx.fill();
      ctx.restore();
    }
    drawStaggeredWords(ctx, annotation, layout, timeMs);
    ctx.restore();
    return;
  }

  const { offsetX, offsetY, scale } = enterTransform(annotation.enter, enter, size);

  if (annotation.enter === 'wipe') {
    const reveal = smoothstep(enter);
    ctx.beginPath();
    ctx.rect(originX - pad, y - pad, (blockWidth + pad * 2) * reveal, blockHeight + pad * 2);
    ctx.clip();
  }

  const centerX = originX + blockWidth / 2;
  const centerY = y + blockHeight / 2;
  ctx.translate(centerX + offsetX, centerY + offsetY);
  ctx.scale(scale, scale);
  ctx.translate(-centerX, -centerY);

  if (annotation.background) {
    ctx.fillStyle = 'rgba(7, 9, 13, 0.66)';
    roundRectPath(ctx, originX - pad, y - pad, blockWidth + pad * 2, blockHeight + pad * 2, size * 0.18);
    ctx.fill();
  }

  if (annotation.enter === 'blur' && enter < 1) {
    ctx.filter = `blur(${Math.max(0.1, (1 - enter) * size * 0.1)}px)`;
  }

  ctx.fillStyle = annotation.color;
  ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
  ctx.shadowBlur = size * 0.12;
  ctx.shadowOffsetY = size * 0.04;

  if (annotation.enter === 'typewriter') {
    const total = lines.join('').length || 1;
    const reveal = Math.max(0, Math.min(total, Math.floor(total * enter)));
    let remaining = reveal;
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      const part = line.slice(0, Math.max(0, remaining));
      remaining -= line.length;
      const lineX = center ? x - widths[index] / 2 : originX;
      ctx.fillText(part, lineX, y + index * lineHeight);
      if (remaining <= 0) break;
    }
  } else {
    for (let index = 0; index < lines.length; index += 1) {
      const lineX = center ? x - widths[index] / 2 : originX;
      ctx.fillText(lines[index], lineX, y + index * lineHeight);
    }
  }
  ctx.restore();
}

function markerBand(
  ctx: CanvasRenderingContext2D,
  left: number,
  right: number,
  centerY: number,
  bandHeight: number,
  color: string,
  seed: string,
  jitter: number,
): void {
  const rand = seededRandom(seed);
  const samples = 7;
  const top = centerY - bandHeight / 2;
  const bottom = centerY + bandHeight / 2;
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let index = 0; index <= samples; index += 1) {
    const x = left + ((right - left) * index) / samples;
    const y = top + (rand() - 0.5) * jitter;
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  for (let index = samples; index >= 0; index -= 1) {
    const x = left + ((right - left) * index) / samples;
    const y = bottom + (rand() - 0.5) * jitter;
    ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fill();
}

function drawHighlight(
  ctx: CanvasRenderingContext2D,
  annotation: HighlightAnnotation,
  timeMs: number,
  width: number,
  height: number,
): void {
  if (timeMs < annotation.startMs) return;
  const exitMs = annotation.exitMs ?? EXIT_MS;
  const exit = smoothstep((annotation.endMs - timeMs) / exitMs);
  if (exit <= 0.001) return;

  const left = clamp(Math.min(annotation.x1, annotation.x2) * width, 0, width);
  const right = clamp(Math.max(annotation.x1, annotation.x2) * width, 0, width);
  const top = clamp(Math.min(annotation.y1, annotation.y2) * height, 0, height);
  const bottom = clamp(Math.max(annotation.y1, annotation.y2) * height, 0, height);
  const areaWidth = right - left;
  const areaHeight = bottom - top;
  if (areaWidth < 1 || areaHeight < 1) return;

  const lineHeight = Math.max(6, height * 0.032);
  const rows = Math.max(1, Math.round(areaHeight / lineHeight));
  const spacing = areaHeight / rows;
  const bandHeight = Math.min(lineHeight * 0.95, spacing * 0.95);
  const strokeHeight = Math.max(2, bandHeight * 0.72);
  const jitter = Math.max(0.4, Math.min(2.2, height * 0.0022));
  const paintMs = Math.max(200, annotation.enterMs ?? ENTER_MS);
  const paint = smoothstep((timeMs - annotation.startMs) / paintMs);
  const strokeCount = rows * 2;
  const span = 1 / strokeCount;

  ctx.save();
  ctx.globalAlpha *= exit;
  for (let row = 0; row < rows; row += 1) {
    const rowTop = top + row * spacing;
    for (let pass = 0; pass < 2; pass += 1) {
      const index = row * 2 + pass;
      const local = smoothstep((paint - index * span) / (span * 0.85));
      if (local <= 0.001) continue;
      const centerY = rowTop + spacing * (pass === 0 ? 0.34 : 0.66);
      const visible = areaWidth * local;
      const clipLeft = pass === 0 ? left : right - visible;
      ctx.save();
      ctx.beginPath();
      ctx.rect(
        clipLeft,
        centerY - strokeHeight / 2 - jitter,
        visible,
        strokeHeight + jitter * 2,
      );
      ctx.clip();
      ctx.globalAlpha *= annotation.opacity * 0.7;
      markerBand(
        ctx,
        left,
        right,
        centerY,
        strokeHeight,
        annotation.color,
        `${annotation.id}-highlight-${row}-${pass}`,
        jitter,
      );
      ctx.restore();
    }
  }
  ctx.restore();
}

let redactSourceCanvas: HTMLCanvasElement | null = null;
let redactWorkCanvas: HTMLCanvasElement | null = null;
let redactMaskCanvas: HTMLCanvasElement | null = null;
let redactSmallCanvas: HTMLCanvasElement | null = null;

function scratchCanvas(
  current: HTMLCanvasElement | null,
  width: number,
  height: number,
): HTMLCanvasElement {
  const canvas = current ?? document.createElement('canvas');
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  return canvas;
}

function drawRedaction(
  ctx: CanvasRenderingContext2D,
  annotation: RedactAnnotation,
  timeMs: number,
  width: number,
  height: number,
): void {
  const fadeIn = smoothstep((timeMs - annotation.startMs) / (annotation.enterMs ?? ENTER_MS));
  const fadeOut = smoothstep((annotation.endMs - timeMs) / (annotation.exitMs ?? EXIT_MS));
  const alpha = Math.min(fadeIn, fadeOut);
  if (alpha <= 0.001) return;

  const left = clamp(Math.min(annotation.x1, annotation.x2) * width, 0, width);
  const right = clamp(Math.max(annotation.x1, annotation.x2) * width, 0, width);
  const top = clamp(Math.min(annotation.y1, annotation.y2) * height, 0, height);
  const bottom = clamp(Math.max(annotation.y1, annotation.y2) * height, 0, height);
  if (right - left < 2 || bottom - top < 2) return;

  const transform = ctx.getTransform();
  const scaleX = Math.max(0.0001, Math.abs(transform.a));
  const scaleY = Math.max(0.0001, Math.abs(transform.d));
  const viewScale = (scaleX + scaleY) / 2;
  const targetLeft = transform.a * left + transform.e;
  const targetTop = transform.d * top + transform.f;
  const targetWidth = (right - left) * scaleX;
  const targetHeight = (bottom - top) * scaleY;

  const strengthPx = Math.max(1, annotation.strength * height) * viewScale;
  const softPx = Math.max(0, annotation.softness * height) * viewScale;
  const pad = Math.ceil((annotation.effect === 'blur' ? strengthPx * 2 : 0) + softPx * 2 + 4);

  const canvas = ctx.canvas;
  const sourceX = Math.max(0, Math.floor(targetLeft - pad));
  const sourceY = Math.max(0, Math.floor(targetTop - pad));
  const sourceRight = Math.min(canvas.width, Math.ceil(targetLeft + targetWidth + pad));
  const sourceBottom = Math.min(canvas.height, Math.ceil(targetTop + targetHeight + pad));
  const sourceWidth = Math.max(1, sourceRight - sourceX);
  const sourceHeight = Math.max(1, sourceBottom - sourceY);
  const localX = targetLeft - sourceX;
  const localY = targetTop - sourceY;

  redactSourceCanvas = scratchCanvas(redactSourceCanvas, sourceWidth, sourceHeight);
  const sourceCtx = redactSourceCanvas.getContext('2d');
  if (!sourceCtx) return;
  sourceCtx.clearRect(0, 0, sourceWidth, sourceHeight);
  sourceCtx.drawImage(
    canvas,
    sourceX,
    sourceY,
    sourceWidth,
    sourceHeight,
    0,
    0,
    sourceWidth,
    sourceHeight,
  );

  redactWorkCanvas = scratchCanvas(redactWorkCanvas, sourceWidth, sourceHeight);
  const workCtx = redactWorkCanvas.getContext('2d');
  if (!workCtx) return;
  workCtx.clearRect(0, 0, sourceWidth, sourceHeight);

  if (annotation.effect === 'blur') {
    workCtx.filter = `blur(${Math.max(1, strengthPx)}px)`;
    workCtx.drawImage(redactSourceCanvas, 0, 0);
    workCtx.filter = 'none';
  } else {
    const block = Math.max(2, Math.round(strengthPx));
    const smallWidth = Math.max(1, Math.round(sourceWidth / block));
    const smallHeight = Math.max(1, Math.round(sourceHeight / block));
    redactSmallCanvas = scratchCanvas(redactSmallCanvas, smallWidth, smallHeight);
    const smallCtx = redactSmallCanvas.getContext('2d');
    if (!smallCtx) return;
    smallCtx.clearRect(0, 0, smallWidth, smallHeight);
    smallCtx.imageSmoothingEnabled = true;
    smallCtx.drawImage(
      redactSourceCanvas,
      0,
      0,
      sourceWidth,
      sourceHeight,
      0,
      0,
      smallWidth,
      smallHeight,
    );
    workCtx.imageSmoothingEnabled = false;
    workCtx.drawImage(
      redactSmallCanvas,
      0,
      0,
      smallWidth,
      smallHeight,
      0,
      0,
      sourceWidth,
      sourceHeight,
    );
    workCtx.imageSmoothingEnabled = true;
  }

  redactMaskCanvas = scratchCanvas(redactMaskCanvas, sourceWidth, sourceHeight);
  const maskCtx = redactMaskCanvas.getContext('2d');
  if (!maskCtx) return;
  maskCtx.clearRect(0, 0, sourceWidth, sourceHeight);
  maskCtx.filter = softPx > 0.2 ? `blur(${softPx}px)` : 'none';
  maskCtx.fillStyle = '#fff';
  if (annotation.shape === 'ellipse') {
    maskCtx.beginPath();
    maskCtx.ellipse(
      localX + targetWidth / 2,
      localY + targetHeight / 2,
      Math.max(1, targetWidth / 2),
      Math.max(1, targetHeight / 2),
      0,
      0,
      Math.PI * 2,
    );
    maskCtx.fill();
  } else {
    maskCtx.fillRect(localX, localY, Math.max(1, targetWidth), Math.max(1, targetHeight));
  }
  maskCtx.filter = 'none';

  workCtx.globalCompositeOperation = 'destination-in';
  workCtx.drawImage(redactMaskCanvas, 0, 0);
  workCtx.globalCompositeOperation = 'source-over';

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha *= alpha;
  ctx.drawImage(redactWorkCanvas, sourceX, sourceY);
  ctx.restore();
}

function drawShape(
  ctx: CanvasRenderingContext2D,
  annotation: ShapeAnnotation,
  timeMs: number,
  width: number,
  height: number,
): void {
  const { enter, alpha } = enterExit(annotation, timeMs);
  if (alpha <= 0.001) return;
  const shapeEnter = annotation.enter ?? 'draw';
  const paintAlpha =
    shapeEnter === 'draw'
      ? Math.min(1, smoothstep((annotation.endMs - timeMs) / (annotation.exitMs ?? EXIT_MS)))
      : alpha;

  const x1 = annotation.x1 * width;
  const y1 = annotation.y1 * height;
  const x2 = annotation.x2 * width;
  const y2 = annotation.y2 * height;
  const lineWidth = Math.max(1, (annotation.width * height) / 1080);
  const style = { color: annotation.color, width: lineWidth };
  const drawProgress = shapeEnter === 'draw' ? enter : 1;
  const headProgress =
    shapeEnter === 'draw' ? smoothstep((enter - 0.8) / 0.2) : 1;

  ctx.save();
  ctx.globalAlpha *= paintAlpha;
  if (shapeEnter === 'pop') {
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2;
    const popScale = 0.96 + 0.04 * enter;
    ctx.translate(cx, cy);
    ctx.scale(popScale, popScale);
    ctx.translate(-cx, -cy);
  }

  switch (annotation.type) {
    case 'line':
      roughLine(ctx, x1, y1, x2, y2, annotation.id, style, 0, drawProgress);
      break;
    case 'arrow':
      roughLine(ctx, x1, y1, x2, y2, annotation.id, style, 0, drawProgress);
      roughArrowHead(ctx, x1, y1, x2, y2, style, headProgress);
      break;
    case 'rect':
      roughRect(
        ctx,
        x1,
        y1,
        x2,
        y2,
        annotation.id,
        {
          ...style,
          fill: annotation.fill,
        },
        drawProgress,
      );
      break;
    case 'ellipse':
      roughEllipse(
        ctx,
        (x1 + x2) / 2,
        (y1 + y2) / 2,
        Math.abs(x2 - x1) / 2,
        Math.abs(y2 - y1) / 2,
        annotation.id,
        { ...style, fill: annotation.fill },
        drawProgress,
      );
      break;
  }
  ctx.restore();
}

function drawRing(
  ctx: CanvasRenderingContext2D,
  annotation: RingAnnotation,
  timeMs: number,
  width: number,
  height: number,
): void {
  const age = timeMs - annotation.startMs;
  if (age < 0) return;
  const { alpha } = enterExit(annotation, timeMs);
  if (alpha <= 0.001) return;
  const expandMs = Math.max(120, annotation.enterMs ?? ENTER_MS);
  const progress = clamp(age / expandMs, 0, 1);
  const eased = 1 - Math.pow(1 - progress, 3);
  const radius = annotation.radius * height * (0.25 + 0.75 * eased);
  const cx = annotation.x * width;
  const cy = annotation.y * height;
  const lineWidth = Math.max(1, (annotation.width * height) / 1080);

  ctx.save();
  ctx.globalAlpha *= alpha * (1 - progress * 0.92);
  ctx.strokeStyle = annotation.color;
  ctx.lineWidth = lineWidth;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();

  ctx.globalAlpha *= 0.45;
  ctx.fillStyle = annotation.color;
  ctx.beginPath();
  ctx.arc(cx, cy, Math.max(2, lineWidth * 0.8), 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}
