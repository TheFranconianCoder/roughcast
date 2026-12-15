import { describe, expect, it } from 'vitest';
import { buildTimeMap } from './editor/time';
import {
  activeView3D,
  activeZoom,
  croppedAspect,
  DEFAULT_ENTER_MS,
  DEFAULT_EXIT_MS,
  DEFAULT_VIEW3D_PITCH,
  DEFAULT_VIEW3D_YAW,
  DEFAULT_ZOOM_RAMP_MS,
  defaultFrame,
  defaultProject,
  effectiveEnd,
  effectiveStart,
  normalizeProject,
  outputDimensions,
  resolveLinks,
  slugify,
} from './project';

describe('normalizeProject', () => {
  it('fills defaults and clamps a project to the take duration', () => {
    const project = normalizeProject(
      {
        trim: { startMs: -100, endMs: 99999 },
        zoom: [{ id: 'z', startMs: 100, endMs: 900, scale: 9, x: 2, y: -1 }],
        annotations: [
          { id: 't', type: 'text', text: 'Hello', startMs: 100, endMs: 200, size: 4, x: 2 },
        ],
      },
      5000,
    );

    expect(project.trim).toEqual({ startMs: 0, endMs: 5000 });
    expect(project.zoom[0].scale).toBe(3);
    expect(project.zoom[0].x).toBe(1);
    expect(project.zoom[0].y).toBe(0);
    expect(project.annotations[0].type).toBe('text');
    if (project.annotations[0].type === 'text') {
      expect(project.annotations[0].text).toBe('Hello');
      expect(project.annotations[0].size).toBe(0.3);
    }
  });

  it('drops items with no duration and keeps a default when the raw value is broken', () => {
    const project = normalizeProject({ zoom: 'nope', annotations: [{ type: 'unknown' }] }, 0);
    expect(project.zoom).toEqual([]);
    expect(project.annotations).toEqual([]);
    expect(normalizeProject(null, 4000).trim.endMs).toBe(4000);
  });

  it('normalizes invisible voiceover text', () => {
    const project = normalizeProject(
      {
        annotations: [
          {
            id: 'voice',
            type: 'text',
            text: 'Spoken only',
            startMs: 0,
            endMs: 1000,
            voiceover: true,
            visible: false,
            voice: 'en-us',
            voiceRate: 9,
            voiceVolume: -1,
            voiceKey: 'abc',
            voiceDurationMs: 1234,
          },
        ],
      },
      5000,
    );
    const annotation = project.annotations[0];
    expect(annotation.type).toBe('text');
    if (annotation.type === 'text') {
      expect(annotation.voiceover).toBe(true);
      expect(annotation.visible).toBe(false);
      expect(annotation.voiceRate).toBe(2);
      expect(annotation.voiceVolume).toBe(0);
      expect(annotation.voiceKey).toBe('abc');
      expect(annotation.voiceDurationMs).toBe(1234);
    }
    expect(normalizeProject({ annotations: [{ id: 'plain', type: 'text', text: 'Hi', startMs: 0, endMs: 1000 }] }, 5000).annotations[0]).toMatchObject({
      voiceover: false,
      visible: true,
      voiceRate: 1,
      voiceVolume: 1,
    });
  });

  it('does not clamp a generated voiceover end to the timeline', () => {
    const project = normalizeProject(
      {
        annotations: [
          {
            id: 'voice',
            type: 'text',
            text: 'Overhang',
            startMs: 1000,
            endMs: 4000,
            voiceover: true,
            voiceDurationMs: 8000,
          },
        ],
      },
      5000,
    );
    expect(project.annotations[0].startMs).toBe(1000);
    expect(project.annotations[0].endMs).toBe(9000);
  });

  it('falls back to an automatic frame aspect for unknown values', () => {
    const project = normalizeProject({ frame: { enabled: true, aspect: 'banana' } }, 4000);
    expect(project.frame.aspect).toBe('auto');
    expect(normalizeProject({ frame: { enabled: true, aspect: '4:3' } }, 4000).frame.aspect).toBe(
      '4:3',
    );
  });

  it('extends the output timeline for freezes and clamps overlays to it', () => {
    const project = normalizeProject(
      {
        time: { holds: [{ id: 'h', atMs: 1000, durationMs: 2000 }], speeds: [] },
        annotations: [{ id: 'a', type: 'text', text: 'Hello', startMs: 3500, endMs: 9000 }],
      },
      5000,
    );
    expect(project.time.holds).toHaveLength(1);
    expect(project.trim.endMs).toBe(7000);
    expect(project.annotations[0].endMs).toBe(7000);
  });

  it('normalizes speed ranges', () => {
    const project = normalizeProject(
      {
        time: {
          holds: [],
          speeds: [{ id: 's', startMs: 100, endMs: 2000, speed: 50, rampMs: 9000 }],
        },
      },
      5000,
    );
    expect(project.time.speeds[0]).toMatchObject({ speed: 10, rampMs: 4000 });
  });

  it('clamps speed ranges to 0.1×–10×', () => {
    const project = normalizeProject(
      {
        time: {
          holds: [],
          speeds: [
            { id: 'slow', startMs: 0, endMs: 1000, speed: 0.01, rampMs: 0 },
            { id: 'fast', startMs: 2000, endMs: 3000, speed: 50, rampMs: 0 },
          ],
        },
      },
      5000,
    );
    expect(project.time.speeds.map((segment) => segment.speed)).toEqual([0.1, 10]);
  });

  it('normalizes redaction areas', () => {
    const project = normalizeProject(
      {
        annotations: [
          {
            id: 'r',
            type: 'redact',
            startMs: 0,
            endMs: 1000,
            shape: 'ellipse',
            effect: 'pixelate',
            x1: -1,
            y1: 2,
            x2: 3,
            y2: -4,
            strength: 9,
            softness: -1,
          },
        ],
      },
      5000,
    );
    const annotation = project.annotations[0];
    expect(annotation.type).toBe('redact');
    if (annotation.type === 'redact') {
      expect(annotation.shape).toBe('ellipse');
      expect(annotation.effect).toBe('pixelate');
      expect(annotation.x1).toBe(0);
      expect(annotation.y1).toBe(1);
      expect(annotation.strength).toBe(0.08);
      expect(annotation.softness).toBe(0);
    }
  });

  it('normalizes highlighter annotations', () => {
    const project = normalizeProject(
      {
        annotations: [
          {
            id: 'h',
            type: 'highlight',
            startMs: 0,
            endMs: 1000,
            x1: -1,
            y1: 2,
            x2: 3,
            y2: -4,
            color: '#123456',
            opacity: 9,
          },
        ],
      },
      5000,
    );
    const annotation = project.annotations[0];
    expect(annotation.type).toBe('highlight');
    if (annotation.type === 'highlight') {
      expect(annotation.color).toBe('#123456');
      expect(annotation.opacity).toBe(0.9);
      expect(annotation.x1).toBe(0);
      expect(annotation.y1).toBe(1);
    }
  });

  it('keeps the timeline and trim unchanged when cut outs are export markers', () => {
    const project = normalizeProject(
      {
        trim: { startMs: 0, endMs: 4000 },
        time: {
          holds: [],
          speeds: [],
          placeholders: [],
          cutouts: [{ id: 'c', startMs: 2000, endMs: 3000 }],
        },
      },
      5000,
    );
    expect(project.trim.endMs).toBe(4000);
    expect(project.time.cutouts[0]).toMatchObject({ startMs: 2000, endMs: 3000 });
    expect(buildTimeMap(project, 5000).outputDurationMs).toBe(5000);
  });

  it('normalizes timing placeholders and cutouts', () => {
    const project = normalizeProject(
      {
        time: {
          holds: [],
          speeds: [],
          placeholders: [{ id: 'p', atMs: 9000, durationMs: 9 }],
          cutouts: [{ id: 'c', startMs: 4000, endMs: 4500 }],
        },
      },
      5000,
    );
    expect(project.time.placeholders[0]).toMatchObject({ atMs: 5000, durationMs: 100 });
    expect(project.time.cutouts[0]).toMatchObject({ startMs: 4000, endMs: 4500 });
  });

  it('drops legacy spatial placeholder annotations', () => {
    const project = normalizeProject(
      {
        annotations: [
          { id: 'p', type: 'placeholder', startMs: 0, endMs: 1000, x1: 0, y1: 0, x2: 1, y2: 1 },
          { id: 'c', type: 'cutout', startMs: 0, endMs: 1000, x1: 0, y1: 0, x2: 1, y2: 1 },
        ],
      },
      5000,
    );
    expect(project.annotations).toHaveLength(0);
  });
});

