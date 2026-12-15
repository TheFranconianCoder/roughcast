import {
  AppendOnlyStreamTarget,
  CanvasSource,
  Output,
  Quality,
  WebMOutputFormat,
  canEncodeVideo,
  type VideoCodec,
} from 'mediabunny';
import { api } from './api';
import type { CaptureEngine, CaptureEngineOption, RecorderSnapshot, Take } from './types';

export interface RecorderOptions {
  title?: string;
  fps: number;
  maxWidth: number;
  maxHeight: number;
  bitrate: number;
  engine?: CaptureEngineOption;
}

type Emit = (snapshot: RecorderSnapshot) => void;
type Done = (take: Take) => void;
type Failure = (message: string) => void;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function pickMime(): string {
  const candidates = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
  for (const candidate of candidates) {
    if (MediaRecorder.isTypeSupported(candidate)) return candidate;
  }
  throw new Error('This browser cannot record WebM.');
}

function hasWebCodecs(): boolean {
  const scope = globalThis as unknown as {
    MediaStreamTrackProcessor?: unknown;
    VideoEncoder?: unknown;
  };
  return (
    typeof scope.MediaStreamTrackProcessor === 'function' && typeof scope.VideoEncoder === 'function'
  );
}

async function pickVideoCodec(
  width: number,
  height: number,
  bitrate: number,
  fps: number,
): Promise<VideoCodec | null> {
  const quality = new Quality({ bitrate, bitrateMode: 'variable' });
  const codecs: VideoCodec[] = fps <= 30 ? ['av1', 'vp9'] : ['vp9', 'av1'];
  for (const codec of codecs) {
    if (
      await canEncodeVideo(codec, {
        width,
        height,
        quality,
        frameRate: fps,
        latencyMode: 'quality',
      })
    ) {
      return codec;
    }
  }
  return null;
}

function initialState(): RecorderSnapshot {
  return {
    phase: 'idle',
    elapsedMs: 0,
    uploadedChunks: 0,
    pendingChunks: 0,
    takeId: '',
    source: '',
    width: 0,
    height: 0,
    fps: 0,
    mime: '',
    engine: '',
    error: '',
  };
}

/** Owns one display capture and its chunk uploader. The Svelte component only renders state. */
export class RecorderSession {
  private readonly options: RecorderOptions;
  private readonly emit: Emit;
  private readonly onDone: Done;
  private readonly onFailure: Failure;

  private stream: MediaStream | null = null;
  private posterVideo: HTMLVideoElement | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private queue: Blob[] = [];
  private uploading = false;
  private uploadFailed = false;
  private seq = 0;
  private takeId = '';
  private mime = '';
  private engine: CaptureEngine = 'media';
  private codec: VideoCodec | null = null;
  private processorTrack: MediaStreamTrack | null = null;
  private reader: ReadableStreamDefaultReader<VideoFrame> | null = null;
  private frameLoop: Promise<void> | null = null;
  private output: Output | null = null;
  private canvasSource: CanvasSource | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private canvasCtx: CanvasRenderingContext2D | null = null;
  private hashCanvas: HTMLCanvasElement | null = null;
  private hashCtx: CanvasRenderingContext2D | null = null;
  private framePaused = false;
  private stopping = false;
  private lastFrameTimestamp: number | null = null;
  private resetFrameTimestamp = false;
  private outputTimestamp = 0;
  private lastHash = '';
  private lastKeyframeAt = 0;
  private finalizing = false;
  private startedAt = 0;
  private pausedAt = 0;
  private pausedTotal = 0;
  private stoppedAt = 0;
  private timer: number | null = null;
  private stopped = false;
  private localBlob: Blob | null = null;

  state: RecorderSnapshot = initialState();

  constructor(options: RecorderOptions, emit: Emit, onDone: Done, onFailure: Failure) {
    this.options = options;
    this.emit = emit;
    this.onDone = onDone;
    this.onFailure = onFailure;
  }

  get displayStream(): MediaStream | null {
    return this.stream;
  }

  get hasLocalCopy(): boolean {
    return this.localBlob !== null;
  }

  private update(patch: Partial<RecorderSnapshot>): void {
    this.state = { ...this.state, ...patch };
    this.emit(this.state);
  }

