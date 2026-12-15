import { describe, expect, it } from 'vitest';
import { normalizeProject } from '../project';
import { findSpeedBoundary, findSpeedStartPreservingLength } from './align';
import { buildTimeMap } from './time';

function speedProject() {
  return normalizeProject(
    {
      time: {
        speeds: [{ id: 's', startMs: 1000, endMs: 5000, speed: 2, rampMs: 0 }],
      },
    },
    10000,
  );
}

describe('findSpeedBoundary', () => {
  it('moves a speed start so its output start lands on the requested time', () => {
    const project = speedProject();
    const segment = project.time.speeds[0];
    const boundary = findSpeedBoundary(project, 10000, segment, 'start', 2000);
    const moved = normalizeProject(
      {
        time: {
          speeds: [{ ...segment, startMs: boundary }],
        },
      },
      10000,
    );
    expect(buildTimeMap(moved, 10000).speeds[0].outStartMs).toBeCloseTo(2000, 0);
  });

  it('moves a speed end so its output end lands on the requested time', () => {
    const project = speedProject();
    const segment = project.time.speeds[0];
    const boundary = findSpeedBoundary(project, 10000, segment, 'end', 2000);
    const moved = normalizeProject(
      {
        time: {
          speeds: [{ ...segment, endMs: boundary }],
        },
      },
      10000,
    );
    expect(buildTimeMap(moved, 10000).speeds[0].outEndMs).toBeCloseTo(2000, 0);
  });

  it('stretches a speed end across the remaining source', () => {
    const project = speedProject();
    const segment = project.time.speeds[0];
    const boundary = findSpeedBoundary(project, 10000, segment, 'end', 5000);
    const moved = normalizeProject(
      {
        time: {
          speeds: [{ ...segment, endMs: boundary }],
        },
      },
      10000,
    );
    expect(buildTimeMap(moved, 10000).speeds[0].outEndMs).toBeCloseTo(5000, 0);
  });

  it('accounts for the speed ramp near the end', () => {
    const project = normalizeProject(
      {
        time: {
          speeds: [{ id: 's', startMs: 1000, endMs: 9000, speed: 2, rampMs: 600 }],
        },
      },
      10000,
    );
    const segment = project.time.speeds[0];
    const boundary = findSpeedBoundary(project, 10000, segment, 'end', 2500);
    const moved = normalizeProject(
      {
        time: {
          speeds: [{ ...segment, endMs: boundary }],
        },
      },
      10000,
    );
    expect(buildTimeMap(moved, 10000).speeds[0].outEndMs).toBeCloseTo(2500, 0);
  });

  it('keeps the start before the end', () => {
    const project = speedProject();
    const segment = project.time.speeds[0];
    const boundary = findSpeedBoundary(project, 10000, segment, 'start', 9000);
    expect(boundary).toBeLessThanOrEqual(segment.endMs - 100);
  });
});

describe('findSpeedStartPreservingLength', () => {
  it('moves the speed start and keeps its source and output length', () => {
    const project = speedProject();
    const segment = project.time.speeds[0];
    const moved = findSpeedStartPreservingLength(project, 10000, segment, 2000);
    expect(moved.startMs).toBeCloseTo(2000, 0);
    expect(moved.endMs - moved.startMs).toBe(4000);

    const next = normalizeProject(
      { time: { speeds: [{ ...segment, ...moved }] } },
      10000,
    );
    const map = buildTimeMap(next, 10000);
    expect(map.speeds[0].outStartMs).toBeCloseTo(2000, 0);
    expect(map.speeds[0].outEndMs - map.speeds[0].outStartMs).toBeCloseTo(2000, 0);
  });

  it('clamps the start so the whole range still fits', () => {
    const project = speedProject();
    const segment = project.time.speeds[0];
    const moved = findSpeedStartPreservingLength(project, 10000, segment, 9000);
    expect(moved.startMs).toBe(6000);
    expect(moved.endMs).toBe(10000);
  });
});
