import type { ZoomState } from '../project';
import type { FrameSettings, TakeProject, View3DPose } from '../types';
import {
  buildProjectView3DProjection,
  compositeProjectedLayer,
  isIdentityProjection,
  offsetProjection,
  projectedLayerBounds,
  type PlaneRect,
  type View3DProjection,
} from './view3d';
import { compositeProjectedLayerGpu } from './view3d-webgl';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FrameLayout {
  enabled: boolean;
  window: Rect;
  body: Rect;
  chromeHeight: number;
  radius: number;
}

export type SceneDrawer = (ctx: CanvasRenderingContext2D, rect: Rect) => void;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Computes the window and the video body inside the output canvas. */
export function frameLayout(
  project: Pick<TakeProject, 'frame'>,
  width: number,
  height: number,
  contentAspect?: number,
): FrameLayout {
  const full = { x: 0, y: 0, width, height };
  const frame = project.frame;
  if (!frame.enabled || width <= 0 || height <= 0) {
    return { enabled: false, window: full, body: full, chromeHeight: 0, radius: 0 };
  }

  const padX = frame.padding * width;
  const padY = frame.padding * height;
  const availableWidth = Math.max(1, width - padX * 2);
  const availableHeight = Math.max(1, height - padY * 2);
  // Compact title bar; at 1080p it is about a third of the previous height.
  const chromeHeight =
    frame.chrome === 'none'
      ? 0
      : Math.min(availableHeight * 0.1, Math.max(16, height * 0.03));

  const aspect =
    contentAspect && Number.isFinite(contentAspect) && contentAspect > 0
      ? contentAspect
      : width / height;
  let bodyHeight = Math.max(1, availableHeight - chromeHeight);
  let bodyWidth = bodyHeight * aspect;
  if (bodyWidth > availableWidth) {
    bodyWidth = availableWidth;
    bodyHeight = bodyWidth / aspect;
  }

  const windowWidth = bodyWidth;
  const windowHeight = bodyHeight + chromeHeight;
  const window = {
    x: (width - windowWidth) / 2,
    y: (height - windowHeight) / 2,
    width: windowWidth,
    height: windowHeight,
  };
  const body = {
    x: window.x,
    y: window.y + chromeHeight,
    width: windowWidth,
    height: bodyHeight,
  };
  const radius = clamp(frame.radius * height, 0, Math.min(windowWidth, windowHeight) * 0.24);
  return { enabled: true, window, body, chromeHeight, radius };
}

export interface ZoomTransform {
  scale: number;
  translateX: number;
  translateY: number;
}

/**
 * Builds a scale-and-pan transform that moves the chosen focus toward the body centre while
 * keeping every outer window edge at or outside its original position. The background border can
 * therefore only shrink, never grow.
 */
export function zoomTransform(
  window: Rect,
  body: Rect,
  scale: number,
  x: number,
  y: number,
): ZoomTransform {
  const safeScale = Math.max(1, scale);
  if (safeScale === 1) return { scale: 1, translateX: 0, translateY: 0 };

  const focusX = body.x + clamp(x, 0, 1) * body.width;
  const focusY = body.y + clamp(y, 0, 1) * body.height;
  const centerX = body.x + body.width / 2;
  const centerY = body.y + body.height / 2;
  const grow = safeScale - 1;
  const minTranslateX = -grow * (window.x + window.width);
  const maxTranslateX = -grow * window.x;
  const minTranslateY = -grow * (window.y + window.height);
  const maxTranslateY = -grow * window.y;
  return {
    scale: safeScale,
    translateX: clamp(centerX - safeScale * focusX, minTranslateX, maxTranslateX),
    translateY: clamp(centerY - safeScale * focusY, minTranslateY, maxTranslateY),
  };
}

/** Applies the scale-and-pan of a zoom transform to a rectangle. */
export function transformedRect(rect: Rect, view: ZoomTransform): Rect {
  return {
    x: rect.x * view.scale + view.translateX,
    y: rect.y * view.scale + view.translateY,
    width: rect.width * view.scale,
    height: rect.height * view.scale,
  };
}

/** Distance the window shadow reaches beyond its shape, in output pixels. */
export function windowShadowExtent(height: number): number {
  const scale = height / 1080;
  return 42 * scale + 18 * scale;
}

