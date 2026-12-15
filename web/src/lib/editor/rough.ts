// A tiny deterministic hand-drawn renderer. It is intentionally not a rough.js clone: a few
// jittered strokes are enough for the scribble look and keep the bundle and the coordinate model
// under our control.

function hashString(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function seededRandom(seed: string): () => number {
  let state = hashString(seed) || 1;
  return () => {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface StrokeStyle {
  color: string;
  width: number;
}

function prepare(ctx: CanvasRenderingContext2D, style: StrokeStyle): void {
  ctx.strokeStyle = style.color;
  ctx.lineWidth = style.width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
}

type StrokePoint = [number, number];

function jitteredPoints(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  rand: () => number,
  amount: number,
): StrokePoint[] {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const length = Math.hypot(dx, dy) || 1;
  const nx = -dy / length;
  const ny = dx / length;
  const steps = Math.max(6, Math.min(20, Math.round(length / 28)));
  const points: StrokePoint[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const taper = Math.sin(t * Math.PI);
    const offset = (rand() - 0.5) * amount * taper;
    points.push([x1 + dx * t + nx * offset, y1 + dy * t + ny * offset]);
  }
  return points;
}

/** Draws a prefix of a polyline, measured along its actual length. */
function strokePoints(
  ctx: CanvasRenderingContext2D,
  points: StrokePoint[],
  progress: number,
): void {
  if (points.length < 2) return;
  const clamped = Math.max(0, Math.min(1, progress));
  if (clamped <= 0) return;
  if (clamped >= 1) {
    ctx.beginPath();
    ctx.moveTo(points[0][0], points[0][1]);
    for (let i = 1; i < points.length; i += 1) ctx.lineTo(points[i][0], points[i][1]);
    ctx.stroke();
    return;
  }

  let length = 0;
  for (let i = 1; i < points.length; i += 1) {
    length += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  }
  let remaining = length * clamped;
  ctx.beginPath();
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i += 1) {
    const [px, py] = points[i - 1];
    const [x, y] = points[i];
    const segment = Math.hypot(x - px, y - py);
    if (remaining >= segment) {
      ctx.lineTo(x, y);
      remaining -= segment;
    } else {
      const ratio = segment > 0 ? remaining / segment : 0;
      ctx.lineTo(px + (x - px) * ratio, py + (y - py) * ratio);
      break;
    }
  }
  ctx.stroke();
}

export function roughLine(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  seed: string,
  style: StrokeStyle,
  overshoot = 0,
  progress = 1,
): void {
  prepare(ctx, style);
  const rand = seededRandom(seed);
  if (overshoot > 0) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const length = Math.hypot(dx, dy) || 1;
    const ux = dx / length;
    const uy = dy / length;
    const start = overshoot * rand();
    const end = overshoot * rand();
    x1 -= ux * start;
    y1 -= uy * start;
    x2 += ux * end;
    y2 += uy * end;
  }
  const amount = Math.max(1.8, style.width * 1.35);
  strokePoints(ctx, jitteredPoints(x1, y1, x2, y2, rand, amount), progress);
  ctx.globalAlpha *= 0.5;
  ctx.lineWidth = Math.max(0.7, style.width * 0.82);
  strokePoints(
    ctx,
    jitteredPoints(x1 + 0.9, y1 + 0.6, x2 - 0.7, y2 - 0.8, rand, amount * 1.3),
    progress,
  );
  ctx.lineWidth = style.width;
  ctx.globalAlpha /= 0.5;
}

export function roughRect(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  seed: string,
  style: StrokeStyle & { fill?: boolean },
  progress = 1,
): void {
  const left = Math.min(x1, x2);
  const right = Math.max(x1, x2);
  const top = Math.min(y1, y2);
  const bottom = Math.max(y1, y2);
  const width = right - left;
  const height = bottom - top;
  const clamped = Math.max(0, Math.min(1, progress));
  if (clamped <= 0) return;
  if (style.fill) {
    ctx.save();
    ctx.globalAlpha *= 0.12 * Math.min(1, clamped * 1.4);
    ctx.fillStyle = style.color;
    ctx.fillRect(left, top, width, height);
    ctx.restore();
  }
  const overshoot = Math.max(1.3, style.width * 1.15);
  const total = Math.max(1, (width + height) * 2);
  const edges: Array<[number, number, number, number, string, number]> = [
    [left, top, right, top, `${seed}-t`, width],
    [right, top, right, bottom, `${seed}-r`, height],
    [right, bottom, left, bottom, `${seed}-b`, width],
    [left, bottom, left, top, `${seed}-l`, height],
  ];
  let cursor = 0;
  for (const [ax, ay, bx, by, edgeSeed, edgeLength] of edges) {
    const local = Math.max(0, Math.min(1, (clamped * total - cursor) / Math.max(1, edgeLength)));
    cursor += edgeLength;
    if (local <= 0) continue;
    roughLine(ctx, ax, ay, bx, by, edgeSeed, style, local >= 1 ? overshoot : 0, local);
  }
}

export function roughEllipse(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  seed: string,
  style: StrokeStyle & { fill?: boolean },
  progress = 1,
): void {
  const rand = seededRandom(seed);
  const phaseA = rand() * Math.PI * 2;
  const phaseB = rand() * Math.PI * 2;
  const minRadius = Math.max(8, Math.min(rx, ry));
  const clamped = Math.max(0, Math.min(1, progress));
  if (clamped <= 0) return;
  const draw = (amount: number, rotation: number, radialOffset: number) => {
    const steps = 56;
    const points: StrokePoint[] = [];
    for (let i = 0; i <= steps; i += 1) {
      const angle = (i / steps) * Math.PI * 2 + rotation;
      // Two low-frequency harmonics keep the loop hand-drawn without turning it into a tattered ring.
      const wobble =
        amount * (Math.sin(angle * 2 + phaseA) * 0.6 + Math.sin(angle * 3 + phaseB) * 0.4);
      const scale = 1 + (wobble + radialOffset) / minRadius;
      points.push([cx + Math.cos(angle) * rx * scale, cy + Math.sin(angle) * ry * scale]);
    }
    strokePoints(ctx, points, clamped);
  };
  if (style.fill) {
    ctx.save();
    ctx.globalAlpha *= 0.1 * Math.min(1, clamped * 1.4);
    ctx.fillStyle = style.color;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  prepare(ctx, style);
  draw(1.6, -Math.PI / 2, 0.8);
  ctx.globalAlpha *= 0.5;
  ctx.lineWidth = Math.max(0.7, style.width * 0.82);
  draw(2.1, -Math.PI / 2 + 0.035, -0.6);
  ctx.lineWidth = style.width;
  ctx.globalAlpha /= 0.5;
}

export function roughArrowHead(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  style: StrokeStyle,
  progress = 1,
): void {
  if (progress <= 0) return;
  const clamped = Math.max(0, Math.min(1, progress));
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const length = Math.max(14, style.width * 5);
  const spread = 0.55;
  const reach = length * clamped;

  // Arrowheads are short; the jittered double stroke that works on a long line turns them into a
  // scribble. One clean, slightly narrower pass keeps the tip readable at any zoom.
  ctx.save();
  ctx.strokeStyle = style.color;
  ctx.lineWidth = Math.max(0.8, style.width * 0.9);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const sign of [-1, 1]) {
    const wing = angle + sign * spread;
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - Math.cos(wing) * reach, y2 - Math.sin(wing) * reach);
  }
  ctx.stroke();
  ctx.restore();
}