describe('animation timing', () => {
  it('uses calm defaults for every new effect', () => {
    const project = normalizeProject(
      {
        zoom: [{ id: 'z', startMs: 0, endMs: 2000, scale: 1.5, x: 0.5, y: 0.5 }],
        annotations: [{ id: 'a', type: 'text', text: 'Hi', startMs: 0, endMs: 2000 }],
      },
      5000,
    );
    expect(project.annotations[0]).toMatchObject({
      enterMs: DEFAULT_ENTER_MS,
      exitMs: DEFAULT_EXIT_MS,
      staggerMs: 0,
    });
    expect(project.zoom[0].rampMs).toBe(DEFAULT_ZOOM_RAMP_MS);
    expect(DEFAULT_ENTER_MS).toBeGreaterThan(420);
    expect(DEFAULT_EXIT_MS).toBeGreaterThan(240);
  });

  it('clamps per-element animation durations', () => {
    const project = normalizeProject(
      {
        annotations: [
          {
            id: 'a',
            type: 'text',
            text: 'Hi',
            startMs: 0,
            endMs: 2000,
            enterMs: 1,
            exitMs: 99999,
            staggerMs: 99999,
          },
        ],
      },
      5000,
    );
    expect(project.annotations[0].enterMs).toBe(80);
    expect(project.annotations[0].exitMs).toBe(4000);
    expect(project.annotations[0]).toMatchObject({ staggerMs: 4000 });
  });
});

