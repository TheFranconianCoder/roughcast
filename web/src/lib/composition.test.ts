import { describe, expect, it } from 'vitest';
import {
  compositionAt,
  compositionContentDimensions,
  compositionLayout,
  compositionOutputDimensions,
  compositionSourceTime,
  compositionTimeline,
  defaultCompositionClip,
  normalizeCompositionProject,
  type CompositionSource as Source,
} from './composition';
import type { CompositionProject } from './types';

const first: Source = { id: 'a', title: 'First', width: 1280, height: 720, durationMs: 4000 };
const second: Source = { id: 'b', title: 'Second', width: 1920, height: 1080, durationMs: 6000 };
const sources = { a: first, b: second };

function project(clips: CompositionProject['clips']): CompositionProject {
  return { version: 1, clips };
}

describe('composition normalization', () => {
  it('fills defaults for a stored clip', () => {
    const normalized = normalizeCompositionProject(
      {
        version: 1,
        clips: [{ takeId: 'a', trim: { startMs: 500, endMs: 2500 } }],
      },
      sources,
    );
    expect(normalized.clips).toHaveLength(1);
    expect(normalized.clips[0].trim).toEqual({ startMs: 500, endMs: 2500 });
    expect(normalized.clips[0].crop).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
    expect(normalized.clips[0].frame.background).toBe('sample');
    expect(normalized.clips[0].frame.title).toBe('First');
    expect(normalized.clips[0].frame.chrome).toBe('none');
  });

  it('repairs an inverted trim and clamps to the recording', () => {
    const normalized = normalizeCompositionProject(
      {
        version: 1,
        clips: [{ takeId: 'a', trim: { startMs: 3000, endMs: 1000 } }],
      },
      sources,
    );
    expect(normalized.clips[0].trim).toEqual({ startMs: 0, endMs: 4000 });
  });

  it('drops clips without a recording reference', () => {
    const normalized = normalizeCompositionProject(
      { version: 1, clips: [{ takeId: '' }, { trim: {} }] },
      sources,
    );
    expect(normalized.clips).toHaveLength(0);
  });
});

describe('composition timeline', () => {
  it('appends trimmed clips in order', () => {
    const one = { ...defaultCompositionClip(first), trim: { startMs: 1000, endMs: 3000 } };
    const two = { ...defaultCompositionClip(second), trim: { startMs: 500, endMs: 4500 } };
    const timeline = compositionTimeline(project([one, two]), sources);
    expect(timeline.durationMs).toBe(6000);
    expect(timeline.clips.map((item) => [item.startMs, item.endMs])).toEqual([
      [0, 2000],
      [2000, 6000],
    ]);
    expect(compositionAt(timeline, 2200)?.source.id).toBe('b');
    expect(compositionSourceTime(timeline.clips[1], 2200)).toBe(700);
  });

  it('skips missing and empty clips', () => {
    const missing = { ...defaultCompositionClip(first), takeId: 'missing' };
    const empty = { ...defaultCompositionClip(first), trim: { startMs: 1000, endMs: 1000 } };
    const timeline = compositionTimeline(project([missing, empty]), sources);
    expect(timeline.clips).toHaveLength(0);
    expect(timeline.durationMs).toBe(0);
  });
});

describe('composition geometry', () => {
  it('uses the largest cropped recording without upscaling', () => {
    const one = defaultCompositionClip(first);
    const two = defaultCompositionClip(second);
    expect(compositionOutputDimensions(project([one, two]), sources)).toEqual({
      width: 1920,
      height: 1080,
    });
    const cropped = { ...two, crop: { top: 0.1, right: 0, bottom: 0.1, left: 0 } };
    expect(compositionOutputDimensions(project([one, cropped]), sources)).toEqual({
      width: 1920,
      height: 864,
    });
  });

  it('keeps a smaller clip at native size on the larger canvas', () => {
    const layout = compositionLayout(defaultCompositionClip(first), first, 1920, 1080);
    expect(layout.scale).toBe(1);
    expect(layout.body.width).toBe(1280);
    expect(layout.body.height).toBe(720);
    expect(layout.window.x).toBe((1920 - 1280) / 2);
    expect(layout.window.y).toBe((1080 - 720) / 2);
  });

  it('keeps the native content box when a frame aspect extends the canvas', () => {
    const one = defaultCompositionClip(first);
    const two = defaultCompositionClip(second);
    expect(compositionContentDimensions(project([one, two]), sources)).toEqual({
      width: 1920,
      height: 1080,
    });
    expect(compositionOutputDimensions({ ...project([one, two]), aspect: '1:1' }, sources)).toEqual({
      width: 1920,
      height: 1920,
    });
  });

  it('extends the canvas to a fixed frame aspect', () => {
    const one = defaultCompositionClip(first);
    const two = defaultCompositionClip(second);
    expect(
      compositionOutputDimensions({ ...project([one, two]), aspect: '1:1' }, sources),
    ).toEqual({ width: 1920, height: 1920 });
    expect(
      compositionOutputDimensions({ ...project([one]), aspect: '9:16' }, sources),
    ).toEqual({ width: 1280, height: 2274 });
  });

  it('applies per-clip padding in canvas pixels', () => {
    const clip = defaultCompositionClip(second);
    clip.frame.padding = 100;
    const layout = compositionLayout(clip, second, 1920, 1920);
    expect(layout.body.width).toBeCloseTo(1720, 5);
    expect(layout.body.height).toBeCloseTo(967.5, 5);
    expect(layout.window.x).toBeCloseTo(100, 5);
  });

  it('sizes chrome from the clip, not the canvas', () => {
    const clip = defaultCompositionClip(first);
    clip.frame.chrome = 'mac';
    const layout = compositionLayout(clip, first, 1920, 1080);
    expect(layout.chromeHeight).toBeGreaterThan(10);
    expect(layout.chromeHeight).toBeLessThan(30);
    expect(layout.window.height).toBe(layout.body.height + layout.chromeHeight);
  });

  it('only shrinks a clip when chrome would leave the canvas', () => {
    const clip = defaultCompositionClip(second);
    clip.frame.chrome = 'windows';
    const layout = compositionLayout(clip, second, 1920, 1080);
    expect(layout.scale).toBeLessThan(1);
    expect(layout.window.height).toBeLessThanOrEqual(1080.0001);
  });
});
