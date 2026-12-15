import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultFrame, defaultProject } from '../project';
import {
  compositePreparedLayer,
  frameLayout,
  zoomTransform,
  type PreparedProjectedLayer,
} from './frame';
import { buildView3DProjection, planProjectedStrips, stripCountFor } from './view3d';
import { compositeProjectedLayerGpu } from './view3d-webgl';

vi.mock('./view3d-webgl', () => ({
  compositeProjectedLayerGpu: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(compositeProjectedLayerGpu).mockReset();
});

describe('frameLayout', () => {
  it('keeps the full video when the frame is disabled', () => {
    const project = defaultProject();
    const layout = frameLayout(project, 1920, 1080);
    expect(layout.enabled).toBe(false);
    expect(layout.body).toEqual({ x: 0, y: 0, width: 1920, height: 1080 });
  });

  it('insets the body and reserves a compact chrome bar inside the window', () => {
    const project = defaultProject();
    project.frame = { ...defaultFrame(), enabled: true, chrome: 'mac', padding: 0.06, radius: 0.03 };
    const layout = frameLayout(project, 1920, 1080);
    expect(layout.enabled).toBe(true);
    expect(layout.chromeHeight).toBeGreaterThan(16);
    expect(layout.chromeHeight).toBeLessThan(40);
    expect(layout.body.width / layout.body.height).toBeCloseTo(16 / 9, 5);
    expect(layout.body.x).toBeGreaterThan(0);
    expect(layout.body.y).toBeGreaterThan(layout.window.y);
    expect(layout.window.height).toBeCloseTo(layout.body.height + layout.chromeHeight, 5);
    expect(layout.radius).toBeGreaterThan(0);
  });

  it('fits the cropped video inside a wider outer frame', () => {
    const project = defaultProject();
    project.frame = { ...defaultFrame(), enabled: true, chrome: 'mac', padding: 0.06 };
    const layout = frameLayout(project, 1920, 1080, 2.4);
    expect(layout.body.width / layout.body.height).toBeCloseTo(2.4, 5);
    expect(layout.body.width).toBeCloseTo(1920 * 0.88, 5);
    expect(layout.body.height).toBeLessThan(1080 * 0.88);
    expect(layout.window.height).toBeCloseTo(layout.body.height + layout.chromeHeight, 5);
  });
});

function recordingContext(): {
  ctx: CanvasRenderingContext2D;
  draws: unknown[][];
  clips: () => number;
} {
  const draws: unknown[][] = [];
  let clips = 0;
  const target: Record<string, unknown> = {
    save: () => undefined,
    restore: () => undefined,
    setTransform: () => undefined,
    drawImage: (...args: unknown[]) => {
      draws.push(args);
    },
    beginPath: () => undefined,
    rect: () => undefined,
    clip: () => {
      clips += 1;
    },
  };
  const ctx = new Proxy(target, {
    get(object, property) {
      if (property in object) return object[property as string];
      return () => undefined;
    },
    set(object, property, value) {
      object[property as string] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, draws, clips: () => clips };
}

function preparedLayer(flat: boolean): PreparedProjectedLayer {
  const layer = { width: 400, height: 300 } as unknown as HTMLCanvasElement;
  const projection = buildView3DProjection(
    { x: 40, y: 30, width: 400, height: 300 },
    18,
    -9,
    1280,
    720,
  );
  return {
    canvas: layer,
    ctx: recordingContext().ctx,
    bounds: { x: 40, y: 30, width: 400, height: 300 },
    projection,
    flat,
  };
}

describe('compositePreparedLayer', () => {
  it('composites a flat layer exactly once at its origin, without clipping', () => {
    const prepared = preparedLayer(true);
    const { ctx, draws, clips } = recordingContext();
    compositePreparedLayer(ctx, prepared);
    expect(compositeProjectedLayerGpu).not.toHaveBeenCalled();
    expect(clips()).toBe(0);
    expect(draws).toHaveLength(1);
    expect(draws[0]).toEqual([prepared.canvas, prepared.bounds.x, prepared.bounds.y]);
  });

  it('prefers the single GPU pass and performs no strip draws when it succeeds', () => {
    vi.mocked(compositeProjectedLayerGpu).mockReturnValue(true);
    const prepared = preparedLayer(false);
    const { ctx, draws, clips } = recordingContext();
    compositePreparedLayer(ctx, prepared);
    expect(compositeProjectedLayerGpu).toHaveBeenCalledOnce();
    expect(clips()).toBe(0);
    expect(draws).toHaveLength(0);
  });

  it('consumes the strip plan for a non-flat layer when the GPU path fails', () => {
    vi.mocked(compositeProjectedLayerGpu).mockReturnValue(false);
    const prepared = preparedLayer(false);
    const { ctx, draws, clips } = recordingContext();
    compositePreparedLayer(ctx, prepared);
    expect(compositeProjectedLayerGpu).toHaveBeenCalledOnce();
    const plan = planProjectedStrips(
      prepared.projection,
      prepared.canvas.width,
      prepared.canvas.height,
      stripCountFor(prepared.projection),
    );
    expect(clips()).toBe(plan.length);
    expect(draws).toHaveLength(plan.length);
  });
});

describe('zoomTransform', () => {
  const body = { x: 100, y: 50, width: 800, height: 600 };
  const window = { x: 80, y: 20, width: 840, height: 660 };

  it('is the identity at 1x', () => {
    expect(zoomTransform(window, body, 1, 0, 0)).toEqual({
      scale: 1,
      translateX: 0,
      translateY: 0,
    });
  });

  it('centers an off-center focus when the border stays covered', () => {
    const view = zoomTransform(window, body, 2, 0.25, 0.75);
    expect(view.scale).toBe(2);
    expect(view.translateX + 2 * (body.x + 0.25 * body.width)).toBeCloseTo(500, 5);
    expect(view.translateY + 2 * (body.y + 0.75 * body.height)).toBeCloseTo(350, 5);
  });

  it('pans as far as possible without growing an outer margin', () => {
    const view = zoomTransform(window, body, 2, 0, 0);
    const left = view.translateX + 2 * window.x;
    const top = view.translateY + 2 * window.y;
    const right = view.translateX + 2 * (window.x + window.width);
    const bottom = view.translateY + 2 * (window.y + window.height);
    expect(left).toBeCloseTo(window.x, 5);
    expect(top).toBeCloseTo(window.y, 5);
    expect(right).toBeGreaterThan(window.x + window.width);
    expect(bottom).toBeGreaterThan(window.y + window.height);
  });

  it('only grows the window so every outer margin shrinks or stays equal', () => {
    const project = defaultProject();
    project.frame = { ...defaultFrame(), enabled: true, padding: 0.06 };
    const layout = frameLayout(project, 1920, 1080);
    for (const [x, y] of [
      [0, 0],
      [0.2, 0.8],
      [0.5, 0.5],
      [1, 1],
    ]) {
      const view = zoomTransform(layout.window, layout.body, 1.8, x, y);
      const left = view.translateX + view.scale * layout.window.x;
      const top = view.translateY + view.scale * layout.window.y;
      const right =
        view.translateX + view.scale * (layout.window.x + layout.window.width);
      const bottom =
        view.translateY + view.scale * (layout.window.y + layout.window.height);
      expect(left).toBeLessThanOrEqual(layout.window.x + 0.001);
      expect(top).toBeLessThanOrEqual(layout.window.y + 0.001);
      expect(right).toBeGreaterThanOrEqual(layout.window.x + layout.window.width - 0.001);
      expect(bottom).toBeGreaterThanOrEqual(layout.window.y + layout.window.height - 0.001);
    }
  });
});
