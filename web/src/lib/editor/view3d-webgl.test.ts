import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Mat3, View3DProjection } from './view3d';
import { compositeProjectedLayerGpu, mat3ToColumnMajor } from './view3d-webgl';

afterEach(() => {
  vi.unstubAllGlobals();
});

function applyColumnMajor(m: Float32Array, x: number, y: number): { x: number; y: number } {
  const w = m[2] * x + m[5] * y + m[8];
  return {
    x: (m[0] * x + m[3] * y + m[6]) / w,
    y: (m[1] * x + m[4] * y + m[7]) / w,
  };
}

function applyRowMajor(m: Mat3, x: number, y: number): { x: number; y: number } {
  const w = m[6] * x + m[7] * y + m[8];
  return {
    x: (m[0] * x + m[1] * y + m[2]) / w,
    y: (m[3] * x + m[4] * y + m[5]) / w,
  };
}

function projection(): View3DProjection {
  return {
    matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    inverse: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    scale: 1,
    corners: [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ],
    outputWidth: 640,
    outputHeight: 360,
  };
}

describe('mat3ToColumnMajor', () => {
  it('transposes a non-symmetric matrix into column-major order', () => {
    const matrix: Mat3 = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    expect(Array.from(mat3ToColumnMajor(matrix))).toEqual([1, 4, 7, 2, 5, 8, 3, 6, 9]);
  });

  it('applies as the same homogeneous transform as the row-major Mat3', () => {
    const matrix: Mat3 = [1.2, 0.3, -40, -0.15, 0.9, 25, 0.0004, -0.0002, 1];
    const columnMajor = mat3ToColumnMajor(matrix);
    for (const point of [
      { x: 0, y: 0 },
      { x: 320, y: 180 },
      { x: -50, y: 720 },
    ]) {
      const fromColumnMajor = applyColumnMajor(columnMajor, point.x, point.y);
      const fromRowMajor = applyRowMajor(matrix, point.x, point.y);
      expect(fromColumnMajor.x).toBeCloseTo(fromRowMajor.x, 4);
      expect(fromColumnMajor.y).toBeCloseTo(fromRowMajor.y, 4);
    }
  });
});

describe('compositeProjectedLayerGpu', () => {
  const layer = { width: 400, height: 300 } as unknown as HTMLCanvasElement;
  const ctx = {} as CanvasRenderingContext2D;

  it('reports failure without a DOM or WebGL context so the caller falls back', () => {
    expect(() => compositeProjectedLayerGpu(ctx, layer, projection())).not.toThrow();
    expect(compositeProjectedLayerGpu(ctx, layer, projection())).toBe(false);
  });

  it('reports failure when the canvas cannot create a WebGL context', () => {
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => null,
    };
    vi.stubGlobal('document', { createElement: () => canvas });
    expect(compositeProjectedLayerGpu(ctx, layer, projection())).toBe(false);
  });

  it('reports failure for a zero-sized layer or output', () => {
    const empty = { width: 0, height: 0 } as unknown as HTMLCanvasElement;
    expect(compositeProjectedLayerGpu(ctx, empty, projection())).toBe(false);
    const zeroOutput = { ...projection(), outputWidth: 0 };
    expect(compositeProjectedLayerGpu(ctx, layer, zeroOutput)).toBe(false);
  });
});