describe('edge links', () => {
  const linkedProject = () =>
    normalizeProject(
      {
        annotations: [
          { id: 'a', type: 'text', text: 'A', startMs: 1000, endMs: 3000 },
          { id: 'b', type: 'text', text: 'B', startMs: 4000, endMs: 6000 },
        ],
        links: [
          { id: 'l1', followerId: 'b', followerEdge: 'start', targetId: 'a', targetEdge: 'start' },
        ],
      },
      8000,
    );

  it('aligns a follower start on load and keeps its length', () => {
    const project = linkedProject();
    const follower = project.annotations.find((annotation) => annotation.id === 'b');
    expect(follower?.startMs).toBe(1000);
    expect(follower?.endMs).toBe(3000);
  });

  it('follows the reference when it moves and keeps the length', () => {
    const project = linkedProject();
    const map = buildTimeMap({ time: project.time }, 8000);
    const moved = {
      ...project,
      annotations: project.annotations.map((annotation) =>
        annotation.id === 'a' ? { ...annotation, startMs: 2500, endMs: 4500 } : annotation,
      ),
    };
    const resolved = resolveLinks(moved, map);
    const follower = resolved.annotations.find((annotation) => annotation.id === 'b');
    expect(follower?.startMs).toBe(2500);
    expect(follower?.endMs).toBe(4500);
  });

  it('supports start-to-end and end-to-start links', () => {
    const project = normalizeProject(
      {
        annotations: [
          { id: 'a', type: 'text', text: 'A', startMs: 1000, endMs: 3000 },
          { id: 'b', type: 'text', text: 'B', startMs: 4000, endMs: 6000 },
          { id: 'c', type: 'text', text: 'C', startMs: 7000, endMs: 8000 },
          { id: 'd', type: 'text', text: 'D', startMs: 8500, endMs: 9000 },
        ],
        links: [
          { id: 'l1', followerId: 'b', followerEdge: 'start', targetId: 'a', targetEdge: 'end' },
          { id: 'l2', followerId: 'c', followerEdge: 'end', targetId: 'd', targetEdge: 'start' },
        ],
      },
      9500,
    );
    const b = project.annotations.find((annotation) => annotation.id === 'b');
    const c = project.annotations.find((annotation) => annotation.id === 'c');
    expect(b?.startMs).toBe(3000);
    expect(b?.endMs).toBe(5000);
    expect(c?.startMs).toBe(7000);
    expect(c?.endMs).toBe(8500);
  });

  it('never produces an inverted range when links conflict', () => {
    const project = normalizeProject(
      {
        annotations: [
          { id: 'a', type: 'text', text: 'A', startMs: 1000, endMs: 3000 },
          { id: 'b', type: 'text', text: 'B', startMs: 4000, endMs: 6000 },
          { id: 'c', type: 'text', text: 'C', startMs: 5000, endMs: 5500 },
        ],
        links: [
          { id: 'l1', followerId: 'b', followerEdge: 'start', targetId: 'c', targetEdge: 'start' },
          { id: 'l2', followerId: 'b', followerEdge: 'end', targetId: 'a', targetEdge: 'start' },
        ],
      },
      8000,
    );
    const b = project.annotations.find((annotation) => annotation.id === 'b');
    expect(b).toBeDefined();
    expect(b!.endMs - b!.startMs).toBeGreaterThanOrEqual(200);
    expect(b!.startMs).toBeLessThan(b!.endMs);
  });

  it('drops links whose target disappeared', () => {
    const project = linkedProject();
    const map = buildTimeMap({ time: project.time }, 8000);
    const removed = {
      ...project,
      annotations: project.annotations.filter((annotation) => annotation.id !== 'a'),
    };
    const resolved = resolveLinks(removed, map);
    expect(resolved.links).toEqual([]);
  });

  it('links a cutout to a speed range edge', () => {
    const project = normalizeProject(
      {
        time: {
          speeds: [{ id: 's', startMs: 1000, endMs: 3000, speed: 2, rampMs: 0 }],
          cutouts: [{ id: 'c', startMs: 100, endMs: 900 }],
        },
        links: [
          { id: 'l', followerId: 'c', followerEdge: 'start', targetId: 's', targetEdge: 'start' },
        ],
      },
      5000,
    );
    const map = buildTimeMap({ time: project.time }, 5000);
    expect(project.time.cutouts[0].startMs).toBe(map.speeds[0].outStartMs);
    expect(project.time.cutouts[0].endMs - project.time.cutouts[0].startMs).toBe(800);
  });
});

