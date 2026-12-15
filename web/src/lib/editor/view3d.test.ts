import { describe, expect, it } from 'vitest';
import { DEFAULT_VIEW3D_PITCH, DEFAULT_VIEW3D_YAW } from '../project';
import { transformedRect, zoomTransform } from './frame';
import {
  PROJECT_VIEW3D_MARGIN_FRACTION,
  autoFitScale,
  buildProjectView3DProjection,
  buildView3DProjection,
  fitProjectedScale,
  isIdentityProjection,
  offsetProjection,
  planProjectedStrips,
  projectPoint,
  projectedLayerBounds,
  unprojectPoint,
  type PlaneRect,
} from './view3d';

const OUTPUT_WIDTH = 1280;
const OUTPUT_HEIGHT = 720;
const PLANE: PlaneRect = { x: 320, y: 180, width: 640, height: 360 };

function expectPoint(
  actual: { x: number; y: number },
  expected: { x: number; y: number },
): void {
  expect(actual.x).toBeCloseTo(expected.x, 6);
  expect(actual.y).toBeCloseTo(expected.y, 6);
}

describe('buildView3DProjection', () => {
  it('is the identity at zero angles for a centered plane', () => {
    const projection = buildView3DProjection(PLANE, 0, 0, OUTPUT_WIDTH, OUTPUT_HEIGHT);
    expect(projection.scale).toBe(1);
    expect(isIdentityProjection(projection)).toBe(true);
    expectPoint(projectPoint(projection, PLANE.x, PLANE.y), { x: PLANE.x, y: PLANE.y });
    expectPoint(
      projectPoint(projection, PLANE.x + PLANE.width, PLANE.y + PLANE.height),
      { x: PLANE.x + PLANE.width, y: PLANE.y + PLANE.height },
    );
  });

  it('round-trips layer points through projection and unprojection', () => {
    const projection = buildView3DProjection(PLANE, 18, -9, OUTPUT_WIDTH, OUTPUT_HEIGHT);
    for (const point of [
      { x: PLANE.x, y: PLANE.y },
      { x: PLANE.x + PLANE.width, y: PLANE.y },
      { x: PLANE.x + PLANE.width / 2, y: PLANE.y + PLANE.height / 2 },
      { x: PLANE.x, y: PLANE.y + PLANE.height },
    ]) {
      const projected = projectPoint(projection, point.x, point.y);
      const restored = unprojectPoint(projection, projected.x, projected.y);
      expect(restored.x).toBeCloseTo(point.x, 5);
      expect(restored.y).toBeCloseTo(point.y, 5);
    }
  });

  it('keeps the plane center at the output center and builds a perspective quad', () => {
    const yaw = buildView3DProjection(PLANE, 20, 0, OUTPUT_WIDTH, OUTPUT_HEIGHT);
    expectPoint(
      projectPoint(yaw, PLANE.x + PLANE.width / 2, PLANE.y + PLANE.height / 2),
      { x: OUTPUT_WIDTH / 2, y: OUTPUT_HEIGHT / 2 },
    );
    const [topLeft, topRight, , bottomLeft] = yaw.corners;
    const leftHeight = Math.abs(bottomLeft.y - topLeft.y);
    const rightHeight = Math.abs(yaw.corners[2].y - topRight.y);
    // The near edge projects taller than the far edge, so the quad is not a parallelogram.
    expect(Math.abs(leftHeight - rightHeight)).toBeGreaterThan(1);

    const pitch = buildView3DProjection(PLANE, 0, 12, OUTPUT_WIDTH, OUTPUT_HEIGHT);
    const topWidth = Math.abs(pitch.corners[1].x - pitch.corners[0].x);
    const bottomWidth = Math.abs(pitch.corners[2].x - pitch.corners[3].x);
    expect(Math.abs(topWidth - bottomWidth)).toBeGreaterThan(1);
  });

  it('mirrors the quad for opposite yaw values', () => {
    const left = buildView3DProjection(PLANE, 16, 0, OUTPUT_WIDTH, OUTPUT_HEIGHT);
    const right = buildView3DProjection(PLANE, -16, 0, OUTPUT_WIDTH, OUTPUT_HEIGHT);
    const centerX = PLANE.x + PLANE.width / 2;
    const point = { x: PLANE.x + 50, y: PLANE.y + 40 };
    const mirrored = { x: 2 * centerX - point.x, y: point.y };
    const a = projectPoint(left, point.x, point.y);
    const b = projectPoint(right, mirrored.x, mirrored.y);
    expect(a.x - OUTPUT_WIDTH / 2).toBeCloseTo(-(b.x - OUTPUT_WIDTH / 2), 5);
    expect(a.y).toBeCloseTo(b.y, 5);
  });

  it('always produces finite corners', () => {
    const projection = buildView3DProjection(PLANE, 30, 20, OUTPUT_WIDTH, OUTPUT_HEIGHT);
    for (const corner of projection.corners) {
      expect(Number.isFinite(corner.x)).toBe(true);
      expect(Number.isFinite(corner.y)).toBe(true);
    }
  });
});

