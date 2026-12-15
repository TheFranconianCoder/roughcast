import { describe, expect, it } from 'vitest';
import type { CutoutSegment } from '../types';
import { keptDuration, keptRanges } from './cutout';

function cutout(startMs: number, endMs: number): CutoutSegment {
  return { id: `${startMs}-${endMs}`, startMs, endMs };
}

describe('keptRanges', () => {
  it('returns the whole range without cut outs', () => {
    expect(keptRanges([], 1000, 5000)).toEqual([{ startMs: 1000, endMs: 5000 }]);
  });

  it('splits the range around one cut out', () => {
    expect(keptRanges([cutout(2000, 3000)], 1000, 5000)).toEqual([
      { startMs: 1000, endMs: 2000 },
      { startMs: 3000, endMs: 5000 },
    ]);
  });

  it('merges overlapping cut outs and ignores ones outside the range', () => {
    expect(
      keptRanges([cutout(0, 500), cutout(2000, 3000), cutout(2800, 3500)], 1000, 5000),
    ).toEqual([
      { startMs: 1000, endMs: 2000 },
      { startMs: 3500, endMs: 5000 },
    ]);
  });

  it('clamps a cut out to the export range', () => {
    expect(keptRanges([cutout(4000, 9000)], 1000, 5000)).toEqual([
      { startMs: 1000, endMs: 4000 },
    ]);
  });

  it('reports the removed duration for the export readout', () => {
    expect(keptDuration([cutout(2000, 3000)], 1000, 5000)).toBe(3000);
    expect(keptDuration([], 0, 4000)).toBe(4000);
  });
});