  async prepare(): Promise<void> {
    this.update({ phase: 'requesting', error: '' });
    try {
      const video: MediaTrackConstraints = {
        frameRate: { ideal: this.options.fps, max: this.options.fps },
      };
      if (this.options.maxWidth > 0) video.width = { max: this.options.maxWidth };
      if (this.options.maxHeight > 0) video.height = { max: this.options.maxHeight };

      const stream = await navigator.mediaDevices.getDisplayMedia({ video, audio: false });
      const track = stream.getVideoTracks()[0];
      if (!track) {
        stream.getTracks().forEach((item) => item.stop());
        throw new Error('The selected source has no video track.');
      }
      this.stream = stream;
      this.mime = pickMime();
      track.contentHint = 'text';

      const settings = track.getSettings() as MediaTrackSettings & { displaySurface?: string };
      const source = settings.displaySurface ?? '';

      // This hidden element has two jobs: it keeps the stream alive for a poster frame, and it
      // gives us dimensions even when the browser reports zero in track settings.
      const poster = document.createElement('video');
      poster.muted = true;
      poster.playsInline = true;
      poster.srcObject = stream;
      this.posterVideo = poster;
      // Do not await play(): a hidden stream element can take an arbitrary time to report
      // "playing". Metadata is enough for the dimensions; the frame is read at stop time.
      poster.play().catch(() => undefined);
      await this.waitForDimensions(poster);

      // The frames that arrive are the truth. Track settings can report the requested/constraint
      // size, which is not necessarily the aspect of the selected window.
      const width = poster.videoWidth || settings.width || 0;
      const height = poster.videoHeight || settings.height || 0;
      const fps = Math.round(settings.frameRate || this.options.fps);

      const requested = this.options.engine ?? 'auto';
      let engine: CaptureEngine = 'media';
      if (requested !== 'media' && hasWebCodecs()) {
        const codec = await pickVideoCodec(width, height, this.options.bitrate, fps);
        if (codec) {
          engine = 'webcodecs';
          this.codec = codec;
        }
      }
      if (engine === 'webcodecs') {
        this.mime = 'video/webm';
      } else {
        if (
          typeof MediaRecorder === 'undefined' ||
          typeof MediaRecorder.isTypeSupported !== 'function'
        ) {
          throw new Error('This browser supports neither WebCodecs capture nor MediaRecorder.');
        }
        this.mime = pickMime();
      }
      this.engine = engine;

      const take = await api.createTake({
        title: this.options.title,
        source,
        mime: this.mime,
        width,
        height,
        fps,
      });
      this.takeId = take.id;

      track.addEventListener('ended', () => {
        if (!this.stopped) {
          void this.stop();
        }
      });

      this.update({
        phase: 'ready',
        takeId: take.id,
        source,
        width,
        height,
        fps,
        mime: this.mime,
        engine,
        error: '',
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.stream?.getTracks().forEach((track) => track.stop());
      this.stream = null;
      this.update({ phase: 'error', error: message });
      this.onFailure(message);
      throw error;
    }
  }

  private waitForDimensions(video: HTMLVideoElement): Promise<void> {
    if (video.videoWidth > 0 && video.videoHeight > 0) return Promise.resolve();
    return new Promise((resolve) => {
      const timeout = window.setTimeout(resolve, 1500);
      video.addEventListener(
        'loadedmetadata',
        () => {
          window.clearTimeout(timeout);
          resolve();
        },
        { once: true },
      );
    });
  }

  start(): void {
    if (!this.stream || !this.takeId || this.recorder || this.output) return;
    if (this.engine === 'webcodecs') {
      void this.startWebCodecs();
      return;
    }
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(this.stream, {
        mimeType: this.mime,
        videoBitsPerSecond: this.options.bitrate,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.update({ phase: 'error', error: message });
      this.onFailure(message);
      this.stopTracks();
      return;
    }
    this.recorder = recorder;
    recorder.ondataavailable = (event) => {
      if (event.data.size === 0) return;
      this.chunks.push(event.data);
      this.queue.push(event.data);
      this.update({ pendingChunks: this.queue.length });
      void this.pump();
    };
    recorder.onerror = () => {
      this.update({ error: 'The browser recorder failed.' });
      this.onFailure('The browser recorder failed.');
    };
    recorder.onstop = () => {
      void this.finalizeTake();
    };
    recorder.start(2000);

    this.beginTiming();
  }

  private beginTiming(): void {
    this.startedAt = performance.now();
    this.stoppedAt = 0;
    this.pausedAt = 0;
    this.pausedTotal = 0;
    this.update({ phase: 'recording', elapsedMs: 0 });
    this.timer = window.setInterval(() => {
      this.update({
        elapsedMs: this.elapsed(),
        pendingChunks: this.queue.length,
        uploadedChunks: this.seq,
      });
    }, 200);
  }

  private async startWebCodecs(): Promise<void> {
    const stream = this.stream;
    const codec = this.codec;
    if (!stream || !codec) {
      const message = 'WebCodecs capture is not available.';
      this.update({ phase: 'error', error: message });
      this.onFailure(message);
      this.stopTracks();
      return;
    }
    try {
      const width = Math.max(2, this.state.width);
      const height = Math.max(2, this.state.height);
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const canvasCtx = canvas.getContext('2d', { alpha: false });
      if (!canvasCtx) throw new Error('Could not create the capture canvas.');
      const hashCanvas = document.createElement('canvas');
      hashCanvas.width = 128;
      hashCanvas.height = 72;
      const hashCtx = hashCanvas.getContext('2d', { alpha: false });
      if (!hashCtx) throw new Error('Could not create the frame comparison canvas.');

      const writable = new WritableStream<Uint8Array>({
        write: (chunk) => {
          const bytes = new Uint8Array(chunk.byteLength);
          bytes.set(chunk);
          const blob = new Blob([bytes.buffer], { type: this.mime });
          this.chunks.push(blob);
          this.queue.push(blob);
          this.update({ pendingChunks: this.queue.length });
          void this.pump();
        },
      });
      const output = new Output({
        format: new WebMOutputFormat({ appendOnly: true, minimumClusterDuration: 1 }),
        target: new AppendOnlyStreamTarget(writable),
      });
      const source = new CanvasSource(canvas, {
        codec,
        quality: new Quality({ bitrate: this.options.bitrate, bitrateMode: 'variable' }),
        keyFrameInterval: 2,
        latencyMode: 'quality',
        alpha: 'discard',
      });
      output.addVideoTrack(source);
      await output.start();

      const processorCtor = (
        globalThis as unknown as {
          MediaStreamTrackProcessor: new (init: { track: MediaStreamTrack }) => {
            readable: ReadableStream<VideoFrame>;
          };
        }
      ).MediaStreamTrackProcessor;
      const track = stream.getVideoTracks()[0];
      if (!track) throw new Error('The selected source has no video track.');
      const processorTrack = track.clone();
      const processor = new processorCtor({ track: processorTrack });
      const reader = processor.readable.getReader();

      this.output = output;
      this.canvasSource = source;
      this.canvas = canvas;
      this.canvasCtx = canvasCtx;
      this.hashCanvas = hashCanvas;
      this.hashCtx = hashCtx;
      this.processorTrack = processorTrack;
      this.reader = reader;
      this.framePaused = false;
      this.stopping = false;
      this.lastFrameTimestamp = null;
      this.resetFrameTimestamp = false;
      this.outputTimestamp = 0;
      this.lastHash = '';
      this.lastKeyframeAt = 0;
      this.frameLoop = this.readFrames(reader);
      this.beginTiming();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.update({ phase: 'error', error: message });
      this.onFailure(message);
      this.stopTracks();
    }
  }

  private async readFrames(reader: ReadableStreamDefaultReader<VideoFrame>): Promise<void> {
    while (!this.stopping) {
      let result: ReadableStreamReadResult<VideoFrame>;
      try {
        result = await reader.read();
      } catch {
        break;
      }
      if (result.done) break;
      const frame = result.value;
      try {
        if (this.stopping) break;
        if (this.framePaused) {
          // Ignore paused time; the next encoded frame continues from the last encoded timestamp.
          this.lastFrameTimestamp = frame.timestamp;
        } else {
          await this.encodeFrame(frame);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.update({ phase: 'error', error: message });
        this.onFailure(message);
        this.stopping = true;
        break;
      } finally {
        frame.close();
      }
    }
  }

  private frameHash(): string {
    const canvas = this.hashCanvas;
    const ctx = this.hashCtx;
    if (!canvas || !ctx) return '';
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let hash = 2166136261;
    for (let index = 0; index < data.length; index += 4) {
      hash ^= data[index] | (data[index + 1] << 8) | (data[index + 2] << 16);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  }

  private async encodeFrame(frame: VideoFrame): Promise<void> {
    const canvas = this.canvas;
    const ctx = this.canvasCtx;
    const hashCanvas = this.hashCanvas;
    const hashCtx = this.hashCtx;
    const source = this.canvasSource;
    if (!canvas || !ctx || !hashCanvas || !hashCtx || !source) return;

    if (this.resetFrameTimestamp) {
      this.lastFrameTimestamp = frame.timestamp;
      this.resetFrameTimestamp = false;
    }
    let timestamp = this.outputTimestamp;
    if (this.lastFrameTimestamp !== null) {
      const delta = (frame.timestamp - this.lastFrameTimestamp) / 1_000_000;
      if (Number.isFinite(delta) && delta > 0) timestamp += delta;
    }

    ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
    hashCtx.drawImage(frame, 0, 0, hashCanvas.width, hashCanvas.height);
    const hash = this.frameHash();
    const forceKey = performance.now() - this.lastKeyframeAt >= 2000;
    if (hash === this.lastHash && !forceKey) {
      // Keep the previous frame alive; the next encoded frame's timestamp covers this gap.
      return;
    }

    this.lastFrameTimestamp = frame.timestamp;
    this.outputTimestamp = timestamp;
    this.lastHash = hash;
    if (forceKey) this.lastKeyframeAt = performance.now();
    await source.add(timestamp, undefined, forceKey ? { keyFrame: true } : undefined);
  }

  pause(): void {
    if (this.engine === 'webcodecs') {
      if (this.framePaused || this.stopping || this.stopped) return;
      this.framePaused = true;
      this.pausedAt = performance.now();
      this.update({ phase: 'paused', elapsedMs: this.elapsed() });
      return;
    }
    if (!this.recorder || this.recorder.state !== 'recording' || this.stopped) return;
    this.recorder.pause();
    this.pausedAt = performance.now();
    this.update({ phase: 'paused', elapsedMs: this.elapsed() });
  }

  resume(): void {
    if (this.engine === 'webcodecs') {
      if (!this.framePaused || this.stopping || this.stopped) return;
      this.pausedTotal += performance.now() - this.pausedAt;
      this.pausedAt = 0;
      this.framePaused = false;
      this.resetFrameTimestamp = true;
      this.update({ phase: 'recording', elapsedMs: this.elapsed() });
      return;
    }
    if (!this.recorder || this.recorder.state !== 'paused' || this.stopped) return;
    this.pausedTotal += performance.now() - this.pausedAt;
    this.pausedAt = 0;
    this.recorder.resume();
    this.update({ phase: 'recording', elapsedMs: this.elapsed() });
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    this.stoppedAt = this.pausedAt || performance.now();
    this.update({ phase: 'stopping', elapsedMs: this.elapsed() });
    if (this.engine === 'webcodecs') {
      await this.stopWebCodecs();
      return;
    }
    if (this.recorder && this.recorder.state !== 'inactive') {
      this.recorder.stop();
      return;
    }
    await this.finalizeTake();
  }

  private async stopWebCodecs(): Promise<void> {
    this.stopping = true;
    this.framePaused = false;
    const reader = this.reader;
    this.reader = null;
    if (reader) {
      await reader.cancel().catch(() => undefined);
    }
    if (this.frameLoop) {
      await this.frameLoop.catch(() => undefined);
      this.frameLoop = null;
    }
    const output = this.output;
    const source = this.canvasSource;
    const canvas = this.canvas;
    const ctx = this.canvasCtx;
    let outputError = '';
    if (output && source && canvas && ctx) {
      // Add a final sample so the last held frame gets a duration.
      const endSeconds = this.elapsed() / 1000;
      if (endSeconds > this.outputTimestamp) {
        const hashCanvas = this.hashCanvas;
        const hashCtx = this.hashCtx;
        if (hashCanvas && hashCtx) {
          hashCtx.drawImage(canvas, 0, 0, hashCanvas.width, hashCanvas.height);
        }
        await source.add(endSeconds).catch(() => undefined);
        this.outputTimestamp = endSeconds;
      }
      await output.finalize().catch((error) => {
        outputError = error instanceof Error ? error.message : String(error);
      });
    }
    this.output = null;
    this.canvasSource = null;
    this.processorTrack?.stop();
    this.processorTrack = null;
    if (outputError) {
      this.update({ phase: 'error', error: outputError });
      this.onFailure(outputError);
      this.stopTracks();
      return;
    }
    await this.finalizeTake();
    this.canvas = null;
    this.canvasCtx = null;
    this.hashCanvas = null;
    this.hashCtx = null;
  }

  /** Cancel before or during a recording and remove the reserved take. */
  async cancel(): Promise<void> {
    this.stopped = true;
    this.stopping = true;
    this.framePaused = false;
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    const reader = this.reader;
    this.reader = null;
    if (reader) await reader.cancel().catch(() => undefined);
    if (this.frameLoop) {
      await this.frameLoop.catch(() => undefined);
      this.frameLoop = null;
    }
    if (this.output) {
      await this.output.cancel().catch(() => undefined);
      this.output = null;
    }
    this.canvasSource = null;
    this.canvas = null;
    this.canvasCtx = null;
    this.hashCanvas = null;
    this.hashCtx = null;
    this.processorTrack?.stop();
    this.processorTrack = null;
    try {
      if (this.recorder) this.recorder.onstop = null;
      if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop();
    } catch {
      // Already stopped.
    }
    this.stopTracks();
    const id = this.takeId;
    this.takeId = '';
    if (id) await api.deleteTake(id).catch(() => undefined);
    this.update({ phase: 'idle', error: '', elapsedMs: 0, uploadedChunks: 0, pendingChunks: 0 });
  }

  /** Abort without completing — used when the component is torn down unexpectedly. */
  dispose(): void {
    this.stopped = true;
    this.stopping = true;
    this.framePaused = false;
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    void this.reader?.cancel().catch(() => undefined);
    void this.output?.cancel().catch(() => undefined);
    this.processorTrack?.stop();
    try {
      if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop();
    } catch {
      // The recorder may already be gone.
    }
    this.stream?.getTracks().forEach((track) => track.stop());
  }

  private elapsed(): number {
    if (!this.startedAt) return 0;
    const end = this.stoppedAt || this.pausedAt || performance.now();
    return Math.max(0, Math.round(end - this.startedAt - this.pausedTotal));
  }

  private async pump(): Promise<void> {
    if (this.uploading || this.uploadFailed) return;
    this.uploading = true;
    try {
      while (this.queue.length > 0) {
        const chunk = this.queue[0];
        let uploaded = false;
        let lastError = 'Upload failed.';
        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            await api.uploadChunk(this.takeId, this.seq, chunk);
            uploaded = true;
            break;
          } catch (error) {
            lastError = error instanceof Error ? error.message : String(error);
            await delay(350 * (attempt + 1));
          }
        }
        if (!uploaded) {
          this.uploadFailed = true;
          this.update({ error: `${lastError} The local copy is still available.` });
          return;
        }
        this.queue.shift();
        this.seq += 1;
        this.update({
          uploadedChunks: this.seq,
          pendingChunks: this.queue.length,
          error: '',
        });
      }
    } finally {
      this.uploading = false;
    }
  }

  private async drain(): Promise<void> {
    while (this.uploading || (this.queue.length > 0 && !this.uploadFailed)) {
      if (!this.uploading && this.queue.length > 0 && !this.uploadFailed) {
        void this.pump();
      }
      await delay(60);
    }
  }

  private async makePoster(): Promise<Blob | null> {
    const source: HTMLCanvasElement | HTMLVideoElement | null = this.canvas ?? this.posterVideo;
    if (!source) return null;
    const sourceWidth =
      source instanceof HTMLCanvasElement ? source.width : source.videoWidth;
    const sourceHeight =
      source instanceof HTMLCanvasElement ? source.height : source.videoHeight;
    if (sourceWidth === 0 || sourceHeight === 0) return null;
    const width = 640;
    const height = Math.max(2, Math.round((width * sourceHeight) / sourceWidth));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(source, 0, 0, width, height);
    return new Promise((resolve) => {
      canvas.toBlob((blob) => resolve(blob), 'image/jpeg', 0.82);
    });
  }

  private async finalizeTake(): Promise<void> {
    if (this.finalizing) return;
    this.finalizing = true;
    if (!this.takeId) {
      this.update({ phase: 'error', error: 'No take was reserved.' });
      this.stopTracks();
      return;
    }
    await this.drain();
    if (this.uploadFailed) {
      this.localBlob = new Blob(this.chunks, { type: this.mime });
      this.update({
        phase: 'error',
        error: 'Some chunks could not be uploaded. Download the local copy instead.',
      });
      this.stopTracks();
      return;
    }

    try {
      const poster = await this.makePoster();
      if (poster) {
        await api.uploadPoster(this.takeId, poster).catch(() => undefined);
      }
      const durationMs = this.elapsed();
      const take = await api.completeTake(this.takeId, {
        mime: this.mime,
        width: this.state.width,
        height: this.state.height,
        fps: this.state.fps,
        durationMs,
      });
      this.stopTracks();
      this.update({ phase: 'done', elapsedMs: durationMs, pendingChunks: 0 });
      this.onDone(take);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.localBlob = new Blob(this.chunks, { type: this.mime });
      this.update({ phase: 'error', error: `${message} Download the local copy instead.` });
      this.stopTracks();
      this.onFailure(message);
    }
  }

  private stopTracks(): void {
    this.stream?.getTracks().forEach((track) => track.stop());
    this.processorTrack?.stop();
    this.processorTrack = null;
    if (this.posterVideo) {
      this.posterVideo.pause();
      this.posterVideo.srcObject = null;
      this.posterVideo = null;
    }
  }

  downloadLocal(): void {
    if (!this.localBlob) return;
    const url = URL.createObjectURL(this.localBlob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `roughcast-${this.takeId || 'recording'}.webm`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}
