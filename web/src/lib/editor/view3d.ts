import type { View3DPose } from '../types';

/** A rectangle on the flat layer/output canvas. */
export interface PlaneRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

/** Row-major 3x3 matrix: `[a, b, c, d, e, f, g, h, i]`. */
export type Mat3 = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export interface View3DProjection {
  /** Maps flat layer pixels to the output canvas. */
  matrix: Mat3;
  /** Maps output canvas pixels back to the flat layer. */
  inverse: Mat3;
  /** Auto-fit scale applied to the projected plane. Never above 1. */
  scale: number;
  /** The projected plane corners: top-left, top-right, bottom-right, bottom-left. */
  corners: [Point, Point, Point, Point];
  outputWidth: number;
  outputHeight: number;
}

/** How far the virtual camera sits from the plane, as a multiple of the plane size. */
const PERSPECTIVE_FACTOR = 2;
/** Target width of one warp strip in output pixels. */
const STRIP_TARGET_PX = 8;
const MIN_STRIPS = 24;
const MAX_STRIPS = 320;
const DEG = Math.PI / 180;
/**
 * Auto-fit margin for the project projection, as a fraction of the smaller output dimension.
 * The margin keeps the perspective-expanded near edge away from the output boundary so no window
 * edge, chrome or shadow is clipped.
 */
export const PROJECT_VIEW3D_MARGIN_FRACTION = 0.02;

function homography(
  plane: PlaneRect,
  yaw: number,
  pitch: number,
  outputWidth: number,
  outputHeight: number,
  scale: number,
): Mat3 {
  const centerX = plane.x + plane.width / 2;
  const centerY = plane.y + plane.height / 2;
  const distance = Math.max(
    1,
    Math.max(plane.width, plane.height) * PERSPECTIVE_FACTOR,
  );
  const cosYaw = Math.cos(yaw);
  const sinYaw = Math.sin(yaw);
  const cosPitch = Math.cos(pitch);
  const sinPitch = Math.sin(pitch);

  // Homogeneous projection of a point (x, y) on the plane:
  //   X' = D * cos(yaw) * X
  //   Y' = D * (sin(yaw) * sin(pitch) * X + cos(pitch) * Y)
  //   W' = D + sin(yaw) * cos(pitch) * X - sin(pitch) * Y
  // with X and Y measured from the plane center.
  const hxX = distance * cosYaw;
  const hxY = 0;
  const hxC = -hxX * centerX;
  const hyX = distance * sinYaw * sinPitch;
  const hyY = distance * cosPitch;
  const hyC = -(hyX * centerX + hyY * centerY);
  const hwX = sinYaw * cosPitch;
  const hwY = -sinPitch;
  const hwC = distance - hwX * centerX - hwY * centerY;

  const outCx = outputWidth / 2;
  const outCy = outputHeight / 2;
  // Normalize the homogeneous scale so an untilted centered plane is the identity matrix.
  const norm =
    Number.isFinite(hwC) && Math.abs(hwC) > 1e-9 ? 1 / hwC : 1;

  return [
    (outCx * hwX + scale * hxX) * norm,
    (outCx * hwY + scale * hxY) * norm,
    (outCx * hwC + scale * hxC) * norm,
    (outCy * hwX + scale * hyX) * norm,
    (outCy * hwY + scale * hyY) * norm,
    (outCy * hwC + scale * hyC) * norm,
    hwX * norm,
    hwY * norm,
    hwC * norm,
  ];
}

function applyMatrix(matrix: Mat3, x: number, y: number): Point | null {
  const w = matrix[6] * x + matrix[7] * y + matrix[8];
  if (!Number.isFinite(w) || Math.abs(w) < 1e-9) return null;
  return {
    x: (matrix[0] * x + matrix[1] * y + matrix[2]) / w,
    y: (matrix[3] * x + matrix[4] * y + matrix[5]) / w,
  };
}