describe('activeZoom', () => {
  it('ramps into and out of a segment', () => {
    const project = normalizeProject(
      {
        zoom: [{ id: 'z', startMs: 1000, endMs: 3000, scale: 2, x: 0.2, y: 0.8, ease: 'linear' }],
      },
      5000,
    );
    expect(activeZoom(project, 0)).toEqual({ scale: 1, x: 0.5, y: 0.5 });
    const mid = activeZoom(project, 2000);
    expect(mid.scale).toBeCloseTo(2);
    expect(mid.x).toBeCloseTo(0.2);
    expect(mid.y).toBeCloseTo(0.8);
    const edge = activeZoom(project, 1050);
    expect(edge.scale).toBeGreaterThan(1);
    expect(edge.scale).toBeLessThan(2);
  });

  it('cross-fades overlapping segments instead of snapping', () => {
    const project = normalizeProject(
      {
        zoom: [
          {
            id: 'a',
            startMs: 0,
            endMs: 4000,
            scale: 1.4,
            x: 0.4,
            y: 0.4,
            rampMs: 200,
            ease: 'linear',
          },
          {
            id: 'b',
            startMs: 1000,
            endMs: 3000,
            scale: 2,
            x: 0.6,
            y: 0.6,
            rampMs: 200,
            ease: 'linear',
          },
        ],
      },
      5000,
    );
    // At the newer range's start the older state is still on screen.
    const atStart = activeZoom(project, 1000);
    expect(atStart.scale).toBeCloseTo(1.4);
    expect(atStart.x).toBeCloseTo(0.4);
    expect(atStart.y).toBeCloseTo(0.4);

    // During the enter ramp it blends from the older state toward the newer target.
    const entering = activeZoom(project, 1100);
    expect(entering.scale).toBeGreaterThan(1.4);
    expect(entering.scale).toBeLessThan(2);
    expect(entering.scale).toBeCloseTo(1.7);

    // After the ramp it holds the newer target.
    const held = activeZoom(project, 2000);
    expect(held.scale).toBeCloseTo(2);
    expect(held.x).toBeCloseTo(0.6);
    expect(held.y).toBeCloseTo(0.6);

    // On the exit it hands back to the older state.
    expect(activeZoom(project, 2900).scale).toBeCloseTo(1.7);
    expect(activeZoom(project, 3000).scale).toBeCloseTo(1.4);
  });
});