describe('offsetProjection', () => {
  it('maps a layer point to the same output as the offset flat point', () => {
    const projection = buildView3DProjection(PLANE, 18, -9, OUTPUT_WIDTH, OUTPUT_HEIGHT);
    const offsetX = -40;
    const offsetY = 25;
    const offset = offsetProjection(projection, offsetX, offsetY);
    for (const point of [
      { x: PLANE.x, y: PLANE.y },
      { x: PLANE.x + PLANE.width, y: PLANE.y },
      { x: PLANE.x + PLANE.width / 2, y: PLANE.y + PLANE.height },
    ]) {
      const expected = projectPoint(projection, point.x, point.y);
      const actual = projectPoint(offset, point.x - offsetX, point.y - offsetY);
      expectPoint(actual, expected);
    }
  });
});

describe('projectedLayerBounds', () => {
  const FULL_BLEED: PlaneRect = {
    x: 0,
    y: 0,
    width: OUTPUT_WIDTH,
    height: OUTPUT_HEIGHT,
  };

  it('rounds the layer bounds outward to whole pixels', () => {
    const projection = buildView3DProjection(PLANE, 12, -6, OUTPUT_WIDTH, OUTPUT_HEIGHT);
    const bounds = projectedLayerBounds(projection, PLANE, 3.25);
    expect(bounds).not.toBeNull();
    if (!bounds) return;
    expect(Number.isInteger(bounds.x)).toBe(true);
    expect(Number.isInteger(bounds.y)).toBe(true);
    expect(Number.isInteger(bounds.width)).toBe(true);
    expect(Number.isInteger(bounds.height)).toBe(true);
    expect(bounds.width).toBeGreaterThan(0);
    expect(bounds.height).toBeGreaterThan(0);
  });

  it('keeps every unprojected output corner inside the bounds for an edge zoom', () => {
    const projection = buildProjectView3DProjection(
      { yaw: -22, pitch: 12 },
      PLANE,
      OUTPUT_WIDTH,
      OUTPUT_HEIGHT,
    );
    // A zoomed window large enough that its flat render would reach every output edge.
    const zoomedWindow: PlaneRect = {
      x: -600,
      y: -400,
      width: OUTPUT_WIDTH + 1200,
      height: OUTPUT_HEIGHT + 800,
    };
    const bounds = projectedLayerBounds(projection, zoomedWindow, 4);
    expect(bounds).not.toBeNull();
    if (!bounds) return;
    // The preimage of the output extends past the output rectangle itself.
    expect(bounds.x < 0 || bounds.y < 0 || bounds.x + bounds.width > OUTPUT_WIDTH).toBe(true);

    const corners = [
      unprojectPoint(projection, 0, 0),
      unprojectPoint(projection, OUTPUT_WIDTH, 0),
      unprojectPoint(projection, OUTPUT_WIDTH, OUTPUT_HEIGHT),
      unprojectPoint(projection, 0, OUTPUT_HEIGHT),
    ];
    for (const corner of corners) {
      expect(corner.x).toBeGreaterThanOrEqual(bounds.x - 1e-6);
      expect(corner.y).toBeGreaterThanOrEqual(bounds.y - 1e-6);
      expect(corner.x).toBeLessThanOrEqual(bounds.x + bounds.width + 1e-6);
      expect(corner.y).toBeLessThanOrEqual(bounds.y + bounds.height + 1e-6);
    }
  });

  it('stays inside the expanded content rectangle', () => {
    const projection = buildView3DProjection(FULL_BLEED, 20, -10, OUTPUT_WIDTH, OUTPUT_HEIGHT);
    const content: PlaneRect = { x: 200, y: 100, width: 500, height: 300 };
    const padding = 6;
    const bounds = projectedLayerBounds(projection, content, padding);
    expect(bounds).not.toBeNull();
    if (!bounds) return;
    expect(bounds.x).toBeGreaterThanOrEqual(Math.floor(content.x - padding));
    expect(bounds.y).toBeGreaterThanOrEqual(Math.floor(content.y - padding));
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(
      Math.ceil(content.x + content.width + padding),
    );
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(
      Math.ceil(content.y + content.height + padding),
    );
  });

  it('returns null when the content cannot reach the output', () => {
    const projection = buildView3DProjection(PLANE, 0, 0, OUTPUT_WIDTH, OUTPUT_HEIGHT);
    const farAway: PlaneRect = { x: 5000, y: 5000, width: 100, height: 100 };
    expect(projectedLayerBounds(projection, farAway, 0)).toBeNull();
  });

  it('covers the zoomed content when a composition content rect is smaller than the output', () => {
    // A composition whose content rect is centered inside a wider output (mixed-resolution clips).
    const content: PlaneRect = { x: 160, y: 90, width: 960, height: 540 };
    const projection = buildProjectView3DProjection(
      { yaw: -22, pitch: 12 },
      content,
      OUTPUT_WIDTH,
      OUTPUT_HEIGHT,
    );
    const view = zoomTransform(
      { x: 0, y: 0, width: OUTPUT_WIDTH, height: OUTPUT_HEIGHT },
      content,
      3,
      0.5,
      0.5,
    );
    // The renderer must pass the zoomed content, not the unzoomed content, to the layer.
    const zoomedContent = transformedRect(content, view);
    const zoomedBounds = projectedLayerBounds(projection, zoomedContent, 4);
    expect(zoomedBounds).not.toBeNull();
    if (!zoomedBounds) return;

    const corners = [
      unprojectPoint(projection, 0, 0),
      unprojectPoint(projection, OUTPUT_WIDTH, 0),
      unprojectPoint(projection, OUTPUT_WIDTH, OUTPUT_HEIGHT),
      unprojectPoint(projection, 0, OUTPUT_HEIGHT),
    ];

    // The unzoomed content clips the preimage: this is the bug the zoomed content fixes.
    const contentBounds = projectedLayerBounds(projection, content, 4);
    expect(contentBounds).not.toBeNull();
    if (contentBounds) {
      const clipped = corners.some(
        (corner) =>
          corner.x < contentBounds.x - 1e-6 ||
          corner.y < contentBounds.y - 1e-6 ||
          corner.x > contentBounds.x + contentBounds.width + 1e-6 ||
          corner.y > contentBounds.y + contentBounds.height + 1e-6,
      );
      expect(clipped).toBe(true);
    }

    // Every output corner is inside the zoomed content and covered by the prepared layer.
    for (const corner of corners) {
      expect(corner.x).toBeGreaterThanOrEqual(zoomedContent.x - 1e-6);
      expect(corner.y).toBeGreaterThanOrEqual(zoomedContent.y - 1e-6);
      expect(corner.x).toBeLessThanOrEqual(zoomedContent.x + zoomedContent.width + 1e-6);
      expect(corner.y).toBeLessThanOrEqual(zoomedContent.y + zoomedContent.height + 1e-6);

      expect(corner.x).toBeGreaterThanOrEqual(zoomedBounds.x - 1e-6);
      expect(corner.y).toBeGreaterThanOrEqual(zoomedBounds.y - 1e-6);
      expect(corner.x).toBeLessThanOrEqual(zoomedBounds.x + zoomedBounds.width + 1e-6);
      expect(corner.y).toBeLessThanOrEqual(zoomedBounds.y + zoomedBounds.height + 1e-6);
    }
  });
});