export function roundRect(
  ctx: CanvasRenderingContext2D,
  rect: Rect,
  radius: number,
): void {
  const r = Math.min(radius, rect.width / 2, rect.height / 2);
  ctx.beginPath();
  ctx.moveTo(rect.x + r, rect.y);
  ctx.arcTo(rect.x + rect.width, rect.y, rect.x + rect.width, rect.y + rect.height, r);
  ctx.arcTo(rect.x + rect.width, rect.y + rect.height, rect.x, rect.y + rect.height, r);
  ctx.arcTo(rect.x, rect.y + rect.height, rect.x, rect.y, r);
  ctx.arcTo(rect.x, rect.y, rect.x + rect.width, rect.y, r);
  ctx.closePath();
}

function drawBackground(
  ctx: CanvasRenderingContext2D,
  frame: FrameSettings,
  width: number,
  height: number,
): void {
  if (frame.background === 'gradient') {
    const gradient = ctx.createLinearGradient(0, 0, width, height);
    gradient.addColorStop(0, frame.color);
    gradient.addColorStop(1, frame.color2);
    ctx.fillStyle = gradient;
  } else {
    ctx.fillStyle = frame.color;
  }
  ctx.fillRect(0, 0, width, height);
}

/** Paints only the canvas background, without a window, chrome or video. */
export function drawFrameBackground(
  ctx: CanvasRenderingContext2D,
  frame: FrameSettings,
  width: number,
  height: number,
): void {
  if (!frame.enabled) {
    ctx.fillStyle = '#080a0d';
    ctx.fillRect(0, 0, width, height);
    return;
  }
  drawBackground(ctx, frame, width, height);
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let value = text;
  while (value.length > 1 && ctx.measureText(`${value}…`).width > maxWidth) {
    value = value.slice(0, -1);
  }
  return `${value}…`;
}