describe('trim helpers', () => {
  it('treats zero as the end of the take', () => {
    const project = defaultProject();
    expect(effectiveStart(project, 8000)).toBe(0);
    expect(effectiveEnd(project, 8000)).toBe(8000);
  });
});

describe('outputDimensions', () => {
  it('keeps an even 1080p frame for widescreen input', () => {
    expect(outputDimensions({ width: 2560, height: 1440 }, '1080p')).toEqual({
      width: 1920,
      height: 1080,
    });
  });

  it('preserves a portrait aspect', () => {
    const size = outputDimensions({ width: 1080, height: 1920 }, '1080p');
    expect(size.width % 2).toBe(0);
    expect(size.height % 2).toBe(0);
    expect(size.width / size.height).toBeCloseTo(1080 / 1920, 1);
  });

  it('keeps a square source square instead of forcing 16:9', () => {
    expect(outputDimensions({ width: 1000, height: 1000 }, '1080p')).toEqual({
      width: 1080,
      height: 1080,
    });
    expect(outputDimensions({ width: 1000, height: 1000 }, 'native')).toEqual({
      width: 1000,
      height: 1000,
    });
  });

  it('defaults the window radius to about 5px at 1080p', () => {
    expect(Math.round(defaultFrame().radius * 1080)).toBe(5);
  });

  it('uses the native dimensions when asked', () => {
    expect(outputDimensions({ width: 2561, height: 1441 }, 'native')).toEqual({
      width: 2560,
      height: 1440,
    });
  });

  it('follows the cropped aspect', () => {
    expect(croppedAspect({ width: 1920, height: 1080 }, { top: 0.1, right: 0, bottom: 0.1, left: 0 })).toBeCloseTo(1920 / 864, 5);
    expect(
      outputDimensions(
        { width: 1920, height: 1080 },
        '1080p',
        { top: 0.1, right: 0, bottom: 0.1, left: 0 },
      ),
    ).toEqual({ width: 1920, height: 864 });
    expect(
      outputDimensions(
        { width: 1920, height: 1080 },
        'native',
        { top: 0, right: 0.1, bottom: 0, left: 0.1 },
      ),
    ).toEqual({ width: 1536, height: 1080 });
  });

  it('uses the frame aspect for the outer canvas', () => {
    const crop = { top: 0.1, right: 0, bottom: 0.1, left: 0 };
    const frame = { ...defaultFrame(), enabled: true, aspect: '16:9' as const };
    expect(outputDimensions({ width: 1920, height: 1080 }, '1080p', crop, frame)).toEqual({
      width: 1920,
      height: 1080,
    });
    expect(outputDimensions({ width: 1920, height: 1080 }, 'native', crop, frame)).toEqual({
      width: 1920,
      height: 1080,
    });
    expect(
      outputDimensions(
        { width: 1920, height: 1080 },
        '1080p',
        crop,
        { ...frame, aspect: '9:16' },
      ),
    ).toEqual({ width: 608, height: 1080 });
  });

  it('ignores the frame aspect while the frame is disabled', () => {
    const crop = { top: 0.1, right: 0, bottom: 0.1, left: 0 };
    const frame = { ...defaultFrame(), enabled: false, aspect: '16:9' as const };
    expect(outputDimensions({ width: 1920, height: 1080 }, '1080p', crop, frame)).toEqual({
      width: 1920,
      height: 864,
    });
  });
});