describe('default pose', () => {
  it('looks at the window from the right', () => {
    const projection = buildProjectView3DProjection(
      { yaw: DEFAULT_VIEW3D_YAW, pitch: DEFAULT_VIEW3D_PITCH },
      PLANE,
      OUTPUT_WIDTH,
      OUTPUT_HEIGHT,
    );
    const [topLeft, topRight, bottomRight, bottomLeft] = projection.corners;
    const leftHeight = Math.abs(bottomLeft.y - topLeft.y);
    const rightHeight = Math.abs(bottomRight.y - topRight.y);
    expect(rightHeight).toBeGreaterThan(leftHeight);
  });
});

describe('autoFitScale', () => {
  it('never upscales a plane that already fits', () => {
    expect(
      autoFitScale(
        [
          { x: 400, y: 300 },
          { x: 900, y: 300 },
          { x: 900, y: 500 },
          { x: 400, y: 500 },
        ],
        OUTPUT_WIDTH,
        OUTPUT_HEIGHT,
      ),
    ).toBe(1);
  });

  it('shrinks an oversized plane inside the output', () => {
    const oversized: PlaneRect = { x: 0, y: 0, width: 2000, height: 1000 };
    const projection = buildView3DProjection(oversized, 0, 0, OUTPUT_WIDTH, OUTPUT_HEIGHT);
    expect(projection.scale).toBeLessThan(1);
    expect(projection.scale).toBeGreaterThan(0);
    for (const corner of projection.corners) {
      expect(Math.abs(corner.x - OUTPUT_WIDTH / 2)).toBeLessThanOrEqual(OUTPUT_WIDTH / 2 + 0.001);
      expect(Math.abs(corner.y - OUTPUT_HEIGHT / 2)).toBeLessThanOrEqual(
        OUTPUT_HEIGHT / 2 + 0.001,
      );
    }
  });

  it('applies a margin when the caller asks for one', () => {
    const corners = [
      { x: -640, y: -360 },
      { x: 640, y: -360 },
      { x: 640, y: 360 },
      { x: -640, y: 360 },
    ];
    expect(autoFitScale(corners, OUTPUT_WIDTH, OUTPUT_HEIGHT, 20)).toBeLessThan(1);
  });
});

