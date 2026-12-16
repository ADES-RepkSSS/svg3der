import type { AnalyticCurve } from './analytic';

export type ObjectType =
  | 'line'
  | 'circle'
  | 'ellipse'
  | 'arc'
  | 'rectangle'
  | 'polygon'
  | 'star'
  | 'starPolygon'
  | 'point'
  | 'guide'
  | 'rose'
  | 'spiral'
  | 'lissajous'
  | 'heart'
  | 'wave'
  | 'parametric'
  | 'polar'
  | 'vertexPoint'
  | 'curvePoint'
  | 'intersectionPoint'
  | 'pointChain'
  | 'intersections'
  | 'connect'
  | 'geoLine'
  | 'geoRay'
  | 'geoSegment'
  | 'geoCircle'
  | 'geoEllipse'
  | 'geoRectangle'
  | 'geoMidpoint'
  | 'geoPolygon'
  | 'geoMirror'
  | 'geoMirrorPoint'
  | 'geoCentralMirror'
  | 'geoCentralMirrorPoint'
  | 'geoRotate'
  | 'geoRotatePoint'
  | 'geoRotationalSymmetry'
  | 'geoRotationalSymmetryPoint'
  /** Automatic intersection line of two planes; owned by the later plane. */
  | 'planeIntersection';

export interface StrokeStyle {
  /** #rrggbb; interpreted as an emission-like HDR color by the renderer. */
  color: string;
  width: number;
  /** 0..1; adds the dedicated soft halo pass for this stroke. */
  glow: number;
  /** 0..1; multiplied into the line/halo contribution. */
  opacity: number;
  /**
   * Editing-only construction guide. Rendered as a fixed thin purple line in
   * the editor; hidden from preview/final-render evaluation.
   */
  guide?: boolean;
}

export interface EditorObject {
  id: string;
  name: string;
  type: ObjectType;
  params: Record<string, number | string>;
  style: StrokeStyle;
  /** Stroke-level overrides keyed by the logical stroke id (stringified). */
  strokeStyles: Record<string, Partial<StrokeStyle>>;
}

export interface EditorPlane {
  id: string;
  name: string;
  origin: [number, number, number];
  yawDeg: number;
  tiltDeg: number;
  rollDeg: number;
  objects: EditorObject[];
  groups: EditorGroup[];
}

/**
 * A flat group of objects on one plane. Group transforms are applied in the
 * plane's local coordinate system after each member's own geometry is built.
 * p' = pivot + offset + rotate((p - pivot) * scale)
 */
export interface EditorGroup {
  id: string;
  name: string;
  objectIds: string[];
  pivotX: number;
  pivotY: number;
  offsetX: number;
  offsetY: number;
  rotationDeg: number;
  scale: number;
}

/**
 * Document-level animation timeline. The current playhead is session state
 * (not saved in the undo stack or project file); duration, loop, speed and the
 * per-frame mini-program are part of the document so they undo/save normally.
 */
export interface EditorTimeline {
  /** Timeline length in seconds. */
  duration: number;
  /** Loop playback instead of stopping at the end. Defaults to off. */
  loop: boolean;
  /** Playback speed multiplier. */
  speed: number;
  /** Multi-line deterministic mini-program evaluated every frame. */
  program: string;
}

export interface EditorDocument {
  planes: EditorPlane[];
  timeline: EditorTimeline;
}

export interface SelectedStroke {
  planeId: string;
  objectId: string;
  strokeId: number;
}

export type LocalPoint = readonly [number, number];

export interface LocalStroke {
  /** Stable logical stroke id inside its object (not a GPU micro-segment). */
  id: number;
  points: LocalPoint[];
  closed: boolean;
}

export interface PlaneFrame {
  ox: number;
  oy: number;
  oz: number;
  rx: number;
  ry: number;
  rz: number;
  ux: number;
  uy: number;
  uz: number;
  nx: number;
  ny: number;
  nz: number;
}

export interface PickSegment {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  planeId: string;
  objectId: string;
  strokeId: number;
}

export interface EvaluatedDocument {
  pickSegments: PickSegment[];
  strokeCount: number;
  lineSegments: number;
  glowLineSegments: number;
  errors: string[];
  planeData: Map<string, EvaluatedPlane>;
}

export interface EvaluatedPlane {
  frame: PlaneFrame;
  strokesByObject: Map<string, LocalStroke[]>;
  renderStrokesByObject: Map<string, LocalStroke[]>;
  pointCoordsByObject: Map<string, [number, number]>;
  analyticByObject: Map<string, AnalyticCurve[]>;
}

export interface ParamDefinition {
  key: string;
  label: string;
  kind: 'number' | 'integer' | 'expression' | 'select';
  default: number | string;
  min?: number;
  max?: number;
  step?: number;
  options?: Array<{ value: string; label: string }>;
  slider?: boolean;
}

export interface ObjectSchema {
  type: ObjectType;
  label: string;
  group: 'basic' | 'curves' | 'derived';
  description: string;
  params: ParamDefinition[];
}