export function drawChrome(
  ctx: CanvasRenderingContext2D,
  frame: Pick<FrameSettings, 'chrome' | 'title'>,
  window: Rect,
  chromeHeight: number,
  height: number,
): void {
  if (frame.chrome === 'none' || chromeHeight <= 0) return;
  const scale = height / 1080;
  const bar = { x: window.x, y: window.y, width: window.width, height: chromeHeight };
  const barGradient = ctx.createLinearGradient(0, bar.y, 0, bar.y + bar.height);
  barGradient.addColorStop(0, 'rgba(37, 43, 53, 0.98)');
  barGradient.addColorStop(1, 'rgba(22, 26, 33, 0.98)');
  ctx.fillStyle = barGradient;
  ctx.fillRect(bar.x, bar.y, bar.width, bar.height);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
  ctx.fillRect(bar.x, bar.y + bar.height - 1, bar.width, 1);

  const dotRadius = Math.max(2.5, chromeHeight * 0.14);
  const dotY = bar.y + bar.height / 2;
  const titleSize = Math.max(9, chromeHeight * 0.4);
  ctx.font = `600 ${titleSize}px Inter, system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(246, 241, 231, 0.76)';
  const title = frame.title.trim();
  const padding = Math.max(9, chromeHeight * 0.5);

  if (frame.chrome === 'mac') {
    const colors = ['#ff5f57', '#febc2e', '#28c840'];
    colors.forEach((color, index) => {
      ctx.beginPath();
      ctx.fillStyle = color;
      ctx.arc(bar.x + padding + dotRadius + index * dotRadius * 2.55, dotY, dotRadius, 0, Math.PI * 2);
      ctx.fill();
    });
    if (title) {
      const left = bar.x + padding + dotRadius * 2.55 * 3 + 10;
      const maxWidth = bar.width - (left - bar.x) * 2;
      ctx.fillStyle = 'rgba(246, 241, 231, 0.8)';
      ctx.textAlign = 'center';
      ctx.fillText(fitText(ctx, title, maxWidth), bar.x + bar.width / 2, dotY, maxWidth);
    }
  } else if (frame.chrome === 'windows') {
    ctx.textAlign = 'left';
    if (title) ctx.fillText(fitText(ctx, title, bar.width - padding * 2 - 90 * scale), bar.x + padding, dotY);
    const controlSize = Math.max(7, chromeHeight * 0.22);
    const right = bar.x + bar.width - padding;
    ctx.strokeStyle = 'rgba(246, 241, 231, 0.62)';
    ctx.lineWidth = Math.max(1, 1.1 * scale);
    // minimize
    ctx.beginPath();
    ctx.moveTo(right - controlSize * 5.4, dotY);
    ctx.lineTo(right - controlSize * 3.9, dotY);
    ctx.stroke();
    // maximize
    ctx.strokeRect(right - controlSize * 2.8, dotY - controlSize / 2, controlSize, controlSize);
    // close
    ctx.beginPath();
    ctx.moveTo(right - controlSize, dotY - controlSize / 2);
    ctx.lineTo(right, dotY + controlSize / 2);
    ctx.moveTo(right, dotY - controlSize / 2);
    ctx.lineTo(right - controlSize, dotY + controlSize / 2);
    ctx.stroke();
  } else {
    ctx.textAlign = 'center';
    if (title) ctx.fillText(fitText(ctx, title, bar.width - padding * 2), bar.x + bar.width / 2, dotY);
  }
  ctx.textAlign = 'left';
}

/** Draws the background, window, chrome, and calls the scene drawer with the video body. */
export function drawComposedFrame(
  ctx: CanvasRenderingContext2D,
  project: TakeProject,
  width: number,
  height: number,
  drawScene: SceneDrawer,
  contentAspect?: number,
  zoom?: ZoomState,
  view3d?: View3DPose | null,
): FrameLayout {
  const layout = frameLayout(project, width, height, contentAspect);
  const view = zoomTransform(
    layout.window,
    layout.body,
    zoom?.scale ?? 1,
    zoom?.x ?? 0.5,
    zoom?.y ?? 0.5,
  );

  if (!layout.enabled) {
    drawFrameBackground(ctx, project.frame, width, height);
    ctx.save();
    applyZoomTransform(ctx, view);
    drawScene(ctx, layout.body);
    ctx.restore();
    return layout;
  }

  drawFrameBackground(ctx, project.frame, width, height);

  if (view3d) {
    drawProjectedWindow(ctx, project, layout, width, height, drawScene, view, view3d);
    return layout;
  }

  drawWindowLayer(ctx, project, layout, height, drawScene, view);
  return layout;
}

/** Applies the zoom transform produced by `zoomTransform`. */
function applyZoomTransform(ctx: CanvasRenderingContext2D, view: ZoomTransform): void {
  if (view.scale === 1) return;
  ctx.translate(view.translateX, view.translateY);
  ctx.scale(view.scale, view.scale);
}

/**
 * Draws the window layer — shadow, clipped window, video body, chrome and border — into the given
 * context with the zoom transform applied. The caller must have painted the background already.
 */
export function drawWindowLayer(
  ctx: CanvasRenderingContext2D,
  project: TakeProject,
  layout: FrameLayout,
  height: number,
  drawScene: SceneDrawer,
  view: ZoomTransform,
): void {
  ctx.save();
  applyZoomTransform(ctx, view);

  if (project.frame.shadow) {
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.48)';
    ctx.shadowBlur = 42 * (height / 1080);
    ctx.shadowOffsetY = 18 * (height / 1080);
    ctx.fillStyle = 'rgba(5, 7, 10, 0.55)';
    roundRect(ctx, layout.window, layout.radius);
    ctx.fill();
    ctx.restore();
  }

  ctx.save();
  roundRect(ctx, layout.window, layout.radius);
  ctx.clip();
  ctx.fillStyle = '#0b0d10';
  ctx.fillRect(layout.window.x, layout.window.y, layout.window.width, layout.window.height);

  ctx.save();
  ctx.translate(layout.body.x, layout.body.y);
  drawScene(ctx, { x: 0, y: 0, width: layout.body.width, height: layout.body.height });
  ctx.restore();

  drawChrome(ctx, project.frame, layout.window, layout.chromeHeight, height);
  ctx.restore();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.11)';
  ctx.lineWidth = Math.max(1, height / 1080);
  roundRect(ctx, layout.window, layout.radius);
  ctx.stroke();
  ctx.restore();
}

let layerCanvas: HTMLCanvasElement | null = null;

/** Reuses one offscreen canvas so the projected path does not allocate per frame. */
export function view3dLayerCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = layerCanvas ?? document.createElement('canvas');
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  layerCanvas = canvas;
  return canvas;
}

/** Coarse grid for the prepared layer origin, so a pose ramp does not reallocate every frame. */
const LAYER_GRID = 32;

function quantizeLayerBounds(rect: PlaneRect): PlaneRect {
  const x = Math.floor(rect.x / LAYER_GRID) * LAYER_GRID;
  const y = Math.floor(rect.y / LAYER_GRID) * LAYER_GRID;
  const right = Math.ceil((rect.x + rect.width) / LAYER_GRID) * LAYER_GRID;
  const bottom = Math.ceil((rect.y + rect.height) / LAYER_GRID) * LAYER_GRID;
  return {
    x,
    y,
    width: Math.max(1, right - x),
    height: Math.max(1, bottom - y),
  };
}

export interface PreparedProjectedLayer {
  canvas: HTMLCanvasElement;
  /** Context whose origin is the layer origin, ready for flat-space drawing. */
  ctx: CanvasRenderingContext2D;
  /** The flat source rectangle the layer covers, quantized outward. */
  bounds: PlaneRect;
  /** The plane projection translated to expect layer pixels. */
  projection: View3DProjection;
  /**
   * Whether the underlying (unoffset) projection is the identity. A cropped layer's offset matrix
   * is only a translation, so flatness must be tested before `offsetProjection`.
   */
  flat: boolean;
}

/**
 * Allocates and prepares the offscreen layer for one projected frame. The layer covers only the
 * flat area that can contribute pixels to the output (the inverse-projected output intersected
 * with `content` plus `padding`), so an edge zoom is not clipped before the projection. Returns
 * `null` when the intersection is empty or no 2D context is available.
 *
 * The bounds are quantized outward to a coarse pixel grid before allocating the canvas. A pose
 * ramp changes the exact bounds every frame; quantization keeps the cached canvas from
 * reallocating on each frame. The returned projection uses the quantized origin.
 */
export function prepareProjectedLayer(
  projection: View3DProjection,
  content: Rect,
  padding = 0,
): PreparedProjectedLayer | null {
  const raw = projectedLayerBounds(projection, content, padding);
  if (!raw) return null;
  const bounds = quantizeLayerBounds(raw);
  const canvas = view3dLayerCanvas(bounds.width, bounds.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, bounds.width, bounds.height);
  ctx.setTransform(1, 0, 0, 1, -bounds.x, -bounds.y);
  return {
    canvas,
    ctx,
    bounds,
    projection: offsetProjection(projection, bounds.x, bounds.y),
    flat: isIdentityProjection(projection),
  };
}

/**
 * Composites a prepared layer onto the destination. At a flat pose the layer is drawn 1:1 at its
 * origin, so a `view3d` range entering from its flat edge produces the same pixels as the direct
 * flat path. A non-flat layer goes through one projective WebGL pass; the Canvas 2D strip warp is
 * the fallback when WebGL is unavailable, the context is lost or the layer exceeds the texture
 * limit.
 */
export function compositePreparedLayer(
  ctx: CanvasRenderingContext2D,
  prepared: PreparedProjectedLayer,
): void {
  if (prepared.flat) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(prepared.canvas, prepared.bounds.x, prepared.bounds.y);
    ctx.restore();
    return;
  }
  if (compositeProjectedLayerGpu(ctx, prepared.canvas, prepared.projection)) return;
  compositeProjectedLayer(ctx, prepared.canvas, prepared.projection);
}

/**
 * Paints the flat background, renders the window into a transparent offscreen layer, and
 * composites that layer through the 3D projection. Only the window and its annotations are
 * projected; the background stays flat. The layer is sized from the inverse projection of the
 * output so a zoomed window still reaches the output edge.
 */
function drawProjectedWindow(
  ctx: CanvasRenderingContext2D,
  project: TakeProject,
  layout: FrameLayout,
  width: number,
  height: number,
  drawScene: SceneDrawer,
  view: ZoomTransform,
  view3d: View3DPose,
): void {
  // Keep the plane projection on the unzoomed window so auto-fit never cancels the user's zoom.
  const projection = buildProjectView3DProjection(view3d, layout.window, width, height);
  const zoomedWindow = transformedRect(layout.window, view);
  // Cover the shadow (blur plus offset) and a couple of pixels for the border and antialiasing.
  const padding = project.frame.shadow ? windowShadowExtent(height) + 2 : 2;
  const prepared = prepareProjectedLayer(projection, zoomedWindow, padding);
  if (!prepared) {
    drawWindowLayer(ctx, project, layout, height, drawScene, view);
    return;
  }
  drawWindowLayer(prepared.ctx, project, layout, height, drawScene, view);
  compositePreparedLayer(ctx, prepared);
}
