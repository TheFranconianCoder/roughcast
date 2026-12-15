import { describe, expect, it } from 'vitest';
import { buildTimeMap, outputTimeAt, remapOutputTime, sourceTimeAt } from './time';
import { remapProjectOverlays } from './remap';
import { resolveLinks } from '../project';
import type { TakeProject } from '../types';

function emptyTime() {
  return { holds: [], speeds: [], placeholders: [], cutouts: [] };
}

function project(overrides: Partial<TakeProject> = {}): TakeProject {
  return {
    version: 1,
    trim: { startMs: 0, endMs: 0 },
    crop: { top: 0, right: 0, bottom: 0, left: 0 },
    zoom: [],
    annotations: [],
    frame: {
      enabled: false,
      aspect: 'auto',
      background: 'solid',
      color: '#000000',
      color2: '#000000',
      padding: 0,
      radius: 0,
      chrome: 'none',
      shadow: false,
      title: '',
    },
    time: emptyTime(),
    ...overrides,
  };
}

function textAnnotation(startMs: number, endMs: number, extra: Record<string, unknown> = {}) {
  return {
    id: `a-${startMs}-${endMs}`,
    type: 'text' as const,
    text: 'Hello',
    x: 0.5,
    y: 0.5,
    font: 'Inter',
    size: 0.1,
    color: '#ffffff',
    enter: 'fade' as const,
    stagger: false,
    background: false,
    align: 'center' as const,
    startMs,
    endMs,
    ...extra,
  };
}

const speedProject = project({
  time: {
    ...emptyTime(),
    speeds: [{ id: 's', startMs: 0, endMs: 2000, speed: 2, rampMs: 0 }],
  },
});

describe('remapOutputTime', () => {
  it('converts through source time between maps', () => {
    const oldMap = buildTimeMap({ time: emptyTime() }, 10000);
    const newMap = buildTimeMap(speedProject, 10000);
    expect(remapOutputTime(oldMap, newMap, 1000, false)).toBeCloseTo(500, 0);
    expect(remapOutputTime(oldMap, newMap, 9500, true)).toBeCloseTo(8500, 0);
  });
});

