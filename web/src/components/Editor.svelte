<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte';
  import {
    api,
    takeMediaUrl,
    voiceAudioUrl,
    type ExportFormat,
    type VoiceoverSegment,
  } from '../lib/api';
  import { exportWebM } from '../lib/editor/export';
  import { exportCompositionWebM } from '../lib/editor/composition-export';
  import { findSpeedBoundary, findSpeedStartPreservingLength } from '../lib/editor/align';
  import { frameLayout, zoomTransform, type Rect } from '../lib/editor/frame';
  import { drawAnnotations, layoutText, renderFrame } from '../lib/editor/render';
  import {
    buildProjectView3DProjection,
    projectPoint,
    unprojectPoint,
    type View3DProjection,
  } from '../lib/editor/view3d';
  import {
    averageVideoColor,
    compositionBackdropColor,
    renderCompositionTimelineFrame,
  } from '../lib/editor/composition-render';
  import { buildTimeMap, isFrozenAt, isPlaceholderAt, outputTimeAt, sourceTimeAt, speedAtSource } from '../lib/editor/time';
  import { remapProjectOverlays } from '../lib/editor/remap';
  import { withVoiceoverTail } from '../lib/editor/voiceover-tail';
  import { keptDuration } from '../lib/editor/cutout';
  import { packTimeline, type TimelineEntry } from '../lib/editor/timeline';
  import {
    compositionAt,
    compositionContentDimensions,
    compositionCropLabel,
    compositionOutputDimensions,
    compositionSourceTime,
    compositionTimeline,
    defaultCompositionClip,
    normalizeCompositionProject,
    type TimedCompositionClip,
    type CompositionTimeline,
  } from '../lib/composition';
  import BackIcon from './ui/BackIcon.svelte';
  import AlignIcon from './ui/AlignIcon.svelte';
  import Dropdown, { type DropdownOption } from './ui/Dropdown.svelte';
  import { FONT_GROUPS, loadFonts } from '../lib/fonts';
  import { formatDuration, seconds as sec } from '../lib/format';
  import {
    activeView3D,
    activeZoom,
    clamp,
    croppedAspect,
    DEFAULT_ENTER_MS,
    DEFAULT_EXIT_MS,
    DEFAULT_VIEW3D_PITCH,
    DEFAULT_VIEW3D_YAW,
    DEFAULT_ZOOM_RAMP_MS,
    defaultProject,
    effectiveEnd,
    effectiveStart,
    frameOuterAspect,
    MAX_ANIMATION_MS,
    MAX_VIEW3D_PITCH,
    MAX_VIEW3D_YAW,
    MIN_ANIMATION_MS,
    MIN_VIEW3D_PITCH,
    MIN_VIEW3D_YAW,
    newId,
    normalizeCrop,
    normalizeProject,
    outputDimensions,
    resolveLinks,
    slugify,
  } from '../lib/project';
  import type {
    Annotation,
    CompositionBackground,
    CompositionClip,
    CompositionClipFrame,
    CompositionProject,
    CropSettings,
    CutoutSegment,
    FrameAspect,
    FrameSettings,
    HighlightAnnotation,
    HoldSegment,
    PlaceholderSegment,
    RedactAnnotation,
    RedactEffect,
    RedactShape,
    RingAnnotation,
    ShapeAnnotation,
    ShapeKind,
    SpeedSegment,
    Take,
    TakeProject,
    TextAnnotation,
    TimeEdge,
    TimeLink,
    View3DAnnotation,
    View3DPose,
    ZoomSegment,
  } from '../lib/types';

  let { id }: { id: string } = $props();

  type Tool = 'select' | 'text' | 'line' | 'arrow' | 'rect' | 'ellipse' | 'ring' | 'redact' | 'highlight';

  interface RulerTick {
    ms: number;
    left: number;
    label: string;
    major: boolean;
    edge: 'start' | 'end' | '';
  }

  interface Bounds {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  }

  type AnnotationDragMode = 'move' | 'text-size' | 'point-a' | 'point-b' | 'ring-radius';

  interface AnnotationDrag {
    id: string;
    mode: AnnotationDragMode;
    startX: number;
    startY: number;
    original: Annotation;
    bounds: Bounds;
  }

  interface SelectionHandle {
    x: number;
    y: number;
    mode: AnnotationDragMode;
  }

  const QUALITY_OPTIONS: DropdownOption[] = [
    { value: 'standard', label: 'Standard' },
    { value: 'high', label: 'High' },
    { value: 'maximum', label: 'Maximum' },
  ];
  const SIZE_OPTIONS: DropdownOption[] = [
    { value: '1080p', label: '1080p' },
    { value: 'native', label: 'Native' },
  ];
  const FPS_OPTIONS: DropdownOption[] = [
    { value: '30', label: '30 fps' },
    { value: '60', label: '60 fps' },
  ];
  const ENTER_OPTIONS: DropdownOption[] = [
    { value: 'rise', label: 'Rise & fade' },
    { value: 'fade', label: 'Fade' },
    { value: 'pop', label: 'Pop' },
    { value: 'bounce', label: 'Bounce' },
    { value: 'blur', label: 'Blur in' },
    { value: 'wipe', label: 'Wipe' },
    { value: 'slide-left', label: 'Slide from right' },
    { value: 'slide-right', label: 'Slide from left' },
    { value: 'zoom-in', label: 'Zoom in' },
    { value: 'typewriter', label: 'Typewriter' },
  ];
  const SHAPE_ENTER_OPTIONS: DropdownOption[] = [
    { value: 'draw', label: 'Draw on' },
    { value: 'fade', label: 'Fade in' },
    { value: 'pop', label: 'Pop in' },
  ];
  const EASE_OPTIONS: DropdownOption[] = [
    { value: 'inOut', label: 'Smooth' },
    { value: 'linear', label: 'Linear' },
    { value: 'in', label: 'Ease in' },
    { value: 'out', label: 'Ease out' },
  ];
  const FONT_OPTIONS: DropdownOption[] = FONT_GROUPS.flatMap((group) =>
    group.fonts.map((font) => ({
      value: font.id,
      label: font.label,
      group: group.name,
      style: `font-family:${font.stack}`,
    })),
  );
  const BACKGROUND_OPTIONS: DropdownOption[] = [
    { value: 'solid', label: 'Solid colour' },
    { value: 'gradient', label: 'Gradient' },
  ];
  const FRAME_ASPECT_OPTIONS: DropdownOption[] = [
    { value: 'auto', label: 'Auto (crop)' },
    { value: '16:9', label: '16:9' },
    { value: '9:16', label: '9:16' },
    { value: '4:3', label: '4:3' },
    { value: '3:2', label: '3:2' },
    { value: '1:1', label: '1:1' },
    { value: '21:9', label: '21:9' },
  ];
  const CHROME_OPTIONS: DropdownOption[] = [
    { value: 'none', label: 'No chrome' },
    { value: 'mac', label: 'macOS window' },
    { value: 'windows', label: 'Windows window' },
    { value: 'minimal', label: 'Minimal bar' },
  ];
  const REDACT_EFFECT_OPTIONS: DropdownOption[] = [
    { value: 'blur', label: 'Blur' },
    { value: 'pixelate', label: 'Pixelate' },
  ];
  const REDACT_SHAPE_OPTIONS: DropdownOption[] = [
    { value: 'rect', label: 'Rectangle' },
    { value: 'ellipse', label: 'Ellipse' },
  ];
  const COMPOSITION_BACKGROUND_OPTIONS: DropdownOption[] = [
    { value: 'sample', label: 'Sampled from clip' },
    { value: 'solid', label: 'Solid colour' },
    { value: 'gradient', label: 'Gradient' },
  ];

  let take = $state<Take | null>(null);
  let project = $state<TakeProject>(defaultProject());
  let durationMs = $state(0);
  let playhead = $state(0);
  let playing = $state(false);
  let loading = $state(true);
  let error = $state('');
  let projectLoaded = $state(false);
  let saveState = $state<'saved' | 'saving' | 'dirty' | 'error'>('saved');
  let selectedKind = $state<
    'zoom' | 'annotation' | 'hold' | 'speed' | 'placeholder' | 'cutout' | null
  >(null);
  let selectedId = $state<string | null>(null);
  let previewFullIds = $state<string[]>([]);
  let activeTool = $state<Tool>('select');
  let pickingFocus = $state(false);
  let draft = $state<ShapeAnnotation | RedactAnnotation | HighlightAnnotation | null>(null);
  let exporting = $state(false);
  let exportProgress = $state(0);
  let exportError = $state('');
  let exportResolution = $state<'1080p' | 'native'>('1080p');
  let exportFps = $state(30);
  let exportQuality = $state<'standard' | 'high' | 'maximum'>('high');
  let exportFormat = $state<ExportFormat>('webm');
  let ffmpegAvailable = $state(false);
  let ttsAvailable = $state(false);
  let ttsEngine = $state('');
  let ttsProvider = $state('local');
  let ttsLanguage = $state('');
  let ttsRegion = $state('');
  let ttsVoice = $state('');
  let ttsSupportsRate = $state(true);
  let ttsError = $state('');
  let exportStage = $state<'recording' | 'voiceover' | 'converting'>('recording');
  let exportFormatTouched = false;
  let loadedId = $state('');
  let canvasW = $state(1280);
  let canvasH = $state(720);
  let canvasEl = $state<HTMLCanvasElement | undefined>(undefined);
  let videoEl = $state<HTMLVideoElement | undefined>(undefined);
  let sourceSize = $state<{ width: number; height: number } | null>(null);
  let composition = $state<CompositionProject | null>(null);
  let compSources = $state<Record<string, Take>>({});
  let compVideos: Record<string, HTMLVideoElement> = {};
  const samplingComp = new Set<string>();
  let selectedClipId = $state('');
  let addOpen = $state(false);
  let allTakes = $state<Take[]>([]);
  let addBusy = $state('');
  let voiceBusy = $state<Record<string, boolean>>({});
  let voiceErrors = $state<Record<string, string>>({});
  const voiceAudios = new Map<string, HTMLAudioElement>();
  const voiceAudioKeys = new Map<string, string>();
  const voiceStarting = new Set<string>();
  const voiceTimers = new Map<string, number>();
  const voiceGenerations = new Map<string, number>();
  let timelineScrollEl = $state<HTMLDivElement | undefined>(undefined);
  let rulerEl = $state<HTMLDivElement | undefined>(undefined);
  let textInputEl = $state<HTMLTextAreaElement | undefined>(undefined);
  let timelineZoom = $state(1);
  let saveTimer: number | null = null;
  let animationFrame: number | null = null;
  let exportController: AbortController | null = null;
  interface EditorSnapshot {
    project: TakeProject;
    composition: CompositionProject | null;
  }
  let undoStack = $state<EditorSnapshot[]>([]);
  let redoStack = $state<EditorSnapshot[]>([]);
  let lastHistoryAt = 0;
  let rulerScrubbing = false;
  let stripScrubbing = false;
  let linkNotice = $state('');
  let linkNoticeTimer: number | null = null;
  let hoveredEntryId = $state<string | null>(null);
  let annotationDrag: AnnotationDrag | null = null;
  let measuringCtx: CanvasRenderingContext2D | null = null;
  let dragShape: { startX: number; startY: number; id: string } | null = null;
  let playbackLastAt = 0;

  const isComposition = $derived(take?.kind === 'composition');
  const compTimeline = $derived<CompositionTimeline>(
    composition ? compositionTimeline(composition, compSources) : { clips: [], durationMs: 0 },
  );
  const selectedClip = $derived(
    composition?.clips.find((clip) => clip.id === selectedClipId) ?? null,
  );
  const selectedClipSource = $derived(
    selectedClip ? (compSources[selectedClip.takeId] ?? null) : null,
  );
  const selectedZoom = $derived(
    selectedKind === 'zoom' ? (project.zoom.find((item) => item.id === selectedId) ?? null) : null,
  );
  const selectedAnnotation = $derived(
    selectedKind === 'annotation'
      ? (project.annotations.find((item) => item.id === selectedId) ?? null)
      : null,
  );
  const selectedHold = $derived(
    selectedKind === 'hold' ? (project.time.holds.find((item) => item.id === selectedId) ?? null) : null,
  );
  const selectedSpeed = $derived(
    selectedKind === 'speed'
      ? (project.time.speeds.find((item) => item.id === selectedId) ?? null)
      : null,
  );
  const selectedPlaceholder = $derived(
    selectedKind === 'placeholder'
      ? (project.time.placeholders.find((item) => item.id === selectedId) ?? null)
      : null,
  );
  const selectedCutout = $derived(
    selectedKind === 'cutout'
      ? (project.time.cutouts.find((item) => item.id === selectedId) ?? null)
      : null,
  );
  const voiceoverTail = $derived(withVoiceoverTail(project, durationMs));
  const effectiveProject = $derived(voiceoverTail.project);
  // The base map ignores the derived voiceover tail; overlays are stored against the video timeline.
  const baseTimeMap = $derived(buildTimeMap({ time: project.time }, durationMs));
  const timeMap = $derived(buildTimeMap({ time: effectiveProject.time }, durationMs));
  const timelineDurationMs = $derived(voiceoverTail.durationMs);
  const activeCompClipId = $derived(
    isComposition
      ? (compositionAt(compTimeline, sourceTimeAt(timeMap, playhead))?.clip.id ?? '')
      : '',
  );

  $effect(() => {
    if (!isComposition || !projectLoaded) return;
    const next = compTimeline.durationMs;
    if (next > 0 && next !== durationMs) durationMs = next;
  });
  const trimStart = $derived(effectiveStart(effectiveProject, timelineDurationMs));
  const trimEnd = $derived(effectiveEnd(effectiveProject, timelineDurationMs));
  const exportDurationMs = $derived(keptDuration(project.time.cutouts, trimStart, trimEnd));
  const timeline = $derived(packTimeline(project, timeMap));
  const rulerTicks = $derived(buildRulerTicks(timelineDurationMs, timelineZoom));
  const selectedEntry = $derived(timeline.entries.find((entry) => entry.id === selectedId) ?? null);
  const selectedLinks = $derived(
    selectedId ? (project.links ?? []).filter((link) => link.followerId === selectedId) : [],
  );
  const sourcePx = $derived.by(() => {
    if (isComposition && composition) {
      return compositionContentDimensions(composition, compSources);
    }
    // The video element is the authority on the recorded frame. Capture settings can report a
    // different size than the frames that actually arrived, which stretched square windows in the
    // editor. sourceSize is set once metadata is available so the derived value stays reactive.
    if (sourceSize && sourceSize.width > 0 && sourceSize.height > 0) return sourceSize;
    if (videoEl && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
      return { width: videoEl.videoWidth, height: videoEl.videoHeight };
    }
    return {
      width: take && take.width > 0 ? take.width : 1920,
      height: take && take.height > 0 ? take.height : 1080,
    };
  });
  const outputPx = $derived.by(() => {
    if (isComposition && composition) {
      const dims = compositionContentDimensions(composition, compSources);
      return {
        width: dims.width,
        height: dims.height,
        bodyWidth: dims.width,
        bodyHeight: dims.height,
      };
    }
    const dims = outputDimensions(sourcePx, exportResolution, project.crop, project.frame);
    const layout = editorLayout(dims.width, dims.height);
    return {
      width: dims.width,
      height: dims.height,
      bodyWidth: Math.max(1, layout.body.width),
      bodyHeight: Math.max(1, layout.body.height),
    };
  });
  const compositionNativeDims = $derived(
    isComposition && composition
      ? compositionOutputDimensions(composition, compSources)
      : { width: 0, height: 0 },
  );
  const exportDims = $derived.by(() => {
    if (!isComposition) return outputPx;
    const native = compositionNativeDims;
    if (exportResolution === 'native' || native.width <= 0 || native.height <= 0) return native;
    const scale = Math.min(1, 1920 / native.width, 1080 / native.height);
    const even = (value: number) => Math.max(2, Math.floor(value / 2) * 2);
    return { width: even(native.width * scale), height: even(native.height * scale) };
  });
  const framePaddingMin = $derived(Math.min(outputPx.width, outputPx.height));
  const framePaddingPx = $derived(Math.round(project.frame.padding * framePaddingMin));
  const framePaddingMax = $derived(Math.round(framePaddingMin * 0.15));
  const exportMbps = $derived(
    take
      ? Math.round(exportBitrate(exportDims.width, exportDims.height, exportFps) / 1_000_000)
      : 0,
  );
  const exportCrf = $derived(
    exportQuality === 'standard' ? 23 : exportQuality === 'maximum' ? 17 : 20,
  );
  const exportFormatOptions = $derived<DropdownOption[]>(
    ffmpegAvailable
      ? [
          { value: 'mp4', label: 'MP4 · H.264' },
          { value: 'webm', label: 'WebM · VP9' },
        ]
      : [{ value: 'webm', label: 'WebM · VP9' }],
  );

  function clone(value: TakeProject): TakeProject {
    return JSON.parse(JSON.stringify(value)) as TakeProject;
  }

  function waitForSeek(video: HTMLVideoElement, seconds: number): Promise<void> {
    if (Math.abs(video.currentTime - seconds) < 0.02 && video.readyState >= 2) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        window.clearTimeout(timeout);
        video.removeEventListener('seeked', finish);
        resolve();
      };
      const timeout = window.setTimeout(finish, 1400);
      video.addEventListener('seeked', finish, { once: true });
      try {
        video.currentTime = seconds;
      } catch {
        finish();
      }
    });
  }

  function parseHex(value: string | null): [number, number, number] | null {
    if (!value) return null;
    const match = /^#?([0-9a-f]{6})$/i.exec(value.trim());
    if (!match) return null;
    const number = Number.parseInt(match[1], 16);
    return [(number >> 16) & 255, (number >> 8) & 255, number & 255];
  }

  function toHex(red: number, green: number, blue: number): string {
    const channel = (value: number) =>
      Math.max(0, Math.min(255, Math.round(value)))
        .toString(16)
        .padStart(2, '0');
    return `#${channel(red)}${channel(green)}${channel(blue)}`;
  }

  async function sampleCompClip(clipId: string): Promise<void> {
    if (samplingComp.has(clipId)) return;
    const clip = composition?.clips.find((item) => item.id === clipId);
    if (!clip || !compSources[clip.takeId]) return;
    samplingComp.add(clipId);
    const probe = document.createElement('video');
    probe.muted = true;
    probe.playsInline = true;
    probe.preload = 'auto';
    probe.src = takeMediaUrl(clip.takeId);
    probe.style.cssText =
      'position:fixed;left:-4px;top:-4px;width:2px;height:2px;opacity:0.001;pointer-events:none';
    document.body.appendChild(probe);
    const duration = Math.max(1, clip.trim.endMs - clip.trim.startMs);
    const positions = [0.12, 0.37, 0.62, 0.87];
    let red = 0;
    let green = 0;
    let blue = 0;
    let samples = 0;
    try {
      await waitForMetadata(probe);
      await waitForFrame(probe);
      for (const position of positions) {
        await waitForSeek(probe, (clip.trim.startMs + duration * position) / 1000);
        const rgb = parseHex(averageVideoColor(probe));
        if (!rgb) continue;
        red += rgb[0];
        green += rgb[1];
        blue += rgb[2];
        samples += 1;
      }
    } finally {
      probe.pause();
      probe.removeAttribute('src');
      probe.load();
      probe.remove();
      samplingComp.delete(clipId);
    }
    if (samples === 0) return;
    const sampled = toHex(red / samples, green / samples, blue / samples);
    updateCompFrame(clipId, { color: compositionBackdropColor(sampled) }, false);
  }

  function onCompVideoReady(clipId: string): void {
    const clip = composition?.clips.find((item) => item.id === clipId);
    const video = compVideos[clipId];
    if (!clip || !video) return;
    const source = compSources[clip.takeId];
    if (
      source &&
      video.videoWidth > 0 &&
      video.videoHeight > 0 &&
      (source.width !== video.videoWidth || source.height !== video.videoHeight)
    ) {
      compSources = {
        ...compSources,
        [clip.takeId]: { ...source, width: video.videoWidth, height: video.videoHeight },
      };
      setupCanvas();
    }
    if (clip.frame.background === 'sample' && !clip.frame.color) {
      void sampleCompClip(clipId);
    }
    if (compFrameAt(playhead)?.item.clip.id === clipId) {
      void seekTo(playhead, false);
    } else if (!playing) {
      draw();
    }
  }

  function sampleMissingCompBackgrounds(): void {
    if (!composition) return;
    for (const clip of composition.clips) {
      if (clip.frame.background === 'sample' && !clip.frame.color) {
        void sampleCompClip(clip.id);
      }
    }
  }

  function setCompositionAspect(aspect: FrameAspect): void {
    if (!composition) return;
    pushHistory();
    composition = { ...composition, aspect };
    setupCanvas();
    scheduleSave();
    if (!playing) draw();
  }

  function isVoiceText(annotation: Annotation | null | undefined): annotation is TextAnnotation {
    return annotation?.type === 'text' && annotation.voiceover === true;
  }

  function voiceDuration(annotation: TextAnnotation): number {
    return Math.max(0, annotation.voiceDurationMs ?? annotation.endMs - annotation.startMs);
  }

  function removeVoiceAudio(id: string): void {
    const audio = voiceAudios.get(id);
    if (audio) {
      audio.pause();
      if (audio.src.startsWith('blob:')) URL.revokeObjectURL(audio.src);
      voiceAudios.delete(id);
    }
    voiceAudioKeys.delete(id);
  }

  function attachVoiceAudio(annotation: TextAnnotation, src: string, key: string): void {
    if (!src) return;
    const existing = voiceAudios.get(annotation.id);
    if (existing && existing.src === src) return;
    removeVoiceAudio(annotation.id);
    const audio = new Audio(src);
    audio.preload = 'auto';
    audio.volume = clamp(annotation.voiceVolume ?? 1, 0, 1);
    audio.addEventListener(
      'error',
      () => {
        voiceAudios.delete(annotation.id);
        voiceAudioKeys.delete(annotation.id);
        if (ttsAvailable) void ensureVoice(annotation.id, true);
      },
      { once: true },
    );
    voiceAudios.set(annotation.id, audio);
    voiceAudioKeys.set(annotation.id, key);
  }

  async function ensureVoice(id: string, force = false): Promise<void> {
    if (!ttsAvailable || voiceBusy[id]) return;
    const annotation = project.annotations.find((item) => item.id === id);
    if (!annotation || annotation.type !== 'text' || !annotation.voiceover) return;
    const text = annotation.text.trim();
    if (!text) {
      voiceErrors = { ...voiceErrors, [id]: 'Voiceover text is empty.' };
      return;
    }
    if (!force && annotation.voiceKey && voiceAudioKeys.get(id) === annotation.voiceKey) return;

    const generation = (voiceGenerations.get(id) ?? 0) + 1;
    voiceGenerations.set(id, generation);
    voiceBusy = { ...voiceBusy, [id]: true };
    voiceErrors = { ...voiceErrors, [id]: '' };
    try {
      const result = await api.synthesizeVoice({
        text,
        voice: annotation.voice,
        rate: annotation.voiceRate ?? 1,
      });
      if (voiceGenerations.get(id) !== generation) return;
      const current = project.annotations.find((item) => item.id === id);
      if (!current || current.type !== 'text' || !current.voiceover) return;

      removeVoiceAudio(id);
      const url = URL.createObjectURL(result.blob);
      const audio = new Audio(url);
      audio.preload = 'auto';
      audio.volume = clamp(current.voiceVolume ?? 1, 0, 1);
      voiceAudios.set(id, audio);
      voiceAudioKeys.set(id, result.key);

      const duration = Math.max(1, Math.round(result.durationMs));
      project = {
        ...project,
        annotations: project.annotations.map((item) =>
          item.id === id && item.type === 'text'
            ? {
                ...item,
                voiceKey: result.key,
                voiceDurationMs: duration,
                endMs: Math.max(item.startMs + 200, item.startMs + duration),
              }
            : item,
        ),
      };
      scheduleSave();
      draw();
    } catch (cause) {
      voiceErrors = {
        ...voiceErrors,
        [id]: cause instanceof Error ? cause.message : String(cause),
      };
    } finally {
      voiceBusy = { ...voiceBusy, [id]: false };
    }
  }

  function scheduleVoice(id: string): void {
    const existing = voiceTimers.get(id);
    if (existing !== undefined) window.clearTimeout(existing);
    const timeout = window.setTimeout(() => {
      voiceTimers.delete(id);
      void ensureVoice(id, true);
    }, 900);
    voiceTimers.set(id, timeout);
  }

  function prepareVoiceovers(force = false): void {
    if (!projectLoaded) return;
    for (const annotation of project.annotations) {
      if (!isVoiceText(annotation) || !annotation.text.trim()) continue;
      if (force) {
        void ensureVoice(annotation.id, true);
      } else if (annotation.voiceKey) {
        attachVoiceAudio(annotation, voiceAudioUrl(annotation.voiceKey), annotation.voiceKey);
      } else if (ttsAvailable) {
        void ensureVoice(annotation.id);
      }
    }
  }

  function pauseVoiceovers(): void {
    voiceStarting.clear();
    for (const audio of voiceAudios.values()) {
      if (!audio.paused) audio.pause();
    }
  }

  function syncVoiceovers(outputMs: number, active: boolean): void {
    const live = new Set<string>();
    for (const annotation of project.annotations) {
      if (!isVoiceText(annotation) || !annotation.text.trim()) continue;
      const audio = voiceAudios.get(annotation.id);
      if (!audio) continue;
      const duration = voiceDuration(annotation);
      const within = active && outputMs >= annotation.startMs && outputMs < annotation.startMs + duration;
      if (!within) {
        if (!audio.paused) audio.pause();
        continue;
      }
      live.add(annotation.id);
      audio.volume = clamp(annotation.voiceVolume ?? 1, 0, 1);
      const target = Math.max(0, (outputMs - annotation.startMs) / 1000);
      if (audio.paused && !voiceStarting.has(annotation.id)) {
        voiceStarting.add(annotation.id);
        try {
          audio.currentTime = target;
        } catch {
          // The audio metadata may not be ready yet; the next tick retries.
        }
        audio
          .play()
          .catch(() => undefined)
          .finally(() => voiceStarting.delete(annotation.id));
      } else if (!audio.paused && Math.abs(audio.currentTime - target) > 0.35) {
        audio.currentTime = target;
      }
    }
    for (const [id, audio] of voiceAudios) {
      if (!live.has(id) && !audio.paused) audio.pause();
    }
  }

  function setVoiceover(annotation: TextAnnotation, enabled: boolean): void {
    if (enabled) {
      patchSelected({ voiceover: true, visible: false });
      if (annotation.voiceKey) {
        attachVoiceAudio(annotation, voiceAudioUrl(annotation.voiceKey), annotation.voiceKey);
      } else {
        scheduleVoice(annotation.id);
      }
    } else {
      patchSelected({ voiceover: false, visible: true });
      removeVoiceAudio(annotation.id);
    }
  }

  function patchVoice(patch: Partial<TextAnnotation>): void {
    const annotation = selectedAnnotation;
    if (!annotation || annotation.type !== 'text') return;
    patchSelected({ ...patch, voiceKey: '', voiceDurationMs: 0 });
    removeVoiceAudio(annotation.id);
    scheduleVoice(annotation.id);
  }

  function selectClip(clipId: string, seek = true): void {
    selectedClipId = clipId;
    selectedKind = null;
    selectedId = null;
    pickingFocus = false;
    const item = compTimeline.clips.find((entry) => entry.clip.id === clipId);
    if (seek && item) void seekTo(outputTimeAt(timeMap, item.startMs));
  }

  function closeOnEscape(event: KeyboardEvent): void {
    if (event.key === 'Escape') addOpen = false;
  }

  async function openAdd(): Promise<void> {
    if (!isComposition) return;
    if (playing) pause();
    addOpen = true;
    error = '';
    try {
      const result = await api.listTakes();
      allTakes = result.takes.filter(
        (item) =>
          item.kind === 'take' && (item.status === 'ready' || item.status === 'partial'),
      );
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }
  }

  function addClip(source: Take): void {
    if (!composition) return;
    pushHistory();
    const clip = defaultCompositionClip(source);
    compSources = { ...compSources, [source.id]: source };
    composition = { ...composition, clips: [...composition.clips, clip] };
    durationMs = compositionTimeline(composition, compSources).durationMs;
    selectedClipId = clip.id;
    selectedKind = null;
    selectedId = null;
    addOpen = false;
    scheduleSave();
    void tick().then(() => {
      setupCanvas();
      const item = compTimeline.clips.find((entry) => entry.clip.id === clip.id);
      if (item) void seekTo(outputTimeAt(timeMap, item.startMs));
    });
  }

  function moveClip(index: number, direction: -1 | 1): void {
    if (!composition) return;
    pushHistory();
    const target = index + direction;
    if (target < 0 || target >= composition.clips.length) return;
    const clips = [...composition.clips];
    const [clip] = clips.splice(index, 1);
    clips.splice(target, 0, clip);
    composition = { ...composition, clips };
    scheduleSave();
  }

  function removeClip(clipId: string): void {
    if (!composition || composition.clips.length <= 1) return;
    pushHistory();
    const index = composition.clips.findIndex((clip) => clip.id === clipId);
    const clips = composition.clips.filter((clip) => clip.id !== clipId);
    composition = { ...composition, clips };
    durationMs = compositionTimeline(composition, compSources).durationMs;
    selectedClipId = clips[Math.max(0, Math.min(index, clips.length - 1))]?.id ?? '';
    scheduleSave();
    void tick().then(() => {
      setupCanvas();
      void seekTo(Math.min(playhead, timelineDurationMs));
    });
  }

  function updateCompClip(
    clipId: string,
    patch: Partial<CompositionClip>,
    redraw = true,
    history = true,
  ): void {
    if (!composition) return;
    if (history) pushHistory();
    composition = {
      ...composition,
      clips: composition.clips.map((clip) =>
        clip.id === clipId ? { ...clip, ...patch } : clip,
      ),
    };
    const nextDuration = compositionTimeline(composition, compSources).durationMs;
    if (nextDuration > 0) durationMs = nextDuration;
    scheduleSave();
    if (redraw) {
      setupCanvas();
      if (!playing) draw();
    }
  }

  function updateCompFrame(
    clipId: string,
    patch: Partial<CompositionClipFrame>,
    history = true,
  ): void {
    const clip = composition?.clips.find((item) => item.id === clipId);
    if (!clip) return;
    updateCompClip(clipId, { frame: { ...clip.frame, ...patch } }, true, history);
  }

  function setClipTrim(
    clip: CompositionClip,
    edge: 'start' | 'end',
    valueSeconds: number,
  ): void {
    const source = compSources[clip.takeId];
    if (!source || !Number.isFinite(valueSeconds)) return;
    const ms = Math.round(valueSeconds * 1000);
    const max = Math.max(1, source.durationMs);
    let start = clip.trim.startMs;
    let end = clip.trim.endMs || max;
    if (edge === 'start') start = clamp(ms, 0, Math.max(0, end - 100));
    else end = clamp(ms, Math.min(max, start + 100), max);
    updateCompClip(clip.id, { trim: { startMs: start, endMs: end } });
    void seekTo(Math.min(playhead, timelineDurationMs));
  }

  function setClipCropPx(
    clip: CompositionClip,
    edge: keyof CropSettings,
    px: number,
  ): void {
    const source = compSources[clip.takeId];
    if (!source) return;
    const axis = edge === 'top' || edge === 'bottom' ? source.height : source.width;
    const crop = normalizeCrop({ ...clip.crop, [edge]: px / Math.max(1, axis) });
    updateCompClip(clip.id, { crop });
  }

  function setClipRadiusPx(clip: CompositionClip, px: number): void {
    const source = compSources[clip.takeId];
    if (!source) return;
    const bodyHeight = Math.max(1, source.height * (1 - clip.crop.top - clip.crop.bottom));
    updateCompFrame(clip.id, { radius: clamp(px, 0, bodyHeight * 0.08) / bodyHeight });
  }

  function clipBodyPx(clip: CompositionClip): { width: number; height: number } {
    const source = compSources[clip.takeId];
    if (!source) return { width: 1, height: 1 };
    return {
      width: source.width * (1 - clip.crop.left - clip.crop.right),
      height: source.height * (1 - clip.crop.top - clip.crop.bottom),
    };
  }

  function clipDuration(clip: CompositionClip): number {
    return Math.max(0, clip.trim.endMs - clip.trim.startMs);
  }

  function scheduleSave(): void {
    if (!take || !projectLoaded) return;
    saveState = 'dirty';
    if (saveTimer !== null) window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      void saveNow();
    }, 650);
  }

  async function saveNow(): Promise<void> {
    if (!take || !projectLoaded) return;
    if (saveTimer !== null) {
      window.clearTimeout(saveTimer);
      saveTimer = null;
    }
    saveState = 'saving';
    try {
      if (isComposition && composition) {
        const dims = compositionOutputDimensions(composition, compSources);
        await api.saveComposition(take.id, {
          project: { ...composition, edit: clone(project) },
          width: dims.width,
          height: dims.height,
          durationMs: baseTimeMap.outputDurationMs,
        });
      } else {
        await api.saveProject(take.id, clone(project));
      }
      saveState = 'saved';
    } catch (cause) {
      saveState = 'error';
      error = cause instanceof Error ? cause.message : String(cause);
    }
  }

  function cloneComposition(value: CompositionProject): CompositionProject {
    return JSON.parse(JSON.stringify(value)) as CompositionProject;
  }

  function snapshot(): EditorSnapshot {
    return {
      project: clone(project),
      composition: composition ? cloneComposition(composition) : null,
    };
  }

  function pushHistory(): void {
    const now = Date.now();
    if (now - lastHistoryAt <= 350) return;
    undoStack.push(snapshot());
    if (undoStack.length > 80) undoStack.shift();
    redoStack = [];
    lastHistoryAt = now;
  }

  function restoreSnapshot(value: EditorSnapshot): void {
    pauseVoiceovers();
    project = value.project;
    composition = value.composition;
    if (isComposition && composition) {
      durationMs = compositionTimeline(composition, compSources).durationMs;
      selectedClipId = composition.clips.some((clip) => clip.id === selectedClipId)
        ? selectedClipId
        : (composition.clips[0]?.id ?? '');
      setupCanvas();
    }
    clearSelectionIfMissing();
    scheduleSave();
    draw();
    prepareVoiceovers();
  }

  function commit(next: TakeProject, history = true): void {
    if (history) pushHistory();
    if (!next.links || next.links.length === 0) {
      project = next;
    } else {
      // The time map only changes when the time effects change; reusing it keeps linked drags smooth.
      const map = next.time === project.time ? timeMap : buildTimeMap(next, durationMs);
      project = resolveLinks(next, map);
    }
    scheduleSave();
  }

  function undo(): void {
    const previous = undoStack.pop();
    if (!previous) return;
    redoStack.push(snapshot());
    restoreSnapshot(previous);
  }

  function redo(): void {
    const next = redoStack.pop();
    if (!next) return;
    undoStack.push(snapshot());
    restoreSnapshot(next);
  }

  function clearSelectionIfMissing(): void {
    if (
      isComposition &&
      composition &&
      !composition.clips.some((clip) => clip.id === selectedClipId)
    ) {
      selectedClipId = composition.clips[0]?.id ?? '';
    }
    if (selectedKind === 'zoom' && !project.zoom.some((item) => item.id === selectedId)) {
      selectedKind = null;
      selectedId = null;
    }
    if (
      selectedKind === 'annotation' &&
      !project.annotations.some((item) => item.id === selectedId)
    ) {
      selectedKind = null;
      selectedId = null;
    }
    if (selectedKind === 'hold' && !project.time.holds.some((item) => item.id === selectedId)) {
      selectedKind = null;
      selectedId = null;
    }
    if (selectedKind === 'speed' && !project.time.speeds.some((item) => item.id === selectedId)) {
      selectedKind = null;
      selectedId = null;
    }
    if (
      selectedKind === 'placeholder' &&
      !project.time.placeholders.some((item) => item.id === selectedId)
    ) {
      selectedKind = null;
      selectedId = null;
    }
    if (
      selectedKind === 'cutout' &&
      !project.time.cutouts.some((item) => item.id === selectedId)
    ) {
      selectedKind = null;
      selectedId = null;
    }
  }

  function revealInList(id: string): void {
    void tick().then(() => {
      const row = document.querySelector<HTMLElement>(
        `.element-list [data-item-id="${CSS.escape(id)}"]`,
      );
      row?.scrollIntoView({ block: 'nearest' });
    });
  }

  function revealInTimeline(id: string): void {
    void tick().then(() => {
      const scroll = timelineScrollEl;
      if (!scroll) return;
      const bar = scroll.querySelector<HTMLElement>(
        `.timeline-bar[data-timeline-id="${CSS.escape(id)}"]`,
      );
      if (!bar) return;
      const viewport = scroll.getBoundingClientRect();
      const target = bar.getBoundingClientRect();
      const stickyTop = viewport.top + (rulerEl?.offsetHeight ?? 20) + 4;
      const bottom = viewport.bottom - 4;
      if (target.top < stickyTop) {
        scroll.scrollTop -= stickyTop - target.top;
      } else if (target.bottom > bottom) {
        scroll.scrollTop += target.bottom - bottom;
      }
      // At higher zoom the bar may be outside the horizontal viewport as well.
      const margin = 36;
      if (target.left < viewport.left + margin) {
        scroll.scrollLeft -= viewport.left + margin - target.left;
      } else if (target.right > viewport.right - margin) {
        scroll.scrollLeft += target.right - (viewport.right - margin);
      }
    });
  }

  function selectZoom(segment: ZoomSegment, seek = true): void {
    pause();
    selectedKind = 'zoom';
    selectedId = segment.id;
    activeTool = 'select';
    pickingFocus = false;
    if (seek) {
      // Land just inside the ramp so the selected zoom is visible instead of at its 1× edge.
      const ramp = Math.min(
        segment.rampMs ?? DEFAULT_ZOOM_RAMP_MS,
        Math.max(0, (segment.endMs - segment.startMs) / 2),
      );
      const target = Math.min(
        segment.startMs + ramp,
        Math.max(segment.startMs, segment.endMs - 50),
      );
      void seekTo(target);
    }
    revealInList(segment.id);
  }

  function selectAnnotation(annotation: Annotation, seek = true): void {
    pause();
    selectedKind = 'annotation';
    selectedId = annotation.id;
    activeTool = 'select';
    pickingFocus = false;
    if (seek) {
      // Enter animations start at zero; seeking past the entry makes the item visible immediately.
      const enter = annotation.enterMs ?? DEFAULT_ENTER_MS;
      const offset = Math.min(enter, Math.max(0, (annotation.endMs - annotation.startMs) / 2));
      const target = Math.min(
        annotation.startMs + offset,
        Math.max(annotation.startMs, annotation.endMs - 50),
      );
      void seekTo(target);
    }
    revealInList(annotation.id);
  }

  function selectHold(hold: HoldSegment, seek = true): void {
    pause();
    selectedKind = 'hold';
    selectedId = hold.id;
    activeTool = 'select';
    pickingFocus = false;
    if (seek) {
      const timed = timeMap.holds.find((item) => item.id === hold.id);
      if (timed) void seekTo(timed.outStartMs + Math.min(200, hold.durationMs / 2));
    }
    revealInList(hold.id);
  }

  function selectSpeed(segment: SpeedSegment, seek = true): void {
    pause();
    selectedKind = 'speed';
    selectedId = segment.id;
    activeTool = 'select';
    pickingFocus = false;
    if (seek) {
      const timed = timeMap.speeds.find((item) => item.id === segment.id);
      if (timed) {
        void seekTo(timed.outStartMs + Math.min(300, (timed.outEndMs - timed.outStartMs) / 2));
      }
    }
    revealInList(segment.id);
  }

  function selectPlaceholder(placeholder: PlaceholderSegment, seek = true): void {
    pause();
    selectedKind = 'placeholder';
    selectedId = placeholder.id;
    activeTool = 'select';
    pickingFocus = false;
    if (seek) {
      const timed = timeMap.placeholders.find((item) => item.id === placeholder.id);
      if (timed) void seekTo(timed.outStartMs + Math.min(200, placeholder.durationMs / 2));
    }
    revealInList(placeholder.id);
  }

  function selectCutout(cutout: CutoutSegment, seek = true): void {
    pause();
    selectedKind = 'cutout';
    selectedId = cutout.id;
    activeTool = 'select';
    pickingFocus = false;
    if (seek) void seekTo(cutout.startMs);
    revealInList(cutout.id);
  }

  function selectEntry(entry: TimelineEntry, seek = true): void {
    if (entry.kind === 'zoom') {
      const segment = project.zoom.find((item) => item.id === entry.id);
      if (segment) selectZoom(segment, seek);
    } else if (entry.kind === 'hold') {
      const hold = project.time.holds.find((item) => item.id === entry.id);
      if (hold) selectHold(hold, seek);
    } else if (entry.kind === 'speed') {
      const segment = project.time.speeds.find((item) => item.id === entry.id);
      if (segment) selectSpeed(segment, seek);
    } else if (entry.kind === 'placeholder') {
      const placeholder = project.time.placeholders.find((item) => item.id === entry.id);
      if (placeholder) selectPlaceholder(placeholder, seek);
    } else if (entry.kind === 'cutout') {
      const cutout = project.time.cutouts.find((item) => item.id === entry.id);
      if (cutout) selectCutout(cutout, seek);
    } else {
      const annotation = project.annotations.find((item) => item.id === entry.id);
      if (annotation) selectAnnotation(annotation, seek);
    }
    revealInTimeline(entry.id);
  }

  function entrySubLabel(entry: TimelineEntry): string {
    if (entry.kind === 'zoom') return 'Zoom';
    if (entry.kind === 'hold') return 'Freeze';
    if (entry.kind === 'speed') return 'Speed';
    if (entry.kind === 'placeholder') return 'Placeholder';
    if (entry.kind === 'cutout') return 'Cut out';
    if (entry.type === 'redact') return 'Redaction';
    if (entry.type === 'highlight') return 'Highlighter';
    if (entry.type === 'view3d') return '3D view';
    if (entry.type === 'placeholder') return 'Placeholder';
    if (entry.type === 'cutout') return 'Cut out';
    if (entry.type === 'text') return 'Text';
    if (entry.type === 'ring') return 'Click ring';
    return 'Shape';
  }

  function annotationEyebrow(annotation: Annotation): string {
    switch (annotation.type) {
      case 'text':
        return annotation.voiceover ? 'Voiceover' : 'Text';
      case 'ring':
        return 'Click ring';
      case 'redact':
        return 'Redaction';
      case 'highlight':
        return 'Highlighter';
      case 'view3d':
        return '3D view';
      default:
        return 'Shape';
    }
  }

  function annotationTitle(annotation: Annotation): string {
    switch (annotation.type) {
      case 'text':
        return annotation.voiceover ? 'Voiceover line' : 'Annotation';
      case 'ring':
        return 'Click ring';
      case 'redact':
        return 'Hide area';
      case 'highlight':
        return 'Highlighter';
      case 'view3d':
        return '3D view';
      default:
        return annotation.type;
    }
  }

  function patchCrop(patch: Partial<CropSettings>): void {
    const next = { ...project.crop, ...patch };
    let top = clamp(next.top, 0, 0.45);
    let bottom = clamp(next.bottom, 0, 0.45);
    let left = clamp(next.left, 0, 0.45);
    let right = clamp(next.right, 0, 0.45);
    if (top + bottom > 0.9) {
      const factor = 0.9 / (top + bottom);
      top *= factor;
      bottom *= factor;
    }
    if (left + right > 0.9) {
      const factor = 0.9 / (left + right);
      left *= factor;
      right *= factor;
    }

    const crop = { top, right, bottom, left };
    const oldWidth = Math.max(0.05, 1 - project.crop.left - project.crop.right);
    const oldHeight = Math.max(0.05, 1 - project.crop.top - project.crop.bottom);
    const newWidth = Math.max(0.05, 1 - left - right);
    const newHeight = Math.max(0.05, 1 - top - bottom);
    const mapX = (x: number) => (project.crop.left + x * oldWidth - left) / newWidth;
    const mapY = (y: number) => (project.crop.top + y * oldHeight - top) / newHeight;
    const scaleY = oldHeight / newHeight;
    const annotations = project.annotations.map((annotation): Annotation => {
      if (annotation.type === 'view3d') return annotation;
      if (annotation.type === 'text') {
        return { ...annotation, x: mapX(annotation.x), y: mapY(annotation.y), size: annotation.size * scaleY };
      }
      if (annotation.type === 'ring') {
        return { ...annotation, x: mapX(annotation.x), y: mapY(annotation.y), radius: annotation.radius * scaleY };
      }
      return {
        ...annotation,
        x1: mapX(annotation.x1),
        y1: mapY(annotation.y1),
        x2: mapX(annotation.x2),
        y2: mapY(annotation.y2),
      };
    });
    const zoom = project.zoom.map((segment) => ({
      ...segment,
      x: mapX(segment.x),
      y: mapY(segment.y),
    }));
    commit({ ...project, crop, annotations, zoom });
  }

  function resetCrop(): void {
    patchCrop({ top: 0, right: 0, bottom: 0, left: 0 });
  }

  function patchFrame(patch: Partial<FrameSettings>): void {
    commit({ ...project, frame: { ...project.frame, ...patch } });
  }

  function setFrameEnabled(enabled: boolean): void {
    const title =
      enabled && !project.frame.title.trim() && take ? take.title : project.frame.title;
    patchFrame({ enabled, title });
  }

  const FREEZE_MS = 2500;
  const PLACEHOLDER_MS = 2000;
  const SPEED_SOURCE_MS = 4000;
  const SPEED_RAMP_MS = 600;
  const CUTOUT_MS = 2000;

  /**
   * Applies the exact overlay remap after a time effect changes the source-to-output mapping.
   * The draft already contains the new effect; every output-time range is converted through source
   * time so edges inside the effect move with it while animation flanks stay absolute.
   */
  function remapAfterEffect(draft: TakeProject): TakeProject {
    const nextMap = buildTimeMap({ time: draft.time }, durationMs);
    return remapProjectOverlays(draft, baseTimeMap, nextMap);
  }

  function resyncAfterTiming(): void {
    void tick().then(() => {
      if (projectLoaded) void seekTo(playhead);
    });
  }

  function addHold(): void {
    if (!durationMs) return;
    pause();
    const atOutput = clamp(playhead, 0, timelineDurationMs);
    const source = Math.round(sourceTimeAt(timeMap, atOutput));
    const hold: HoldSegment = { id: newId(), atMs: source, durationMs: FREEZE_MS };
    const draft: TakeProject = {
      ...project,
      time: {
        ...project.time,
        holds: [...project.time.holds, hold].sort((a, b) => a.atMs - b.atMs),
      },
    };
    commit(remapAfterEffect(draft));
    selectedKind = 'hold';
    selectedId = hold.id;
    activeTool = 'select';
    pickingFocus = false;
    revealInTimeline(hold.id);
  }

  function addSpeed(): void {
    if (!durationMs) return;
    pause();
    const atOutput = clamp(playhead, 0, timelineDurationMs);
    const source = Math.round(sourceTimeAt(timeMap, atOutput));
    const startMs = clamp(source, 0, Math.max(0, durationMs - 500));
    const endMs = clamp(startMs + SPEED_SOURCE_MS, startMs + 500, durationMs);
    const segment: SpeedSegment = {
      id: newId(),
      startMs,
      endMs,
      speed: 2,
      rampMs: SPEED_RAMP_MS,
    };
    const draft: TakeProject = {
      ...project,
      time: {
        ...project.time,
        speeds: [...project.time.speeds, segment].sort((a, b) => a.startMs - b.startMs),
      },
    };
    commit(remapAfterEffect(draft));
    selectedKind = 'speed';
    selectedId = segment.id;
    activeTool = 'select';
    pickingFocus = false;
    revealInTimeline(segment.id);
  }

  function setHoldDuration(hold: HoldSegment, valueSeconds: number): void {
    if (!Number.isFinite(valueSeconds)) return;
    pause();
    const nextDurationMs = clamp(Math.round(valueSeconds * 1000), 100, 60_000);
    const delta = nextDurationMs - hold.durationMs;
    if (!delta) return;
    const draft: TakeProject = {
      ...project,
      time: {
        ...project.time,
        holds: project.time.holds.map((item) =>
          item.id === hold.id ? { ...item, durationMs: nextDurationMs } : item,
        ),
      },
    };
    commit(remapAfterEffect(draft));
    resyncAfterTiming();
  }

  function deleteHold(hold: HoldSegment): void {
    const draft: TakeProject = {
      ...project,
      time: {
        ...project.time,
        holds: project.time.holds.filter((item) => item.id !== hold.id),
      },
    };
    commit(remapAfterEffect(draft));
    clearSelection();
    resyncAfterTiming();
  }

  function patchSpeed(segment: SpeedSegment, patch: Partial<SpeedSegment>): void {
    pause();
    const updated: SpeedSegment = {
      ...segment,
      ...patch,
      startMs: clamp(patch.startMs ?? segment.startMs, 0, Math.max(0, durationMs - 100)),
      endMs: clamp(patch.endMs ?? segment.endMs, 0, durationMs),
      speed: clamp(patch.speed ?? segment.speed, 0.1, 10),
      rampMs: clamp(patch.rampMs ?? segment.rampMs, 0, 4000),
    };
    if (updated.endMs <= updated.startMs + 100) return;
    const draft: TakeProject = {
      ...project,
      time: {
        ...project.time,
        speeds: project.time.speeds
          .map((item) => (item.id === segment.id ? updated : item))
          .sort((a, b) => a.startMs - b.startMs),
      },
    };
    commit(remapAfterEffect(draft));
    resyncAfterTiming();
  }

  function deleteSpeed(segment: SpeedSegment): void {
    const draft: TakeProject = {
      ...project,
      time: {
        ...project.time,
        speeds: project.time.speeds.filter((item) => item.id !== segment.id),
      },
    };
    commit(remapAfterEffect(draft));
    clearSelection();
    resyncAfterTiming();
  }

  function addCutout(): void {
    if (!timelineDurationMs) return;
    pause();
    const startMs = clamp(playhead, 0, Math.max(0, timelineDurationMs - 200));
    const endMs = Math.min(timelineDurationMs, startMs + CUTOUT_MS);
    if (endMs <= startMs + 200) return;
    const cutout: CutoutSegment = { id: newId(), startMs, endMs };
    commit({
      ...project,
      time: {
        ...project.time,
        cutouts: [...project.time.cutouts, cutout].sort((a, b) => a.startMs - b.startMs),
      },
    });
    selectedKind = 'cutout';
    selectedId = cutout.id;
    activeTool = 'select';
    pickingFocus = false;
    revealInTimeline(cutout.id);
  }

  function addPlaceholder(): void {
    if (!durationMs) return;
    pause();
    const atOutput = clamp(playhead, 0, timelineDurationMs);
    const source = Math.round(sourceTimeAt(timeMap, atOutput));
    const placeholder: PlaceholderSegment = {
      id: newId(),
      atMs: source,
      durationMs: PLACEHOLDER_MS,
    };
    const draft: TakeProject = {
      ...project,
      time: {
        ...project.time,
        placeholders: [...project.time.placeholders, placeholder].sort(
          (a, b) => a.atMs - b.atMs,
        ),
      },
    };
    commit(remapAfterEffect(draft));
    selectedKind = 'placeholder';
    selectedId = placeholder.id;
    activeTool = 'select';
    pickingFocus = false;
    revealInTimeline(placeholder.id);
  }

  function setPlaceholderDuration(placeholder: PlaceholderSegment, valueSeconds: number): void {
    if (!Number.isFinite(valueSeconds)) return;
    pause();
    const nextDurationMs = clamp(Math.round(valueSeconds * 1000), 100, 60_000);
    const delta = nextDurationMs - placeholder.durationMs;
    if (!delta) return;
    const draft: TakeProject = {
      ...project,
      time: {
        ...project.time,
        placeholders: project.time.placeholders.map((item) =>
          item.id === placeholder.id ? { ...item, durationMs: nextDurationMs } : item,
        ),
      },
    };
    commit(remapAfterEffect(draft));
    resyncAfterTiming();
  }

  function deletePlaceholder(placeholder: PlaceholderSegment): void {
    const draft: TakeProject = {
      ...project,
      time: {
        ...project.time,
        placeholders: project.time.placeholders.filter(
          (item) => item.id !== placeholder.id,
        ),
      },
    };
    commit(remapAfterEffect(draft));
    clearSelection();
    resyncAfterTiming();
  }

  function patchCutoutRange(segment: CutoutSegment, nextStartMs: number, nextRemovedMs: number): void {
    if (!Number.isFinite(nextStartMs) || !Number.isFinite(nextRemovedMs)) return;
    pause();
    const removed = clamp(Math.round(nextRemovedMs), 200, 60_000);
    const startMs = clamp(Math.round(nextStartMs), 0, Math.max(0, timelineDurationMs - 200));
    const endMs = Math.min(timelineDurationMs, startMs + removed);
    if (endMs <= startMs + 100) return;
    commit({
      ...project,
      time: {
        ...project.time,
        cutouts: project.time.cutouts
          .map((item) => (item.id === segment.id ? { ...item, startMs, endMs } : item))
          .sort((a, b) => a.startMs - b.startMs),
      },
    });
    resyncAfterTiming();
  }

  function deleteCutout(segment: CutoutSegment): void {
    commit({
      ...project,
      time: {
        ...project.time,
        cutouts: project.time.cutouts.filter((item) => item.id !== segment.id),
      },
    });
    clearSelection();
    resyncAfterTiming();
  }

  function patchSelected(patch: Record<string, unknown>): void {
    if (!selectedId || !selectedKind) return;
    if (selectedKind !== 'zoom' && selectedKind !== 'annotation') return;
    if (selectedKind === 'zoom') {
      commit({
        ...project,
        zoom: project.zoom.map((item) =>
          item.id === selectedId ? ({ ...item, ...patch } as ZoomSegment) : item,
        ),
      });
      return;
    }
    commit({
      ...project,
      annotations: project.annotations.map((item) =>
        item.id === selectedId ? ({ ...item, ...patch } as Annotation) : item,
      ),
    });
  }

  const TIMELINE_ZOOM_STEPS = [1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32];

  function entryLinks(id: string): TimeLink[] {
    return (project.links ?? []).filter((link) => link.followerId === id);
  }

  function isEdgeLinked(id: string, edge: TimeEdge): boolean {
    return (project.links ?? []).some(
      (link) => link.followerId === id && link.followerEdge === edge,
    );
  }

  function isLinkableEntry(entry: TimelineEntry): boolean {
    return entry.kind === 'annotation' || entry.kind === 'zoom' || entry.kind === 'cutout';
  }

  function linkLabel(id: string): string {
    const target = timeline.entries.find((entry) => entry.id === id);
    return target ? target.label : 'missing element';
  }

  function linkSummary(id: string): string {
    return entryLinks(id)
      .map((link) => `${link.followerEdge} follows ${linkLabel(link.targetId)} ${link.targetEdge}`)
      .join(' · ');
  }

  function refAction(
    entry: TimelineEntry,
    edge: TimeEdge,
    targetEdge: TimeEdge,
  ): { enabled: boolean; title: string } {
    if (!selectedEntry) {
      return { enabled: false, title: 'Select a reference element first' };
    }
    if (selectedEntry.id === entry.id) {
      return { enabled: false, title: 'This element is the reference' };
    }
    if (isLinkableEntry(entry) && !canCreateLink(entry, edge, selectedEntry, targetEdge)) {
      return {
        enabled: false,
        title: 'Not possible: the link would cross the other edge or the timeline end',
      };
    }
    const mode = isLinkableEntry(entry) ? 'link' : 'one-shot';
    const length = edge === 'start' ? 'length kept' : 'length changes';
    return {
      enabled: true,
      title: `Align ${edge} to ${selectedEntry.label} ${targetEdge} (${mode}, ${length})`,
    };
  }

  function linkWouldCycle(links: TimeLink[], followerId: string, targetId: string): boolean {
    const queue = [targetId];
    const seen = new Set<string>();
    while (queue.length > 0) {
      const current = queue.shift() as string;
      if (current === followerId) return true;
      if (seen.has(current)) continue;
      seen.add(current);
      for (const link of links) {
        if (link.followerId === current) queue.push(link.targetId);
      }
    }
    return false;
  }

  function entryOutputRange(
    source: TakeProject,
    id: string,
  ): { startMs: number; endMs: number } | null {
    const annotation = source.annotations.find((item) => item.id === id);
    if (annotation) return { startMs: annotation.startMs, endMs: annotation.endMs };
    const zoom = source.zoom.find((item) => item.id === id);
    if (zoom) return { startMs: zoom.startMs, endMs: zoom.endMs };
    const cutout = source.time.cutouts.find((item) => item.id === id);
    if (cutout) return { startMs: cutout.startMs, endMs: cutout.endMs };
    const hold = timeMap.holds.find((item) => item.id === id);
    if (hold) return { startMs: hold.outStartMs, endMs: hold.outEndMs };
    const placeholder = timeMap.placeholders.find((item) => item.id === id);
    if (placeholder) return { startMs: placeholder.outStartMs, endMs: placeholder.outEndMs };
    const speed = timeMap.speeds.find((item) => item.id === id);
    if (speed) return { startMs: speed.outStartMs, endMs: speed.outEndMs };
    return null;
  }

  /**
   * A link is only allowed when, after resolving it together with the follower's existing links,
   * every pinned edge actually reaches its target and the element still has a positive range.
   */
  function canCreateLink(
    entry: TimelineEntry,
    edge: TimeEdge,
    target: TimelineEntry,
    targetEdge: TimeEdge,
  ): boolean {
    if (entry.id === target.id) return false;
    const links = project.links ?? [];
    if (linkWouldCycle(links, entry.id, target.id)) return false;
    const candidate: TimeLink = {
      id: 'candidate',
      followerId: entry.id,
      followerEdge: edge,
      targetId: target.id,
      targetEdge,
    };
    const nextLinks = [
      ...links.filter((link) => !(link.followerId === entry.id && link.followerEdge === edge)),
      candidate,
    ];
    const resolved = resolveLinks({ ...project, links: nextLinks }, timeMap);
    for (const link of nextLinks.filter((item) => item.followerId === entry.id)) {
      const follower = entryOutputRange(resolved, link.followerId);
      const targetRange = entryOutputRange(resolved, link.targetId);
      if (!follower || !targetRange) return false;
      if (follower.endMs - follower.startMs < 200) return false;
      const actual = link.followerEdge === 'start' ? follower.startMs : follower.endMs;
      const wanted = link.targetEdge === 'start' ? targetRange.startMs : targetRange.endMs;
      if (Math.abs(actual - wanted) > 2) return false;
    }
    return true;
  }

  /** Applies an output edge to an element. Aligning a start moves it and keeps its length. */
  function rangeWithEdge(
    startMs: number,
    endMs: number,
    edge: TimeEdge,
    wantedMs: number,
  ): { startMs: number; endMs: number } {
    const max = timelineDurationMs;
    const wanted = Math.round(wantedMs);
    if (edge === 'start') {
      const length = Math.min(max, Math.max(200, endMs - startMs));
      const start = clamp(wanted, 0, Math.max(0, max - length));
      return { startMs: start, endMs: Math.min(max, start + length) };
    }
    const minimumEnd = Math.min(max, startMs + 200);
    const end = clamp(wanted, minimumEnd, max);
    if (end < startMs + 200) return { startMs: Math.max(0, end - 200), endMs: end };
    return { startMs, endMs: end };
  }

  /**
   * A speed edge lives in source time, and changing it rewrites the output timeline. Converting the
   * requested output time through the old map is therefore wrong: the new segment changes the very
   * mapping that produced the playhead. The helper searches the source boundary under candidate
   * maps, and patchSpeed then applies it with the usual overlay shift.
   */
  function alignSpeedEdge(segment: SpeedSegment, edge: TimeEdge, wantedMs: number): void {
    if (edge === 'start') {
      patchSpeed(segment, findSpeedStartPreservingLength(project, durationMs, segment, wantedMs));
      return;
    }
    const boundary = findSpeedBoundary(project, durationMs, segment, 'end', wantedMs);
    patchSpeed(segment, { endMs: boundary });
  }

  function applyEntryEdge(entry: TimelineEntry, edge: TimeEdge, wantedMs: number): void {
    if (entry.kind === 'annotation') {
      const item = project.annotations.find((annotation) => annotation.id === entry.id);
      if (!item) return;
      const range = rangeWithEdge(item.startMs, item.endMs, edge, wantedMs);
      commit({
        ...project,
        annotations: project.annotations.map((annotation) =>
          annotation.id === item.id ? { ...annotation, ...range } : annotation,
        ),
      });
      return;
    }
    if (entry.kind === 'zoom') {
      const item = project.zoom.find((segment) => segment.id === entry.id);
      if (!item) return;
      const range = rangeWithEdge(item.startMs, item.endMs, edge, wantedMs);
      commit({
        ...project,
        zoom: project.zoom.map((segment) =>
          segment.id === item.id ? { ...segment, ...range } : segment,
        ),
      });
      return;
    }
    if (entry.kind === 'cutout') {
      const item = project.time.cutouts.find((cutout) => cutout.id === entry.id);
      if (!item) return;
      const range = rangeWithEdge(item.startMs, item.endMs, edge, wantedMs);
      commit({
        ...project,
        time: {
          ...project.time,
          cutouts: project.time.cutouts.map((cutout) =>
            cutout.id === item.id ? { ...cutout, ...range } : cutout,
          ),
        },
      });
      return;
    }
    if (entry.kind === 'speed') {
      const item = project.time.speeds.find((segment) => segment.id === entry.id);
      if (!item) return;
      // The segment is stored in source time; the output timeline changes with the edit.
      alignSpeedEdge(item, edge, wantedMs);
      return;
    }
    if (entry.kind === 'hold') {
      const item = project.time.holds.find((hold) => hold.id === entry.id);
      if (!item) return;
      if (edge === 'end') {
        const timed = timeMap.holds.find((hold) => hold.id === item.id);
        const outStart = timed ? timed.outStartMs : outputTimeAt(timeMap, item.atMs, false);
        setHoldDuration(item, clamp(wantedMs - outStart, 100, 60_000) / 1000);
        return;
      }
      const atMs = sourceTimeAt(timeMap, wantedMs);
      commit({
        ...project,
        time: {
          ...project.time,
          holds: project.time.holds
            .map((hold) =>
              hold.id === item.id ? { ...hold, atMs: clamp(Math.round(atMs), 0, durationMs) } : hold,
            )
            .sort((a, b) => a.atMs - b.atMs),
        },
      });
      return;
    }
    if (entry.kind === 'placeholder') {
      const item = project.time.placeholders.find((placeholder) => placeholder.id === entry.id);
      if (!item) return;
      if (edge === 'end') {
        const timed = timeMap.placeholders.find((placeholder) => placeholder.id === item.id);
        const outStart = timed ? timed.outStartMs : outputTimeAt(timeMap, item.atMs, false);
        setPlaceholderDuration(item, clamp(wantedMs - outStart, 100, 60_000) / 1000);
        return;
      }
      const atMs = sourceTimeAt(timeMap, wantedMs);
      commit({
        ...project,
        time: {
          ...project.time,
          placeholders: project.time.placeholders
            .map((placeholder) =>
              placeholder.id === item.id
                ? { ...placeholder, atMs: clamp(Math.round(atMs), 0, durationMs) }
                : placeholder,
            )
            .sort((a, b) => a.atMs - b.atMs),
        },
      });
    }
  }

  function createEdgeLink(
    entry: TimelineEntry,
    edge: TimeEdge,
    target: TimelineEntry,
    targetEdge: TimeEdge,
  ): void {
    const links = project.links ?? [];
    if (linkWouldCycle(links, entry.id, target.id)) {
      showLinkNotice('A link cycle is not allowed.');
      return;
    }
    if (!canCreateLink(entry, edge, target, targetEdge)) {
      showLinkNotice('That link would cross the other edge or the timeline end.');
      return;
    }
    const existing = links.find(
      (link) => link.followerId === entry.id && link.followerEdge === edge,
    );
    const next: TimeLink = {
      id: existing?.id ?? newId(),
      followerId: entry.id,
      followerEdge: edge,
      targetId: target.id,
      targetEdge,
    };
    commit({
      ...project,
      links: [
        ...links.filter((link) => !(link.followerId === entry.id && link.followerEdge === edge)),
        next,
      ],
    });
  }

  function unlinkEntry(id: string): void {
    const links = project.links ?? [];
    const next = links.filter((link) => link.followerId !== id);
    if (next.length === links.length) return;
    commit({ ...project, links: next });
  }

  /**
   * Aligns one edge. The playhead is an absolute reference; the selected element is an absolute
   * reference too, but a linkable follower keeps following it on later changes.
   */
  function alignEntry(
    entry: TimelineEntry,
    edge: TimeEdge,
    reference: 'playhead' | 'selected',
    targetEdge: TimeEdge = edge,
  ): void {
    if (!timelineDurationMs) return;
    pause();
    if (reference === 'playhead') {
      applyEntryEdge(entry, edge, playhead);
      return;
    }
    if (!selectedEntry || selectedEntry.id === entry.id) return;
    if (isLinkableEntry(entry)) {
      createEdgeLink(entry, edge, selectedEntry, targetEdge);
      return;
    }
    applyEntryEdge(
      entry,
      edge,
      targetEdge === 'start' ? selectedEntry.startMs : selectedEntry.endMs,
    );
  }

  function setSelectedTime(field: 'startMs' | 'endMs', valueSeconds: number): void {
    if (!Number.isFinite(valueSeconds)) return;
    const item = selectedKind === 'zoom' ? selectedZoom : selectedAnnotation;
    if (!item) return;
    if (isEdgeLinked(item.id, field === 'startMs' ? 'start' : 'end')) return;
    const range = rangeWithEdge(
      item.startMs,
      item.endMs,
      field === 'startMs' ? 'start' : 'end',
      Math.round(valueSeconds * 1000),
    );
    patchSelected(range);
  }

  function setSelectedBoundary(field: 'startMs' | 'endMs'): void {
    const item = selectedKind === 'zoom' ? selectedZoom : selectedAnnotation;
    if (!item) return;
    if (isEdgeLinked(item.id, field === 'startMs' ? 'start' : 'end')) return;
    const range = rangeWithEdge(
      item.startMs,
      item.endMs,
      field === 'startMs' ? 'start' : 'end',
      playhead,
    );
    patchSelected(range);
  }

  function setSelectedDuration(valueSeconds: number): void {
    if (!Number.isFinite(valueSeconds)) return;
    const item = selectedKind === 'zoom' ? selectedZoom : selectedAnnotation;
    if (!item) return;
    if (isEdgeLinked(item.id, 'end')) return;
    const wanted = clamp(Math.round(valueSeconds * 1000), 200, timelineDurationMs);
    let start = item.startMs;
    let end = start + wanted;
    if (end > timelineDurationMs) {
      end = timelineDurationMs;
      start = Math.max(0, end - wanted);
    }
    patchSelected({ startMs: start, endMs: end });
  }

  function setTrim(field: 'startMs' | 'endMs', valueSeconds: number): void {
    if (!Number.isFinite(valueSeconds)) return;
    const ms = Math.round(valueSeconds * 1000);
    let start = project.trim.startMs;
    let end = project.trim.endMs || timelineDurationMs;
    if (field === 'startMs') start = clamp(ms, 0, end - 200);
    else end = clamp(ms, start + 200, timelineDurationMs);
    commit({ ...project, trim: { startMs: start, endMs: end } });
  }

  function setTool(tool: Tool): void {
    activeTool = tool;
    pickingFocus = false;
    if (tool !== 'select') pause();
  }

  function addZoom(): void {
    if (!timelineDurationMs) return;
    const start = clamp(playhead, 0, Math.max(0, timelineDurationMs - 200));
    const end = Math.min(timelineDurationMs, start + 3000);
    if (end - start < 200) return;
    const segment: ZoomSegment = {
      id: newId(),
      startMs: start,
      endMs: end,
      scale: 1.6,
      x: 0.5,
      y: 0.5,
      ease: 'inOut',
      rampMs: DEFAULT_ZOOM_RAMP_MS,
    };
    commit({ ...project, zoom: [...project.zoom, segment] });
    markPreview(segment.id);
    selectedKind = 'zoom';
    selectedId = segment.id;
    activeTool = 'select';
    revealInTimeline(segment.id);
  }

  function addView3D(): void {
    if (!timelineDurationMs) return;
    if (!isComposition && !project.frame.enabled) return;
    const start = clamp(playhead, 0, Math.max(0, timelineDurationMs - 200));
    const end = Math.min(timelineDurationMs, start + 4000);
    if (end - start < 200) return;
    const annotation: View3DAnnotation = {
      id: newId(),
      type: 'view3d',
      startMs: start,
      endMs: end,
      yaw: DEFAULT_VIEW3D_YAW,
      pitch: DEFAULT_VIEW3D_PITCH,
    };
    commit({ ...project, annotations: [...project.annotations, annotation] });
    selectAnnotation(annotation);
    revealInTimeline(annotation.id);
  }

  function addTextAt(x: number, y: number): void {
    if (!timelineDurationMs) return;
    const start = clamp(playhead, 0, Math.max(0, timelineDurationMs - 400));
    const end = Math.min(timelineDurationMs, start + 4450);
    const annotation: TextAnnotation = {
      id: newId(),
      type: 'text',
      text: 'Text',
      x,
      y,
      startMs: start,
      endMs: Math.max(start + 400, end),
      font: 'Dancing Script',
      size: 0.075,
      color: '#f6f1e7',
      enter: 'rise',
      stagger: true,
      background: true,
      align: 'left',
    };
    commit({ ...project, annotations: [...project.annotations, annotation] });
    markPreview(annotation.id);
    selectedKind = 'annotation';
    selectedId = annotation.id;
    activeTool = 'select';
    revealInTimeline(annotation.id);
    void tick().then(() => textInputEl?.focus());
  }

  function addRingAt(x: number, y: number): void {
    if (!timelineDurationMs) return;
    const start = clamp(playhead, 0, Math.max(0, timelineDurationMs - 200));
    const annotation: RingAnnotation = {
      id: newId(),
      type: 'ring',
      x,
      y,
      radius: 0.045,
      color: '#ff6b3d',
      width: 4,
      startMs: start,
      endMs: Math.min(timelineDurationMs, start + 1100),
    };
    commit({ ...project, annotations: [...project.annotations, annotation] });
    markPreview(annotation.id);
    selectedKind = 'annotation';
    selectedId = annotation.id;
    activeTool = 'select';
    revealInTimeline(annotation.id);
  }

  function clearSelection(): void {
    selectedKind = null;
    selectedId = null;
    pickingFocus = false;
  }

  function deleteSelected(): void {
    if (!selectedId || !selectedKind) return;
    if (selectedKind === 'zoom') {
      commit({ ...project, zoom: project.zoom.filter((item) => item.id !== selectedId) });
    } else if (selectedKind === 'annotation') {
      removeVoiceAudio(selectedId);
      commit({
        ...project,
        annotations: project.annotations.filter((item) => item.id !== selectedId),
      });
    } else if (selectedKind === 'hold') {
      const hold = project.time.holds.find((item) => item.id === selectedId);
      if (hold) {
        deleteHold(hold);
        return;
      }
    } else if (selectedKind === 'speed') {
      const segment = project.time.speeds.find((item) => item.id === selectedId);
      if (segment) {
        deleteSpeed(segment);
        return;
      }
    } else if (selectedKind === 'placeholder') {
      const placeholder = project.time.placeholders.find((item) => item.id === selectedId);
      if (placeholder) {
        deletePlaceholder(placeholder);
        return;
      }
    } else if (selectedKind === 'cutout') {
      const cutout = project.time.cutouts.find((item) => item.id === selectedId);
      if (cutout) {
        deleteCutout(cutout);
        return;
      }
    }
    selectedKind = null;
    selectedId = null;
  }

  function markPreview(id: string): void {
    if (!previewFullIds.includes(id)) previewFullIds = [...previewFullIds, id];
  }

  function previewProject(): TakeProject {
    const annotations = effectiveProject.annotations.map((annotation) => {
      if (!previewFullIds.includes(annotation.id)) return annotation;
      if (playhead < annotation.startMs - 5 || playhead > annotation.startMs + 80) {
        return annotation;
      }
      // Pull the start back far enough that the whole entry effect has already settled.
      const shift = Math.max(200, (annotation.enterMs ?? DEFAULT_ENTER_MS) + 40);
      return { ...annotation, startMs: annotation.startMs - shift };
    });
    const zoom = effectiveProject.zoom.map((segment) => {
      if (!previewFullIds.includes(segment.id)) return segment;
      if (playhead < segment.startMs - 5 || playhead > segment.startMs + 80) return segment;
      return { ...segment, startMs: segment.startMs - 520 };
    });
    return { ...effectiveProject, annotations, zoom };
  }

  function draw(): void {
    if (!canvasEl) return;
    const ctx = canvasEl.getContext('2d', { alpha: false });
    if (!ctx) return;
    // Preview and live rendering use the derived effective project so an implicit voiceover tail is
    // visible. Autosave still writes clone(project): only the derived view carries the runtime tail.
    let view = previewFullIds.length && !playing ? previewProject() : effectiveProject;
    if (pickingFocus) view = { ...view, zoom: [] };
    if (draft) {
      view = { ...view, annotations: [...view.annotations, draft] };
    }
    if (isComposition) {
      drawComposition(ctx, view, playhead);
    } else {
      renderFrame(ctx, videoEl ?? null, view, playhead, canvasW, canvasH, timeMap);
    }
    drawSelection(ctx);
  }

  function drawComposition(
    ctx: CanvasRenderingContext2D,
    view: TakeProject,
    timeMs: number,
  ): void {
    renderCompositionTimelineFrame(
      ctx,
      view,
      compTimeline,
      compVideos,
      timeMs,
      canvasW,
      canvasH,
      timeMap,
      1,
      compositionContentRect(canvasW, canvasH),
    );
  }

  function editorLayout(width = canvasW, height = canvasH): ReturnType<typeof frameLayout> {
    if (isComposition) {
      const full = { x: 0, y: 0, width, height };
      const content = composition
        ? compositionContentDimensions(composition, compSources)
        : { width, height };
      const body = {
        x: (width - content.width) / 2,
        y: (height - content.height) / 2,
        width: content.width,
        height: content.height,
      };
      return { enabled: false, window: full, body, chromeHeight: 0, radius: 0 };
    }
    return frameLayout(project, width, height, currentContentAspect());
  }

  /** The 3D effect is available on compositions and on framed single takes. */
  function view3DPose(): View3DPose | null {
    const pose = activeView3D(project, playhead);
    if (!pose) return null;
    if (isComposition) return pose;
    return project.frame.enabled ? pose : null;
  }

  /** The flat plane that the renderer projects: the window for a take, the content box for a composition. */
  function view3DPlane(): Rect {
    if (isComposition) return compositionContentRect(canvasW, canvasH);
    return editorLayout().window;
  }

  /** Matches the projection the renderer uses for this canvas size. */
  function view3DProjection(): View3DProjection | null {
    const pose = view3DPose();
    if (!pose) return null;
    return buildProjectView3DProjection(pose, view3DPlane(), canvasW, canvasH);
  }

  function compositionContentRect(
    width: number,
    height: number,
  ): { x: number; y: number; width: number; height: number } {
    if (!composition || compositionNativeDims.width <= 0) {
      return { x: 0, y: 0, width, height };
    }
    const content = compositionContentDimensions(composition, compSources);
    const scale = width / compositionNativeDims.width;
    const contentWidth = content.width * scale;
    const contentHeight = content.height * scale;
    return {
      x: (width - contentWidth) / 2,
      y: (height - contentHeight) / 2,
      width: contentWidth,
      height: contentHeight,
    };
  }

  function setupCanvas(): void {
    if (isComposition && composition) {
      // Render in the composition's own pixel space. CSS scales the preview down, so a smaller
      // clip keeps its native size relative to the largest one instead of filling the preview.
      const dims = compositionOutputDimensions(composition, compSources);
      const even = (value: number) => Math.max(2, Math.floor(value / 2) * 2);
      canvasW = even(dims.width);
      canvasH = even(dims.height);
      return;
    }
    const aspect = frameOuterAspect(sourcePx, project.crop, project.frame);
    let width = 1440;
    let height = Math.round(width / aspect);
    if (height > 900) {
      height = 900;
      width = Math.round(height * aspect);
    }
    canvasW = Math.max(2, Math.floor(width / 2) * 2);
    canvasH = Math.max(2, Math.floor(height / 2) * 2);
  }

  function waitForMetadata(video: HTMLVideoElement): Promise<void> {
    if (video.readyState >= 1) return Promise.resolve();
    return new Promise((resolve) => {
      const timeout = window.setTimeout(resolve, 4000);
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

  function waitForFrame(video: HTMLVideoElement): Promise<void> {
    if (video.readyState >= 2) return Promise.resolve();
    return new Promise((resolve) => {
      const timeout = window.setTimeout(resolve, 3000);
      video.addEventListener(
        'loadeddata',
        () => {
          window.clearTimeout(timeout);
          resolve();
        },
        { once: true },
      );
    });
  }

  async function resolveDuration(current: Take): Promise<number> {
    if (current.durationMs > 0) return current.durationMs;
    const video = videoEl;
    if (!video) return 0;
    if (Number.isFinite(video.duration) && video.duration > 0) {
      return Math.round(video.duration * 1000);
    }
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        video.removeEventListener('durationchange', changed);
        const seconds = Number.isFinite(video.duration) ? video.duration : 0;
        resolve(Math.max(0, Math.round(seconds * 1000)));
      };
      const changed = () => {
        if (Number.isFinite(video.duration) && video.duration > 0) finish();
      };
      const timeout = window.setTimeout(finish, 1800);
      video.addEventListener('durationchange', changed);
      video.addEventListener('seeked', finish, { once: true });
      try {
        video.currentTime = 1e7;
      } catch {
        finish();
      }
    });
  }

  function registerCompVideo(node: HTMLVideoElement, clipId: string) {
    compVideos[clipId] = node;
    node.muted = true;
    node.playsInline = true;
    return {
      destroy() {
        delete compVideos[clipId];
      },
    };
  }

  function compFrameAt(outputMs: number): {
    item: TimedCompositionClip;
    video: HTMLVideoElement | undefined;
    sourceMs: number;
  } | null {
    const baseMs = sourceTimeAt(timeMap, outputMs);
    const item = compositionAt(compTimeline, baseMs);
    if (!item) return null;
    return {
      item,
      video: compVideos[item.clip.id],
      sourceMs: compositionSourceTime(item, baseMs),
    };
  }

  function pauseCompVideos(keepId = ''): void {
    for (const [clipId, video] of Object.entries(compVideos)) {
      if (clipId !== keepId && !video.paused) video.pause();
    }
  }

  async function loadComposition(current: Take): Promise<void> {
    composition = null;
    compSources = {};
    compVideos = {};
    selectedClipId = '';
    const raw = await api.getProject(current.id).catch(() => null);
    const ids = new Set<string>();
    if (raw && typeof raw === 'object' && Array.isArray((raw as { clips?: unknown[] }).clips)) {
      for (const item of (raw as { clips: unknown[] }).clips) {
        const takeId =
          item && typeof item === 'object'
            ? (item as { takeId?: unknown }).takeId
            : undefined;
        if (typeof takeId === 'string' && takeId) ids.add(takeId);
      }
    }
    const fetched = await Promise.all(
      [...ids].map(async (takeId) => {
        try {
          return [takeId, await api.getTake(takeId)] as const;
        } catch {
          return [takeId, null] as const;
        }
      }),
    );
    const sources: Record<string, Take> = {};
    for (const [takeId, source] of fetched) {
      if (source) sources[takeId] = source;
    }
    compSources = sources;
    const normalized = normalizeCompositionProject(raw, sources);
    if (normalized.clips.length === 0) throw new Error('This composition has no clips.');
    composition = normalized;
    selectedClipId = normalized.clips[0].id;
    await tick();

    await Promise.all(
      normalized.clips.map(async (clip) => {
        const video = compVideos[clip.id];
        if (!video) return;
        await waitForMetadata(video);
        await waitForFrame(video);
        const source = sources[clip.takeId];
        if (!source) return;
        const width = video.videoWidth || source.width;
        const height = video.videoHeight || source.height;
        const duration =
          source.durationMs > 0
            ? source.durationMs
            : Number.isFinite(video.duration) && video.duration > 0
              ? Math.round(video.duration * 1000)
              : 0;
        if (
          width !== source.width ||
          height !== source.height ||
          duration !== source.durationMs
        ) {
          sources[clip.takeId] = { ...source, width, height, durationMs: duration };
        }
      }),
    );
    compSources = { ...sources };

    durationMs = compositionTimeline(normalized, compSources).durationMs;
    if (!durationMs) throw new Error('The composition has no readable duration.');
    const rawEdit =
      raw && typeof raw === 'object' ? (raw as { edit?: unknown }).edit : null;
    project = normalizeProject(rawEdit, durationMs);
    const outputDuration = buildTimeMap(project, durationMs).outputDurationMs;
    if (!project.trim.endMs || project.trim.endMs > outputDuration) {
      project = { ...project, trim: { ...project.trim, endMs: outputDuration } };
    }
    if (project.trim.startMs >= project.trim.endMs) {
      project = { ...project, trim: { startMs: 0, endMs: outputDuration } };
    }
    playhead = project.trim.startMs;
    setupCanvas();
    await tick();
    await seekTo(playhead);
    projectLoaded = true;
    loading = false;
    sampleMissingCompBackgrounds();
    prepareVoiceovers();
  }

  async function load(): Promise<void> {
    loading = true;
    projectLoaded = false;
    error = '';
    sourceSize = null;
    try {
      let current = await api.getTake(id);
      if (current.status === 'recording') {
        current = await api.finalizeTake(current.id).catch(() => current);
      }
      take = current;
      await tick();
      if (current.kind === 'composition') {
        await loadComposition(current);
        return;
      }
      composition = null;
      compSources = {};
      compVideos = {};
      if (!videoEl) throw new Error('Video element is not mounted.');
      videoEl.src = takeMediaUrl(current.id);
      videoEl.muted = true;
      await waitForMetadata(videoEl);
      await waitForFrame(videoEl);
      sourceSize =
        videoEl.videoWidth > 0 && videoEl.videoHeight > 0
          ? { width: videoEl.videoWidth, height: videoEl.videoHeight }
          : current.width > 0 && current.height > 0
            ? { width: current.width, height: current.height }
            : null;
      durationMs = await resolveDuration(current);
      if (!durationMs) throw new Error('The recording has no readable duration.');
      if (Number.isFinite(videoEl.duration) && videoEl.duration > 0) {
        videoEl.currentTime = 0;
      }

      const rawProject = await api.getProject(current.id).catch(() => current.project ?? null);
      project = normalizeProject(rawProject ?? current.project ?? null, durationMs);
      const loadedMap = buildTimeMap(project, durationMs);
      const outputDuration = loadedMap.outputDurationMs;
      if (!project.trim.endMs || project.trim.endMs > outputDuration) {
        project = { ...project, trim: { ...project.trim, endMs: outputDuration } };
      }
      if (project.trim.startMs >= project.trim.endMs) {
        project = { ...project, trim: { startMs: 0, endMs: outputDuration } };
      }
      playhead = project.trim.startMs;
      setupCanvas();
      await tick();
      await seekTo(playhead);
      projectLoaded = true;
      loading = false;
      prepareVoiceovers();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
      loading = false;
    }
  }

  async function seekTo(timeMs: number, prime = true): Promise<void> {
    previewFullIds = [];
    pauseVoiceovers();
    const clamped = clamp(Math.round(timeMs), 0, timelineDurationMs);
    playhead = clamped;
    if (isComposition) {
      if (durationMs <= 0) {
        draw();
        return;
      }
      const frame = compFrameAt(clamped);
      if (!frame || !frame.video) {
        draw();
        return;
      }
      pauseCompVideos(frame.item.clip.id);
      const video = frame.video;
      const target = frame.sourceMs / 1000;
      if (Math.abs(video.currentTime - target) >= 0.002) {
        await new Promise<void>((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            window.clearTimeout(timeout);
            video.removeEventListener('seeked', finish);
            resolve();
          };
          const timeout = window.setTimeout(finish, 900);
          video.addEventListener('seeked', finish, { once: true });
          video.currentTime = target;
        });
      }
      if (prime && video.paused && !isFrozenAt(timeMap, clamped)) {
        const played = video.play();
        played.catch(() => undefined);
        await new Promise<void>((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            window.clearTimeout(timeout);
            resolve();
          };
          const timeout = window.setTimeout(finish, 200);
          if ('requestVideoFrameCallback' in video) {
            video.requestVideoFrameCallback(() => finish());
          }
        });
        video.pause();
      }
      draw();
      return;
    }
    if (!videoEl || durationMs <= 0) {
      draw();
      return;
    }
    const video = videoEl;
    const target = sourceTimeAt(timeMap, clamped) / 1000;
    if (Math.abs(video.currentTime - target) >= 0.002) {
      await new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          window.clearTimeout(timeout);
          video.removeEventListener('seeked', finish);
          resolve();
        };
        const timeout = window.setTimeout(finish, 900);
        video.addEventListener('seeked', finish, { once: true });
        video.currentTime = target;
      });
    }

    // A paused video that has just been seeked may still expose the previous frame. Nudging
    // playback for one presentation is the reliable way to get the new frame into the canvas.
    // Never do that inside a freeze: playback would advance past the held frame.
    if (prime && video.paused && !isFrozenAt(timeMap, clamped)) {
      // Do not await play(): a hidden video can take an arbitrary amount of time to report
      // "playing" in some browsers. A frame callback plus a short timeout is enough to populate
      // the canvas and never blocks the editor from opening.
      const played = video.play();
      played.catch(() => undefined);
      await new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          window.clearTimeout(timeout);
          resolve();
        };
        const timeout = window.setTimeout(finish, 200);
        if ('requestVideoFrameCallback' in video) {
          video.requestVideoFrameCallback(() => finish());
        }
      });
      video.pause();
    }
    draw();
  }

  function play(): void {
    if ((!isComposition && !videoEl) || playing || !timelineDurationMs) return;
    if (playhead < trimStart || playhead >= trimEnd - 5) {
      void seekTo(trimStart).then(() => startPlayback());
      return;
    }
    startPlayback();
  }

  function syncPlaybackVideo(outputMs: number): void {
    if (isComposition) {
      const frame = compFrameAt(outputMs);
      if (!frame || !frame.video) {
        pauseCompVideos();
        return;
      }
      pauseCompVideos(frame.item.clip.id);
      const video = frame.video;
      const held = isFrozenAt(timeMap, outputMs);
      const target = frame.sourceMs / 1000;
      if (held) {
        if (!video.paused) video.pause();
        if (Math.abs(video.currentTime - target) > 0.04) video.currentTime = target;
        return;
      }
      if (video.paused) video.play().catch(() => undefined);
      const speed = Math.max(
        0.1,
        Math.min(10, speedAtSource(project, sourceTimeAt(timeMap, outputMs))),
      );
      if (Math.abs(video.playbackRate - speed) > 0.01) video.playbackRate = speed;
      if (Math.abs(video.currentTime - target) > 0.18) video.currentTime = target;
      return;
    }
    const video = videoEl;
    if (!video) return;
    const sourceMs = sourceTimeAt(timeMap, outputMs);
    const held = isFrozenAt(timeMap, outputMs);
    if (held) {
      if (!video.paused) video.pause();
      if (Math.abs(video.currentTime * 1000 - sourceMs) > 40) {
        video.currentTime = sourceMs / 1000;
      }
      return;
    }
    if (video.paused) {
      video.play().catch(() => undefined);
    }
    const speed = Math.max(0.1, Math.min(10, speedAtSource(project, sourceMs)));
    if (Math.abs(video.playbackRate - speed) > 0.01) video.playbackRate = speed;
    if (Math.abs(video.currentTime * 1000 - sourceMs) > 180) {
      video.currentTime = sourceMs / 1000;
    }
  }

  function startPlayback(): void {
    if (!isComposition && !videoEl) return;
    previewFullIds = [];
    playing = true;
    playbackLastAt = performance.now();
    syncPlaybackVideo(playhead);
    syncVoiceovers(playhead, true);
    if (animationFrame !== null) cancelAnimationFrame(animationFrame);
    animationFrame = requestAnimationFrame(tickPlayback);
  }

  function tickPlayback(now: number): void {
    if ((!isComposition && !videoEl) || !playing) return;
    const delta = Math.max(0, Math.min(120, now - playbackLastAt));
    playbackLastAt = now;
    const next = playhead + delta;
    if (next >= trimEnd) {
      playhead = trimEnd;
      pause();
      draw();
      return;
    }
    playhead = next;
    syncPlaybackVideo(playhead);
    syncVoiceovers(playhead, true);
    draw();
    animationFrame = requestAnimationFrame(tickPlayback);
  }

  function pause(): void {
    pauseVoiceovers();
    if (isComposition) {
      for (const video of Object.values(compVideos)) {
        video.pause();
        video.playbackRate = 1;
      }
    } else if (videoEl) {
      videoEl.pause();
      videoEl.playbackRate = 1;
    }
    playing = false;
    if (animationFrame !== null) {
      cancelAnimationFrame(animationFrame);
      animationFrame = null;
    }
  }

  function togglePlay(): void {
    if (playing) pause();
    else play();
  }

  function currentContentAspect(): number {
    if (isComposition && composition) {
      const content = compositionContentDimensions(composition, compSources);
      return content.width / Math.max(1, content.height);
    }
    return croppedAspect(sourcePx, project.crop);
  }

  function canvasPoint(event: PointerEvent): { x: number; y: number } {
    if (!canvasEl) return { x: 0.5, y: 0.5 };
    const rect = canvasEl.getBoundingClientRect();
    const screenX = ((event.clientX - rect.left) / rect.width) * canvasW;
    const screenY = ((event.clientY - rect.top) / rect.height) * canvasH;
    // Undo the projection first so the existing zoom/body inverse works on the flat plane.
    const projection = view3DProjection();
    const flat = projection ? unprojectPoint(projection, screenX, screenY) : { x: screenX, y: screenY };
    const px = flat.x;
    const py = flat.y;
    const body = editorLayout().body;
    if (pickingFocus) {
      return {
        x: clamp((px - body.x) / body.width, 0, 1),
        y: clamp((py - body.y) / body.height, 0, 1),
      };
    }
    const { scale, translateX, translateY } = zoomView();
    // Invert the whole-window transform before mapping back into the video body.
    const ux = (px - translateX) / scale;
    const uy = (py - translateY) / scale;
    return {
      x: clamp((ux - body.x) / body.width, 0, 1),
      y: clamp((uy - body.y) / body.height, 0, 1),
    };
  }

  function getMeasuringContext(): CanvasRenderingContext2D | null {
    if (!measuringCtx) {
      const canvas = document.createElement('canvas');
      measuringCtx = canvas.getContext('2d');
    }
    return measuringCtx;
  }

  function annotationBounds(annotation: Annotation): Bounds {
    if (annotation.type === 'view3d') return { x1: 0, y1: 0, x2: 0, y2: 0 };
    const body = editorLayout().body;
    if (annotation.type === 'text') {
      const ctx = getMeasuringContext();
      if (!ctx) return { x1: annotation.x, y1: annotation.y, x2: annotation.x, y2: annotation.y };
      const layout = layoutText(ctx, annotation, body.width, body.height);
      return {
        x1: layout.originX / body.width,
        y1: layout.y / body.height,
        x2: (layout.originX + layout.blockWidth) / body.width,
        y2: (layout.y + layout.blockHeight) / body.height,
      };
    }
    if (annotation.type === 'ring') {
      const radiusX = annotation.radius * (body.height / body.width);
      return {
        x1: annotation.x - radiusX,
        y1: annotation.y - annotation.radius,
        x2: annotation.x + radiusX,
        y2: annotation.y + annotation.radius,
      };
    }
    const pad = 0.006;
    return {
      x1: Math.min(annotation.x1, annotation.x2) - pad,
      y1: Math.min(annotation.y1, annotation.y2) - pad,
      x2: Math.max(annotation.x1, annotation.x2) + pad,
      y2: Math.max(annotation.y1, annotation.y2) + pad,
    };
  }

  function zoomView(): { scale: number; translateX: number; translateY: number; body: Rect } {
    const layout = editorLayout();
    if (pickingFocus) {
      return { scale: 1, translateX: 0, translateY: 0, body: layout.body };
    }
    const zoom = activeZoom(project, playhead);
    return {
      ...zoomTransform(layout.window, layout.body, zoom.scale, zoom.x, zoom.y),
      body: layout.body,
    };
  }

  function sceneToCanvas(x: number, y: number): { x: number; y: number } {
    const { scale, translateX, translateY, body } = zoomView();
    const flatX = translateX + (body.x + x * body.width) * scale;
    const flatY = translateY + (body.y + y * body.height) * scale;
    const projection = view3DProjection();
    if (projection) return projectPoint(projection, flatX, flatY);
    return { x: flatX, y: flatY };
  }

  function selectionHandles(annotation: Annotation, bounds: Bounds): SelectionHandle[] {
    if (annotation.type === 'view3d') return [];
    if (annotation.type === 'text') return [{ x: bounds.x2, y: bounds.y2, mode: 'text-size' }];
    if (annotation.type === 'ring') {
      return [{ x: bounds.x2, y: (bounds.y1 + bounds.y2) / 2, mode: 'ring-radius' }];
    }
    return [
      { x: annotation.x1, y: annotation.y1, mode: 'point-a' },
      { x: annotation.x2, y: annotation.y2, mode: 'point-b' },
    ];
  }

  function annotationShowsFrame(annotation: Annotation): boolean {
    // The 3D view is a temporal effect, not a drawable element: it has no box or handles.
    if (annotation.type === 'view3d') return false;
    // Invisible text, including voiceover, has nothing to outline on the canvas. It stays
    // selectable from the Elements list and the inspector.
    return !(annotation.type === 'text' && annotation.visible === false);
  }

  function drawSelection(ctx: CanvasRenderingContext2D): void {
    if (selectedZoom) {
      const focus = sceneToCanvas(selectedZoom.x, selectedZoom.y);
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.strokeStyle = 'rgba(255, 177, 153, 0.95)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(focus.x, focus.y, 9, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(focus.x - 14, focus.y);
      ctx.lineTo(focus.x + 14, focus.y);
      ctx.moveTo(focus.x, focus.y - 14);
      ctx.lineTo(focus.x, focus.y + 14);
      ctx.stroke();
      ctx.restore();
      return;
    }
    if (!selectedAnnotation) return;
    if (!annotationShowsFrame(selectedAnnotation)) return;
    const bounds = annotationBounds(selectedAnnotation);
    const corners = [
      sceneToCanvas(bounds.x1, bounds.y1),
      sceneToCanvas(bounds.x2, bounds.y1),
      sceneToCanvas(bounds.x2, bounds.y2),
      sceneToCanvas(bounds.x1, bounds.y2),
    ];
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.strokeStyle = 'rgba(246, 241, 231, 0.9)';
    ctx.lineWidth = 1.25;
    ctx.setLineDash([5, 4]);
    // The selection outline follows the projected plane, so it stays on the tilted window.
    ctx.beginPath();
    ctx.moveTo(corners[0].x, corners[0].y);
    for (let index = 1; index < corners.length; index += 1) {
      ctx.lineTo(corners[index].x, corners[index].y);
    }
    ctx.closePath();
    ctx.stroke();
    ctx.setLineDash([]);
    for (const handle of selectionHandles(selectedAnnotation, bounds)) {
      const point = sceneToCanvas(handle.x, handle.y);
      ctx.fillStyle = '#ff6b3d';
      ctx.strokeStyle = '#0b0d10';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.rect(point.x - 5, point.y - 5, 10, 10);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  function pointInsideBounds(bounds: Bounds, x: number, y: number): boolean {
    return x >= bounds.x1 && x <= bounds.x2 && y >= bounds.y1 && y <= bounds.y2;
  }

  function hitSelectionHandle(x: number, y: number): SelectionHandle | null {
    if (!selectedAnnotation || !annotationShowsFrame(selectedAnnotation)) return null;
    const bounds = annotationBounds(selectedAnnotation);
    const target = sceneToCanvas(x, y);
    for (const handle of selectionHandles(selectedAnnotation, bounds)) {
      const point = sceneToCanvas(handle.x, handle.y);
      if (Math.hypot(target.x - point.x, target.y - point.y) <= 10) return handle;
    }
    return null;
  }

  function hitAnnotation(x: number, y: number): Annotation | null {
    for (let index = project.annotations.length - 1; index >= 0; index -= 1) {
      const annotation = project.annotations[index];
      if (annotation.type === 'view3d') continue;
      if (annotation.type === 'text' && annotation.visible === false) continue;
      if (playhead < annotation.startMs || playhead > annotation.endMs) continue;
      if (pointInsideBounds(annotationBounds(annotation), x, y)) return annotation;
    }
    return null;
  }

  function startAnnotationDrag(
    annotation: Annotation,
    mode: AnnotationDragMode,
    x: number,
    y: number,
    event: PointerEvent,
  ): void {
    selectedKind = 'annotation';
    selectedId = annotation.id;
    activeTool = 'select';
    pickingFocus = false;
    annotationDrag = {
      id: annotation.id,
      mode,
      startX: x,
      startY: y,
      original: JSON.parse(JSON.stringify(annotation)) as Annotation,
      bounds: annotationBounds(annotation),
    };
    canvasEl?.setPointerCapture(event.pointerId);
    revealInList(annotation.id);
  }

  function updateAnnotationLive(id: string, annotation: Annotation): void {
    commit({
      ...project,
      annotations: project.annotations.map((item) => (item.id === id ? annotation : item)),
    });
  }

  function applyAnnotationDrag(x: number, y: number): void {
    const drag = annotationDrag;
    if (!drag) return;
    const original = drag.original;
    if (original.type === 'view3d') return;
    const dx = x - drag.startX;
    const dy = y - drag.startY;

    if (original.type === 'text') {
      if (drag.mode === 'text-size') {
        updateAnnotationLive(drag.id, {
          ...original,
          size: clamp(original.size + dy, 0.02, 0.3),
        });
        return;
      }
      updateAnnotationLive(drag.id, {
        ...original,
        x: clamp(original.x + dx, 0, 1),
        y: clamp(original.y + dy, 0, 1),
      });
      return;
    }

    if (original.type === 'ring') {
      if (drag.mode === 'ring-radius') {
        const body = editorLayout().body;
        updateAnnotationLive(drag.id, {
          ...original,
          radius: clamp((x - original.x) * (body.width / body.height), 0.005, 0.3),
        });
        return;
      }
      updateAnnotationLive(drag.id, {
        ...original,
        x: clamp(original.x + dx, 0, 1),
        y: clamp(original.y + dy, 0, 1),
      });
      return;
    }

    if (drag.mode === 'point-a') {
      updateAnnotationLive(drag.id, {
        ...original,
        x1: clamp(x, 0, 1),
        y1: clamp(y, 0, 1),
      });
      return;
    }
    if (drag.mode === 'point-b') {
      updateAnnotationLive(drag.id, {
        ...original,
        x2: clamp(x, 0, 1),
        y2: clamp(y, 0, 1),
      });
      return;
    }

    const minX = Math.min(original.x1, original.x2);
    const maxX = Math.max(original.x1, original.x2);
    const minY = Math.min(original.y1, original.y2);
    const maxY = Math.max(original.y1, original.y2);
    const shiftX = clamp(dx, -minX, 1 - maxX);
    const shiftY = clamp(dy, -minY, 1 - maxY);
    updateAnnotationLive(drag.id, {
      ...original,
      x1: original.x1 + shiftX,
      y1: original.y1 + shiftY,
      x2: original.x2 + shiftX,
      y2: original.y2 + shiftY,
    });
  }

  function canvasDown(event: PointerEvent): void {
    if (!take || exporting) return;
    if (pickingFocus) {
      const point = canvasPoint(event);
      patchSelected({ x: point.x, y: point.y });
      pickingFocus = false;
      return;
    }
    const point = canvasPoint(event);
    if (activeTool === 'select') {
      const handle = hitSelectionHandle(point.x, point.y);
      if (handle && selectedAnnotation) {
        event.preventDefault();
        startAnnotationDrag(selectedAnnotation, handle.mode, point.x, point.y, event);
        return;
      }
      if (
        selectedAnnotation &&
        annotationShowsFrame(selectedAnnotation) &&
        pointInsideBounds(annotationBounds(selectedAnnotation), point.x, point.y)
      ) {
        event.preventDefault();
        startAnnotationDrag(selectedAnnotation, 'move', point.x, point.y, event);
        return;
      }
      const hit = hitAnnotation(point.x, point.y);
      if (hit) {
        event.preventDefault();
        startAnnotationDrag(hit, 'move', point.x, point.y, event);
        return;
      }
      clearSelection();
      return;
    }
    if (activeTool === 'text') {
      addTextAt(point.x, point.y);
      return;
    }
    if (activeTool === 'ring') {
      addRingAt(point.x, point.y);
      return;
    }
    if (activeTool === 'redact') {
      if (!timelineDurationMs) return;
      event.preventDefault();
      canvasEl?.setPointerCapture(event.pointerId);
      const start = clamp(playhead, 0, Math.max(0, timelineDurationMs - 400));
      const annotation: RedactAnnotation = {
        id: newId(),
        type: 'redact',
        shape: 'rect',
        effect: 'blur',
        x1: point.x,
        y1: point.y,
        x2: point.x,
        y2: point.y,
        strength: 0.05,
        softness: 0.012,
        startMs: start,
        endMs: Math.min(timelineDurationMs, start + 4450),
      };
      dragShape = { startX: point.x, startY: point.y, id: annotation.id };
      draft = annotation;
      return;
    }
    if (activeTool === 'highlight') {
      if (!timelineDurationMs) return;
      event.preventDefault();
      canvasEl?.setPointerCapture(event.pointerId);
      const start = clamp(playhead, 0, Math.max(0, timelineDurationMs - 400));
      const annotation: HighlightAnnotation = {
        id: newId(),
        type: 'highlight',
        x1: point.x,
        y1: point.y,
        x2: point.x,
        y2: point.y,
        color: '#ffe066',
        opacity: 0.35,
        startMs: start,
        endMs: Math.min(timelineDurationMs, start + 4450),
      };
      dragShape = { startX: point.x, startY: point.y, id: annotation.id };
      draft = annotation;
      return;
    }
    if (activeTool === 'line' || activeTool === 'arrow' || activeTool === 'rect' || activeTool === 'ellipse') {
      if (!timelineDurationMs) return;
      event.preventDefault();
      canvasEl?.setPointerCapture(event.pointerId);
      const start = clamp(playhead, 0, Math.max(0, timelineDurationMs - 400));
      const shape: ShapeAnnotation = {
        id: newId(),
        type: activeTool as ShapeKind,
        x1: point.x,
        y1: point.y,
        x2: point.x,
        y2: point.y,
        color: '#ff6b3d',
        width: 4,
        fill: false,
        enter: 'draw',
        startMs: start,
        endMs: Math.min(timelineDurationMs, start + 4450),
      };
      dragShape = { startX: point.x, startY: point.y, id: shape.id };
      draft = shape;
    }
  }

  function canvasMove(event: PointerEvent): void {
    if (annotationDrag) {
      const point = canvasPoint(event);
      applyAnnotationDrag(point.x, point.y);
      return;
    }
    if (!dragShape || !draft) return;
    const point = canvasPoint(event);
    draft = { ...draft, x2: point.x, y2: point.y };
  }

  function canvasUp(event: PointerEvent): void {
    if (annotationDrag) {
      annotationDrag = null;
      if (canvasEl?.hasPointerCapture(event.pointerId)) canvasEl.releasePointerCapture(event.pointerId);
      return;
    }
    if (!draft || !dragShape) return;
    if (canvasEl?.hasPointerCapture(event.pointerId)) canvasEl.releasePointerCapture(event.pointerId);
    const finished = draft;
    const distance = Math.hypot(finished.x2 - finished.x1, finished.y2 - finished.y1);
    draft = null;
    dragShape = null;
    if (distance < 0.01) return;
    commit({ ...project, annotations: [...project.annotations, finished] });
    markPreview(finished.id);
    selectedKind = 'annotation';
    selectedId = finished.id;
    activeTool = 'select';
    revealInTimeline(finished.id);
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (addOpen) {
      if (event.key === 'Escape') addOpen = false;
      return;
    }
    const target = event.target as HTMLElement | null;
    const editing =
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement ||
      Boolean(target?.closest('.dropdown')) ||
      target?.isContentEditable;
    if (event.key === 'Escape') {
      activeTool = 'select';
      pickingFocus = false;
      return;
    }
    if (editing) return;
    if (event.code === 'Space') {
      event.preventDefault();
      togglePlay();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
      return;
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      deleteSelected();
      return;
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      pause();
      const delta = event.key === 'ArrowLeft' ? -1 : 1;
      const step = event.shiftKey ? 5000 : 1000;
      void seekTo(playhead + delta * step);
    }
  }

  function rulerLabel(ms: number, step: number): string {
    if (step < 1000) return `${(ms / 1000).toFixed(1)}s`;
    return formatDuration(ms);
  }

  function buildRulerTicks(duration: number, zoom: number): RulerTick[] {
    if (duration <= 0) return [];
    const steps = [100, 200, 500, 1000, 2000, 5000, 10000, 15000, 30000, 60000, 120000, 300000, 600000];
    const target = duration / (8 * Math.max(1, zoom));
    const major = steps.find((step) => step >= target) ?? steps[steps.length - 1];
    const minor = Math.max(50, major / 2);
    const ticks: RulerTick[] = [];
    for (let ms = 0; ms <= duration; ms += minor) {
      const rounded = Math.round(ms);
      const ratio = rounded / major;
      const isMajor = Math.abs(ratio - Math.round(ratio)) < 1e-6;
      ticks.push({
        ms: rounded,
        left: (rounded / duration) * 100,
        label: isMajor ? rulerLabel(rounded, major) : '',
        major: isMajor,
        edge: rounded === 0 ? 'start' : '',
      });
      if (ticks.length > 1200) break;
    }
    if (ticks.length === 0 || ticks[ticks.length - 1].ms < duration - 1) {
      ticks.push({
        ms: duration,
        left: 100,
        label: rulerLabel(duration, major),
        major: true,
        edge: 'end',
      });
    } else {
      ticks[ticks.length - 1].edge = 'end';
    }
    return ticks;
  }

  function timelineTimeAt(event: PointerEvent, element: HTMLElement): number {
    if (!timelineDurationMs) return 0;
    const rect = element.getBoundingClientRect();
    return clamp((event.clientX - rect.left) / Math.max(1, rect.width), 0, 1) * timelineDurationMs;
  }

  /** Any click or drag on the ruler seeks. The lane area below is for selecting elements only. */
  function rulerTime(event: PointerEvent): number {
    return rulerEl ? timelineTimeAt(event, rulerEl) : 0;
  }

  function rulerDown(event: PointerEvent): void {
    if (!timelineDurationMs || !rulerEl) return;
    pause();
    rulerScrubbing = true;
    rulerEl.setPointerCapture(event.pointerId);
    void seekTo(rulerTime(event), false);
  }

  function rulerMove(event: PointerEvent): void {
    if (!rulerScrubbing) return;
    void seekTo(rulerTime(event), false);
  }

  function rulerUp(event: PointerEvent): void {
    if (!rulerScrubbing) return;
    rulerScrubbing = false;
    if (rulerEl?.hasPointerCapture(event.pointerId)) rulerEl.releasePointerCapture(event.pointerId);
    void seekTo(playhead, true);
  }

  function centerPlayheadInTimeline(): void {
    void tick().then(() => {
      const scroll = timelineScrollEl;
      if (!scroll) return;
      const width = scroll.scrollWidth;
      if (width <= 0) return;
      const x = timelineDurationMs > 0 ? (playhead / timelineDurationMs) * width : 0;
      scroll.scrollLeft = Math.max(
        0,
        Math.min(width - scroll.clientWidth, x - scroll.clientWidth / 2),
      );
    });
  }

  function setTimelineZoom(value: number): void {
    const next = clamp(value, TIMELINE_ZOOM_STEPS[0], TIMELINE_ZOOM_STEPS[TIMELINE_ZOOM_STEPS.length - 1]);
    if (next === timelineZoom) return;
    timelineZoom = next;
    centerPlayheadInTimeline();
  }

  function zoomTimelineStep(direction: number): void {
    const current = TIMELINE_ZOOM_STEPS.findIndex((step) => Math.abs(step - timelineZoom) < 1e-6);
    const index = clamp((current >= 0 ? current : 0) + direction, 0, TIMELINE_ZOOM_STEPS.length - 1);
    setTimelineZoom(TIMELINE_ZOOM_STEPS[index]);
  }

  function timelineWheel(event: WheelEvent): void {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    zoomTimelineStep(event.deltaY < 0 ? 1 : -1);
  }

  /** Non-passive wheel action, so Ctrl+wheel can zoom without triggering browser zoom. */
  function timelineWheelZoom(node: HTMLElement) {
    const handler = (event: WheelEvent) => timelineWheel(event);
    node.addEventListener('wheel', handler, { passive: false });
    return {
      destroy: () => node.removeEventListener('wheel', handler),
    };
  }

  function resetTimelineZoom(): void {
    setTimelineZoom(1);
  }

  // The strip under the canvas is a source-time seek bar. Clicking or dragging maps the pointer
  // position back through the time map, so speeds, freezes and placeholders still land correctly.
  function stripSourceMs(event: PointerEvent, element: HTMLElement): number {
    if (durationMs <= 0) return 0;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    const clips = isComposition ? compTimeline.clips.length : 1;
    const contentWidth = Math.max(1, rect.width - Math.max(0, clips - 1) * 2);
    const x = clamp(event.clientX - rect.left, 0, contentWidth);
    return (x / contentWidth) * durationMs;
  }

  function stripSeekTo(sourceMs: number, prime = false): void {
    if (!timelineDurationMs || durationMs <= 0) return;
    const source = clamp(sourceMs, 0, durationMs);
    void seekTo(outputTimeAt(timeMap, source), prime);
  }

  function stripDown(event: PointerEvent): void {
    if (!timelineDurationMs || durationMs <= 0) return;
    event.preventDefault();
    pause();
    stripScrubbing = true;
    const element = event.currentTarget as HTMLElement;
    element.setPointerCapture(event.pointerId);
    const source = stripSourceMs(event, element);
    if (isComposition) {
      const item = compositionAt(compTimeline, source);
      if (item) selectClip(item.clip.id, false);
    }
    stripSeekTo(source);
  }

  function stripMove(event: PointerEvent): void {
    if (!stripScrubbing) return;
    stripSeekTo(stripSourceMs(event, event.currentTarget as HTMLElement));
  }

  function stripUp(event: PointerEvent): void {
    if (!stripScrubbing) return;
    stripScrubbing = false;
    const element = event.currentTarget as HTMLElement;
    if (element.hasPointerCapture(event.pointerId)) element.releasePointerCapture(event.pointerId);
    void seekTo(playhead, true);
  }

  function stripKeyDown(event: KeyboardEvent): void {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    event.stopPropagation();
    pause();
    const step = event.shiftKey ? 5000 : 1000;
    const delta = event.key === 'ArrowLeft' ? -step : step;
    stripSeekTo(sourceTimeAt(timeMap, playhead) + delta, true);
  }

  function timelineStyle(entry: TimelineEntry): string {
    if (!timelineDurationMs) return 'left:0;width:0;top:3px';
    const left = clamp(entry.startMs / timelineDurationMs, 0, 1) * 100;
    const width = Math.max(
      0.3,
      clamp((entry.endMs - entry.startMs) / timelineDurationMs, 0, 1) * 100,
    );
    return `left:${left}%;width:${width}%;top:${2 + entry.row * 6}px`;
  }

  function exportBitrate(width: number, height: number, fps: number): number {
    const bitsPerPixel = exportQuality === 'maximum' ? 0.75 : exportQuality === 'high' ? 0.35 : 0.18;
    return Math.min(120_000_000, Math.max(8_000_000, Math.round(width * height * fps * bitsPerPixel)));
  }

  function voiceoverSegments(): VoiceoverSegment[] {
    return project.annotations
      .filter(
        (annotation): annotation is TextAnnotation =>
          annotation.type === 'text' &&
          annotation.voiceover === true &&
          annotation.text.trim().length > 0 &&
          annotation.endMs > trimStart &&
          annotation.startMs < trimEnd,
      )
      .map((annotation) => ({
        text: annotation.text,
        startMs: Math.max(0, Math.round(annotation.startMs - trimStart)),
        offsetMs: Math.max(0, Math.round(trimStart - annotation.startMs)),
        key: annotation.voiceKey,
        voice: annotation.voice,
        rate: clamp(annotation.voiceRate ?? 1, 0.5, 2),
        volume: clamp(annotation.voiceVolume ?? 1, 0, 1),
      }));
  }

  async function prepareVoiceoverJob(controller: AbortController): Promise<string | undefined> {
    const segments = voiceoverSegments();
    if (segments.length === 0) return undefined;
    if (!ffmpegAvailable) {
      throw new Error('Voiceover export needs ffmpeg on this machine.');
    }
    exportStage = 'voiceover';
    const job = await api.createVoiceover(segments, controller.signal);
    return job.id;
  }

  async function finishExport(
    blob: Blob,
    format: ExportFormat,
    inputDurationMs: number,
    cutRanges: Array<{ startMs: number; endMs: number }>,
    controller: AbortController,
  ): Promise<void> {
    const voiceover = await prepareVoiceoverJob(controller);
    exportStage = 'converting';
    const finished = await api.exportMedia(blob, {
      format,
      durationMs: inputDurationMs,
      quality: exportQuality,
      cuts: cutRanges,
      voiceover,
      signal: controller.signal,
    });
    const url = URL.createObjectURL(finished);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${slugify(take?.title ?? 'roughcast')}.${format}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 15_000);
  }

  function exportVideo(): void {
    if (!take || exporting) return;
    const segments = voiceoverSegments();
    const needsSynthesis = segments.some((segment) => !segment.key);
    if (needsSynthesis && !ttsAvailable) {
      exportError =
        'Voiceover export needs a text-to-speech engine for lines without cached audio. Generate them first or configure a local engine.';
      return;
    }
    if (segments.length > 0 && !ffmpegAvailable) {
      exportError = 'Voiceover export needs ffmpeg on this machine.';
      return;
    }
    if (isComposition) {
      if (!composition || !timelineDurationMs) return;
      pause();
      exportError = '';
      exportProgress = 0;
      exportStage = 'recording';
      exporting = true;
      exportController = new AbortController();
      const controller = exportController;
      const format = exportFormat;
      const inputDurationMs = Math.max(0, trimEnd - trimStart);
      const cutRanges = project.time.cutouts
        .map((cutout) => ({
          startMs: Math.max(cutout.startMs, trimStart) - trimStart,
          endMs: Math.min(cutout.endMs, trimEnd) - trimStart,
        }))
        .filter((cut) => cut.endMs > cut.startMs + 1);
      const paddingScale =
        compositionNativeDims.width > 0
          ? exportDims.width / compositionNativeDims.width
          : 1;
      const bitrate = exportBitrate(exportDims.width, exportDims.height, exportFps);
      void saveNow();
      void exportCompositionWebM({
        timeline: compTimeline,
        videos: compVideos,
        project: effectiveProject,
        timeMap,
        startMs: trimStart,
        endMs: trimEnd,
        width: exportDims.width,
        height: exportDims.height,
        paddingScale,
        contentRect: compositionContentRect(exportDims.width, exportDims.height),
        fps: exportFps,
        bitrate,
        onProgress: (value) => {
          exportProgress = value;
        },
        signal: controller.signal,
      })
        .then((blob) => finishExport(blob, format, inputDurationMs, cutRanges, controller))
        .catch((cause) => {
          if (cause instanceof DOMException && cause.name === 'AbortError') return;
          exportError = cause instanceof Error ? cause.message : String(cause);
        })
        .finally(() => {
          exporting = false;
          exportStage = 'recording';
          exportController = null;
          void seekTo(playhead);
        });
      return;
    }
    if (!videoEl) return;
    pause();
    exportError = '';
    exportProgress = 0;
    exportStage = 'recording';
    exporting = true;
    exportController = new AbortController();
    const controller = exportController;
    const dims = outputDimensions(sourcePx, exportResolution, project.crop, project.frame);
    const bitrate = exportBitrate(dims.width, dims.height, exportFps);
    const inputDurationMs = Math.max(0, trimEnd - trimStart);
    const cutRanges = project.time.cutouts
      .map((cutout) => ({
        startMs: Math.max(cutout.startMs, trimStart) - trimStart,
        endMs: Math.min(cutout.endMs, trimEnd) - trimStart,
      }))
      .filter((cut) => cut.endMs > cut.startMs + 1);
    const format = exportFormat;
    void saveNow();
    void exportWebM({
      video: videoEl,
      project: effectiveProject,
      durationMs: timelineDurationMs,
      timeMap,
      width: dims.width,
      height: dims.height,
      fps: exportFps,
      bitrate,
      onProgress: (value) => {
        exportProgress = value;
      },
      signal: controller.signal,
    })
      .then((blob) => finishExport(blob, format, inputDurationMs, cutRanges, controller))
      .catch((cause) => {
        if (cause instanceof DOMException && cause.name === 'AbortError') return;
        exportError = cause instanceof Error ? cause.message : String(cause);
      })
      .finally(() => {
        exporting = false;
        exportStage = 'recording';
        exportController = null;
        void seekTo(playhead);
      });
  }

  function cancelExport(): void {
    exportController?.abort();
  }

  function setTextValue(value: string): void {
    const annotation = selectedAnnotation;
    if (annotation?.type === 'text' && annotation.voiceover) {
      patchVoice({ text: value });
      return;
    }
    patchSelected({ text: value });
  }

  $effect(() => {
    // Dependencies are read here so changes repaint the preview.
    project;
    playhead;
    canvasW;
    canvasH;
    draft;
    pickingFocus;
    selectedId;
    selectedKind;
    previewFullIds.length;
    videoEl;
    draw();
  });

  $effect(() => {
    project.crop.top;
    project.crop.right;
    project.crop.bottom;
    project.crop.left;
    project.frame.enabled;
    project.frame.aspect;
    if (take && projectLoaded) setupCanvas();
  });

  $effect(() => {
    const video = videoEl;
    if (!video) return;
    const redraw = () => draw();
    const events = ['loadeddata', 'loadedmetadata', 'seeked', 'canplay', 'playing', 'pause', 'timeupdate'];
    for (const event of events) video.addEventListener(event, redraw);
    return () => {
      for (const event of events) video.removeEventListener(event, redraw);
    };
  });

  $effect(() => {
    if (loadedId !== id) {
      loadedId = id;
      void loadFonts().then(() => load());
    }
  });

  function showLinkNotice(message: string): void {
    linkNotice = message;
    if (linkNoticeTimer !== null) window.clearTimeout(linkNoticeTimer);
    linkNoticeTimer = window.setTimeout(() => {
      linkNotice = '';
      linkNoticeTimer = null;
    }, 3200);
  }

  /**
   * Ctrl/Cmd+wheel and wheel over a focused number field change the native value but browsers do
   * not fire `change`. Step the field ourselves and dispatch `change`, so every existing handler
   * commits the new value exactly like an arrow-key step.
   */
  function onNumberWheel(event: WheelEvent): void {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || target.type !== 'number' || target.disabled) return;
    const focused = document.activeElement === target;
    if (!event.ctrlKey && !event.metaKey && !focused) return;
    if (event.deltaY === 0) return;
    event.preventDefault();
    const multiplier = event.shiftKey ? 10 : 1;
    try {
      if (event.deltaY < 0) target.stepUp(multiplier);
      else target.stepDown(multiplier);
    } catch {
      return;
    }
    target.dispatchEvent(new Event('input', { bubbles: true }));
    target.dispatchEvent(new Event('change', { bubbles: true }));
  }

  onMount(() => {
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('wheel', onNumberWheel, { passive: false });
    void api
      .getSystem()
      .then((system) => {
        ffmpegAvailable = system.ffmpeg === true;
        ttsAvailable = system.tts === true;
        ttsEngine = typeof system.ttsEngine === 'string' ? system.ttsEngine : '';
        ttsProvider = typeof system.ttsProvider === 'string' ? system.ttsProvider : 'local';
        ttsLanguage = typeof system.ttsLanguage === 'string' ? system.ttsLanguage : '';
        ttsRegion = typeof system.ttsRegion === 'string' ? system.ttsRegion : '';
        ttsVoice = typeof system.ttsVoice === 'string' ? system.ttsVoice : '';
        ttsSupportsRate = system.ttsSupportsRate !== false;
        ttsError = typeof system.ttsError === 'string' ? system.ttsError : '';
        if (ttsAvailable && projectLoaded) prepareVoiceovers();
        if (ffmpegAvailable && !exportFormatTouched) {
          exportFormat = 'mp4';
        } else if (!ffmpegAvailable) {
          exportFormat = 'webm';
        }
      })
      .catch(() => undefined);
  });

  onDestroy(() => {
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('wheel', onNumberWheel);
    if (linkNoticeTimer !== null) window.clearTimeout(linkNoticeTimer);
    pause();
    for (const timer of voiceTimers.values()) window.clearTimeout(timer);
    voiceTimers.clear();
    for (const id of [...voiceAudios.keys()]) removeVoiceAudio(id);
    exportController?.abort();
    if (saveTimer !== null) window.clearTimeout(saveTimer);
    if (take && projectLoaded) {
      if (isComposition && composition) {
        const dims = compositionOutputDimensions(composition, compSources);
        void api
          .saveComposition(take.id, {
            project: { ...composition, edit: clone(project) },
            width: dims.width,
            height: dims.height,
            durationMs: baseTimeMap.outputDurationMs,
          })
          .catch(() => undefined);
      } else {
        void api.saveProject(take.id, clone(project)).catch(() => undefined);
      }
    }
  });