describe('view3d annotations', () => {
  it('normalizes a view3d annotation and clamps its angles', () => {
    const project = normalizeProject(
      {
        annotations: [
          { id: 'v', type: 'view3d', startMs: 1000, endMs: 3000, yaw: 99, pitch: -99 },
        ],
      },
      5000,
    );
    expect(project.annotations[0]).toMatchObject({
      type: 'view3d',
      startMs: 1000,
      endMs: 3000,
      yaw: 30,
      pitch: -20,
    });
  });

  it('defaults missing angles to the gentle tilt', () => {
    const project = normalizeProject(
      { annotations: [{ id: 'v', type: 'view3d', startMs: 0, endMs: 1000 }] },
      5000,
    );
    expect(project.annotations[0]).toMatchObject({
      type: 'view3d',
      yaw: DEFAULT_VIEW3D_YAW,
      pitch: DEFAULT_VIEW3D_PITCH,
    });
    expect(DEFAULT_VIEW3D_YAW).toBe(-8);
    expect(DEFAULT_VIEW3D_PITCH).toBe(4);
  });

  it('rejects non-finite angles and drops malformed entries', () => {
    const project = normalizeProject(
      {
        annotations: [
          {
            id: 'v',
            type: 'view3d',
            startMs: 0,
            endMs: 1000,
            yaw: Number.POSITIVE_INFINITY,
            pitch: Number.NaN,
          },
          { id: 'bad', type: 'view3d', startMs: 9000, endMs: 6000 },
        ],
      },
      5000,
    );
    expect(project.annotations).toHaveLength(1);
    expect(project.annotations[0]).toMatchObject({ yaw: -8, pitch: 4 });
  });

  it('ignores a legacy project-wide view3d field', () => {
    const project = normalizeProject({ view3d: { enabled: true, yaw: 20, pitch: 10 } }, 4000);
    expect(project).not.toHaveProperty('view3d');
    expect(project.annotations).toEqual([]);
  });
});

