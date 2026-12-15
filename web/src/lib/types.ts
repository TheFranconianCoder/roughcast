export type TakeStatus = 'recording' | 'ready' | 'partial' | 'failed';
export type TakeKind = 'take' | 'composition';

export interface Take {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  status: TakeStatus;
  kind: TakeKind;
  source: string;
  mime: string;
  width: number;
  height: number;
  fps: number;
  durationMs: number;
  sizeBytes: number;
  hasPoster: boolean;
  project?: TakeProject;
}

export type ZoomEase = 'inOut' | 'linear' | 'in' | 'out';

export interface ZoomSegment {
  id: string;
  startMs: number;
  endMs: number;
  scale: number;
  x: number;
  y: number;
  ease: ZoomEase;
  /** Duration of the ease-in and ease-out ramps. Defaults to 600 ms. */
  rampMs?: number;
}

export type TimeEdge = 'start' | 'end';

/** A follower timeline edge that keeps following another element's edge. */
export interface TimeLink {
  id: string;
  followerId: string;
  followerEdge: TimeEdge;
  targetId: string;
  targetEdge: TimeEdge;
}

export type EnterEffect =
  | 'rise'
  | 'pop'
  | 'typewriter'
  | 'fade'
  | 'blur'
  | 'wipe'
  | 'bounce'
  | 'slide-left'
  | 'slide-right'
  | 'zoom-in';

interface AnnotationBase {
  id: string;
  startMs: number;
  endMs: number;
  /** Entry animation duration. Defaults to 650 ms. */
  enterMs?: number;
  /** Exit animation duration. Defaults to 380 ms. */
  exitMs?: number;
}

export interface TextAnnotation extends AnnotationBase {
  type: 'text';
  text: string;
  x: number;
  y: number;
  font: string;
  size: number;
  color: string;
  enter: EnterEffect;
  stagger: boolean;
  /** Time from the first word to the last word. 0 keeps the automatic timing. */
  staggerMs?: number;
  background: boolean;
  align: 'left' | 'center';
  voiceover?: boolean;
  visible?: boolean;
  voice?: string;
  voiceRate?: number;
  voiceVolume?: number;
  voiceKey?: string;
  voiceDurationMs?: number;
}

export type ShapeKind = 'line' | 'arrow' | 'rect' | 'ellipse';
export type ShapeEnter = 'draw' | 'fade' | 'pop';

export interface ShapeAnnotation extends AnnotationBase {
  type: ShapeKind;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  width: number;
  fill: boolean;
  enter: ShapeEnter;
}

export interface RingAnnotation extends AnnotationBase {
  type: 'ring';
  x: number;
  y: number;
  radius: number;
  color: string;
  width: number;
}

export type RedactShape = 'rect' | 'ellipse';
export type RedactEffect = 'blur' | 'pixelate';

export interface RedactAnnotation extends AnnotationBase {
  type: 'redact';
  shape: RedactShape;
  effect: RedactEffect;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  strength: number;
  softness: number;
}

export interface HighlightAnnotation extends AnnotationBase {
  type: 'highlight';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  opacity: number;
}

export type Annotation =
  | TextAnnotation
  | ShapeAnnotation
  | RingAnnotation
  | RedactAnnotation
  | HighlightAnnotation
  | View3DAnnotation;

export interface TrimRange {
  startMs: number;
  endMs: number;
}

export interface CropSettings {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface HoldSegment {
  id: string;
  atMs: number;
  durationMs: number;
}

export interface PlaceholderSegment {
  id: string;
  atMs: number;
  durationMs: number;
}

export interface SpeedSegment {
  id: string;
  startMs: number;
  endMs: number;
  speed: number;
  rampMs: number;
}

export interface CutoutSegment {
  id: string;
  startMs: number;
  endMs: number;
}

export interface TimeSettings {
  holds: HoldSegment[];
  speeds: SpeedSegment[];
  placeholders: PlaceholderSegment[];
  cutouts: CutoutSegment[];
}

export type FrameBackground = 'solid' | 'gradient';
export type WindowChrome = 'none' | 'mac' | 'windows' | 'minimal';
export type FrameAspect = 'auto' | '16:9' | '9:16' | '4:3' | '3:2' | '1:1' | '21:9';

export interface FrameSettings {
  enabled: boolean;
  aspect: FrameAspect;
  background: FrameBackground;
  color: string;
  color2: string;
  padding: number;
  radius: number;
  chrome: WindowChrome;
  shadow: boolean;
  title: string;
}

/**
 * The resolved camera angles of the framed window. Angles are in degrees; `yaw` turns the window
 * around its vertical axis and `pitch` around its horizontal axis. The frame background stays flat.
 */
export interface View3DPose {
  yaw: number;
  pitch: number;
}

/**
 * A timed tilt of the framed window. It is a temporal view effect, not a drawable element: it has
 * no position or size. The angles ramp from flat (0/0) to the stored pose over `enterMs` after the
 * start and back to flat over `exitMs` before the end.
 */
export interface View3DAnnotation extends AnnotationBase {
  type: 'view3d';
  yaw: number;
  pitch: number;
}

export interface TakeProject {
  version: 1;
  trim: TrimRange;
  crop: CropSettings;
  zoom: ZoomSegment[];
  annotations: Annotation[];
  frame: FrameSettings;
  time: TimeSettings;
  /** Persistent edge links created from the element sidebar. */
  links?: TimeLink[];
}

export type RecorderPhase =
  | 'idle'
  | 'requesting'
  | 'ready'
  | 'countdown'
  | 'recording'
  | 'paused'
  | 'stopping'
  | 'done'
  | 'error';

export type CaptureEngineOption = 'auto' | 'media' | 'webcodecs';
export type CaptureEngine = Exclude<CaptureEngineOption, 'auto'>;

export interface RecorderSnapshot {
  phase: RecorderPhase;
  elapsedMs: number;
  uploadedChunks: number;
  pendingChunks: number;
  takeId: string;
  source: string;
  width: number;
  height: number;
  fps: number;
  mime: string;
  engine: CaptureEngine | '';
  error: string;
}


export type CompositionBackground = 'sample' | 'solid' | 'gradient';

export interface CompositionClipFrame {
  background: CompositionBackground;
  color: string;
  color2: string;
  chrome: WindowChrome;
  padding: number;
  radius: number;
  shadow: boolean;
  title: string;
}

/** One recording on a composition timeline. Trim is in the source recording's time. */
export interface CompositionClip {
  id: string;
  takeId: string;
  trim: TrimRange;
  crop: CropSettings;
  frame: CompositionClipFrame;
}

/** A composition references recordings; it never copies or rewrites their media. */
export interface CompositionProject {
  version: 1;
  clips: CompositionClip[];
  /** Outer canvas aspect; auto follows the largest cropped clip. */
  aspect?: FrameAspect;
  /** The same editing layer a single take uses: trim, zoom, annotations and time effects. */
  edit?: TakeProject;
}