</script>
<div class="editor-shell">
  {#if isComposition}
    <div class="composition-videos" aria-hidden="true">
      {#each composition?.clips ?? [] as clip (clip.id)}
        <video
          use:registerCompVideo={clip.id}
          src={takeMediaUrl(clip.takeId)}
          muted
          playsinline
          preload="auto"
          onloadedmetadata={() => onCompVideoReady(clip.id)}
          onloadeddata={() => onCompVideoReady(clip.id)}
        ></video>
      {/each}
    </div>
  {:else}
    <video
      bind:this={videoEl}
      muted
      playsinline
      preload="auto"
      class="source-video"
    ></video>
  {/if}

  {#if loading}
    <div class="editor-state">
      <div>
        <span class="eyebrow">Editor</span>
        <h1>Loading the take…</h1>
        <p class="muted">Reading the recording and its project.</p>
      </div>
    </div>
  {:else if error && !take}
    <div class="editor-state">
      <div>
        <span class="eyebrow">Editor</span>
        <h1>Could not open the take</h1>
        <p class="muted">{error}</p>
        <a class="btn" href="#/"><BackIcon size={14} /> Back to library</a>
      </div>
    </div>
  {:else if take}
    <header class="editor-head">
      <div class="editor-identity">
        <a class="btn btn-sm btn-ghost" href="#/"><BackIcon size={13} /> Library</a>
        <a class="btn btn-sm btn-ghost" href={`#/take/${take.id}`}>Player</a>
        <div class="title-block">
          <div class="row">
            {#if isComposition}
              <span class="badge composition">Composition</span>
            {:else}
              <span class="badge {take.status}">{take.status}</span>
            {/if}
            <span class="save-state">
              {saveState === 'saving' ? 'Saving…' : saveState === 'dirty' ? 'Unsaved' : saveState === 'error' ? 'Save failed' : 'Saved'}
            </span>
          </div>
          <h1 title={take.title}>{take.title}</h1>
        </div>
      </div>
      <div class="editor-actions">
        <button class="btn btn-sm" onclick={undo} disabled={undoStack.length === 0} title="Undo (Ctrl+Z)">Undo</button>
        <button class="btn btn-sm" onclick={redo} disabled={redoStack.length === 0} title="Redo (Ctrl+Shift+Z)">Redo</button>
        <span class="action-divider"></span>
        {#if isComposition}
          <button class="btn btn-sm" onclick={() => void openAdd()}>+ Add recording</button>
        {/if}
          <label class="compact-field" title={exportFormat === 'mp4' ? `H.264 CRF ${exportCrf}. The raw take is already compressed.` : `Approximately ${exportMbps} Mbps at the selected size and frame rate. The raw take is already compressed.`}>
            <span>Quality</span>
            <Dropdown
              compact
              align="right"
              value={exportQuality}
              options={QUALITY_OPTIONS}
              ariaLabel="Export quality"
              onSelect={(value) => (exportQuality = value as typeof exportQuality)}
            />
            <span class="export-rate">{exportFormat === 'mp4' ? `CRF ${exportCrf}` : `${exportMbps} Mbps`}</span>
          </label>
          <label class="compact-field">
            <span>Size</span>
            <Dropdown
              compact
              align="right"
              value={exportResolution}
              options={SIZE_OPTIONS}
              ariaLabel="Export resolution"
              onSelect={(value) => (exportResolution = value as typeof exportResolution)}
            />
          </label>
          <label class="compact-field">
            <span>FPS</span>
            <Dropdown
              compact
              align="right"
              value={String(exportFps)}
              options={FPS_OPTIONS}
              ariaLabel="Export frame rate"
              onSelect={(value) => (exportFps = Number(value))}
            />
          </label>
          <label class="compact-field" title={ffmpegAvailable ? 'MP4 needs ffmpeg on this machine. WebM needs no external tool.' : 'Install ffmpeg to enable MP4 export. WebM works without it.'}>
            <span>Format</span>
            <Dropdown
              compact
              align="right"
              value={exportFormat}
              options={exportFormatOptions}
              ariaLabel="Export format"
              onSelect={(value) => {
                exportFormat = value as ExportFormat;
                exportFormatTouched = true;
              }}
            />
          </label>
          <span class="export-length" title="Final file length after the trim and all cut outs">{formatDuration(exportDurationMs)}</span>
          <button class="btn btn-primary" onclick={exportVideo} disabled={exporting}>Export {exportFormat === 'mp4' ? 'MP4' : 'WebM'}</button>
      </div>
    </header>

    <div class="editor-toolbar panel">
      <div class="row tools">
        <button class="btn btn-sm" class:active={activeTool === 'select'} onclick={() => setTool('select')}>Select</button>
        <button class="btn btn-sm" onclick={addZoom}>+ Zoom</button>
        <button class="btn btn-sm" onclick={addView3D} disabled={!timelineDurationMs || (!isComposition && !project.frame.enabled)} title={!timelineDurationMs ? 'Add a timeline first' : (!isComposition && !project.frame.enabled ? 'Enable the frame to use the 3D view' : 'Tilt the framed window for a few seconds')}>+ 3D view</button>
        <button class="btn btn-sm" onclick={addHold}>+ Freeze</button>
        <button class="btn btn-sm" onclick={addSpeed}>+ Speed</button>
        <button class="btn btn-sm" onclick={addPlaceholder}>+ Placeholder</button>
        <button class="btn btn-sm" onclick={addCutout}>+ Cut out</button>
        <span class="divider"></span>
        <button class="btn btn-sm" class:active={activeTool === 'text'} onclick={() => setTool('text')}>Text</button>
        <button class="btn btn-sm" class:active={activeTool === 'line'} onclick={() => setTool('line')}>Line</button>
        <button class="btn btn-sm" class:active={activeTool === 'arrow'} onclick={() => setTool('arrow')}>Arrow</button>
        <button class="btn btn-sm" class:active={activeTool === 'rect'} onclick={() => setTool('rect')}>Box</button>
        <button class="btn btn-sm" class:active={activeTool === 'ellipse'} onclick={() => setTool('ellipse')}>Circle</button>
        <button class="btn btn-sm" class:active={activeTool === 'ring'} onclick={() => setTool('ring')}>Click ring</button>
        <button class="btn btn-sm" class:active={activeTool === 'redact'} onclick={() => setTool('redact')}>Redact</button>
        <button class="btn btn-sm" class:active={activeTool === 'highlight'} onclick={() => setTool('highlight')}>Highlight</button>
      </div>
      <div class="row hints">
        <span class="kbd">Space</span><span>play</span>
        <span class="kbd">⌫</span><span>delete</span>
        <span class="kbd">Ctrl Z</span><span>undo</span>
      </div>
    </div>

    {#if error || exportError}
      <div class="editor-toast notice error">
        {#if exportError}Export failed: {exportError}{:else}{error}{/if}
      </div>
    {/if}

    <div class="editor-main">
      <aside class="panel elements-panel">
        {#if isComposition}
          <div class="comp-clips-block">
            <div class="panel-head">
              <span class="eyebrow">Clips</span>
              <span class="count">{composition?.clips.length ?? 0}</span>
              <span class="spacer"></span>
              <button class="btn btn-sm btn-ghost" onclick={() => void openAdd()}>+</button>
            </div>
            <div class="comp-clip-list">
              {#each composition?.clips ?? [] as clip, index (clip.id)}
                {@const source = compSources[clip.takeId]}
                <div
                  class="comp-clip-row"
                  class:selected={selectedClipId === clip.id}
                  class:active={activeCompClipId === clip.id}
                >
                  <button class="comp-clip-main" onclick={() => selectClip(clip.id)}>
                    <span class="comp-clip-index">{index + 1}</span>
                    <span class="comp-clip-copy">
                      <strong>{source?.title ?? 'Missing recording'}</strong>
                      <small>
                        {source ? `${source.width}×${source.height} · ${formatDuration(clipDuration(clip))}` : 'Recording missing'}
                      </small>
                    </span>
                  </button>
                  <div class="comp-clip-tools">
                    <button class="comp-icon-btn" disabled={index === 0} title="Move up" onclick={() => moveClip(index, -1)}>↑</button>
                    <button class="comp-icon-btn" disabled={index === (composition?.clips.length ?? 0) - 1} title="Move down" onclick={() => moveClip(index, 1)}>↓</button>
                    <button class="comp-icon-btn danger" disabled={(composition?.clips.length ?? 0) <= 1} title="Remove clip" onclick={() => removeClip(clip.id)}>×</button>
                  </div>
                </div>
              {/each}
            </div>
          </div>
        {/if}
        <div class="panel-head">
          <span class="eyebrow">Elements</span>
          <span class="count">{timeline.entries.length}</span>
          <span class="spacer"></span>
          <button
            class="btn btn-sm btn-ghost clear-button"
            class:available={selectedId !== null}
            disabled={selectedId === null}
            onclick={clearSelection}
          >Clear</button>
        </div>
        {#if linkNotice}
          <p class="hint warning link-notice">{linkNotice}</p>
        {/if}
        {#if timeline.entries.length === 0}
          <p class="hint empty-hint">
            Add a zoom, freeze, speed range, placeholder, cut out, text, shape, click ring,
            redaction or highlighter. Every element appears here and in the timeline.
          </p>
        {:else}
          <div class="element-list" role="list">
            {#each timeline.entries as entry (entry.id)}
              {@const refSS = refAction(entry, 'start', 'start')}
              {@const refSE = refAction(entry, 'start', 'end')}
              {@const refES = refAction(entry, 'end', 'start')}
              {@const refEE = refAction(entry, 'end', 'end')}
              <div
                class="element-row"
                role="listitem"
                class:selected={selectedId === entry.id}
                class:linked={entryLinks(entry.id).length > 0}
                data-item-id={entry.id}
                onpointerenter={() => {
                  hoveredEntryId = entry.id;
                  revealInTimeline(entry.id);
                }}
                onpointerleave={() => {
                  if (hoveredEntryId === entry.id) hoveredEntryId = null;
                }}
                onfocusin={() => {
                  hoveredEntryId = entry.id;
                  revealInTimeline(entry.id);
                }}
                onfocusout={() => {
                  if (hoveredEntryId === entry.id) hoveredEntryId = null;
                }}
              >
                <button class="element-main" onclick={() => selectEntry(entry)}>
                  <span class="element-mark {entry.type}"></span>
                  <span class="element-copy">
                    <span class="element-label">{entry.label}</span>
                    <span class="element-sub">{entrySubLabel(entry)}{entryLinks(entry.id).length > 0 ? ' · linked' : ''}</span>
                  </span>
                  <span class="element-time">{formatDuration(entry.startMs)}</span>
                </button>
                <div class="element-tools">
                  <button
                    class="element-tool"
                    disabled={isEdgeLinked(entry.id, 'start')}
                    title={isEdgeLinked(entry.id, 'start') ? 'Start is linked' : 'Align start to playhead (length kept)'}
                    aria-label="Align start to playhead, length kept"
                    onclick={(event) => {
                      event.stopPropagation();
                      alignEntry(entry, 'start', 'playhead');
                    }}
                  >
                    <AlignIcon kind="start" />
                  </button>
                  <button
                    class="element-tool"
                    disabled={isEdgeLinked(entry.id, 'end')}
                    title={isEdgeLinked(entry.id, 'end') ? 'End is linked' : 'Align end to playhead (length changes)'}
                    aria-label="Align end to playhead, length changes"
                    onclick={(event) => {
                      event.stopPropagation();
                      alignEntry(entry, 'end', 'playhead');
                    }}
                  >
                    <AlignIcon kind="end" />
                  </button>
                  <button
                    class="element-tool code"
                    disabled={!refSS.enabled}
                    title={refSS.title}
                    aria-label={refSS.title}
                    onclick={(event) => {
                      event.stopPropagation();
                      alignEntry(entry, 'start', 'selected', 'start');
                    }}
                  >S→S</button>
                  <button
                    class="element-tool code"
                    disabled={!refSE.enabled}
                    title={refSE.title}
                    aria-label={refSE.title}
                    onclick={(event) => {
                      event.stopPropagation();
                      alignEntry(entry, 'start', 'selected', 'end');
                    }}
                  >S→E</button>
                  <button
                    class="element-tool code"
                    disabled={!refES.enabled}
                    title={refES.title}
                    aria-label={refES.title}
                    onclick={(event) => {
                      event.stopPropagation();
                      alignEntry(entry, 'end', 'selected', 'start');
                    }}
                  >E→S</button>
                  <button
                    class="element-tool code"
                    disabled={!refEE.enabled}
                    title={refEE.title}
                    aria-label={refEE.title}
                    onclick={(event) => {
                      event.stopPropagation();
                      alignEntry(entry, 'end', 'selected', 'end');
                    }}
                  >E→E</button>
                  {#if entryLinks(entry.id).length > 0}
                    <button
                      class="element-tool unlink"
                      title={`Linked: ${linkSummary(entry.id)} · click to unlink`}
                      aria-label="Remove links"
                      onclick={(event) => {
                        event.stopPropagation();
                        unlinkEntry(entry.id);
                      }}
                    >
                      <AlignIcon kind="unlink" />
                    </button>
                  {/if}
                </div>
              </div>
            {/each}
          </div>
        {/if}
      </aside>

      <section class="panel canvas-panel">
        <div class="canvas-wrap">
          <canvas
            bind:this={canvasEl}
            width={canvasW}
            height={canvasH}
            class:tool={activeTool !== 'select'}
            onpointerdown={canvasDown}
            onpointermove={canvasMove}
            onpointerup={canvasUp}
            onpointercancel={canvasUp}
          ></canvas>
          {#if pickingFocus}
            <div class="canvas-hint">Click the area that should be centered by the zoom.</div>
          {:else if activeTool !== 'select'}
            <div class="canvas-hint">
              {#if activeTool === 'text'}Click where the text should start.{:else if activeTool === 'ring'}Click the cursor position for the ring.{:else if activeTool === 'redact'}Drag the area to hide.{:else if activeTool === 'highlight'}Drag over the text to highlight.{:else}Drag a shape on the frame.{/if}
            </div>
          {/if}
          {#if exporting}
            <div class="export-overlay">
              <span class="eyebrow">{exportStage === 'recording' ? 'Exporting' : 'Finishing'}</span>
              {#if exportStage === 'voiceover'}
                <strong>Generating voiceover…</strong>
                <div class="progress"><span style="width:100%"></span></div>
                <p class="hint">The local text-to-speech engine is generating the voice track.</p>
              {:else if exportStage === 'converting'}
                <strong>{exportFormat === 'mp4' ? 'Converting to MP4…' : 'Adding the WebM duration…'}</strong>
                <div class="progress"><span style="width:100%"></span></div>
                <p class="hint">
                  {#if exportFormat === 'mp4'}
                    ffmpeg finishes the file on this machine.
                  {:else}
                    The local server fixes the container header.
                  {/if}
                </p>
              {:else}
                <strong>{Math.round(exportProgress * 100)}%</strong>
                <div class="progress"><span style={`width:${Math.round(exportProgress * 100)}%`}></span></div>
                <p class="hint">The canvas is rendered in real time. Keep this tab visible.</p>
              {/if}
              <button class="btn btn-sm" onclick={cancelExport}>Cancel</button>
            </div>
          {/if}
        </div>
        {#if isComposition && composition}
          <div
            class="comp-strip"
            style={`--comp-playhead:${durationMs > 0 ? (sourceTimeAt(timeMap, playhead) / durationMs) * 100 : 0}%`}
          >
            {#each compTimeline.clips as item (item.clip.id)}
              <div
                class="comp-strip-clip"
                class:active={item.clip.id === selectedClipId}
                class:current={item.clip.id === activeCompClipId}
                style={`width:${Math.max(2, (item.durationMs / Math.max(1, durationMs)) * 100)}%`}
                title={`${item.source.title} · ${formatDuration(item.durationMs)}`}
              >
                <span>{item.index + 1}</span>
                <span class="comp-strip-title">{item.source.title}</span>
                <span class="comp-strip-time">{formatDuration(item.durationMs)}</span>
              </div>
            {/each}
            {#if durationMs > 0}
              <span class="comp-strip-playhead" aria-hidden="true"></span>
            {/if}
            <div
              class="comp-strip-scrub"
              role="slider"
              tabindex="0"
              aria-label="Recording timeline"
              aria-valuemin="0"
              aria-valuemax={Math.round(durationMs)}
              aria-valuenow={Math.round(sourceTimeAt(timeMap, playhead))}
              title="Click or drag to seek"
              onpointerdown={stripDown}
              onpointermove={stripMove}
              onpointerup={stripUp}
              onpointercancel={stripUp}
              onkeydown={stripKeyDown}
            ></div>
          </div>
        {:else if take}
          <div
            class="comp-strip"
            style={`--comp-playhead:${durationMs > 0 ? (sourceTimeAt(timeMap, playhead) / durationMs) * 100 : 0}%`}
          >
            <div class="comp-strip-clip current" style="width:100%" title={take.title}>
              <span>1</span>
              <span class="comp-strip-title">{take.title}</span>
              <span class="comp-strip-time">{formatDuration(durationMs)}</span>
            </div>
            {#if durationMs > 0}
              <span class="comp-strip-playhead" aria-hidden="true"></span>
            {/if}
            <div
              class="comp-strip-scrub"
              role="slider"
              tabindex="0"
              aria-label="Recording timeline"
              aria-valuemin="0"
              aria-valuemax={Math.round(durationMs)}
              aria-valuenow={Math.round(sourceTimeAt(timeMap, playhead))}
              title="Click or drag to seek"
              onpointerdown={stripDown}
              onpointermove={stripMove}
              onpointerup={stripUp}
              onpointercancel={stripUp}
              onkeydown={stripKeyDown}
            ></div>
          </div>
        {/if}
        <div class="transport">
          <button class="btn btn-sm" onclick={() => void seekTo(trimStart)} title="Back to in-point">⏮</button>
          <button class="btn btn-sm" onclick={togglePlay}>{playing ? 'Pause' : 'Play'}</button>
          <span class="mono">{formatDuration(playhead)} / {formatDuration(timelineDurationMs)}</span>
          <span class="spacer"></span>
          <label class="trim-field">
            <span>In</span>
            <input type="number" step="0.1" min="0" max={sec(trimEnd)} value={sec(trimStart)} onchange={(event) => setTrim('startMs', Number((event.currentTarget as HTMLInputElement).value))} />
          </label>
          <label class="trim-field">
            <span>Out</span>
            <input type="number" step="0.1" min={sec(trimStart)} max={sec(timelineDurationMs)} value={sec(trimEnd)} onchange={(event) => setTrim('endMs', Number((event.currentTarget as HTMLInputElement).value))} />
          </label>
        </div>
      </section>

      <aside class="panel inspector">
        {#if isComposition && composition}
          <details class="frame-box canvas-box" open>
            <summary><span>Canvas</span></summary>
            <div class="inspector-grid">
              <label class="field wide"><span>Frame aspect</span><Dropdown full value={composition.aspect ?? 'auto'} options={FRAME_ASPECT_OPTIONS} ariaLabel="Composition frame aspect" onSelect={(value) => setCompositionAspect(value as FrameAspect)} /></label>
            </div>
            <p class="hint">
              Output {compositionNativeDims.width}×{compositionNativeDims.height}px. Auto uses the
              largest cropped clip; a fixed aspect extends the background around it.
            </p>
          </details>
        {/if}
        {#if isComposition && selectedClip && selectedKind === null}
          {#if selectedClipSource}
            {@const body = clipBodyPx(selectedClip)}
            <span class="eyebrow">Clip</span>
            <h2>{selectedClipSource.title}</h2>
            <p class="hint">
              {selectedClipSource.width}×{selectedClipSource.height} · {formatDuration(clipDuration(selectedClip))} of {formatDuration(selectedClipSource.durationMs)}
            </p>
            <div class="inspector-grid">
              <label class="field"><span>In</span><input type="number" step="0.1" min="0" max={sec(selectedClipSource.durationMs)} value={sec(selectedClip.trim.startMs)} onchange={(event) => setClipTrim(selectedClip, 'start', Number((event.currentTarget as HTMLInputElement).value))} /><small>sec</small></label>
              <label class="field"><span>Out</span><input type="number" step="0.1" min="0" max={sec(selectedClipSource.durationMs)} value={sec(selectedClip.trim.endMs)} onchange={(event) => setClipTrim(selectedClip, 'end', Number((event.currentTarget as HTMLInputElement).value))} /><small>sec</small></label>
            </div>

            <details class="frame-box" open>
              <summary><span>Crop</span></summary>
              <div class="inspector-grid">
                <label class="field"><span>Top</span><input type="range" min="0" max={Math.round(selectedClipSource.height * 0.4)} step="1" value={Math.round(selectedClip.crop.top * selectedClipSource.height)} oninput={(event) => setClipCropPx(selectedClip, 'top', Number((event.currentTarget as HTMLInputElement).value))} /><small>{Math.round(selectedClip.crop.top * selectedClipSource.height)}px</small></label>
                <label class="field"><span>Right</span><input type="range" min="0" max={Math.round(selectedClipSource.width * 0.4)} step="1" value={Math.round(selectedClip.crop.right * selectedClipSource.width)} oninput={(event) => setClipCropPx(selectedClip, 'right', Number((event.currentTarget as HTMLInputElement).value))} /><small>{Math.round(selectedClip.crop.right * selectedClipSource.width)}px</small></label>
                <label class="field"><span>Bottom</span><input type="range" min="0" max={Math.round(selectedClipSource.height * 0.4)} step="1" value={Math.round(selectedClip.crop.bottom * selectedClipSource.height)} oninput={(event) => setClipCropPx(selectedClip, 'bottom', Number((event.currentTarget as HTMLInputElement).value))} /><small>{Math.round(selectedClip.crop.bottom * selectedClipSource.height)}px</small></label>
                <label class="field"><span>Left</span><input type="range" min="0" max={Math.round(selectedClipSource.width * 0.4)} step="1" value={Math.round(selectedClip.crop.left * selectedClipSource.width)} oninput={(event) => setClipCropPx(selectedClip, 'left', Number((event.currentTarget as HTMLInputElement).value))} /><small>{Math.round(selectedClip.crop.left * selectedClipSource.width)}px</small></label>
              </div>
              <div class="time-actions">
                <button class="btn btn-sm" onclick={() => updateCompClip(selectedClip.id, { crop: { top: 0, right: 0, bottom: 0, left: 0 } })}>Reset crop</button>
              </div>
              <p class="hint">{compositionCropLabel(selectedClip.crop)}. Cropping applies to this recording only.</p>
            </details>

            <details class="frame-box" open>
              <summary><span>Background &amp; window</span></summary>
              <div class="inspector-grid">
                <label class="field"><span>Background</span><Dropdown full value={selectedClip.frame.background} options={COMPOSITION_BACKGROUND_OPTIONS} ariaLabel="Clip background" onSelect={(value) => updateCompFrame(selectedClip.id, { background: value as CompositionBackground })} /></label>
                <label class="field"><span>Colour</span><input type="color" value={selectedClip.frame.color || '#0d1117'} oninput={(event) => updateCompFrame(selectedClip.id, { color: (event.currentTarget as HTMLInputElement).value })} /></label>
                {#if selectedClip.frame.background === 'gradient'}
                  <label class="field"><span>Colour 2</span><input type="color" value={selectedClip.frame.color2 || '#24140f'} oninput={(event) => updateCompFrame(selectedClip.id, { color2: (event.currentTarget as HTMLInputElement).value })} /></label>
                {/if}
                <label class="field"><span>Padding</span><input type="range" min="0" max={Math.round(Math.min(outputPx.width, outputPx.height) * 0.2)} step="1" value={Math.round(selectedClip.frame.padding)} oninput={(event) => updateCompFrame(selectedClip.id, { padding: Number((event.currentTarget as HTMLInputElement).value) })} /><small>{Math.round(selectedClip.frame.padding)}px</small></label>
                <label class="field"><span>Radius</span><input type="range" min="0" max={Math.round(body.height * 0.08)} step="1" value={Math.round(selectedClip.frame.radius * body.height)} oninput={(event) => setClipRadiusPx(selectedClip, Number((event.currentTarget as HTMLInputElement).value))} /><small>{Math.round(selectedClip.frame.radius * body.height)}px</small></label>
                <label class="field"><span>Window chrome</span><Dropdown full value={selectedClip.frame.chrome} options={CHROME_OPTIONS} ariaLabel="Clip window chrome" onSelect={(value) => updateCompFrame(selectedClip.id, { chrome: value as FrameSettings['chrome'] })} /></label>
                <label class="check"><input type="checkbox" checked={selectedClip.frame.shadow} onchange={(event) => updateCompFrame(selectedClip.id, { shadow: (event.currentTarget as HTMLInputElement).checked })} /> Drop shadow</label>
                <label class="field wide"><span>Window title</span><input class="input" type="text" value={selectedClip.frame.title} placeholder={selectedClipSource.title} oninput={(event) => updateCompFrame(selectedClip.id, { title: (event.currentTarget as HTMLInputElement).value })} /></label>
              </div>
              <div class="time-actions">
                {#if selectedClip.frame.background === 'sample'}
                  <button class="btn btn-sm" onclick={() => { updateCompFrame(selectedClip.id, { color: '' }); void sampleCompClip(selectedClip.id); }}>Resample background</button>
                {/if}
              </div>
              <p class="hint">Chrome and radius are sized from this clip, not from the composition canvas.</p>
            </details>
          {:else}
            <span class="eyebrow">Clip</span>
            <h2>Recording missing</h2>
            <p class="hint">This clip points at a recording that no longer exists.</p>
            <button class="btn btn-sm btn-danger" onclick={() => removeClip(selectedClip.id)}>Remove clip</button>
          {/if}
        {:else if selectedZoom}
          <span class="eyebrow">Zoom</span>
          <h2>Zoom segment</h2>
          <div class="inspector-grid">
            <label class="field"><span>Scale</span><input type="range" min="1" max="2.6" step="0.05" value={selectedZoom.scale} oninput={(event) => patchSelected({ scale: Number((event.currentTarget as HTMLInputElement).value) })} /><small>{selectedZoom.scale.toFixed(2)}×</small></label>
            <label class="field"><span>Ease</span><Dropdown full value={selectedZoom.ease} options={EASE_OPTIONS} ariaLabel="Zoom easing" onSelect={(value) => patchSelected({ ease: value })} /></label>
            <label class="field" title="Duration of the ease-in and ease-out ramps"><span>Ramp</span><input type="number" step="0.05" min="0" max="4" value={sec(selectedZoom.rampMs ?? DEFAULT_ZOOM_RAMP_MS)} onchange={(event) => patchSelected({ rampMs: clamp(Math.round(Number((event.currentTarget as HTMLInputElement).value) * 1000), 0, MAX_ANIMATION_MS) })} /><small>sec</small></label>
            <label class="field"><span>Start</span><input type="number" step="0.1" disabled={isEdgeLinked(selectedZoom.id, 'start')} value={sec(selectedZoom.startMs)} onchange={(event) => setSelectedTime('startMs', Number((event.currentTarget as HTMLInputElement).value))} /><small>sec</small></label>
            <label class="field"><span>End</span><input type="number" step="0.1" disabled={isEdgeLinked(selectedZoom.id, 'end')} value={sec(selectedZoom.endMs)} onchange={(event) => setSelectedTime('endMs', Number((event.currentTarget as HTMLInputElement).value))} /><small>sec</small></label>
            <label class="field" title={isEdgeLinked(selectedZoom.id, 'end') ? 'End is linked' : 'Changing the duration moves the end'}><span>Duration</span><input type="number" step="0.1" min="0.2" disabled={isEdgeLinked(selectedZoom.id, 'end')} value={sec(selectedZoom.endMs - selectedZoom.startMs)} onchange={(event) => setSelectedDuration(Number((event.currentTarget as HTMLInputElement).value))} /><small>sec</small></label>
            <label class="field"><span>Focus X</span><input type="range" min="0" max={Math.round(outputPx.bodyWidth)} step="1" value={Math.round(selectedZoom.x * outputPx.bodyWidth)} oninput={(event) => patchSelected({ x: Number((event.currentTarget as HTMLInputElement).value) / outputPx.bodyWidth })} /><small>{Math.round(selectedZoom.x * outputPx.bodyWidth)}px</small></label>
            <label class="field"><span>Focus Y</span><input type="range" min="0" max={Math.round(outputPx.bodyHeight)} step="1" value={Math.round(selectedZoom.y * outputPx.bodyHeight)} oninput={(event) => patchSelected({ y: Number((event.currentTarget as HTMLInputElement).value) / outputPx.bodyHeight })} /><small>{Math.round(selectedZoom.y * outputPx.bodyHeight)}px</small></label>
          </div>
          {#if selectedLinks.length > 0}
            <p class="hint wide">
              Linked: {linkSummary(selectedZoom.id)}.
            </p>
          {/if}
          <div class="time-actions">
            <button class="btn btn-sm" disabled={isEdgeLinked(selectedZoom.id, 'start')} onclick={() => setSelectedBoundary('startMs')}>Start = playhead</button>
            <button class="btn btn-sm" disabled={isEdgeLinked(selectedZoom.id, 'end')} onclick={() => setSelectedBoundary('endMs')}>End = playhead</button>
            {#if selectedLinks.length > 0}
              <button class="btn btn-sm btn-ghost" onclick={() => unlinkEntry(selectedZoom.id)}>Unlink</button>
            {/if}
          </div>
          <div class="row inspector-actions">
            <button class="btn btn-sm" onclick={() => (pickingFocus = !pickingFocus)}>{pickingFocus ? 'Cancel pick' : 'Pick focus'}</button>
            <span class="spacer"></span>
            <button class="btn btn-sm" onclick={clearSelection}>Deselect</button>
            <button class="btn btn-sm btn-danger" onclick={deleteSelected}>Delete</button>
          </div>
        {:else if selectedAnnotation}
          <span class="eyebrow">{annotationEyebrow(selectedAnnotation)}</span>
          <h2>{annotationTitle(selectedAnnotation)}</h2>
          <div class="inspector-grid">
            <label class="field"><span>Start</span><input type="number" step="0.1" disabled={isEdgeLinked(selectedAnnotation.id, 'start')} value={sec(selectedAnnotation.startMs)} onchange={(event) => setSelectedTime('startMs', Number((event.currentTarget as HTMLInputElement).value))} /><small>sec</small></label>
            <label class="field"><span>End</span><input type="number" step="0.1" disabled={isEdgeLinked(selectedAnnotation.id, 'end')} value={sec(selectedAnnotation.endMs)} onchange={(event) => setSelectedTime('endMs', Number((event.currentTarget as HTMLInputElement).value))} /><small>sec</small></label>
            <label class="field" title={isEdgeLinked(selectedAnnotation.id, 'end') ? 'End is linked' : 'Changing the duration moves the end'}><span>Duration</span><input type="number" step="0.1" min="0.2" disabled={isEdgeLinked(selectedAnnotation.id, 'end')} value={sec(selectedAnnotation.endMs - selectedAnnotation.startMs)} onchange={(event) => setSelectedDuration(Number((event.currentTarget as HTMLInputElement).value))} /><small>sec</small></label>
            <label class="field" title="Entry animation duration"><span>Enter time</span><input type="number" step="0.05" min={MIN_ANIMATION_MS / 1000} max={MAX_ANIMATION_MS / 1000} value={sec(selectedAnnotation.enterMs ?? DEFAULT_ENTER_MS)} onchange={(event) => patchSelected({ enterMs: clamp(Math.round(Number((event.currentTarget as HTMLInputElement).value) * 1000), MIN_ANIMATION_MS, MAX_ANIMATION_MS) })} /><small>sec</small></label>
            <label class="field" title="Exit animation duration"><span>Exit time</span><input type="number" step="0.05" min={MIN_ANIMATION_MS / 1000} max={MAX_ANIMATION_MS / 1000} value={sec(selectedAnnotation.exitMs ?? DEFAULT_EXIT_MS)} onchange={(event) => patchSelected({ exitMs: clamp(Math.round(Number((event.currentTarget as HTMLInputElement).value) * 1000), MIN_ANIMATION_MS, MAX_ANIMATION_MS) })} /><small>sec</small></label>

            {#if selectedAnnotation.type === 'view3d'}
              <label class="field"><span>Turn (yaw)</span><input type="range" min={MIN_VIEW3D_YAW} max={MAX_VIEW3D_YAW} step="1" value={selectedAnnotation.yaw} oninput={(event) => patchSelected({ yaw: Number((event.currentTarget as HTMLInputElement).value) })} /><small>{selectedAnnotation.yaw}°</small></label>
              <label class="field"><span>Tilt (pitch)</span><input type="range" min={MIN_VIEW3D_PITCH} max={MAX_VIEW3D_PITCH} step="1" value={selectedAnnotation.pitch} oninput={(event) => patchSelected({ pitch: Number((event.currentTarget as HTMLInputElement).value) })} /><small>{selectedAnnotation.pitch}°</small></label>
              <div class="time-actions wide">
                <button class="btn btn-sm" onclick={() => patchSelected({ yaw: DEFAULT_VIEW3D_YAW, pitch: DEFAULT_VIEW3D_PITCH })}>Subtle</button>
                <button class="btn btn-sm" onclick={() => patchSelected({ yaw: -22, pitch: 12 })}>Steep</button>
              </div>
              <p class="hint wide">Enter time and Exit time are the ramp lengths. The window, chrome, shadow and annotations tilt together while the frame background stays flat.</p>
            {:else if selectedAnnotation.type === 'text'}
              <label class="field wide"><span>Text</span><textarea bind:this={textInputEl} class="textarea" value={selectedAnnotation.text} oninput={(event) => setTextValue((event.currentTarget as HTMLTextAreaElement).value)}></textarea></label>
              <label class="check wide"><input type="checkbox" checked={selectedAnnotation.voiceover === true} onchange={(event) => setVoiceover(selectedAnnotation, (event.currentTarget as HTMLInputElement).checked)} /> Voiceover</label>
              <label class="check"><input type="checkbox" checked={selectedAnnotation.visible !== false} onchange={(event) => patchSelected({ visible: (event.currentTarget as HTMLInputElement).checked })} /> Visible on canvas</label>
              {#if selectedAnnotation.voiceover}
                {#if ttsProvider === 'assemblyai'}
                  <p class="hint wide">
                    Server voice: <strong>{ttsVoice || 'AssemblyAI default'}</strong>
                    {ttsLanguage ? ` · ${ttsLanguage}` : ''}
                    {ttsRegion ? ` · ${ttsRegion.toUpperCase()}` : ''}
                  </p>
                {:else}
                  <label class="field wide"><span>Voice</span><input class="input" type="text" maxlength="80" value={selectedAnnotation.voice ?? ''} placeholder={ttsEngine ? `Engine default (${ttsEngine})` : 'Engine default'} oninput={(event) => patchVoice({ voice: (event.currentTarget as HTMLInputElement).value })} /></label>
                  {#if ttsSupportsRate}
                    <label class="field"><span>Rate</span><input type="range" min="50" max="200" step="5" value={Math.round((selectedAnnotation.voiceRate ?? 1) * 100)} oninput={(event) => patchVoice({ voiceRate: Number((event.currentTarget as HTMLInputElement).value) / 100 })} /><small>{(selectedAnnotation.voiceRate ?? 1).toFixed(2)}×</small></label>
                  {/if}
                {/if}
                <label class="field"><span>Volume</span><input type="range" min="0" max="100" step="1" value={Math.round((selectedAnnotation.voiceVolume ?? 1) * 100)} oninput={(event) => patchSelected({ voiceVolume: Number((event.currentTarget as HTMLInputElement).value) / 100 })} /><small>{Math.round((selectedAnnotation.voiceVolume ?? 1) * 100)}%</small></label>
                <div class="field wide voice-status">
                  {#if !ttsAvailable && !selectedAnnotation.voiceKey}
                    <p class="hint warning">{ttsError || 'No local TTS engine is configured. Install espeak-ng or Piper and restart Roughcast.'}</p>
                  {:else if voiceBusy[selectedAnnotation.id]}
                    <p class="hint">Generating voice…</p>
                  {:else if voiceErrors[selectedAnnotation.id]}
                    <p class="hint warning">{voiceErrors[selectedAnnotation.id]}</p>
                  {:else if selectedAnnotation.voiceKey}
                    <p class="hint">Voice ready · {(voiceDuration(selectedAnnotation) / 1000).toFixed(1)}s · {ttsEngine || 'cached audio'}</p>
                  {:else}
                    <p class="hint">The text stays off the canvas and is spoken on the timeline.</p>
                  {/if}
                  <button class="btn btn-sm" disabled={!ttsAvailable || voiceBusy[selectedAnnotation.id] === true} onclick={() => void ensureVoice(selectedAnnotation.id, true)}>Generate voice</button>
                </div>
              {/if}
              {#if selectedAnnotation.visible !== false}
                <label class="field wide"><span>Font</span><Dropdown full value={selectedAnnotation.font} options={FONT_OPTIONS} ariaLabel="Font" onSelect={(value) => patchSelected({ font: value })} /></label>
                <label class="field"><span>Size</span><input type="range" min={Math.round(0.02 * outputPx.bodyHeight)} max={Math.round(0.18 * outputPx.bodyHeight)} step="1" value={Math.round(selectedAnnotation.size * outputPx.bodyHeight)} oninput={(event) => patchSelected({ size: Number((event.currentTarget as HTMLInputElement).value) / outputPx.bodyHeight })} /><small>{Math.round(selectedAnnotation.size * outputPx.bodyHeight)}px</small></label>
                <label class="field"><span>Colour</span><input type="color" value={selectedAnnotation.color} oninput={(event) => patchSelected({ color: (event.currentTarget as HTMLInputElement).value })} /></label>
                <label class="field"><span>Enter</span><Dropdown full value={selectedAnnotation.enter} options={ENTER_OPTIONS} ariaLabel="Text entry effect" onSelect={(value) => patchSelected({ enter: value })} /></label>
                <label class="field"><span>Position X</span><input type="number" step="1" value={Math.round(selectedAnnotation.x * outputPx.bodyWidth)} onchange={(event) => patchSelected({ x: clamp(Number((event.currentTarget as HTMLInputElement).value) / outputPx.bodyWidth, 0, 1) })} /><small>px</small></label>
                <label class="field"><span>Position Y</span><input type="number" step="1" value={Math.round(selectedAnnotation.y * outputPx.bodyHeight)} onchange={(event) => patchSelected({ y: clamp(Number((event.currentTarget as HTMLInputElement).value) / outputPx.bodyHeight, 0, 1) })} /><small>px</small></label>
                <label class="check" title="Words enter one after another with the selected effect"><input type="checkbox" checked={selectedAnnotation.stagger} onchange={(event) => patchSelected({ stagger: (event.currentTarget as HTMLInputElement).checked })} /> Word stagger</label>
                {#if selectedAnnotation.stagger && selectedAnnotation.enter !== 'typewriter'}
                  <label class="field wide" title="Time from the first word to the last word. 0 uses the automatic timing; a long spread shrinks to fit the annotation."><span>Stagger spread</span><input type="number" step="0.05" min="0" max={MAX_ANIMATION_MS / 1000} value={sec(selectedAnnotation.staggerMs ?? 0)} onchange={(event) => patchSelected({ staggerMs: clamp(Math.round(Number((event.currentTarget as HTMLInputElement).value) * 1000), 0, MAX_ANIMATION_MS) })} /><small>sec</small></label>
                {/if}
                <label class="check"><input type="checkbox" checked={selectedAnnotation.background} onchange={(event) => patchSelected({ background: (event.currentTarget as HTMLInputElement).checked })} /> Backdrop</label>
                <label class="check"><input type="checkbox" checked={selectedAnnotation.align === 'center'} onchange={(event) => patchSelected({ align: (event.currentTarget as HTMLInputElement).checked ? 'center' : 'left' })} /> Centered</label>
              {/if}
            {:else if selectedAnnotation.type === 'ring'}
              <label class="field"><span>Radius</span><input type="range" min={Math.round(0.01 * outputPx.bodyHeight)} max={Math.round(0.18 * outputPx.bodyHeight)} step="1" value={Math.round(selectedAnnotation.radius * outputPx.bodyHeight)} oninput={(event) => patchSelected({ radius: Number((event.currentTarget as HTMLInputElement).value) / outputPx.bodyHeight })} /><small>{Math.round(selectedAnnotation.radius * outputPx.bodyHeight)}px</small></label>
              <label class="field"><span>Stroke</span><input type="range" min="1" max="16" step="1" value={selectedAnnotation.width} oninput={(event) => patchSelected({ width: Number((event.currentTarget as HTMLInputElement).value) })} /></label>
              <label class="field"><span>Colour</span><input type="color" value={selectedAnnotation.color} oninput={(event) => patchSelected({ color: (event.currentTarget as HTMLInputElement).value })} /></label>
              <label class="field"><span>Position X</span><input type="number" step="1" value={Math.round(selectedAnnotation.x * outputPx.bodyWidth)} onchange={(event) => patchSelected({ x: clamp(Number((event.currentTarget as HTMLInputElement).value) / outputPx.bodyWidth, 0, 1) })} /><small>px</small></label>
              <label class="field"><span>Position Y</span><input type="number" step="1" value={Math.round(selectedAnnotation.y * outputPx.bodyHeight)} onchange={(event) => patchSelected({ y: clamp(Number((event.currentTarget as HTMLInputElement).value) / outputPx.bodyHeight, 0, 1) })} /><small>px</small></label>
            {:else if selectedAnnotation.type === 'highlight'}
              <label class="field"><span>Colour</span><input type="color" value={selectedAnnotation.color} oninput={(event) => patchSelected({ color: (event.currentTarget as HTMLInputElement).value })} /></label>
              <label class="field"><span>Opacity</span><input type="range" min="5" max="90" step="1" value={Math.round(selectedAnnotation.opacity * 100)} oninput={(event) => patchSelected({ opacity: Number((event.currentTarget as HTMLInputElement).value) / 100 })} /><small>{Math.round(selectedAnnotation.opacity * 100)}%</small></label>
              <label class="field"><span>X1</span><input type="number" step="1" value={Math.round(selectedAnnotation.x1 * outputPx.bodyWidth)} onchange={(event) => patchSelected({ x1: clamp(Number((event.currentTarget as HTMLInputElement).value) / outputPx.bodyWidth, 0, 1) })} /><small>px</small></label>
              <label class="field"><span>Y1</span><input type="number" step="1" value={Math.round(selectedAnnotation.y1 * outputPx.bodyHeight)} onchange={(event) => patchSelected({ y1: clamp(Number((event.currentTarget as HTMLInputElement).value) / outputPx.bodyHeight, 0, 1) })} /><small>px</small></label>
              <label class="field"><span>X2</span><input type="number" step="1" value={Math.round(selectedAnnotation.x2 * outputPx.bodyWidth)} onchange={(event) => patchSelected({ x2: clamp(Number((event.currentTarget as HTMLInputElement).value) / outputPx.bodyWidth, 0, 1) })} /><small>px</small></label>
              <label class="field"><span>Y2</span><input type="number" step="1" value={Math.round(selectedAnnotation.y2 * outputPx.bodyHeight)} onchange={(event) => patchSelected({ y2: clamp(Number((event.currentTarget as HTMLInputElement).value) / outputPx.bodyHeight, 0, 1) })} /><small>px</small></label>
              <p class="hint wide">Highlighter washes are drawn behind text and shapes so labels stay readable.</p>
            {:else if selectedAnnotation.type === 'redact'}
              <label class="field"><span>Effect</span><Dropdown full value={selectedAnnotation.effect} options={REDACT_EFFECT_OPTIONS} ariaLabel="Redaction effect" onSelect={(value) => patchSelected({ effect: value as RedactEffect })} /></label>
              <label class="field"><span>Shape</span><Dropdown full value={selectedAnnotation.shape} options={REDACT_SHAPE_OPTIONS} ariaLabel="Redaction shape" onSelect={(value) => patchSelected({ shape: value as RedactShape })} /></label>
              <label class="field"><span>Strength</span><input type="range" min={Math.max(2, Math.round(0.002 * outputPx.bodyHeight))} max={Math.round(0.08 * outputPx.bodyHeight)} step="1" value={Math.round(selectedAnnotation.strength * outputPx.bodyHeight)} oninput={(event) => patchSelected({ strength: Number((event.currentTarget as HTMLInputElement).value) / outputPx.bodyHeight })} /><small>{Math.round(selectedAnnotation.strength * outputPx.bodyHeight)}px</small></label>
              <label class="field"><span>Soft edge</span><input type="range" min="0" max={Math.round(0.04 * outputPx.bodyHeight)} step="1" value={Math.round(selectedAnnotation.softness * outputPx.bodyHeight)} oninput={(event) => patchSelected({ softness: Number((event.currentTarget as HTMLInputElement).value) / outputPx.bodyHeight })} /><small>{Math.round(selectedAnnotation.softness * outputPx.bodyHeight)}px</small></label>
              <label class="field"><span>X1</span><input type="number" step="1" value={Math.round(selectedAnnotation.x1 * outputPx.bodyWidth)} onchange={(event) => patchSelected({ x1: clamp(Number((event.currentTarget as HTMLInputElement).value) / outputPx.bodyWidth, 0, 1) })} /><small>px</small></label>
              <label class="field"><span>Y1</span><input type="number" step="1" value={Math.round(selectedAnnotation.y1 * outputPx.bodyHeight)} onchange={(event) => patchSelected({ y1: clamp(Number((event.currentTarget as HTMLInputElement).value) / outputPx.bodyHeight, 0, 1) })} /><small>px</small></label>
              <label class="field"><span>X2</span><input type="number" step="1" value={Math.round(selectedAnnotation.x2 * outputPx.bodyWidth)} onchange={(event) => patchSelected({ x2: clamp(Number((event.currentTarget as HTMLInputElement).value) / outputPx.bodyWidth, 0, 1) })} /><small>px</small></label>
              <label class="field"><span>Y2</span><input type="number" step="1" value={Math.round(selectedAnnotation.y2 * outputPx.bodyHeight)} onchange={(event) => patchSelected({ y2: clamp(Number((event.currentTarget as HTMLInputElement).value) / outputPx.bodyHeight, 0, 1) })} /><small>px</small></label>
              <p class="hint wide">Blur or pixelate the video. Soft edge feathers the redaction, and every annotation stays above it.</p>
            {:else}
              <label class="field"><span>Enter</span><Dropdown full value={selectedAnnotation.enter} options={SHAPE_ENTER_OPTIONS} ariaLabel="Shape entry effect" onSelect={(value) => patchSelected({ enter: value })} /></label>
              <label class="field"><span>Stroke</span><input type="range" min="1" max="16" step="1" value={selectedAnnotation.width} oninput={(event) => patchSelected({ width: Number((event.currentTarget as HTMLInputElement).value) })} /></label>
              <label class="field"><span>Colour</span><input type="color" value={selectedAnnotation.color} oninput={(event) => patchSelected({ color: (event.currentTarget as HTMLInputElement).value })} /></label>
              <label class="check"><input type="checkbox" checked={selectedAnnotation.fill} onchange={(event) => patchSelected({ fill: (event.currentTarget as HTMLInputElement).checked })} /> Soft fill</label>
              <label class="field"><span>X1</span><input type="number" step="1" value={Math.round(selectedAnnotation.x1 * outputPx.bodyWidth)} onchange={(event) => patchSelected({ x1: clamp(Number((event.currentTarget as HTMLInputElement).value) / outputPx.bodyWidth, 0, 1) })} /><small>px</small></label>
              <label class="field"><span>Y1</span><input type="number" step="1" value={Math.round(selectedAnnotation.y1 * outputPx.bodyHeight)} onchange={(event) => patchSelected({ y1: clamp(Number((event.currentTarget as HTMLInputElement).value) / outputPx.bodyHeight, 0, 1) })} /><small>px</small></label>
              <label class="field"><span>X2</span><input type="number" step="1" value={Math.round(selectedAnnotation.x2 * outputPx.bodyWidth)} onchange={(event) => patchSelected({ x2: clamp(Number((event.currentTarget as HTMLInputElement).value) / outputPx.bodyWidth, 0, 1) })} /><small>px</small></label>
              <label class="field"><span>Y2</span><input type="number" step="1" value={Math.round(selectedAnnotation.y2 * outputPx.bodyHeight)} onchange={(event) => patchSelected({ y2: clamp(Number((event.currentTarget as HTMLInputElement).value) / outputPx.bodyHeight, 0, 1) })} /><small>px</small></label>
              <p class="hint wide">Or drag the shape and its handles directly on the canvas.</p>
            {/if}
          </div>
          {#if selectedLinks.length > 0}
            <p class="hint wide">Linked: {linkSummary(selectedAnnotation.id)}.</p>
          {/if}
          <div class="time-actions">
            <button class="btn btn-sm" disabled={isEdgeLinked(selectedAnnotation.id, 'start')} onclick={() => setSelectedBoundary('startMs')}>Start = playhead</button>
            <button class="btn btn-sm" disabled={isEdgeLinked(selectedAnnotation.id, 'end')} onclick={() => setSelectedBoundary('endMs')}>End = playhead</button>
            {#if selectedLinks.length > 0}
              <button class="btn btn-sm btn-ghost" onclick={() => unlinkEntry(selectedAnnotation.id)}>Unlink</button>
            {/if}
          </div>
          <div class="row inspector-actions">
            <span class="spacer"></span>
            <button class="btn btn-sm" onclick={clearSelection}>Deselect</button>
            <button class="btn btn-sm btn-danger" onclick={deleteSelected}>Delete</button>
          </div>
        {:else if selectedHold}
          <span class="eyebrow">Timing</span>
          <h2>Freeze</h2>
          <div class="inspector-grid">
            <label class="field"><span>Source frame</span><input type="number" step="0.1" value={sec(selectedHold.atMs)} disabled /><small>sec</small></label>
            <label class="field"><span>Hold</span><input type="number" step="0.1" min="0.1" value={sec(selectedHold.durationMs)} onchange={(event) => setHoldDuration(selectedHold, Number((event.currentTarget as HTMLInputElement).value))} /><small>sec</small></label>
          </div>
          <p class="hint">The frame stays frozen while overlays continue to animate on the output timeline.</p>
          <div class="row inspector-actions">
            <span class="spacer"></span>
            <button class="btn btn-sm" onclick={clearSelection}>Deselect</button>
            <button class="btn btn-sm btn-danger" onclick={deleteSelected}>Delete</button>
          </div>
        {:else if selectedSpeed}
          <span class="eyebrow">Timing</span>
          <h2>Speed range</h2>
          <div class="inspector-grid">
            <label class="field"><span>Source start</span><input type="number" step="0.1" value={sec(selectedSpeed.startMs)} onchange={(event) => patchSpeed(selectedSpeed, { startMs: Math.round(Number((event.currentTarget as HTMLInputElement).value) * 1000) })} /><small>sec</small></label>
            <label class="field"><span>Source end</span><input type="number" step="0.1" value={sec(selectedSpeed.endMs)} onchange={(event) => patchSpeed(selectedSpeed, { endMs: Math.round(Number((event.currentTarget as HTMLInputElement).value) * 1000) })} /><small>sec</small></label>
            <label class="field"><span>Speed</span><input type="number" step="0.05" min="0.1" max="10" value={selectedSpeed.speed} onchange={(event) => patchSpeed(selectedSpeed, { speed: Number((event.currentTarget as HTMLInputElement).value) })} /><small>×</small></label>
            <label class="field"><span>Ramp</span><input type="number" step="0.05" min="0" value={sec(selectedSpeed.rampMs)} onchange={(event) => patchSpeed(selectedSpeed, { rampMs: Math.round(Number((event.currentTarget as HTMLInputElement).value) * 1000) })} /><small>sec</small></label>
          </div>
          <p class="hint">Source times are mapped into the output timeline. The ramp eases speed in and out.</p>
          <div class="row inspector-actions">
            <span class="spacer"></span>
            <button class="btn btn-sm" onclick={clearSelection}>Deselect</button>
            <button class="btn btn-sm btn-danger" onclick={deleteSelected}>Delete</button>
          </div>
        {:else if selectedPlaceholder}
          <span class="eyebrow">Timing</span>
          <h2>Placeholder</h2>
          <div class="inspector-grid">
            <label class="field"><span>Source moment</span><input type="number" step="0.1" value={sec(selectedPlaceholder.atMs)} disabled /><small>sec</small></label>
            <label class="field"><span>Background</span><input type="number" step="0.1" min="0.1" value={sec(selectedPlaceholder.durationMs)} onchange={(event) => setPlaceholderDuration(selectedPlaceholder, Number((event.currentTarget as HTMLInputElement).value))} /><small>sec</small></label>
          </div>
          <p class="hint">Shows only the frame background for this duration, then resumes at the same source moment. The pause is inserted into the output timeline with a hard cut.</p>
          <div class="row inspector-actions">
            <span class="spacer"></span>
            <button class="btn btn-sm" onclick={clearSelection}>Deselect</button>
            <button class="btn btn-sm btn-danger" onclick={deleteSelected}>Delete</button>
          </div>
        {:else if selectedCutout}
          <span class="eyebrow">Timing</span>
          <h2>Cut out</h2>
          <div class="inspector-grid">
            <label class="field"><span>Timeline start</span><input type="number" step="0.1" disabled={isEdgeLinked(selectedCutout.id, 'start')} value={sec(selectedCutout.startMs)} onchange={(event) => patchCutoutRange(selectedCutout, Number((event.currentTarget as HTMLInputElement).value) * 1000, selectedCutout.endMs - selectedCutout.startMs)} /><small>sec</small></label>
            <label class="field"><span>Removed</span><input type="number" step="0.1" min="0.2" disabled={selectedLinks.length > 0} value={sec(selectedCutout.endMs - selectedCutout.startMs)} onchange={(event) => patchCutoutRange(selectedCutout, selectedCutout.startMs, Number((event.currentTarget as HTMLInputElement).value) * 1000)} /><small>sec</small></label>
            <label class="field"><span>Timeline end</span><input type="number" step="0.1" value={sec(selectedCutout.endMs)} disabled /><small>sec</small></label>
          </div>
          <p class="hint">Export marker only. The timeline stays unchanged; the export skips this range and joins the rest with a hard cut.</p>
          {#if selectedLinks.length > 0}
            <p class="hint wide">Linked: {linkSummary(selectedCutout.id)}.</p>
          {/if}
          {#if !ffmpegAvailable}
            <p class="hint warning">Cut outs need ffmpeg for the export.</p>
          {/if}
          <div class="time-actions">
            {#if selectedLinks.length > 0}
              <button class="btn btn-sm btn-ghost" onclick={() => unlinkEntry(selectedCutout.id)}>Unlink</button>
            {/if}
          </div>
          <div class="row inspector-actions">
            <span class="spacer"></span>
            <button class="btn btn-sm" onclick={clearSelection}>Deselect</button>
            <button class="btn btn-sm btn-danger" onclick={deleteSelected}>Delete</button>
          </div>
        {:else}
          <span class="eyebrow">Inspector</span>
          <h2>Nothing selected</h2>
          <p class="hint">
            Choose an element in the list or on the timeline. It becomes highlighted in both places
            and the video seeks to its start.
          </p>
          <div class="cut-box">
            <span class="field-label">Cut</span>
            <div class="row">
              <label class="trim-field"><span>In</span><input type="number" step="0.1" value={sec(trimStart)} onchange={(event) => setTrim('startMs', Number((event.currentTarget as HTMLInputElement).value))} /></label>
              <label class="trim-field"><span>Out</span><input type="number" step="0.1" value={sec(trimEnd)} onchange={(event) => setTrim('endMs', Number((event.currentTarget as HTMLInputElement).value))} /></label>
            </div>
            <p class="hint">In and Out trim the timeline. Cut outs are export markers: they shorten the file, not the timeline.</p>
          </div>
        {/if}

        {#if !isComposition}
        <details class="frame-box" open>
          <summary>
            <span>Crop</span>
          </summary>
          <div class="inspector-grid">
            <label class="field">
              <span>Top</span>
              <input type="range" min="0" max={Math.round(sourcePx.height * 0.4)} step="1" value={Math.round(project.crop.top * sourcePx.height)} oninput={(event) => patchCrop({ top: Number((event.currentTarget as HTMLInputElement).value) / sourcePx.height })} />
              <small>{Math.round(project.crop.top * sourcePx.height)}px</small>
            </label>
            <label class="field">
              <span>Right</span>
              <input type="range" min="0" max={Math.round(sourcePx.width * 0.4)} step="1" value={Math.round(project.crop.right * sourcePx.width)} oninput={(event) => patchCrop({ right: Number((event.currentTarget as HTMLInputElement).value) / sourcePx.width })} />
              <small>{Math.round(project.crop.right * sourcePx.width)}px</small>
            </label>
            <label class="field">
              <span>Bottom</span>
              <input type="range" min="0" max={Math.round(sourcePx.height * 0.4)} step="1" value={Math.round(project.crop.bottom * sourcePx.height)} oninput={(event) => patchCrop({ bottom: Number((event.currentTarget as HTMLInputElement).value) / sourcePx.height })} />
              <small>{Math.round(project.crop.bottom * sourcePx.height)}px</small>
            </label>
            <label class="field">
              <span>Left</span>
              <input type="range" min="0" max={Math.round(sourcePx.width * 0.4)} step="1" value={Math.round(project.crop.left * sourcePx.width)} oninput={(event) => patchCrop({ left: Number((event.currentTarget as HTMLInputElement).value) / sourcePx.width })} />
              <small>{Math.round(project.crop.left * sourcePx.width)}px</small>
            </label>
          </div>
          <div class="time-actions">
            <button class="btn btn-sm" onclick={resetCrop}>Reset crop</button>
          </div>
          <p class="hint">Removes edges before zoom and framing. The preview and export aspect follow the crop.</p>
        </details>

        <details class="frame-box" open>
          <summary>
            <span>Background &amp; window</span>
          </summary>
          <label class="check frame-enable">
            <input
              type="checkbox"
              checked={project.frame.enabled}
              onchange={(event) => setFrameEnabled((event.currentTarget as HTMLInputElement).checked)}
            />
            Show frame
          </label>
          {#if project.frame.enabled}
            <div class="inspector-grid">
              <label class="field">
                <span>Background</span>
                <Dropdown
                  full
                  value={project.frame.background}
                  options={BACKGROUND_OPTIONS}
                  ariaLabel="Background type"
                  onSelect={(value) => patchFrame({ background: value as FrameSettings['background'] })}
                />
              </label>
              <label class="field">
                <span>Frame aspect</span>
                <Dropdown
                  full
                  value={project.frame.aspect}
                  options={FRAME_ASPECT_OPTIONS}
                  ariaLabel="Frame aspect ratio"
                  onSelect={(value) => patchFrame({ aspect: value as FrameSettings['aspect'] })}
                />
              </label>
              <label class="field">
                <span>Colour</span>
                <input type="color" value={project.frame.color} oninput={(event) => patchFrame({ color: (event.currentTarget as HTMLInputElement).value })} />
              </label>
              {#if project.frame.background === 'gradient'}
                <label class="field">
                  <span>Colour 2</span>
                  <input type="color" value={project.frame.color2} oninput={(event) => patchFrame({ color2: (event.currentTarget as HTMLInputElement).value })} />
                </label>
              {/if}
              <label class="field" title="Smallest distance from the frame edge">
                <span>Padding</span>
                <input type="range" min="0" max={framePaddingMax} step="1" value={framePaddingPx} oninput={(event) => patchFrame({ padding: Number((event.currentTarget as HTMLInputElement).value) / framePaddingMin })} />
                <small>{framePaddingPx}px</small>
              </label>
              <label class="field">
                <span>Radius</span>
                <input type="range" min="0" max={Math.round(outputPx.height * 0.08)} step="1" value={Math.round(project.frame.radius * outputPx.height)} oninput={(event) => patchFrame({ radius: Number((event.currentTarget as HTMLInputElement).value) / outputPx.height })} />
                <small>{Math.round(project.frame.radius * outputPx.height)}px</small>
              </label>
              <label class="field">
                <span>Window chrome</span>
                <Dropdown
                  full
                  value={project.frame.chrome}
                  options={CHROME_OPTIONS}
                  ariaLabel="Window chrome"
                  onSelect={(value) => patchFrame({ chrome: value as FrameSettings['chrome'] })}
                />
              </label>
              <label class="check">
                <input type="checkbox" checked={project.frame.shadow} onchange={(event) => patchFrame({ shadow: (event.currentTarget as HTMLInputElement).checked })} />
                Drop shadow
              </label>
              <label class="field wide">
                <span>Window title</span>
                <input class="input" type="text" value={project.frame.title} placeholder="Optional title in the chrome" oninput={(event) => patchFrame({ title: (event.currentTarget as HTMLInputElement).value })} />
              </label>
            </div>
            <p class="hint">The outer canvas follows Frame aspect; the video keeps its cropped aspect inside. Chrome and background are only in the editor and export.</p>
          {/if}
        </details>
        {/if}

        <details class="frame-box" open>
          <summary>
            <span>Time</span>
          </summary>
          <div class="time-actions">
            <button class="btn btn-sm" onclick={addHold}>Add freeze</button>
            <button class="btn btn-sm" onclick={addSpeed}>Add speed</button>
            <button class="btn btn-sm" onclick={addPlaceholder}>Add placeholder</button>
            <button class="btn btn-sm" onclick={addCutout}>Add cut out</button>
          </div>
          <p class="hint">Freeze holds the current frame. Placeholder inserts a pure-background pause. Cut out removes a source range and closes the gap. No transitions are added.</p>
        </details>
      </aside>
    </div>

    <section class="panel timeline-panel">
      <div class="timeline-head">
        <span class="eyebrow">Timeline</span>
        <span class="hint">{formatDuration(trimStart)} – {formatDuration(trimEnd)}</span>
        <span class="hint timeline-help">Click the ruler to seek · Ctrl+wheel zooms · bars select</span>
        <span class="spacer"></span>
        <div class="timeline-zoom" role="group" aria-label="Timeline zoom">
          <button
            class="btn btn-sm btn-ghost"
            disabled={timelineZoom <= TIMELINE_ZOOM_STEPS[0]}
            title="Zoom out"
            aria-label="Zoom out"
            onclick={() => zoomTimelineStep(-1)}
          >−</button>
          <button
            class="btn btn-sm btn-ghost zoom-value"
            title="Reset timeline zoom to fit"
            aria-label="Reset timeline zoom"
            onclick={resetTimelineZoom}
          >{timelineZoom}×</button>
          <button
            class="btn btn-sm btn-ghost"
            disabled={timelineZoom >= TIMELINE_ZOOM_STEPS[TIMELINE_ZOOM_STEPS.length - 1]}
            title="Zoom in"
            aria-label="Zoom in"
            onclick={() => zoomTimelineStep(1)}
          >+</button>
        </div>
        <span class="hint">{timeline.entries.length} elements · {Math.max(1, timeline.rows)} lanes</span>
      </div>
      <div class="timeline-scroll" bind:this={timelineScrollEl} use:timelineWheelZoom>
        <div
          class="timeline-inner"
          style={`width:${timelineZoom * 100}%;min-height:${20 + Math.max(1, timeline.rows) * 6 + 4}px`}
        >
          <div
            class="timeline-ruler"
            bind:this={rulerEl}
            role="slider"
            tabindex="0"
            aria-label="Timeline ruler"
            aria-valuemin="0"
            aria-valuemax={timelineDurationMs}
            aria-valuenow={playhead}
            onpointerdown={rulerDown}
            onpointermove={rulerMove}
            onpointerup={rulerUp}
            onpointercancel={rulerUp}
          >
            {#each rulerTicks as tick (tick.ms)}
              <span
                class="ruler-mark"
                class:major={tick.major}
                style={`left:${tick.left}%`}
              ></span>
              {#if tick.label}
                <span
                  class="ruler-label"
                  class:edge-start={tick.edge === 'start'}
                  class:edge-end={tick.edge === 'end'}
                  style={`left:${tick.left}%`}
                >{tick.label}</span>
              {/if}
            {/each}
          </div>

          <div
            class="timeline-grid"
            aria-hidden="true"
          >
            {#each rulerTicks as tick (tick.ms)}
              <span
                class="grid-line"
                class:major={tick.major}
                style={`left:${tick.left}%`}
              ></span>
            {/each}
          </div>

          <div
            class="timeline-lanes"
            style={`height:${Math.max(1, timeline.rows) * 6 + 4}px`}
          >
            {#each timeline.entries as entry (entry.id)}
              <button
                class="timeline-bar {entry.type}"
                class:selected={selectedId === entry.id}
                class:hovered={hoveredEntryId === entry.id}
                class:linked={entryLinks(entry.id).length > 0}
                data-timeline-id={entry.id}
                style={timelineStyle(entry)}
                onclick={() => selectEntry(entry, false)}
                title={entryLinks(entry.id).length > 0
                  ? `${entry.label} · linked to ${linkSummary(entry.id)}`
                  : `${entry.label} · click to select`}
                aria-label={entry.label}
              ></button>
            {/each}
          </div>

          <div class="timeline-overlay">
            <div class="trim-shade start" style={`width:${timelineDurationMs ? (trimStart / timelineDurationMs) * 100 : 0}%`}></div>
            <div class="trim-shade end" style={`left:${timelineDurationMs ? (trimEnd / timelineDurationMs) * 100 : 100}%`}></div>

            <div class="playhead" style={`left:${timelineDurationMs ? (playhead / timelineDurationMs) * 100 : 0}%`}></div>
          </div>
        </div>
      </div>
    </section>
  {:else}
    <div class="editor-state">
      <div>
        <span class="eyebrow">Editor</span>
        <h1>Recording not found</h1>
        <a class="btn" href="#/"><BackIcon size={14} /> Back to library</a>
      </div>
    </div>
  {/if}
</div>

{#if addOpen}
  <div
    class="comp-overlay"
    role="presentation"
    onclick={() => (addOpen = false)}
    onkeydown={closeOnEscape}
  >
    <div
      class="comp-dialog panel"
      role="dialog"
      aria-modal="true"
      aria-label="Add recording"
      tabindex="-1"
      onclick={(event) => event.stopPropagation()}
      onkeydown={(event) => event.stopPropagation()}
    >
      <div class="panel-head">
        <span class="eyebrow">Add recording</span>
        <span class="spacer"></span>
        <button class="btn btn-sm" onclick={() => (addOpen = false)}>Close</button>
      </div>
      <div class="comp-add-list">
        {#each allTakes as item (item.id)}
          <button
            class="comp-add-row"
            disabled={addBusy === item.id}
            onclick={() => {
              addBusy = item.id;
              addClip(item);
              addBusy = '';
            }}
          >
            <span class="comp-add-copy">
              <strong>{item.title}</strong>
              <small>{item.width}×{item.height} · {formatDuration(item.durationMs)}</small>
            </span>
            <span class="comp-add-plus">+</span>
          </button>
        {:else}
          <p class="hint">No finished recordings are available.</p>
        {/each}
      </div>
    </div>
  </div>
{/if}

<style>
  .editor-shell {
    position: fixed;
    inset: 0;
    z-index: 30;
    display: grid;
    grid-template-rows: auto auto minmax(0, 1fr) auto;
    gap: 0.45rem;
    width: 100vw;
    height: 100dvh;
    padding: 0.5rem 0.65rem;
    background:
      radial-gradient(900px 380px at 20% -10%, rgba(255, 107, 61, 0.07), transparent 60%),
      var(--bg);
    overflow: hidden;
  }

  /* In the installed PWA the editor head is the OS title bar: keep the window controls clear and
     use the empty parts of the strip to drag the window. Only the head reserves the controls; the
     rows below keep the full window width. */
  :global(html[data-wco='1']) .editor-shell {
    padding-top: 0;
  }

  :global(html[data-wco='1']) .editor-head {
    min-height: env(titlebar-area-height, 40px);
    padding-left: env(titlebar-area-x, 0px);
    padding-right: calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw));
    -webkit-app-region: drag;
  }

  :global(html[data-wco='1']) .editor-head a,
  :global(html[data-wco='1']) .editor-head button,
  :global(html[data-wco='1']) .editor-head label {
    -webkit-app-region: no-drag;
  }

  .source-video {
    position: fixed;
    left: -2px;
    top: -2px;
    width: 2px;
    height: 2px;
    opacity: 0.001;
    pointer-events: none;
  }

  .editor-state {
    grid-row: 1 / -1;
    display: grid;
    place-items: center;
    text-align: center;
    padding: 2rem;
  }

  .editor-state h1 {
    margin: 0.35rem 0 0.5rem;
    font-size: clamp(1.8rem, 4vw, 3rem);
  }

  .editor-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.8rem;
    min-height: 2.4rem;
    min-width: 0;
  }

  .editor-identity {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    min-width: 0;
  }

  .title-block {
    min-width: 0;
  }

  .title-block .row {
    gap: 0.4rem;
    min-height: 1rem;
  }

  .title-block h1 {
    margin: 0.08rem 0 0;
    max-width: 44vw;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: clamp(1.1rem, 1.8vw, 1.55rem);
    line-height: 1.3;
    padding: 0 0.12em 0.12em 0;
  }

  .save-state {
    color: var(--faint);
    font-size: 0.7rem;
  }

  .editor-actions {
    display: flex;
    align-items: center;
    gap: 0.3rem;
    flex-shrink: 0;
    flex-wrap: wrap;
    justify-content: flex-end;
    row-gap: 0.3rem;
  }

  .action-divider {
    width: 1px;
    height: 1.4rem;
    margin: 0 0.15rem;
    background: var(--line);
  }

  .compact-field {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    color: var(--faint);
    font-size: 0.62rem;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }

  .select.compact {
    width: auto;
    min-height: 1.85rem;
    padding: 0.18rem 0.35rem;
    font-size: 0.72rem;
    border-radius: 7px;
  }

  .export-rate {
    color: var(--faint);
    font-family: var(--font-mono);
    font-size: 0.6rem;
    white-space: nowrap;
  }

  .export-length {
    color: var(--faint);
    font-family: var(--font-mono);
    font-size: 0.68rem;
    white-space: nowrap;
  }

  .editor-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.7rem;
    min-height: 2rem;
    padding: 0.22rem 0.3rem;
    box-shadow: none;
  }

  .editor-toolbar .tools {
    gap: 0.22rem;
    flex-wrap: nowrap;
    min-width: 0;
    overflow-x: auto;
    scrollbar-width: none;
  }

  .editor-toolbar .tools::-webkit-scrollbar {
    display: none;
  }

  .editor-toolbar .btn {
    min-height: 1.8rem;
    padding: 0.18rem 0.52rem;
    font-size: 0.74rem;
    border-radius: 7px;
    white-space: nowrap;
  }

  .editor-toolbar .hints {
    gap: 0.25rem;
    flex-shrink: 0;
    color: var(--faint);
    font-size: 0.68rem;
  }

  .editor-toolbar .hints .kbd {
    font-size: 0.66rem;
    padding: 0.05rem 0.28rem;
  }

  .btn.active {
    border-color: var(--accent);
    background: var(--accent-dim);
    color: var(--accent-soft);
  }

  .divider {
    width: 1px;
    height: 1.2rem;
    margin: 0 0.2rem;
    background: var(--line);
    flex-shrink: 0;
  }

  .editor-toast {
    position: absolute;
    top: 3.2rem;
    right: 0.8rem;
    z-index: 40;
    max-width: min(34rem, 60vw);
    box-shadow: var(--shadow);
  }

  .editor-main {
    display: grid;
    grid-template-columns: 210px minmax(0, 1fr) 300px;
    gap: 0.5rem;
    min-height: 0;
    overflow: hidden;
  }

  .elements-panel,
  .inspector {
    display: flex;
    flex-direction: column;
    min-height: 0;
    padding: 0.55rem;
    overflow: hidden;
    box-shadow: none;
  }

  .panel-head {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    margin-bottom: 0.35rem;
    flex-shrink: 0;
  }

  .count {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 1.25rem;
    height: 1.25rem;
    padding: 0 0.3rem;
    border-radius: 999px;
    background: var(--bg-soft);
    color: var(--faint);
    font-family: var(--font-mono);
    font-size: 0.65rem;
  }

  .clear-button {
    min-height: 1.25rem;
    padding: 0.05rem 0.4rem;
    font-size: 0.62rem;
    line-height: 1;
    visibility: hidden;
  }

  .clear-button.available {
    visibility: visible;
  }

  .element-list {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 0.12rem;
    min-height: 0;
    overflow-y: auto;
    padding-right: 0.1rem;
  }

  .link-notice {
    margin: 0 0 0.3rem;
    font-size: 0.62rem;
    line-height: 1.35;
  }

  .element-row {
    position: relative;
    display: flex;
    align-items: stretch;
    width: 100%;
    border: 1px solid transparent;
    border-radius: 7px;
    background: transparent;
    color: var(--muted);
    font-size: 0.76rem;
  }

  .element-main {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    width: 100%;
    min-width: 0;
    padding: 0.3rem 0.32rem;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: inherit;
    text-align: left;
    font: inherit;
    cursor: pointer;
  }

  .element-row:hover {
    background: var(--bg-soft);
    color: var(--text);
  }

  .element-row.selected {
    border-color: var(--accent);
    background: var(--accent-dim);
    color: var(--text);
  }

  .element-tools {
    position: absolute;
    top: 50%;
    right: 0.18rem;
    z-index: 2;
    display: flex;
    gap: 0.04rem;
    padding: 0.08rem;
    border-radius: 6px;
    background: var(--panel-strong);
    box-shadow: var(--shadow);
    opacity: 0;
    pointer-events: none;
    transform: translateY(-50%);
    transition: opacity 120ms ease;
  }

  .element-row:hover .element-tools,
  .element-row:focus-within .element-tools {
    opacity: 1;
    pointer-events: auto;
  }

  @media (hover: none) {
    .element-row.selected .element-tools {
      opacity: 1;
      pointer-events: auto;
    }
  }

  .element-tool {
    display: grid;
    place-items: center;
    width: 1.22rem;
    height: 1.22rem;
    padding: 0;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--faint);
    cursor: pointer;
  }

  .element-tool:hover:not(:disabled) {
    background: var(--bg-soft);
    color: var(--text);
  }

  .element-tool:disabled {
    opacity: 0.28;
    cursor: default;
  }

  .element-tool.code {
    width: auto;
    min-width: 1.25rem;
    padding: 0 0.05rem;
    font-family: var(--font-mono);
    font-size: 0.45rem;
    letter-spacing: -0.04em;
  }

  .element-tool.unlink {
    color: var(--accent);
  }

  .element-mark {
    width: 0.42rem;
    height: 1.1rem;
    border-radius: 3px;
    background: var(--accent);
    flex-shrink: 0;
  }

  .element-mark.zoom,
  .timeline-bar.zoom {
    background: var(--blue);
  }

  .element-mark.hold,
  .timeline-bar.hold {
    background: #fbbf24;
  }

  .element-mark.speed,
  .timeline-bar.speed {
    background: var(--green);
  }

  .element-mark.redact,
  .timeline-bar.redact {
    background: var(--red);
  }

  .element-mark.highlight,
  .timeline-bar.highlight {
    background: #ffe066;
  }

  .element-mark.placeholder,
  .timeline-bar.placeholder {
    background: #cbd5e1;
  }

  .element-mark.cutout,
  .timeline-bar.cutout {
    background: #f97316;
  }

  .timeline-bar.cutout {
    min-width: 3px;
    border-radius: 1.5px;
    background: repeating-linear-gradient(135deg, #f97316 0 2px, #c2410c 2px 4px);
  }

  .element-mark.text,
  .timeline-bar.text {
    background: var(--accent);
  }

  .element-mark.rect,
  .element-mark.ellipse,
  .element-mark.line,
  .element-mark.arrow,
  .timeline-bar.rect,
  .timeline-bar.ellipse,
  .timeline-bar.line,
  .timeline-bar.arrow {
    background: var(--green);
  }

  .element-mark.ring,
  .timeline-bar.ring {
    background: #facc15;
  }

  .element-mark.view3d,
  .timeline-bar.view3d {
    background: #a78bfa;
  }

  .element-copy {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1;
    gap: 0.05rem;
  }

  .element-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--text);
    font-size: 0.76rem;
  }

  .element-sub {
    color: var(--faint);
    font-size: 0.6rem;
    letter-spacing: 0.03em;
    text-transform: capitalize;
  }

  .element-time {
    color: var(--faint);
    font-family: var(--font-mono);
    font-size: 0.63rem;
    flex-shrink: 0;
  }

  .empty-hint {
    padding: 0.35rem 0.2rem;
  }

  .canvas-panel {
    display: flex;
    flex-direction: column;
    min-height: 0;
    padding: 0.4rem;
    overflow: hidden;
    box-shadow: none;
  }

  .canvas-wrap {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    border-radius: 9px;
    background: #05070a;
  }

  canvas {
    display: block;
    width: auto;
    height: auto;
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
    touch-action: none;
  }

  canvas.tool {
    cursor: crosshair;
  }

  .canvas-hint {
    position: absolute;
    left: 50%;
    top: 0.55rem;
    transform: translateX(-50%);
    padding: 0.25rem 0.6rem;
    border: 1px solid var(--line);
    border-radius: 999px;
    background: rgba(5, 7, 10, 0.82);
    color: var(--text);
    font-size: 0.7rem;
    white-space: nowrap;
    pointer-events: none;
  }

  .export-overlay {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    align-content: center;
    gap: 0.55rem;
    padding: 1rem;
    background: rgba(4, 6, 9, 0.84);
    text-align: center;
  }

  .export-overlay strong {
    font-family: var(--font-serif);
    font-size: 2.4rem;
    font-weight: 600;
  }

  .progress {
    width: min(22rem, 80%);
    height: 0.32rem;
    border-radius: 999px;
    background: var(--line);
    overflow: hidden;
  }

  .progress span {
    display: block;
    height: 100%;
    background: var(--accent);
    transition: width 120ms linear;
  }

  .transport {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    padding: 0.35rem 0.1rem 0;
    flex-wrap: wrap;
    flex-shrink: 0;
  }

  .trim-field {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    color: var(--faint);
    font-size: 0.68rem;
  }

  .trim-field input {
    width: 3.8rem;
    min-height: 1.65rem;
    padding: 0.15rem 0.3rem;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--bg-soft);
    color: var(--text);
    font-family: var(--font-mono);
    font-size: 0.7rem;
    font-variant-numeric: tabular-nums;
  }

  .inspector {
    overflow-y: auto;
    padding-right: 0.65rem;
  }

  .inspector h2 {
    font-size: 1.02rem;
    margin: 0.15rem 0 0.55rem;
  }

  .inspector-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0.5rem;
  }

  .field {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 0.25rem;
    align-content: start;
    color: var(--muted);
    font-size: 0.7rem;
    min-width: 0;
  }

  .field:has(input[type='range']),
  .field:has(input[type='number']) {
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
  }

  .field:has(input[type='range']) > span:first-child,
  .field:has(input[type='number']) > span:first-child {
    grid-column: 1 / -1;
  }

  .field > small {
    justify-self: end;
    padding-left: 0.25rem;
    white-space: nowrap;
  }

  .field > span {
    font-weight: 600;
    letter-spacing: 0.03em;
    text-transform: uppercase;
    font-size: 0.62rem;
  }

  .field input[type='number'] {
    width: 100%;
    min-height: 1.75rem;
    padding: 0.18rem 0.35rem;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--bg-soft);
    color: var(--text);
    font-size: 0.75rem;
    font-variant-numeric: tabular-nums;
  }

  .field input[type='number']:focus,
  .trim-field input:focus {
    outline: none;
    border-color: var(--accent);
    box-shadow: 0 0 0 2px var(--accent-dim);
  }

  .field input[type='range'] {
    width: 100%;
    accent-color: var(--accent);
  }

  .field input[type='color'] {
    width: 100%;
    height: 1.8rem;
    padding: 0.08rem;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--bg-soft);
  }

  .field small {
    color: var(--faint);
    font-family: var(--font-mono);
    font-size: 0.62rem;
  }

  .field.wide {
    grid-column: 1 / -1;
  }

  .field textarea {
    min-height: 4.8rem;
    padding: 0.4rem;
    font-size: 0.8rem;
  }

  .check {
    display: flex;
    align-items: center;
    gap: 0.3rem;
    color: var(--muted);
    font-size: 0.72rem;
  }

  .check input {
    accent-color: var(--accent);
  }

  .inspector-actions {
    margin-top: 0.65rem;
  }

  .voice-status {
    gap: 0.45rem;
    padding: 0.5rem;
    border: 1px solid var(--line-soft);
    border-radius: 8px;
    background: var(--bg-soft);
  }

  .voice-status .btn {
    justify-self: start;
  }

  .cut-box {
    margin-top: 0.7rem;
    padding: 0.55rem;
    border: 1px solid var(--line-soft);
    border-radius: 9px;
    background: var(--bg-soft);
  }

  .canvas-box {
    margin-bottom: 0.55rem;
  }

  .frame-box {
    margin-top: 0.8rem;
    padding-top: 0.7rem;
    border-top: 1px solid var(--line-soft);
  }

  .frame-box summary {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    cursor: pointer;
    list-style: none;
    color: var(--text);
    font-size: 0.78rem;
    font-weight: 600;
  }

  .frame-box summary::-webkit-details-marker {
    display: none;
  }

  .frame-box summary::before {
    content: '▸';
    color: var(--faint);
    font-size: 0.7rem;
    transition: transform 120ms ease;
  }

  .frame-box[open] summary::before {
    transform: rotate(90deg);
  }

  .frame-box summary > span {
    margin-right: auto;
  }

  .frame-enable {
    margin-top: 0.5rem;
  }

  .frame-box .inspector-grid {
    margin-top: 0.55rem;
  }

  .frame-box .hint {
    margin-top: 0.5rem;
  }

  .timeline-panel {
    display: flex;
    flex-direction: column;
    min-height: 0;
    height: 116px;
    padding: 0.32rem 0.45rem 0.4rem;
    box-shadow: none;
  }

  .timeline-head {
    display: flex;
    align-items: center;
    gap: 0.45rem;
    margin-bottom: 0.25rem;
    flex-shrink: 0;
  }

  .timeline-zoom {
    display: flex;
    align-items: center;
    gap: 0.1rem;
  }

  .timeline-zoom .btn {
    min-height: 1.6rem;
    padding: 0.15rem 0.45rem;
    font-size: 0.72rem;
  }

  .timeline-zoom .zoom-value {
    min-width: 2.4rem;
    font-family: var(--font-mono);
    font-size: 0.62rem;
  }

  .timeline-help {
    color: var(--faint);
    font-size: 0.64rem;
  }

  .timeline-scroll {
    flex: 1;
    min-height: 0;
    overflow: auto;
    border: 1px solid var(--line-soft);
    border-radius: 9px;
    background: var(--bg-soft);
    scrollbar-gutter: stable;
    scrollbar-width: thin;
    scrollbar-color: var(--line) transparent;
  }

  .timeline-inner {
    position: relative;
    width: 100%;
    height: 100%;
    min-height: 22px;
  }

  .timeline-overlay {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    width: calc(100% - 20px);
    z-index: 9;
    pointer-events: none;
  }

  .timeline-ruler {
    position: sticky;
    top: 0;
    z-index: 8;
    height: 20px;
    margin-right: 20px;
    overflow: hidden;
    border-bottom: 1px solid var(--line);
    background: color-mix(in srgb, var(--bg-soft) 92%, var(--panel));
    cursor: ew-resize;
    touch-action: none;
    user-select: none;
  }

  .ruler-mark {
    position: absolute;
    bottom: 0;
    width: 1px;
    height: 4px;
    background: var(--line);
    pointer-events: none;
  }

  .ruler-mark.major {
    height: 7px;
    background: var(--faint);
  }

  .ruler-label {
    position: absolute;
    top: 2px;
    transform: translateX(-50%);
    color: var(--faint);
    font-family: var(--font-mono);
    font-size: 0.56rem;
    line-height: 1;
    white-space: nowrap;
    pointer-events: none;
  }

  .ruler-label.edge-start {
    transform: none;
  }

  .ruler-label.edge-end {
    transform: translateX(-100%);
  }

  .timeline-grid {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    width: calc(100% - 20px);
    z-index: 0;
    pointer-events: none;
  }

  .timeline-lanes {
    position: relative;
    width: calc(100% - 20px);
    min-height: 12px;
  }

  .grid-line {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 1px;
    background: color-mix(in srgb, var(--line-soft) 60%, transparent);
    pointer-events: none;
    z-index: 1;
  }

  .grid-line.major {
    background: color-mix(in srgb, var(--line) 70%, transparent);
  }

  .timeline-bar {
    position: absolute;
    height: 3px;
    min-width: 2px;
    padding: 0;
    border: 0;
    border-radius: 1.5px;
    background: var(--accent);
    opacity: 0.9;
    z-index: 3;
    cursor: pointer;
    transition: opacity 120ms ease, outline 120ms ease;
  }

  .timeline-bar::before {
    content: '';
    position: absolute;
    inset: -1px -1px;
  }

  .timeline-bar:hover {
    opacity: 1;
  }

  .timeline-bar.hovered {
    outline: 1px solid var(--accent);
    outline-offset: 1px;
    opacity: 1;
    z-index: 4;
  }

  .timeline-bar.selected {
    outline: 1px solid var(--text);
    outline-offset: 1px;
    opacity: 1;
    z-index: 4;
  }

  .trim-shade {
    position: absolute;
    top: 0;
    bottom: 0;
    background: rgba(0, 0, 0, 0.32);
    pointer-events: none;
    z-index: 2;
  }

  .trim-shade.start {
    left: 0;
  }

  .trim-shade.end {
    right: 0;
  }

  .playhead {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 1.5px;
    margin-left: -0.75px;
    background: var(--accent-soft);
    z-index: 5;
    pointer-events: none;
  }

  .time-actions {
    display: flex;
    gap: 0.3rem;
    flex-wrap: wrap;
    margin-top: 0.55rem;
  }

  .element-list,
  .inspector,
  .timeline-scroll {
    scrollbar-width: thin;
    scrollbar-color: var(--line) transparent;
  }

  .element-list::-webkit-scrollbar,
  .inspector::-webkit-scrollbar,
  .timeline-scroll::-webkit-scrollbar {
    width: 7px;
  }

  .element-list::-webkit-scrollbar-thumb,
  .inspector::-webkit-scrollbar-thumb,
  .timeline-scroll::-webkit-scrollbar-thumb {
    border-radius: 999px;
    background: var(--line);
  }

  @media (max-width: 1400px) {
    .editor-main {
      grid-template-columns: 190px minmax(0, 1fr) 270px;
    }

    .timeline-help {
      display: none;
    }
  }

  @media (max-width: 1250px) {
    .compact-field > span:first-child,
    .export-rate {
      display: none;
    }
  }

  @media (max-width: 1150px) {
    .editor-main {
      grid-template-columns: 170px minmax(0, 1fr) 245px;
    }

    .editor-toolbar .hints {
      display: none;
    }
  }

  @media (max-width: 950px) {
    .editor-main {
      grid-template-columns: minmax(0, 1fr) 235px;
    }

    .elements-panel {
      display: none;
    }
  }

  @media (max-height: 760px) {
    .editor-shell {
      gap: 0.3rem;
      padding: 0.35rem 0.5rem;
    }

    .editor-toolbar {
      min-height: 1.8rem;
    }
  }
  .composition-videos {
    position: fixed;
    left: -4px;
    top: -4px;
    width: 2px;
    height: 2px;
    overflow: hidden;
    opacity: 0.001;
    pointer-events: none;
  }

  .composition-videos video {
    width: 2px;
    height: 2px;
  }

  .comp-clips-block {
    display: flex;
    flex-direction: column;
    min-height: 0;
    max-height: 42%;
    margin-bottom: 0.4rem;
    padding-bottom: 0.4rem;
    border-bottom: 1px solid var(--line-soft);
  }

  .comp-clip-list {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
    min-height: 0;
    overflow-y: auto;
    padding-right: 0.1rem;
  }

  .comp-clip-row {
    display: flex;
    align-items: stretch;
    gap: 0.15rem;
    border: 1px solid transparent;
    border-radius: 7px;
    background: transparent;
  }

  .comp-clip-row:hover {
    background: var(--bg-soft);
  }

  .comp-clip-row.selected {
    border-color: var(--accent);
    background: var(--accent-dim);
  }

  .comp-clip-row.active:not(.selected) {
    border-color: var(--line);
  }

  .comp-clip-main {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 0.35rem;
    min-width: 0;
    padding: 0.28rem 0.3rem;
    border: 0;
    background: transparent;
    color: inherit;
    text-align: left;
  }

  .comp-clip-index {
    display: grid;
    flex: none;
    place-items: center;
    width: 1.15rem;
    height: 1.15rem;
    border-radius: 50%;
    background: var(--panel-strong);
    color: var(--muted);
    font-family: var(--font-mono);
    font-size: 0.62rem;
  }

  .comp-clip-row.selected .comp-clip-index {
    background: var(--accent);
    color: #1a0b05;
  }

  .comp-clip-copy {
    display: grid;
    min-width: 0;
    gap: 0.05rem;
  }

  .comp-clip-copy strong,
  .comp-clip-copy small {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .comp-clip-copy strong {
    font-size: 0.72rem;
    font-weight: 600;
  }

  .comp-clip-copy small {
    color: var(--faint);
    font-size: 0.62rem;
  }

  .comp-clip-tools {
    display: flex;
    flex: none;
    align-items: center;
    padding-right: 0.1rem;
  }

  .comp-icon-btn {
    display: grid;
    place-items: center;
    width: 1.35rem;
    height: 1.35rem;
    padding: 0;
    border: 1px solid transparent;
    border-radius: 5px;
    background: transparent;
    color: var(--muted);
    font-size: 0.72rem;
  }

  .comp-icon-btn:hover:not(:disabled) {
    border-color: var(--line);
    background: var(--panel-strong);
    color: var(--text);
  }

  .comp-icon-btn:disabled {
    opacity: 0.25;
    cursor: not-allowed;
  }

  .comp-icon-btn.danger:hover:not(:disabled) {
    color: var(--red);
  }

  .comp-strip {
    position: relative;
    display: flex;
    gap: 2px;
    min-height: 1.75rem;
    margin: 0 0 0.25rem;
    overflow: hidden;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--bg-soft);
  }

  .comp-strip-clip {
    position: relative;
    display: flex;
    align-items: center;
    gap: 0.3rem;
    min-width: 1.8rem;
    padding: 0 0.35rem;
    overflow: hidden;
    border: 0;
    border-right: 1px solid rgba(0, 0, 0, 0.35);
    background: var(--panel-strong);
    color: var(--muted);
    font-size: 0.62rem;
    text-align: left;
    white-space: nowrap;
    pointer-events: none;
  }

  .comp-strip-clip:hover,
  .comp-strip-clip.active {
    color: var(--text);
    box-shadow: inset 0 -2px 0 var(--accent);
  }

  .comp-strip-clip.current::after {
    content: '';
    position: absolute;
    inset: 0;
    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.32);
    pointer-events: none;
  }

  .comp-strip-title {
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .comp-strip-time {
    margin-left: auto;
    font-family: var(--font-mono);
    font-size: 0.58rem;
    opacity: 0.75;
  }

  .comp-strip-playhead {
    position: absolute;
    top: 0;
    bottom: 0;
    left: var(--comp-playhead);
    width: 2px;
    background: var(--accent);
    box-shadow: 0 0 8px var(--accent);
    pointer-events: none;
    z-index: 2;
  }

  .comp-strip-scrub {
    position: absolute;
    inset: 0;
    z-index: 3;
    border-radius: 6px;
    cursor: ew-resize;
    touch-action: none;
  }

  .comp-strip:hover {
    border-color: var(--line);
  }

  .comp-overlay {
    position: fixed;
    inset: 0;
    z-index: 60;
    display: grid;
    place-items: center;
    padding: 1.5rem;
    background: rgba(3, 5, 8, 0.72);
    backdrop-filter: blur(4px);
  }

  .comp-dialog {
    width: min(560px, 100%);
    max-height: min(74vh, 680px);
    overflow: auto;
    padding: 0.9rem;
  }

  .comp-add-list {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }

  .comp-add-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding: 0.55rem 0.65rem;
    border: 1px solid var(--line-soft);
    border-radius: 8px;
    background: var(--bg-soft);
    color: var(--text);
    text-align: left;
  }

  .comp-add-row:hover {
    border-color: var(--accent);
    background: var(--accent-dim);
  }

  .comp-add-copy {
    display: grid;
    gap: 0.1rem;
    min-width: 0;
  }

  .comp-add-copy strong {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 0.82rem;
  }

  .comp-add-copy small {
    color: var(--faint);
    font-size: 0.68rem;
  }

  .comp-add-plus {
    color: var(--accent);
    font-size: 1rem;
  }

</style>