/** Projects a point from the flat layer into the output canvas. */
export function projectPoint(projection: View3DProjection, x: number, y: number): Point {
  return applyMatrix(projection.matrix, x, y) ?? { x, y };
}

/**
 * Maps an output point back onto the flat layer. Editor pointer input goes through this inverse so
 * hit testing and dragging stay accurate on the projected window.
 */
export function unprojectPoint(projection: View3DProjection, x: number, y: number): Point {
  return applyMatrix(projection.inverse, x, y) ?? { x, y };
}

/** Projects the four corners of a rectangle on the layer. */
export function projectRect(projection: View3DProjection, rect: PlaneRect): Point[] {
  return [
    projectPoint(projection, rect.x, rect.y),
    projectPoint(projection, rect.x + rect.width, rect.y),
    projectPoint(projection, rect.x + rect.width, rect.y + rect.height),
    projectPoint(projection, rect.x, rect.y + rect.height),
  ];
}

/**
 * Scales a projected plane down until it fits inside the output, using the flat plane as the
 * reference. `projected` and `flat` are corner sets in output pixels. The margin is headroom for
 * the perspective expansion beyond the flat plane; it never insets the flat plane itself. At a
 * zero pose `projected` equals `flat`, so the result is exactly `1` for any plane that is not
 * already oversized. An oversized flat plane keeps the old fit and shrinks.
 *
 * The result never upscales, so a plane that already fits keeps its size.
 */
export function fitProjectedScale(
  projected: Point[],
  flat: Point[],
  outputWidth: number,
  outputHeight: number,
  margin = 0,
): number {
  const outCx = outputWidth / 2;
  const outCy = outputHeight / 2;
  let projectedMaxX = 0;
  let projectedMaxY = 0;
  for (const corner of projected) {
    projectedMaxX = Math.max(projectedMaxX, Math.abs(corner.x - outCx));
    projectedMaxY = Math.max(projectedMaxY, Math.abs(corner.y - outCy));
  }
  let flatMaxX = 0;
  let flatMaxY = 0;
  for (const corner of flat) {
    flatMaxX = Math.max(flatMaxX, Math.abs(corner.x - outCx));
    flatMaxY = Math.max(flatMaxY, Math.abs(corner.y - outCy));
  }
  const allowedX = allowedExtent(flatMaxX, outputWidth / 2, margin);
  const allowedY = allowedExtent(flatMaxY, outputHeight / 2, margin);

  let scale = 1;
  if (projectedMaxX > 0) scale = Math.min(scale, allowedX / projectedMaxX);
  if (projectedMaxY > 0) scale = Math.min(scale, allowedY / projectedMaxY);
  return Math.max(0.05, Math.min(1, scale));
}

/**
 * The half-extent a plane may occupy on one axis. A flat plane that leaves headroom may expand
 * into it, but never past the margin; a plane that already touches the edge is limited to the
 * output half minus the margin.
 */
function allowedExtent(flatMax: number, outputHalf: number, margin: number): number {
  if (flatMax <= outputHalf) {
    return Math.max(1, flatMax + Math.max(0, outputHalf - flatMax - margin));
  }
  return Math.max(1, outputHalf - margin);
}

/**
 * Scales a projected plane down until it fits inside the output. `corners` are in output pixels.
 * The result never upscales, so a plane that already fits keeps its size.
 */
export function autoFitScale(
  corners: Point[],
  outputWidth: number,
  outputHeight: number,
  margin = 0,
): number {
  const outCx = outputWidth / 2;
  const outCy = outputHeight / 2;
  let maxX = 0;
  let maxY = 0;
  for (const corner of corners) {
    maxX = Math.max(maxX, Math.abs(corner.x - outCx));
    maxY = Math.max(maxY, Math.abs(corner.y - outCy));
  }
  const halfWidth = Math.max(1, outputWidth / 2 - margin);
  const halfHeight = Math.max(1, outputHeight / 2 - margin);
  let scale = 1;
  if (maxX > 0) scale = Math.min(scale, halfWidth / maxX);
  if (maxY > 0) scale = Math.min(scale, halfHeight / maxY);
  return Math.max(0.05, Math.min(1, scale));
}

