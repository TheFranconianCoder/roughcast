import { describe, expect, it } from 'vitest';
import { buildTimeMap, isFrozenAt, isHoldAt, isPlaceholderAt, outputTimeAt, sourceTimeAt, speedAtSource } from './time';

const noEffects = { time: { holds: [], speeds: [], placeholders: [], cutouts: [] } };

describe('buildTimeMap', () => {
  it('maps one-to-one without effects', () => {
    const map = buildTimeMap(noEffects, 5000);
    expect(map.outputDurationMs).toBeCloseTo(5000, 0);
    expect(sourceTimeAt(map, 2500)).toBeCloseTo(2500, 0);
    expect(outputTimeAt(map, 3000)).toBeCloseTo(3000, 0);
    expect(isHoldAt(map, 2500)).toBe(false);
  });

  it('inserts and holds a frozen frame', () => {
    const project = {
      time: { holds: [{ id: 'h', atMs: 2000, durationMs: 3000 }], speeds: [], placeholders: [], cutouts: [] },
    };
    const map = buildTimeMap(project, 5000);
    expect(map.outputDurationMs).toBeCloseTo(8000, 0);
    expect(map.holds[0]).toMatchObject({ outStartMs: 2000, outEndMs: 5000 });
    expect(sourceTimeAt(map, 2500)).toBeCloseTo(2000, 0);
    expect(sourceTimeAt(map, 4999)).toBeCloseTo(2000, 0);
    expect(isHoldAt(map, 3500)).toBe(true);
    expect(isHoldAt(map, 5000)).toBe(false);
    expect(sourceTimeAt(map, 6000)).toBeCloseTo(3000, 0);
    expect(outputTimeAt(map, 2000, false)).toBeCloseTo(2000, 0);
    expect(outputTimeAt(map, 2000, true)).toBeCloseTo(5000, 0);
    expect(outputTimeAt(map, 3000)).toBeCloseTo(6000, 0);
  });

  it('consumes source faster in a speed range', () => {
    const project = {
      time: {
        holds: [],
        speeds: [{ id: 's', startMs: 1000, endMs: 3000, speed: 2, rampMs: 0 }],
        placeholders: [],
        cutouts: [],
      },
    };
    const map = buildTimeMap(project, 5000);
    expect(map.outputDurationMs).toBeCloseTo(4000, 0);
    expect(sourceTimeAt(map, 1500)).toBeCloseTo(2000, 0);
    expect(outputTimeAt(map, 3000)).toBeCloseTo(2000, 0);
    expect(map.speeds[0].outStartMs).toBeCloseTo(1000, 0);
    expect(map.speeds[0].outEndMs).toBeCloseTo(2000, 0);
  });

  it('inserts a pure-background placeholder without advancing the source', () => {
    const project = {
      time: {
        holds: [],
        speeds: [],
        placeholders: [{ id: 'p', atMs: 2000, durationMs: 3000 }],
        cutouts: [],
      },
    };
    const map = buildTimeMap(project, 5000);
    expect(map.outputDurationMs).toBeCloseTo(8000, 0);
    expect(map.placeholders[0]).toMatchObject({ outStartMs: 2000, outEndMs: 5000 });
    expect(isPlaceholderAt(map, 3500)).toBe(true);
    expect(isPlaceholderAt(map, 5000)).toBe(false);
    expect(sourceTimeAt(map, 2500)).toBeCloseTo(2000, 0);
    expect(sourceTimeAt(map, 6000)).toBeCloseTo(3000, 0);
    expect(isFrozenAt(map, 3500)).toBe(true);
  });

  it('blends speed smoothly with a ramp', () => {
    const project = {
      time: {
        holds: [],
        speeds: [{ id: 's', startMs: 1000, endMs: 3000, speed: 2, rampMs: 400 }],
        placeholders: [],
        cutouts: [],
      },
    };
    expect(speedAtSource(project, 1000)).toBeCloseTo(1, 1);
    expect(speedAtSource(project, 1200)).toBeCloseTo(1.5, 1);
    expect(speedAtSource(project, 2000)).toBeCloseTo(2, 1);
    expect(speedAtSource(project, 2800)).toBeCloseTo(1.5, 1);
    expect(speedAtSource(project, 3000)).toBeCloseTo(1, 1);
  });
});
