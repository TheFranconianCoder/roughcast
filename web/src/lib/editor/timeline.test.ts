import { describe, expect, it } from 'vitest';
import { normalizeProject } from '../project';
import { buildTimeMap } from './time';
import { annotationLabel, packTimeline } from './timeline';

describe('packTimeline', () => {
  it('stacks overlapping items so none disappear', () => {
    const project = normalizeProject(
      {
        zoom: [{ id: 'z1', startMs: 0, endMs: 5000, scale: 1.3, x: 0.5, y: 0.5 }],
        annotations: [
          { id: 'a1', type: 'text', text: 'Hello', startMs: 0, endMs: 5000 },
          { id: 'a2', type: 'rect', startMs: 0, endMs: 5000 },
        ],
      },
      5000,
    );
    const packed = packTimeline(project);
    expect(packed.entries).toHaveLength(3);
    expect(packed.rows).toBe(3);
    expect(new Set(packed.entries.map((entry) => entry.row)).size).toBe(3);
  });

  it('reuses a lane when the previous item has ended', () => {
    const project = normalizeProject(
      {
        annotations: [
          { id: 'a1', type: 'text', text: 'One', startMs: 0, endMs: 1000 },
          { id: 'a2', type: 'text', text: 'Two', startMs: 1000, endMs: 2000 },
          { id: 'a3', type: 'text', text: 'Three', startMs: 500, endMs: 1500 },
        ],
      },
      3000,
    );
    const packed = packTimeline(project);
    expect(packed.rows).toBe(2);
    expect(packed.entries.filter((entry) => entry.row === 0)).toHaveLength(2);
  });

  it('labels text and shapes for the side list', () => {
    expect(annotationLabel({ type: 'text', text: 'A long annotation text', id: 'x', startMs: 0, endMs: 1, x: 0, y: 0, font: 'Inter', size: 1, color: '#fff', enter: 'rise', stagger: false, background: false, align: 'left' })).toBe('A long annotation text');
    expect(annotationLabel({ type: 'ring', id: 'r', startMs: 0, endMs: 1, x: 0, y: 0, radius: 1, color: '#fff', width: 1 })).toBe('Click ring');
    expect(annotationLabel({ type: 'text', text: 'Spoken line', id: 'v', startMs: 0, endMs: 1, x: 0, y: 0, font: 'Inter', size: 1, color: '#fff', enter: 'rise', stagger: false, background: false, align: 'left', voiceover: true, visible: false })).toBe('Voice: Spoken line');
    expect(annotationLabel({ type: 'redact', id: 'd', startMs: 0, endMs: 1, shape: 'rect', effect: 'pixelate', x1: 0, y1: 0, x2: 1, y2: 1, strength: 0.02, softness: 0.01 })).toBe('Pixel area');
    expect(annotationLabel({ type: 'highlight', id: 'h', startMs: 0, endMs: 1, x1: 0, y1: 0, x2: 1, y2: 1, color: '#ffe066', opacity: 0.35 })).toBe('Highlighter');
  });

  it('adds placeholders and cut outs to the timeline', () => {
    const project = normalizeProject(
      {
        time: {
          holds: [],
          speeds: [],
          placeholders: [{ id: 'p', atMs: 2000, durationMs: 1500 }],
          cutouts: [{ id: 'c', startMs: 4000, endMs: 5000 }],
        },
      },
      5000,
    );
    const map = buildTimeMap(project, 5000);
    const packed = packTimeline(project, map);
    const placeholder = packed.entries.find((entry) => entry.kind === 'placeholder');
    const cutout = packed.entries.find((entry) => entry.kind === 'cutout');
    expect(placeholder?.label).toBe('Placeholder 1.5s');
    expect(placeholder?.startMs).toBeCloseTo(2000, 0);
    expect(cutout?.label).toBe('Cut 1.0s');
    expect(cutout?.startMs).toBeCloseTo(4000, 0);
  });

  it('includes freezes and speed ranges at their output positions', () => {
    const project = normalizeProject(
      {
        time: {
          holds: [{ id: 'h', atMs: 1000, durationMs: 2000 }],
          speeds: [{ id: 's', startMs: 2000, endMs: 4000, speed: 2, rampMs: 0 }],
        },
      },
      5000,
    );
    const map = buildTimeMap(project, 5000);
    const packed = packTimeline(project, map);
    const hold = packed.entries.find((entry) => entry.kind === 'hold');
    const speed = packed.entries.find((entry) => entry.kind === 'speed');
    expect(hold?.startMs).toBeCloseTo(1000, 0);
    expect(hold?.endMs).toBeCloseTo(3000, 0);
    expect(speed?.startMs).toBeCloseTo(4000, 0);
    expect(speed?.endMs).toBeCloseTo(5000, 0);
  });
});
