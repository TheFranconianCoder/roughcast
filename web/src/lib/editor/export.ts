import { effectiveEnd, effectiveStart } from '../project';
import type { TakeProject } from '../types';
import { renderFrame } from './render';
import { isFrozenAt, sourceTimeAt, speedAtSource, type TimeMap } from './time';

export interface ExportOptions {
  video: HTMLVideoElement;
  project: TakeProject;
  durationMs: number;
  timeMap: TimeMap;
  width: number;
  height: number;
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

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function waitForSeek(video: HTMLVideoElement, time: number): Promise<void> {
  if (Math.abs(video.currentTime - time) < 0.001) return Promise.resolve();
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
      reject(new Error('The video could not be seeked.'));
    };
    const cleanup = () => {
      video.removeEventListener('seeked', finish);
      video.removeEventListener('error', fail);
    };
    const timeout = window.setTimeout(finish, 1800);
    video.addEventListener('seeked', finish, { once: true });
    video.addEventListener('error', fail, { once: true });
    video.currentTime = time;
  });
}

/** Renders the project in real time and records the canvas. */
export async function exportWebM(options: ExportOptions): Promise<Blob> {
  const { video, project, durationMs, timeMap, width, height, fps, bitrate, onProgress, signal } =
    options;
  const startMs = effectiveStart(project, durationMs);
  const endMs = effectiveEnd(project, durationMs);
  if (endMs <= startMs) throw new Error('The export range is empty.');

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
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
  if (track) {
    // Ask the encoder to favour text/line detail. Chrome uses this hint for screen-like content.
    track.contentHint = 'text';
  }
  const mime = pickMime();
  const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: bitrate });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  };

  const cleanup = () => {
    stream.getTracks().forEach((track) => track.stop());
    canvas.remove();
    video.pause();
  };

  const previousMuted = video.muted;
  const previousRate = video.playbackRate;
  video.muted = true;
  video.playbackRate = 1;

  try {
    const startSourceMs = sourceTimeAt(timeMap, startMs);
    await waitForSeek(video, startSourceMs / 1000);
    renderFrame(ctx, video, project, startMs, width, height, timeMap);
    onProgress(0);

    const stopped = new Promise<Blob>((resolve, reject) => {
      recorder.onstop = () => {
        resolve(new Blob(chunks, { type: mime }));
      };
      recorder.onerror = () => reject(new Error('The export recorder failed.'));
    });

    const syncVideo = (outputMs: number): boolean => {
      const sourceMs = sourceTimeAt(timeMap, outputMs);
      const held = isFrozenAt(timeMap, outputMs);
      if (held) {
        if (!video.paused) video.pause();
        if (Math.abs(video.currentTime * 1000 - sourceMs) > 40) {
          video.currentTime = sourceMs / 1000;
        }
        return true;
      }
      if (video.paused) video.play().catch(() => undefined);
      const speed = Math.max(0.1, Math.min(10, speedAtSource(project, sourceMs)));
      if (Math.abs(video.playbackRate - speed) > 0.01) video.playbackRate = speed;
      if (Math.abs(video.currentTime * 1000 - sourceMs) > 200) {
        video.currentTime = sourceMs / 1000;
      }
      return false;
    };

    syncVideo(startMs);
    recorder.start(1000);
    const heldAtStart = isFrozenAt(timeMap, startMs);
    const played = heldAtStart ? Promise.resolve() : video.play();
    played.catch(() => undefined);
    // A blocked play() must not hang the export UI; the stall detector below reports it.
    await Promise.race([played, delay(1200)]);

    let stalled = false;
    const startedAt = performance.now();
    let lastSource = video.currentTime;
    let lastMovement = startedAt;
    await new Promise<void>((resolve) => {
      const tick = () => {
        if (signal?.aborted) {
          resolve();
          return;
        }
        const now = performance.now();
        const outputMs = Math.min(endMs, startMs + (now - startedAt));
        const held = syncVideo(outputMs);
        renderFrame(ctx, video, project, outputMs, width, height, timeMap);
        onProgress(Math.max(0, Math.min(1, (outputMs - startMs) / (endMs - startMs))));

        if (held || Math.abs(video.currentTime - lastSource) > 0.002) {
          lastSource = video.currentTime;
          lastMovement = now;
        }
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

    video.pause();
    recorder.stop();
    const blob = await stopped;
    if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
    if (stalled) {
      throw new Error('The video stopped advancing. Keep the tab visible and try again.');
    }
    if (blob.size === 0) {
      throw new Error('The export produced no video frames. Keep the tab visible and try again.');
    }
    onProgress(1);
    return blob;
  } finally {
    video.muted = previousMuted;
    video.playbackRate = previousRate;
    cleanup();
  }
}
