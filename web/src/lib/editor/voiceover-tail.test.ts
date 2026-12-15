import { describe, expect, it } from 'vitest';
import { buildTimeMap } from './time';
import { IMPLICIT_VOICEOVER_FREEZE_ID, withVoiceoverTail } from './voiceover-tail';
import type { TakeProject } from '../types';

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
    time: { holds: [], speeds: [], placeholders: [], cutouts: [] },
    ...overrides,
  };
}

function voice(startMs: number, durationMs: number, id = `v-${startMs}`) {
  return {
    id,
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
    endMs: startMs + durationMs,
    voiceover: true,
    voiceDurationMs: durationMs,
    voiceKey: 'key',
  };
}

describe('withVoiceoverTail', () => {
  it('adds an implicit freeze when a line ends 1 s after the video', () => {
    const source = project({ annotations: [voice(3000, 3000)] });
    const result = withVoiceoverTail(source, 5000);
    expect(result.extended).toBe(true);
    expect(result.durationMs).toBe(6000);
    expect(result.project.trim.endMs).toBe(6000);
    const hold = result.project.time.holds.find((item) => item.id === IMPLICIT_VOICEOVER_FREEZE_ID);
    expect(hold).toMatchObject({ atMs: 5000, durationMs: 1000 });
    // The stored project must not gain a hold.
    expect(source.time.holds).toHaveLength(0);
  });

  it('extends to the latest of several lines', () => {
    const source = project({ annotations: [voice(1000, 2000, 'a'), voice(2000, 5000, 'b')] });
    const result = withVoiceoverTail(source, 5000);
    expect(result.durationMs).toBe(7000);
    expect(result.project.trim.endMs).toBe(7000);
  });

  it('adds no tail when every line fits', () => {
    const source = project({ annotations: [voice(1000, 2000)] });
    const result = withVoiceoverTail(source, 5000);
    expect(result.extended).toBe(false);
    expect(result.durationMs).toBe(5000);
    expect(result.project.time.holds).toHaveLength(0);
  });

  it('preserves a trim start offset', () => {
    const source = project({ trim: { startMs: 1000, endMs: 0 }, annotations: [voice(3000, 3000)] });
    const result = withVoiceoverTail(source, 5000);
    expect(result.project.trim.startMs).toBe(1000);
    expect(result.durationMs).toBe(6000);
  });

  it('ignores a line outside the trim range', () => {
    const source = project({ trim: { startMs: 0, endMs: 2000 }, annotations: [voice(3000, 3000)] });
    const result = withVoiceoverTail(source, 5000);
    expect(result.extended).toBe(false);
  });

  it('applies an insert at exactly the source duration', () => {
    const source = project({
      time: {
        holds: [{ id: 'h', atMs: 5000, durationMs: 1000 }],
        speeds: [],
        placeholders: [],
        cutouts: [],
      },
    });
    const map = buildTimeMap(source, 5000);
    expect(map.outputDurationMs).toBe(6000);
    expect(map.holds[0]).toMatchObject({ outStartMs: 5000, outEndMs: 6000 });
  });

  it('works for the composition edit layer (same helper)', () => {
    const edit = project({ annotations: [voice(3000, 3000)] });
    const result = withVoiceoverTail(edit, 5000);
    expect(result.durationMs).toBe(6000);
  });
});
