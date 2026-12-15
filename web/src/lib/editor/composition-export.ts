import {
  compositionAt,
  compositionSourceTime,
  type CompositionTimeline,
} from '../composition';
import type { TakeProject } from '../types';
import { renderCompositionTimelineFrame } from './composition-render';
import { isFrozenAt, sourceTimeAt, speedAtSource, type TimeMap } from './time';

export interface CompositionExportOptions {
  timeline: CompositionTimeline;
  videos: Record<string, HTMLVideoElement>;
  project: TakeProject;
  timeMap: TimeMap;
  startMs: number;
  endMs: number;
  width: number;
  height: number;
  paddingScale?: number;
  contentRect?: { x: number; y: number; width: number; height: number };
  fps: number;
  bitrate: number;
  onProgress: (progress: number) => void;
  signal?: AbortSignal;
}

function pickMime(): string {
  const candidates = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
  for (const candidate of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(candidate)) {
      return candidate;
    }
  }
  throw new Error('This browser cannot record WebM.');
}

function waitForSeek(video: HTMLVideoElement, seconds: number): Promise<void> {
  if (Math.abs(video.currentTime - seconds) < 0.001) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.clearTimeout(timeout);
      cleanup();
      resolve();
    };
    const fail = () => {
      if (done) return;
      done = true;
      window.clearTimeout(timeout);
      cleanup();
      reject(new Error('The composition could not be seeked.'));
    };
    const cleanup = () => {
      video.removeEventListener('seeked', finish);
      video.removeEventListener('error', fail);
    };
    const timeout = window.setTimeout(finish, 1800);
    video.addEventListener('seeked', finish, { once: true });
    video.addEventListener('error', fail, { once: true });
    video.currentTime = seconds;
  });
}

/**
 * Plays the composition in real time and records the same canvas the editor shows. The result is a
 * WebM blob; the local server finishes it as WebM or MP4 and applies the cut-out ranges.
 */
export async function exportCompositionWebM(
  options: CompositionExportOptions,
): Promise<Blob> {
  const {
    timeline,
    videos,
    project,
    timeMap,
    startMs,
    endMs,
    width,
    height,
    paddingScale = 1,
    contentRect,
    fps,
    bitrate,
    onProgress,
    signal,
  } = options;
  if (endMs <= startMs) throw new Error('The export range is empty.');

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(2, Math.round(width));
  canvas.height = Math.max(2, Math.round(height));
  canvas.style.position = 'fixed';
  canvas.style.left = '-10000px';
  canvas.style.top = '0';
  document.body.appendChild(canvas);
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) {
    canvas.remove();
    throw new Error('Could not create the export canvas.');
  }

  const stream = canvas.captureStream(fps);
  const track = stream.getVideoTracks()[0];
  if (track) track.contentHint = 'text';
  const mime = pickMime();
  const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: bitrate });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  };

  const previous = Object.entries(videos).map(([id, video]) => ({
    id,
    muted: video.muted,
    rate: video.playbackRate,
  }));
  const cleanup = () => {
    stream.getTracks().forEach((item) => item.stop());
    canvas.remove();
    for (const [id, video] of Object.entries(videos)) {
      video.pause();
      const saved = previous.find((item) => item.id === id);
      if (saved) {
        video.muted = saved.muted;
        video.playbackRate = saved.rate;
      }
    }
  };

  const pauseOthers = (keepId: string) => {
    for (const [id, video] of Object.entries(videos)) {
      if (id !== keepId && !video.paused) video.pause();
    }
  };

  try {
    for (const video of Object.values(videos)) {
      video.muted = true;
      video.playbackRate = 1;
    }
    const firstBase = sourceTimeAt(timeMap, startMs);
    const first = compositionAt(timeline, firstBase);
    if (first) {
      const video = videos[first.clip.id];
      if (video) {
        await waitForSeek(video, compositionSourceTime(first, firstBase) / 1000);
      }
    }
    renderCompositionTimelineFrame(
      ctx,
      project,
      timeline,
      videos,
      startMs,
      canvas.width,
      canvas.height,
      timeMap,
      paddingScale,
      contentRect,
    );
    onProgress(0);

    const stopped = new Promise<Blob>((resolve, reject) => {
      recorder.onstop = () => resolve(new Blob(chunks, { type: mime }));
      recorder.onerror = () => reject(new Error('The export recorder failed.'));
    });

    recorder.start(1000);
    const startedAt = performance.now();
    let lastMovement = startedAt;
    let lastActive = '';
    let lastTime = 0;
    let stalled = false;

    await new Promise<void>((resolve) => {
      const tick = () => {
        if (signal?.aborted) {
          resolve();
          return;
        }
        const now = performance.now();
        const outputMs = Math.min(endMs, startMs + (now - startedAt));
        const baseMs = sourceTimeAt(timeMap, outputMs);
        const item = compositionAt(timeline, baseMs);
        const held = isFrozenAt(timeMap, outputMs);
        if (item) {
          pauseOthers(item.clip.id);
          const video = videos[item.clip.id];
          if (video) {
            const target = compositionSourceTime(item, baseMs) / 1000;
            if (held) {
              if (!video.paused) video.pause();
              if (Math.abs(video.currentTime - target) > 0.04) video.currentTime = target;
            } else {
              const speed = Math.max(0.1, Math.min(10, speedAtSource(project, baseMs)));
              if (Math.abs(video.playbackRate - speed) > 0.01) video.playbackRate = speed;
              if (video.paused) video.play().catch(() => undefined);
              if (Math.abs(video.currentTime - target) > 0.2) video.currentTime = target;
            }
            if (item.clip.id !== lastActive) {
              lastActive = item.clip.id;
              lastTime = video.currentTime;
              lastMovement = now;
            } else if (Math.abs(video.currentTime - lastTime) > 0.002) {
              lastTime = video.currentTime;
              lastMovement = now;
            }
          }
        }

        renderCompositionTimelineFrame(
          ctx,
          project,
          timeline,
          videos,
          outputMs,
          canvas.width,
          canvas.height,
          timeMap,
          paddingScale,
          contentRect,
        );
        onProgress(Math.max(0, Math.min(1, (outputMs - startMs) / (endMs - startMs))));

        if (outputMs >= endMs - 0.5) {
          resolve();
          return;
        }
        if (!held && now - lastMovement > 4000) {
          stalled = true;
          resolve();
          return;
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });

    for (const video of Object.values(videos)) video.pause();
    recorder.stop();
    const blob = await stopped;
    if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
    if (stalled) {
      throw new Error('A composition clip stopped advancing. Keep the tab visible and try again.');
    }
    if (blob.size === 0) {
      throw new Error('The export produced no video frames. Keep the tab visible and try again.');
    }
    onProgress(1);
    return blob;
  } finally {
    cleanup();
  }
}