describe('fitProjectedScale', () => {
  it('is exactly 1 at a zero pose for every plane that is not oversized', () => {
    const flat = [
      { x: PLANE.x, y: PLANE.y },
      { x: PLANE.x + PLANE.width, y: PLANE.y },
      { x: PLANE.x + PLANE.width, y: PLANE.y + PLANE.height },
      { x: PLANE.x, y: PLANE.y + PLANE.height },
    ];
    expect(fitProjectedScale(flat, flat, OUTPUT_WIDTH, OUTPUT_HEIGHT, 14.4)).toBe(1);
  });

  it('shrinks an oversized flat plane to the old fit', () => {
    const flat = [
      { x: -360, y: -180 },
      { x: 1640, y: -180 },
      { x: 1640, y: 900 },
      { x: -360, y: 900 },
    ];
    expect(fitProjectedScale(flat, flat, OUTPUT_WIDTH, OUTPUT_HEIGHT, 0)).toBeCloseTo(
      640 / 1000,
      6,
    );
  });

  it('only lets the margin limit the perspective expansion beyond the flat plane', () => {
    const flat = [
      { x: 320, y: 180 },
      { x: 960, y: 180 },
      { x: 960, y: 540 },
      { x: 320, y: 540 },
    ];
    // Without a margin the headroom allows the expansion; with one it is cut back.
    const projected = flat.map((point) => ({ x: point.x, y: point.y }));
    projected[1].x = 1300;
    projected[2].x = 1300;
    const withoutMargin = fitProjectedScale(
      projected,
      flat,
      OUTPUT_WIDTH,
      OUTPUT_HEIGHT,
      0,
    );
    const withMargin = fitProjectedScale(
      projected,
      flat,
      OUTPUT_WIDTH,
      OUTPUT_HEIGHT,
      14.4,
    );
    expect(withoutMargin).toBeLessThan(1);
    expect(withMargin).toBeLessThan(withoutMargin);
  });
});