describe('activeView3D', () => {
  const tilted = (annotations: unknown[], durationMs = 8000) =>
    normalizeProject({ annotations }, durationMs);

  it('is inactive outside the annotation range', () => {
    const project = tilted([
      { id: 'v', type: 'view3d', startMs: 1000, endMs: 3000, yaw: 8, pitch: 4 },
    ]);
    expect(activeView3D(project, 0)).toBeNull();
    expect(activeView3D(project, 4000)).toBeNull();
  });

  it('reaches the full pose after the enter ramp and holds it', () => {
    const project = tilted([
      { id: 'v', type: 'view3d', startMs: 1000, endMs: 3000, yaw: 8, pitch: 4 },
    ]);
    expect(activeView3D(project, 2000)).toEqual({ yaw: 8, pitch: 4 });
  });

  it('ramps the angles in and out and is flat but active at the exact edges', () => {
    const project = tilted([
      {
        id: 'v',
        type: 'view3d',
        startMs: 1000,
        endMs: 3000,
        yaw: 8,
        pitch: 4,
        enterMs: 400,
        exitMs: 400,
      },
    ]);
    // The exact edges are active and flat: the renderer must keep the projected path there.
    expect(activeView3D(project, 1000)).toEqual({ yaw: 0, pitch: 0 });
    expect(activeView3D(project, 3000)).toEqual({ yaw: 0, pitch: 0 });
    const entering = activeView3D(project, 1200);
    expect(entering?.yaw).toBeCloseTo(4);
    expect(entering?.pitch).toBeCloseTo(2);
    const exiting = activeView3D(project, 2800);
    expect(exiting?.yaw).toBeCloseTo(4);
    expect(exiting?.pitch).toBeCloseTo(2);
  });

  it('cross-fades overlapping ranges and hands back on exit', () => {
    const overlap = tilted([
      {
        id: 'a',
        type: 'view3d',
        startMs: 0,
        endMs: 4000,
        yaw: 5,
        pitch: 2,
        enterMs: 400,
        exitMs: 400,
      },
      {
        id: 'b',
        type: 'view3d',
        startMs: 1000,
        endMs: 3000,
        yaw: 10,
        pitch: 6,
        enterMs: 400,
        exitMs: 400,
      },
    ]);
    // The newer range starts from the pose already on screen.
    expect(activeView3D(overlap, 1000)).toEqual({ yaw: 5, pitch: 2 });
    // Halfway through its enter ramp it blends between both poses.
    const entering = activeView3D(overlap, 1200);
    expect(entering?.yaw).toBeCloseTo(7.5);
    expect(entering?.pitch).toBeCloseTo(4);
    // It holds its own target.
    expect(activeView3D(overlap, 2000)).toEqual({ yaw: 10, pitch: 6 });
    // On the exit it returns to the older state.
    expect(activeView3D(overlap, 2800)?.yaw).toBeCloseTo(7.5);
    expect(activeView3D(overlap, 3000)).toEqual({ yaw: 5, pitch: 2 });
  });

  it('folds ranges in start order and stays stable on a tie', () => {
    const tie = tilted([
      { id: 'first', type: 'view3d', startMs: 1000, endMs: 3000, yaw: 5, pitch: 2 },
      { id: 'second', type: 'view3d', startMs: 1000, endMs: 3000, yaw: 12, pitch: 9 },
    ]);
    // Both are fully ramped at 2000, so the later array item is folded last.
    expect(activeView3D(tie, 2000)).toEqual({ yaw: 12, pitch: 9 });
  });

  it('returns the flat pose inside a zero-angle range', () => {
    const project = tilted([
      { id: 'v', type: 'view3d', startMs: 1000, endMs: 3000, yaw: 0, pitch: 0 },
    ]);
    expect(activeView3D(project, 2000)).toEqual({ yaw: 0, pitch: 0 });
  });

  it('stays independent from a zoom it overlaps', () => {
    const project = normalizeProject(
      {
        zoom: [{ id: 'z', startMs: 0, endMs: 4000, scale: 2, x: 0.2, y: 0.8 }],
        annotations: [
          { id: 'v', type: 'view3d', startMs: 0, endMs: 4000, yaw: 8, pitch: 4 },
        ],
      },
      5000,
    );
    expect(activeView3D(project, 2000)).toEqual({ yaw: 8, pitch: 4 });
    expect(activeZoom(project, 2000).scale).toBeCloseTo(2);
  });
});

describe('slugify', () => {
  it('produces a safe download name', () => {
    expect(slugify('Grüße aus Franken: Demo #1')).toBe('grusse-aus-franken-demo-1');
    expect(slugify('')).toBe('roughcast');
  });
});