function planeCorners(
  plane: PlaneRect,
  yaw: number,
  pitch: number,
  outputWidth: number,
  outputHeight: number,
  scale: number,
): [Point, Point, Point, Point] {
  const matrix = homography(plane, yaw, pitch, outputWidth, outputHeight, scale);
  const project = (x: number, y: number): Point => applyMatrix(matrix, x, y) ?? { x, y };
  return [
    project(plane.x, plane.y),
    project(plane.x + plane.width, plane.y),
    project(plane.x + plane.width, plane.y + plane.height),
    project(plane.x, plane.y + plane.height),
  ];
}

/**
 * Builds the plane-to-plane projection for one frame. `plane` is the flat window or content
 * rectangle; the projection centers it in the output and auto-fits it without upscaling.
 *
 * A zero pose returns the exact identity matrix. The margin is headroom for the perspective
 * expansion and must never be applied to the flat plane itself; doing so would step the plane in
 * size on the first tilted frame.
 */
export function buildView3DProjection(
  plane: PlaneRect,
  yawDeg: number,
  pitchDeg: number,
  outputWidth: number,
  outputHeight: number,
  options: { margin?: number } = {},
): View3DProjection {
  const yaw = yawDeg * DEG;
  const pitch = pitchDeg * DEG;
  const margin = options.margin ?? 0;

  const unitCorners = planeCorners(plane, yaw, pitch, outputWidth, outputHeight, 1);
  const flatCorners = planeCorners(plane, 0, 0, outputWidth, outputHeight, 1);
  const scale = fitProjectedScale(
    unitCorners,
    flatCorners,
    outputWidth,
    outputHeight,
    margin,
  );
  const matrix = homography(plane, yaw, pitch, outputWidth, outputHeight, scale);
  const corners = planeCorners(plane, yaw, pitch, outputWidth, outputHeight, scale);
  return {
    matrix,
    inverse: invertMat3(matrix),
    scale,
    corners,
    outputWidth,
    outputHeight,
  };
}

/** Convenience wrapper for a resolved tilt pose. Applies the standard auto-fit margin. */
export function buildProjectView3DProjection(
  view3d: View3DPose,
  plane: PlaneRect,
  outputWidth: number,
  outputHeight: number,
  options: { margin?: number } = {},
): View3DProjection {
  const margin =
    options.margin ??
    Math.min(outputWidth, outputHeight) * PROJECT_VIEW3D_MARGIN_FRACTION;
  return buildView3DProjection(
    plane,
    view3d.yaw,
    view3d.pitch,
    outputWidth,
    outputHeight,
    { margin },
  );
}

/**
 * Returns a copy of the projection whose matrix expects layer pixels anchored at `(offsetX,
 * offsetY)` instead of the flat origin. The homography itself is unchanged; only its translation
 * columns move. A layer cropped to the projected bounds therefore composites as if it still
 * covered the whole plane.
 */
export function offsetProjection(
  projection: View3DProjection,
  offsetX: number,
  offsetY: number,
): View3DProjection {
  const [a, b, c, d, e, f, g, h, i] = projection.matrix;
  const matrix: Mat3 = [
    a,
    b,
    c + a * offsetX + b * offsetY,
    d,
    e,
    f + d * offsetX + e * offsetY,
    g,
    h,
    i + g * offsetX + h * offsetY,
  ];
  return { ...projection, matrix, inverse: invertMat3(matrix) };
}

/**
 * Computes the flat source area that can contribute pixels to the output through `projection`.
 * The four output corners are unprojected; their bounding box is intersected with `content`
 * expanded by `padding`. Anything outside the result cannot appear after the projection, so it is
 * safe to keep it out of the offscreen layer.
 *
 * Rounds the intersection outward to whole pixels. Returns `null` when the intersection is empty.
 * When a corner cannot be unprojected (a singular or degenerate projection), falls back to the
 * full output rectangle for the unprojected bounds.
 */