describe('buildProjectView3DProjection', () => {
  const FULL_BLEED: PlaneRect = {
    x: 0,
    y: 0,
    width: OUTPUT_WIDTH,
    height: OUTPUT_HEIGHT,
  };
  // A plane one percent inside the output: it leaves a little headroom, so the margin matters.
  const NEAR_FULL: PlaneRect = {
    x: OUTPUT_WIDTH * 0.005,
    y: OUTPUT_HEIGHT * 0.005,
    width: OUTPUT_WIDTH * 0.99,
    height: OUTPUT_HEIGHT * 0.99,
  };
  const SETTINGS = { yaw: 30, pitch: 20 };

  it('is the identity for a flat pose', () => {
    const projection = buildProjectView3DProjection(
      { yaw: 0, pitch: 0 },
      FULL_BLEED,
      OUTPUT_WIDTH,
      OUTPUT_HEIGHT,
    );
    expect(projection.scale).toBe(1);
    expect(isIdentityProjection(projection)).toBe(true);
    expectPoint(projectPoint(projection, 0, 0), { x: 0, y: 0 });
    expectPoint(
      projectPoint(projection, OUTPUT_WIDTH, OUTPUT_HEIGHT),
      { x: OUTPUT_WIDTH, y: OUTPUT_HEIGHT },
    );
  });

  it('does not inset a flat plane that leaves headroom', () => {
    const projection = buildProjectView3DProjection(
      { yaw: 0, pitch: 0 },
      PLANE,
      OUTPUT_WIDTH,
      OUTPUT_HEIGHT,
    );
    expect(projection.scale).toBe(1);
    expect(isIdentityProjection(projection)).toBe(true);
    expectPoint(projectPoint(projection, PLANE.x, PLANE.y), {
      x: PLANE.x,
      y: PLANE.y,
    });
  });

  it('limits perspective expansion without insetting the flat plane', () => {
    const withMargin = buildProjectView3DProjection(
      SETTINGS,
      NEAR_FULL,
      OUTPUT_WIDTH,
      OUTPUT_HEIGHT,
    );
    const flush = buildView3DProjection(
      NEAR_FULL,
      SETTINGS.yaw,
      SETTINGS.pitch,
      OUTPUT_WIDTH,
      OUTPUT_HEIGHT,
    );
    expect(withMargin.scale).toBeGreaterThan(0);
    expect(withMargin.scale).toBeLessThan(1);
    expect(withMargin.scale).toBeLessThan(flush.scale);
    // The flat reference is still the exact identity.
    expect(
      buildProjectView3DProjection(
        { yaw: 0, pitch: 0 },
        NEAR_FULL,
        OUTPUT_WIDTH,
        OUTPUT_HEIGHT,
      ).scale,
    ).toBe(1);
  });

  it('never lets a full-bleed plane start at a fit value below 1', () => {
    const margin = Math.min(OUTPUT_WIDTH, OUTPUT_HEIGHT) * PROJECT_VIEW3D_MARGIN_FRACTION;
    const flat = buildProjectView3DProjection(
      { yaw: 0, pitch: 0 },
      FULL_BLEED,
      OUTPUT_WIDTH,
      OUTPUT_HEIGHT,
    );
    expect(flat.scale).toBe(1);

    const firstStep = buildProjectView3DProjection(
      { yaw: -DEFAULT_VIEW3D_YAW * 1e-4, pitch: DEFAULT_VIEW3D_PITCH * 1e-4 },
      FULL_BLEED,
      OUTPUT_WIDTH,
      OUTPUT_HEIGHT,
    );
    // The old bug applied the margin to the flat plane and started near 0.96.
    expect(firstStep.scale).toBeGreaterThan(0.9999);
    expect(firstStep.scale).toBeLessThanOrEqual(1);

    let previous = firstStep.scale;
    for (const fraction of [0.01, 0.1, 0.3, 0.6, 1]) {
      const projection = buildProjectView3DProjection(
        { yaw: DEFAULT_VIEW3D_YAW * fraction, pitch: DEFAULT_VIEW3D_PITCH * fraction },
        FULL_BLEED,
        OUTPUT_WIDTH,
        OUTPUT_HEIGHT,
      );
      expect(projection.scale).toBeLessThanOrEqual(previous + 1e-9);
      previous = projection.scale;
    }
    expect(previous).toBeLessThan(firstStep.scale);
    expect(margin).toBeGreaterThan(0);
  });

  it('moves the window by less than one pixel for a one millisecond step at the start', () => {
    for (const plane of [FULL_BLEED, { x: 320, y: 180, width: 512, height: 288 }]) {
      const flat = buildProjectView3DProjection(
        { yaw: 0, pitch: 0 },
        plane,
        OUTPUT_WIDTH,
        OUTPUT_HEIGHT,
      );
      const step = buildProjectView3DProjection(
        { yaw: DEFAULT_VIEW3D_YAW * 1e-4, pitch: DEFAULT_VIEW3D_PITCH * 1e-4 },
        plane,
        OUTPUT_WIDTH,
        OUTPUT_HEIGHT,
      );
      for (let index = 0; index < 4; index += 1) {
        const dx = step.corners[index].x - flat.corners[index].x;
        const dy = step.corners[index].y - flat.corners[index].y;
        expect(Math.hypot(dx, dy)).toBeLessThan(1);
      }
    }
  });

  it('lets an explicit margin override the default', () => {
    const explicit = buildProjectView3DProjection(
      SETTINGS,
      NEAR_FULL,
      OUTPUT_WIDTH,
      OUTPUT_HEIGHT,
      { margin: 0 },
    );
    const flush = buildView3DProjection(
      NEAR_FULL,
      SETTINGS.yaw,
      SETTINGS.pitch,
      OUTPUT_WIDTH,
      OUTPUT_HEIGHT,
    );
    const withDefault = buildProjectView3DProjection(
      SETTINGS,
      NEAR_FULL,
      OUTPUT_WIDTH,
      OUTPUT_HEIGHT,
    );
    expect(explicit.scale).toBeCloseTo(flush.scale, 6);
    expect(explicit.scale).toBeGreaterThan(withDefault.scale);
  });
});

