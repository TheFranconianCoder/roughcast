import { afterEach, describe, expect, it, vi } from 'vitest';
import { compositionTimeline, type CompositionSource } from '../composition';
import type { CompositionClip } from '../types';
import { normalizeProject } from '../project';
import { renderCompositionTimelineFrame } from './composition-render';
import { drawAnnotations, renderFrame, staggerTiming } from './render';
import { buildTimeMap } from './time';

function fakeCanvas(): {
  ctx: CanvasRenderingContext2D;
  texts: string[];
  images: number;
  clips: () => number;
} {
  const texts: string[] = [];
  let images = 0;
  let clips = 0;
  const target: Record<string, unknown> = {
    globalAlpha: 1,
    measureText: (text: string) => ({ width: text.length * 6 }),
    createLinearGradient: () => ({ addColorStop: () => undefined }),
    fillText: (text: string) => {
      texts.push(text);
    },
    drawImage: () => {
      images += 1;
    },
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
  return {
    ctx,
    texts,
    get images() {
      return images;
    },
    clips: () => clips,
  };
}

/**
 * Provides just enough of a canvas API for the projected path: `prepareProjectedLayer` needs
 * `document.createElement('canvas')` and a 2D context. The environment is `node`, so the
 * offscreen canvas is stubbed and every draw call is recorded.
 */
function stubCanvasDocument(): void {
  const prepared = fakeCanvas().ctx;
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => prepared,
  };
  vi.stubGlobal('document', { createElement: () => canvas });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const FLAT_AT_START = {
  annotations: [
    { id: 'v', type: 'view3d', startMs: 1000, endMs: 3000, yaw: 8, pitch: 4 },
  ],
};

describe('renderFrame placeholders', () => {
  it('keeps annotations visible while the video is replaced by the background', () => {
    const project = normalizeProject(
      {
        time: { placeholders: [{ id: 'p', atMs: 1000, durationMs: 2000 }] },
        annotations: [
          {
            id: 'a',
            type: 'text',
            text: 'In the placeholder',
            startMs: 1000,
            endMs: 3000,
            x: 0.5,
            y: 0.5,
            font: 'Inter',
            size: 0.08,
            color: '#fff',
            enter: 'rise',
            stagger: false,
            background: false,
            align: 'left',
          },
        ],
      },
      5000,
    );
    const map = buildTimeMap(project, 5000);
    const video = { videoWidth: 1920, videoHeight: 1080 } as HTMLVideoElement;
    const { ctx, texts, images } = fakeCanvas();
    renderFrame(ctx, video, project, 1500, 640, 360, map);
    expect(texts.join(' ')).toContain('In the placeholder');
    expect(images).toBe(0);
  });
});

describe('flat view3d path parity', () => {
  it('composites the take layer 1:1 at a flat pose without clipping', () => {
    stubCanvasDocument();
    const project = normalizeProject(
      { frame: { enabled: true }, ...FLAT_AT_START },
      5000,
    );
    const video = { videoWidth: 1920, videoHeight: 1080 } as HTMLVideoElement;
    const canvas = fakeCanvas();
    renderFrame(canvas.ctx, video, project, 1000, 640, 360);
    expect(canvas.images).toBe(1);
    expect(canvas.clips()).toBe(0);
  });

  it('composites the placeholder annotation layer 1:1 at a flat pose', () => {
    stubCanvasDocument();
    const project = normalizeProject(
      {
        time: { placeholders: [{ id: 'p', atMs: 1000, durationMs: 2000 }] },
        frame: { enabled: true },
        ...FLAT_AT_START,
      },
      5000,
    );
    const map = buildTimeMap(project, 5000);
    const canvas = fakeCanvas();
    renderFrame(canvas.ctx, null, project, 1000, 640, 360, map);
    expect(canvas.images).toBe(1);
    expect(canvas.clips()).toBe(0);
  });

  it('composites the composition layer 1:1 at a flat pose', () => {
    stubCanvasDocument();
    const source: CompositionSource = {
      id: 'take',
      title: 'Take',
      width: 1280,
      height: 720,
      durationMs: 4000,
    };
    const clip: CompositionClip = {
      id: 'clip',
      takeId: source.id,
      trim: { startMs: 0, endMs: source.durationMs },
      crop: { top: 0, right: 0, bottom: 0, left: 0 },
      frame: {
        background: 'solid',
        color: '#0d1117',
        color2: '#24140f',
        chrome: 'none',
        padding: 0,
        radius: 0.005,
        shadow: true,
        title: source.title,
      },
    };
    const timeline = compositionTimeline(
      { clips: [clip] },
      { [source.id]: source },
    );
    const project = normalizeProject(FLAT_AT_START, 5000);
    const map = buildTimeMap(project, 5000);
    const canvas = fakeCanvas();
    renderCompositionTimelineFrame(
      canvas.ctx,
      project,
      timeline,
      {},
      1000,
      1280,
      720,
      map,
    );
    expect(canvas.images).toBe(1);
    expect(canvas.clips()).toBe(0);
  });
});

describe('drawAnnotations', () => {
  it('never draws a view3d annotation as a shape', () => {
    const project = normalizeProject(
      {
        annotations: [
          { id: 'v', type: 'view3d', startMs: 0, endMs: 4000, yaw: 8, pitch: 4 },
        ],
      },
      5000,
    );
    const { ctx, texts, images } = fakeCanvas();
    drawAnnotations(ctx, project.annotations, 2000, 640, 360);
    expect(texts).toEqual([]);
    expect(images).toBe(0);
  });
});

describe('staggerTiming', () => {
  it('keeps a visible delay for short sentences and caps it for long ones', () => {
    expect(staggerTiming(0, 4000, 8)).toEqual({ delayMs: 95, riseMs: 357 });
    expect(staggerTiming(0, 4000, 20)).toEqual({ delayMs: 95, riseMs: 357 });
  });

  it('shrinks the delay so the last word finishes before the exit', () => {
    const start = 0;
    const end = 1000;
    const words = 20;
    const { delayMs, riseMs } = staggerTiming(start, end, words);
    expect(delayMs).toBeGreaterThan(0);
    expect(delayMs).toBeLessThan(95);
    expect(delayMs * (words - 1) + riseMs).toBeLessThanOrEqual(end - start - 380 + 0.001);
  });

  it('does not stagger a single word', () => {
    expect(staggerTiming(0, 4000, 1)).toEqual({ delayMs: 0, riseMs: 357 });
    expect(staggerTiming(0, 4000, 0)).toEqual({ delayMs: 0, riseMs: 357 });
  });

  it('follows a custom entry duration', () => {
    expect(staggerTiming(0, 4000, 8, 1200)).toEqual({ delayMs: 95, riseMs: 360 });
    expect(staggerTiming(0, 4000, 8, 200)).toEqual({ delayMs: 95, riseMs: 120 });
  });

  it('uses a configured stagger spread', () => {
    expect(staggerTiming(0, 4000, 8, 650, 380, 1200)).toEqual({ delayMs: 171, riseMs: 357 });
  });

  it('shrinks a configured spread that does not fit the annotation', () => {
    expect(staggerTiming(0, 1000, 20, 650, 380, 4000)).toEqual({ delayMs: 13, riseMs: 357 });
    expect(staggerTiming(0, 4000, 1, 650, 380, 1200)).toEqual({ delayMs: 0, riseMs: 357 });
  });
});