export function projectedLayerBounds(
  projection: View3DProjection,
  content: PlaneRect,
  padding = 0,
): PlaneRect | null {
  const { outputWidth, outputHeight } = projection;
  const raw = [
    applyMatrix(projection.inverse, 0, 0),
    applyMatrix(projection.inverse, outputWidth, 0),
    applyMatrix(projection.inverse, outputWidth, outputHeight),
    applyMatrix(projection.inverse, 0, outputHeight),
  ];
  const finite = raw.every(
    (point) => point !== null && Number.isFinite(point.x) && Number.isFinite(point.y),
  );

  let minX = 0;
  let minY = 0;
  let maxX = outputWidth;
  let maxY = outputHeight;
  if (finite) {
    const points = raw as Point[];
    minX = Math.min(...points.map((point) => point.x));
    minY = Math.min(...points.map((point) => point.y));
    maxX = Math.max(...points.map((point) => point.x));
    maxY = Math.max(...points.map((point) => point.y));
  }

  const left = Math.max(minX, content.x - padding);
  const top = Math.max(minY, content.y - padding);
  const right = Math.min(maxX, content.x + content.width + padding);
  const bottom = Math.min(maxY, content.y + content.height + padding);
  if (!(right > left) || !(bottom > top)) return null;

  const x = Math.floor(left);
  const y = Math.floor(top);
  return {
    x,
    y,
    width: Math.max(1, Math.ceil(right) - x),
    height: Math.max(1, Math.ceil(bottom) - y),
  };
}

export function isIdentityProjection(projection: View3DProjection): boolean {
  const m = projection.matrix;
  return (
    Math.abs(m[0] - 1) < 1e-9 &&
    Math.abs(m[1]) < 1e-9 &&
    Math.abs(m[2]) < 1e-9 &&
    Math.abs(m[3]) < 1e-9 &&
    Math.abs(m[4] - 1) < 1e-9 &&
    Math.abs(m[5]) < 1e-9 &&
    Math.abs(m[6]) < 1e-9 &&
    Math.abs(m[7]) < 1e-9 &&
    Math.abs(m[8] - 1) < 1e-9
  );
}

/** Row-major inverse of a 3x3 matrix, falling back to the identity when singular. */
export function invertMat3(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) {
    return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  }
  const inv = 1 / det;
  return [
    A * inv,
    (c * h - b * i) * inv,
    (b * f - c * e) * inv,
    B * inv,
    (a * i - c * g) * inv,
    (c * d - a * f) * inv,
    C * inv,
    (b * g - a * h) * inv,
    (a * e - b * d) * inv,
  ];
}

/** Number of warp strips chosen from the output width. */
export function stripCountFor(projection: View3DProjection): number {
  return Math.max(
    MIN_STRIPS,
    Math.min(MAX_STRIPS, Math.round(projection.outputWidth / STRIP_TARGET_PX)),
  );
}

/** A 2D affine transform as `[a, b, c, d, e, f]`, mapping source pixels to the output. */
export type Affine = [number, number, number, number, number, number];

/** One warp strip: the projected quad it clips to and the source rect it samples. */
export interface ProjectedStrip {
  /**
   * The projected quad of the sampled source rectangle: top-left, top-right, bottom-right,
   * bottom-left. The strip is clipped to this quad, so a slanted edge is not cut by an
   * axis-aligned band.
   */
  clip: [Point, Point, Point, Point];
  /** The sampled source rectangle in layer pixels, expanded by the 0.5 px halo. */
  source: PlaneRect;
  /** Affine transform mapping the sampled source rect to the output. */
  affine: Affine;
}

const STRIP_HALO = 0.5;

/**
 * Plans the horizontal strip warp for a projected layer. Each strip is clipped to the projection of
 * its sampled source rectangle (the four corners of `sx0`/`sx1` at `y = 0` and `y = layerHeight`),
 * never to an axis-aligned band. Interior source boundaries are expanded by the half-pixel halo, so
 * adjacent clip quads overlap and cover the slanted edge that a nonzero pitch produces. The first
 * strip starts at source `0` and the last ends at `layerWidth`, so the outer plane boundary stays
 * exact.
 */