describe('planProjectedStrips', () => {
  const LAYER_WIDTH = 900;
  const LAYER_HEIGHT = 500;

  function projectionAt(yaw: number, pitch: number) {
    return buildView3DProjection(
      { x: 0, y: 0, width: LAYER_WIDTH, height: LAYER_HEIGHT },
      yaw,
      pitch,
      OUTPUT_WIDTH,
      OUTPUT_HEIGHT,
    );
  }

  /** Ray-casting point-in-polygon test for a convex quad. */
  function pointInPolygon(point: { x: number; y: number }, polygon: { x: number; y: number }[]) {
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
      const a = polygon[i];
      const b = polygon[j];
      const intersects =
        a.y > point.y !== b.y > point.y &&
        point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x;
      if (intersects) inside = !inside;
    }
    return inside;
  }

  it('clips each strip to the projection of its sampled source rectangle', () => {
    const projection = projectionAt(22, -12);
    const plan = planProjectedStrips(projection, LAYER_WIDTH, LAYER_HEIGHT, 40);
    expect(plan.length).toBe(40);
    for (const strip of plan) {
      const { source, clip } = strip;
      expectPoint(clip[0], projectPoint(projection, source.x, source.y));
      expectPoint(clip[1], projectPoint(projection, source.x + source.width, source.y));
      expectPoint(
        clip[2],
        projectPoint(projection, source.x + source.width, source.y + source.height),
      );
      expectPoint(clip[3], projectPoint(projection, source.x, source.y + source.height));
    }
  });

  it('overlaps adjacent clip quads across the halo and keeps the outer edges exact', () => {
    const projection = projectionAt(22, -12);
    const plan = planProjectedStrips(projection, LAYER_WIDTH, LAYER_HEIGHT, 40);
    // The first and last clip quads follow the exact outer source edges.
    expectPoint(plan[0].clip[0], projectPoint(projection, 0, 0));
    expectPoint(plan[0].clip[3], projectPoint(projection, 0, LAYER_HEIGHT));
    const last = plan[plan.length - 1];
    expectPoint(
      last.clip[1],
      projectPoint(projection, LAYER_WIDTH, 0),
    );
    expectPoint(
      last.clip[2],
      projectPoint(projection, LAYER_WIDTH, LAYER_HEIGHT),
    );

    for (let index = 1; index < plan.length; index += 1) {
      const previous = plan[index - 1].source;
      const current = plan[index].source;
      const previousRight = previous.x + previous.width;
      // The source rects overlap by the halo.
      expect(current.x).toBeLessThan(previousRight);
      // A point in the overlap lands inside both projected clip quads.
      const overlapX = (current.x + previousRight) / 2;
      const overlapPoint = projectPoint(projection, overlapX, LAYER_HEIGHT / 2);
      expect(pointInPolygon(overlapPoint, plan[index - 1].clip)).toBe(true);
      expect(pointInPolygon(overlapPoint, plan[index].clip)).toBe(true);
    }
  });

  it('covers every output point whose preimage lies on the layer', () => {
    const poses: Array<[number, number]> = [
      [0, 0],
      [-8, 4],
      [-22, 12],
      [30, -20],
      [-8, 0],
      [0, 12],
    ];
    for (const [yaw, pitch] of poses) {
      const projection = projectionAt(yaw, pitch);
      const plan = planProjectedStrips(projection, LAYER_WIDTH, LAYER_HEIGHT, 40);
      const uncovered: Array<{ x: number; y: number }> = [];
      for (let oy = 0; oy <= OUTPUT_HEIGHT; oy += 4) {
        for (let ox = 0; ox <= OUTPUT_WIDTH; ox += 4) {
          const preimage = unprojectPoint(projection, ox, oy);
          // Only points whose preimage is on the prepared layer must be covered.
          if (preimage.x < 0 || preimage.x > LAYER_WIDTH) continue;
          if (preimage.y < 0 || preimage.y > LAYER_HEIGHT) continue;
          const covered = plan.some(
            (strip) =>
              preimage.x >= strip.source.x &&
              preimage.x <= strip.source.x + strip.source.width &&
              pointInPolygon({ x: ox, y: oy }, strip.clip),
          );
          if (!covered) uncovered.push({ x: ox, y: oy });
        }
      }
      expect(uncovered, `pose ${yaw}/${pitch}`).toHaveLength(0);
    }
  });

  it('maps the sampled source rect through the affine transform', () => {
    const projection = projectionAt(14, 6);
    const plan = planProjectedStrips(projection, LAYER_WIDTH, LAYER_HEIGHT, 20);
    const strip = plan[5];
    const [a, b, c, d, e, f] = strip.affine;
    const mapped = {
      x: a * strip.source.x + c * strip.source.y + e,
      y: b * strip.source.x + d * strip.source.y + f,
    };
    const expected = projectPoint(projection, strip.source.x, strip.source.y);
    expectPoint(mapped, expected);
  });
});