describe('remapProjectOverlays', () => {
  it('remaps annotations through a speed range', () => {
    const source = project({
      annotations: [textAnnotation(1000, 9500), textAnnotation(8000, 9000)],
    });
    const oldMap = buildTimeMap({ time: emptyTime() }, 10000);
    const newMap = buildTimeMap(speedProject, 10000);
    const remapped = remapProjectOverlays(source, oldMap, newMap);
    expect(remapped.annotations[0].startMs).toBe(500);
    expect(remapped.annotations[0].endMs).toBe(8500);
    expect(remapped.annotations[1].startMs).toBe(7000);
    expect(remapped.annotations[1].endMs).toBe(8000);
    // Sanity check against the raw map conversion.
    expect(outputTimeAt(newMap, sourceTimeAt(oldMap, 9500), true)).toBeCloseTo(8500, 0);
  });

  it('remaps a range straddling the speed boundary without scaling flanks', () => {
    const source = project({
      annotations: [textAnnotation(1000, 3000, { enterMs: 650, exitMs: 380, staggerMs: 300 })],
      zoom: [{ id: 'z', startMs: 1000, endMs: 3000, scale: 1.6, x: 0.5, y: 0.5, ease: 'inOut', rampMs: 600 }],
    });
    const oldMap = buildTimeMap({ time: emptyTime() }, 10000);
    const newMap = buildTimeMap(speedProject, 10000);
    const remapped = remapProjectOverlays(source, oldMap, newMap);
    expect(remapped.annotations[0].startMs).toBe(500);
    expect(remapped.annotations[0].endMs).toBe(2000);
    expect((remapped.annotations[0] as { enterMs?: number }).enterMs).toBe(650);
    expect((remapped.annotations[0] as { exitMs?: number }).exitMs).toBe(380);
    expect((remapped.annotations[0] as { staggerMs?: number }).staggerMs).toBe(300);
    expect(remapped.zoom[0].startMs).toBe(500);
    expect(remapped.zoom[0].endMs).toBe(2000);
    expect(remapped.zoom[0].rampMs).toBe(600);
  });

  it('uses the same remap for freeze and placeholder edits', () => {
    const source = project({ annotations: [textAnnotation(1000, 9500)] });
    const oldMap = buildTimeMap({ time: emptyTime() }, 10000);
    for (const time of [
      { ...emptyTime(), holds: [{ id: 'h', atMs: 2000, durationMs: 3000 }] },
      { ...emptyTime(), placeholders: [{ id: 'p', atMs: 2000, durationMs: 3000 }] },
    ]) {
      const next = project({ time });
      const newMap = buildTimeMap(next, 10000);
      const remapped = remapProjectOverlays(source, oldMap, newMap);
      expect(remapped.annotations[0].startMs).toBe(1000);
      expect(remapped.annotations[0].endMs).toBe(12500);
    }
  });

  it('remaps only the start of a generated voiceover line', () => {
    const source = project({
      annotations: [
        textAnnotation(1000, 4000, { voiceover: true, voiceDurationMs: 2000, voiceKey: 'k' }),
      ],
    });
    const oldMap = buildTimeMap({ time: emptyTime() }, 10000);
    const newMap = buildTimeMap(speedProject, 10000);
    const remapped = remapProjectOverlays(source, oldMap, newMap);
    const voice = remapped.annotations[0] as { startMs: number; endMs: number; voiceDurationMs?: number };
    expect(voice.startMs).toBe(500);
    expect(voice.voiceDurationMs).toBe(2000);
    expect(voice.endMs).toBe(2500);
  });

  it('applies the 200 ms minimum after a speed remap', () => {
    // A 50 ms bar inside a 2x speed range becomes 25 ms; the remap must not leave it degenerate.
    const source = project({ annotations: [textAnnotation(1000, 1050)] });
    const oldMap = buildTimeMap({ time: emptyTime() }, 10000);
    const newMap = buildTimeMap(speedProject, 10000);
    const remapped = remapProjectOverlays(source, oldMap, newMap);
    const annotation = remapped.annotations[0];
    expect(annotation.startMs).toBe(500);
    expect(annotation.endMs).toBeGreaterThanOrEqual(annotation.startMs + 200);
  });

  it('remaps a voiceover line without audio on both edges', () => {
    const source = project({
      annotations: [textAnnotation(1000, 3000, { voiceover: true })],
    });
    const oldMap = buildTimeMap({ time: emptyTime() }, 10000);
    const newMap = buildTimeMap(speedProject, 10000);
    const remapped = remapProjectOverlays(source, oldMap, newMap);
    expect(remapped.annotations[0].startMs).toBe(500);
    expect(remapped.annotations[0].endMs).toBe(2000);
  });

  it('remaps zoom, view3d and cut outs while keeping ramps absolute', () => {
    const view3d = {
      id: 'v3d',
      type: 'view3d' as const,
      yaw: 20,
      pitch: 10,
      startMs: 1000,
      endMs: 3000,
      enterMs: 700,
      exitMs: 400,
    };
    const source = project({
      annotations: [view3d],
      zoom: [{ id: 'z', startMs: 1000, endMs: 3000, scale: 1.4, x: 0.5, y: 0.5, ease: 'inOut', rampMs: 600 }],
      time: { ...emptyTime(), cutouts: [{ id: 'c', startMs: 1000, endMs: 3000 }] },
      trim: { startMs: 1000, endMs: 3000 },
    });
    const oldMap = buildTimeMap({ time: emptyTime() }, 10000);
    const newMap = buildTimeMap(speedProject, 10000);
    const remapped = remapProjectOverlays(source, oldMap, newMap);
    expect(remapped.zoom[0].startMs).toBe(500);
    expect(remapped.zoom[0].endMs).toBe(2000);
    expect(remapped.zoom[0].rampMs).toBe(600);
    expect((remapped.annotations[0] as typeof view3d).enterMs).toBe(700);
    expect((remapped.annotations[0] as typeof view3d).exitMs).toBe(400);
    expect(remapped.time.cutouts[0].startMs).toBe(500);
    expect(remapped.time.cutouts[0].endMs).toBe(2000);
    expect(remapped.trim.startMs).toBe(500);
    expect(remapped.trim.endMs).toBe(2000);
  });

  it('keeps a zero trim end as the full-timeline sentinel', () => {
    const source = project({ trim: { startMs: 0, endMs: 0 } });
    const oldMap = buildTimeMap({ time: emptyTime() }, 10000);
    const newMap = buildTimeMap(speedProject, 10000);
    const remapped = remapProjectOverlays(source, oldMap, newMap);
    expect(remapped.trim.endMs).toBe(0);
  });

  it('re-resolves links after the remap', () => {
    const source = project({
      annotations: [textAnnotation(1000, 3000)],
      zoom: [{ id: 'z', startMs: 1000, endMs: 2000, scale: 1.4, x: 0.5, y: 0.5, ease: 'inOut', rampMs: 0 }],
      links: [{ id: 'l', followerId: 'a-1000-3000', followerEdge: 'start', targetId: 'z', targetEdge: 'start' }],
    });
    const oldMap = buildTimeMap({ time: emptyTime() }, 10000);
    const newMap = buildTimeMap(speedProject, 10000);
    const remapped = resolveLinks(remapProjectOverlays(source, oldMap, newMap), newMap);
    expect(remapped.annotations[0].startMs).toBe(remapped.zoom[0].startMs);
  });
});