export function planProjectedStrips(
  projection: View3DProjection,
  layerWidth: number,
  layerHeight: number,
  count: number,
): ProjectedStrip[] {
  if (layerWidth <= 0 || layerHeight <= 0) return [];
  const strips = Math.max(1, Math.round(count));
  const stripWidth = layerWidth / strips;
  const plan: ProjectedStrip[] = [];

  for (let index = 0; index < strips; index += 1) {
    const x0 = index * stripWidth;
    const x1 = index === strips - 1 ? layerWidth : (index + 1) * stripWidth;
    const sx0 = Math.max(0, x0 - (index === 0 ? 0 : STRIP_HALO));
    const sx1 = Math.min(layerWidth, x1 + (index === strips - 1 ? 0 : STRIP_HALO));
    if (sx1 - sx0 <= 0) continue;

    const topLeft = applyMatrix(projection.matrix, sx0, 0);
    const topRight = applyMatrix(projection.matrix, sx1, 0);
    const bottomRight = applyMatrix(projection.matrix, sx1, layerHeight);
    const bottomLeft = applyMatrix(projection.matrix, sx0, layerHeight);
    if (!topLeft || !topRight || !bottomRight || !bottomLeft) continue;

    const a = (topRight.x - topLeft.x) / (sx1 - sx0);
    const b = (topRight.y - topLeft.y) / (sx1 - sx0);
    const c = (bottomLeft.x - topLeft.x) / layerHeight;
    const d = (bottomLeft.y - topLeft.y) / layerHeight;
    const e = topLeft.x - a * sx0;
    const f = topLeft.y - b * sx0;

    plan.push({
      clip: [topLeft, topRight, bottomRight, bottomLeft],
      source: { x: sx0, y: 0, width: sx1 - sx0, height: layerHeight },
      affine: [a, b, c, d, e, f],
    });
  }
  return plan;
}

/**
 * Composites the projected layer onto the destination. The layer covers the inverse-projected
 * output intersected with the padded content: it is a cropped, transparent canvas anchored at the
 * quantized layer origin, and its projection has been translated by that origin
 * (`offsetProjection`) so layer pixels land on the same output as the corresponding flat pixels.
 * Only the layer's opaque pixels reach the destination, so the flat background outside the layer
 * is untouched. The layer is split into narrow vertical source strips and each strip is clipped to
 * the projection of its sampled source quad and drawn through an affine approximation of the
 * homography. See `planProjectedStrips` for the projected clip quads and the sampling halo.
 */
export function compositeProjectedLayer(
  ctx: CanvasRenderingContext2D,
  layer: HTMLCanvasElement,
  projection: View3DProjection,
  strips = stripCountFor(projection),
): void {
  const width = layer.width;
  const height = layer.height;
  if (width <= 0 || height <= 0) return;

  if (isIdentityProjection(projection)) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(layer, 0, 0);
    ctx.restore();
    return;
  }

  const plan = planProjectedStrips(projection, width, height, strips);
  for (const strip of plan) {
    const { clip, source, affine } = strip;
    if (source.width <= 0) continue;

    ctx.save();

    // Clip to the projected source-rect quad so the slanted strip edge is not cut by a band.
    ctx.beginPath();
    ctx.moveTo(clip[0].x, clip[0].y);
    ctx.lineTo(clip[1].x, clip[1].y);
    ctx.lineTo(clip[2].x, clip[2].y);
    ctx.lineTo(clip[3].x, clip[3].y);
    ctx.closePath();
    ctx.clip();

    ctx.setTransform(...affine);
    ctx.drawImage(
      layer,
      source.x,
      source.y,
      source.width,
      source.height,
      source.x,
      source.y,
      source.width,
      source.height,
    );

    ctx.restore();
  }
}
