import type { RGBA, GeometryBuffer } from '../core/geometry';
import type { ViewMode } from '../core/camera';
import {
  buildConnectStrokes,
  buildPrimitiveStrokes,
  markerStrokes,
  pointAtStrokeFraction,
  splitStrokeAtPoints,
} from './constructors';
import {
  autoCircleSegments,
  analyticCircle,
  analyticLineLike,
  analyticSegment,
  intersectCurveObjects,
  reflectAnalytic,
  reflectPointAcrossLine,
  sampleCircle,
  transformAnalytic,
} from './analytic';
import type { AnalyticCurve, AnalyticLine } from './analytic';
import type {
  EditorDocument,
  EditorGroup,
  EditorObject,
  EditorPlane,
  EvaluatedDocument,
  EvaluatedPlane,
  LocalPoint,
  LocalStroke,
  PickSegment,
  PlaneFrame,
  SelectedStroke,
} from './model';
import { getPlaneFrame, localPointToWorld } from './planeFrame';
import { computePlaneIntersectionSegments } from './planeIntersections';
import type { PlaneIntersectionSegment } from './planeIntersections';
import { colorToEmission, resolveStrokeStyle } from './style';
import { evaluateTimeline, resolveObjectForTimeline } from './timeline';
import type { TimelineEvaluation } from './timeline';

export interface EditorEvaluateOptions {
  mode: ViewMode;
  activePlaneId: string;
  selectedStrokes: SelectedStroke[];
  /** Editing guides are visible by default; previews/final render pass false. */
  includeGuides?: boolean;
  /** Timeline playhead in seconds; variables are evaluated from document.timeline. */
  timelineTime?: number;
}

interface PlaneEvaluation {
  plane: EditorPlane;
  frame: PlaneFrame;
  strokesById: Map<string, LocalStroke[]>;
  renderStrokesById: Map<string, LocalStroke[]>;
  pointCoordsById: Map<string, [number, number]>;
  analyticById: Map<string, AnalyticCurve[]>;
}

const PLANE_GUIDE_HALF = 2.0;
const DEG_TO_RAD = Math.PI / 180;
const INFINITE_LINE_EXTENT = 32;
/** Purple used for every editing-only guide stroke (guide objects and toggled lines). */
const GUIDE_COLOR = '#b26bff';
const POINT_LIKE_TYPES = new Set([
  'point',
  'intersectionPoint',
  'curvePoint',
  'vertexPoint',
  'geoMidpoint',
  'geoMirrorPoint',
  'geoCentralMirrorPoint',
  'geoRotatePoint',
  'geoRotationalSymmetryPoint',
]);
const UNSPLITTABLE_TYPES = new Set([
  'point',
  'intersectionPoint',
  'curvePoint',
  'vertexPoint',
  'intersections',
  'geoLine',
  'geoRay',
  'geoMidpoint',
  'geoMirrorPoint',
  'geoCentralMirrorPoint',
  'geoRotatePoint',
  'geoRotationalSymmetryPoint',
  // Auto plane-intersection lines stay a single selectable stroke even when
  // point objects happen to lie on them.
  'planeIntersection',
]);

function numericParam(object: EditorObject, key: string, fallback: number): number {
  const value = object.params[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function sampleEllipseStroke(
  center: [number, number],
  rx: number,
  ry: number,
  angleDeg: number,
): LocalStroke {
  const segments = Math.max(32, autoCircleSegments(Math.max(rx, ry, 0.001)));
  const angle = angleDeg * DEG_TO_RAD;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const points: LocalPoint[] = [];
  for (let index = 0; index < segments; index++) {
    const theta = (index / segments) * Math.PI * 2;
    const ex = Math.cos(theta) * rx;
    const ey = Math.sin(theta) * ry;
    points.push([
      center[0] + ex * cos - ey * sin,
      center[1] + ex * sin + ey * cos,
    ]);
  }
  return { id: 0, points, closed: true };
}

function rotateLocalPoint(
  point: LocalPoint,
  center: [number, number],
  angleDeg: number,
): [number, number] {
  const angle = angleDeg * DEG_TO_RAD;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const dx = point[0] - center[0];
  const dy = point[1] - center[1];
  return [center[0] + dx * cos - dy * sin, center[1] + dx * sin + dy * cos];
}

function resolveObjectReference(plane: EditorPlane, value: unknown): EditorObject {
  const reference = typeof value === 'string' ? value.trim() : '';
  if (!reference) throw new Error('缺少来源对象引用。');
  const byId = plane.objects.find((object) => object.id === reference);
  if (byId) return byId;
  const byName = plane.objects.find((object) => object.name === reference);
  if (byName) return byName;
  throw new Error(`找不到对象 "${reference}"。`);
}

function applyGroupTransform(
  group: EditorGroup | undefined,
  point: LocalPoint,
): [number, number] {
  if (!group) return [point[0], point[1]];
  const rotation = (group.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const scale = Number.isFinite(group.scale) ? group.scale : 1;
  const dx = (point[0] - group.pivotX) * scale;
  const dy = (point[1] - group.pivotY) * scale;
  return [
    group.pivotX + group.offsetX + dx * cos - dy * sin,
    group.pivotY + group.offsetY + dx * sin + dy * cos,
  ];
}

function emitStroke(
  buffer: GeometryBuffer,
  frame: PlaneFrame,
  plane: EditorPlane,
  object: EditorObject,
  stroke: LocalStroke,
  pickSegments: PickSegment[] | null,
  color?: RGBA,
  widthOverride?: number,
  includeGuides = true,
): number {
  const baseStyle = object.style;
  const override = object.strokeStyles[String(stroke.id)];
  const style = resolveStrokeStyle(baseStyle, override);
  const guide = !color && style.guide === true;
  if (guide && !includeGuides) return 0;
  const emission =
    color ??
    (guide
      ? colorToEmission(GUIDE_COLOR, 0.84)
      : colorToEmission(style.color, style.opacity));
  const width = widthOverride ?? (guide ? 0.58 : style.width);
  const glow = color || guide ? 0 : Math.max(0, Math.min(1, style.glow));
  const haloWidth = style.width + 2.5 + glow * 12;
  const haloEmission = colorToEmission(
    style.color,
    Math.min(1, style.opacity * (0.18 + 0.55 * glow)),
  );

  const count = stroke.points.length;
  let segments = 0;
  const emitSegment = (aIndex: number, bIndex: number): void => {
    const a = localPointToWorld(frame, stroke.points[aIndex]);
    const b = localPointToWorld(frame, stroke.points[bIndex]);
    buffer.addLine(a[0], a[1], a[2], b[0], b[1], b[2], emission, width);
    if (glow > 0) {
      buffer.addGlowLine(a[0], a[1], a[2], b[0], b[1], b[2], haloEmission, haloWidth);
    }
    if (pickSegments) {
      pickSegments.push({
        ax: a[0],
        ay: a[1],
        az: a[2],
        bx: b[0],
        by: b[1],
        bz: b[2],
        planeId: plane.id,
        objectId: object.id,
        strokeId: stroke.id,
      });
    }
    segments += 1;
  };

  for (let i = 0; i + 1 < count; i++) emitSegment(i, i + 1);
  if (stroke.closed && count > 2) emitSegment(count - 1, 0);
  return segments;
}

function emitGuideSegment(
  buffer: GeometryBuffer,
  frame: PlaneFrame,
  a: LocalPoint,
  b: LocalPoint,
  color: RGBA,
  width: number,
): void {
  const worldA = localPointToWorld(frame, a);
  const worldB = localPointToWorld(frame, b);
  buffer.addLine(
    worldA[0],
    worldA[1],
    worldA[2],
    worldB[0],
    worldB[1],
    worldB[2],
    color,
    width,
  );
}

function emitPlaneGuides(
  buffer: GeometryBuffer,
  frame: PlaneFrame,
  isActive: boolean,
): void {
  const color = colorToEmission(isActive ? '#3d4755' : '#252b33', isActive ? 0.9 : 0.72);
  const width = isActive ? 0.62 : 0.48;
  const h = PLANE_GUIDE_HALF;
  emitGuideSegment(buffer, frame, [-h, -h], [h, -h], color, width);
  emitGuideSegment(buffer, frame, [h, -h], [h, h], color, width);
  emitGuideSegment(buffer, frame, [h, h], [-h, h], color, width);
  emitGuideSegment(buffer, frame, [-h, h], [-h, -h], color, width);
  // A small origin cross, intentionally not a full grid.
  const cross = 0.34;
  emitGuideSegment(buffer, frame, [-cross, 0], [cross, 0], color, width);
  emitGuideSegment(buffer, frame, [0, -cross], [0, cross], color, width);
}

function clipLineToExtent(
  line: AnalyticLine,
  extent = INFINITE_LINE_EXTENT,
): [LocalPoint, LocalPoint] | null {
  let tMin = line.tMin;
  let tMax = line.tMax;
  for (let axis = 0; axis < 2; axis++) {
    const origin = axis === 0 ? line.origin[0] : line.origin[1];
    const direction = axis === 0 ? line.direction[0] : line.direction[1];
    if (Math.abs(direction) <= 1e-12) {
      if (origin < -extent - 1e-9 || origin > extent + 1e-9) return null;
      continue;
    }
    const t1 = (-extent - origin) / direction;
    const t2 = (extent - origin) / direction;
    tMin = Math.max(tMin, Math.min(t1, t2));
    tMax = Math.min(tMax, Math.max(t1, t2));
  }
  if (tMin > tMax + 1e-9) return null;
  const start: LocalPoint = [
    line.origin[0] + line.direction[0] * tMin,
    line.origin[1] + line.direction[1] * tMin,
  ];
  const end: LocalPoint = [
    line.origin[0] + line.direction[0] * tMax,
    line.origin[1] + line.direction[1] * tMax,
  ];
  return [start, end];
}

function strokesFromAnalytic(curves: AnalyticCurve[]): LocalStroke[] {
  const strokes: LocalStroke[] = [];
  for (const curve of curves) {
    if (curve.kind === 'circle') {
      strokes.push({
        id: strokes.length,
        points: sampleCircle(curve.center, curve.radius),
        closed: true,
      });
      continue;
    }
    const clipped = clipLineToExtent(curve);
    if (clipped) {
      strokes.push({
        id: strokes.length,
        points: [clipped[0], clipped[1]],
        closed: false,
      });
    }
  }
  return strokes;
}

function evaluatePlane(
  plane: EditorPlane,
  buffer: GeometryBuffer,
  pickSegments: PickSegment[],
  errors: string[],
  activePlaneId: string,
  includeGuides: boolean,
  planeIntersectionSegments: ReadonlyMap<string, PlaneIntersectionSegment>,
  timeline: TimelineEvaluation,
): { evaluation: PlaneEvaluation; strokeCount: number } {
  const frame = getPlaneFrame(plane);
  const strokesById = new Map<string, LocalStroke[]>();
  const pointsById = new Map<string, Array<[number, number]>>();
  const pointCoordsById = new Map<string, [number, number]>();
  const analyticById = new Map<string, AnalyticCurve[]>();
  const evaluating = new Set<string>();
  const errored = new Set<string>();
  const groupByObjectId = new Map<string, EditorGroup>();
  for (const group of plane.groups) {
    for (const objectId of group.objectIds) groupByObjectId.set(objectId, group);
  }

  const recordError = (object: EditorObject, error: unknown): void => {
    if (errored.has(object.id)) return;
    errored.add(object.id);
    const message = error instanceof Error ? error.message : String(error);
    errors.push(`${plane.name} / ${object.name}: ${message}`);
  };

  const transformStrokes = (objectId: string, strokes: LocalStroke[]): LocalStroke[] => {
    const group = groupByObjectId.get(objectId);
    if (!group) return strokes;
    return strokes.map((stroke) => ({
      ...stroke,
      points: stroke.points.map((point) => applyGroupTransform(group, point)),
    }));
  };

  const transformPoint = (
    objectId: string,
    point: [number, number],
  ): [number, number] => applyGroupTransform(groupByObjectId.get(objectId), point);

  const pointFromReference = (
    reference: unknown,
    label = '点',
  ): [number, number] => {
    const target = resolveObjectReference(plane, reference);
    if (!POINT_LIKE_TYPES.has(target.type)) {
      throw new Error(`${label}必须是点对象，收到 ${target.name}（${target.type}）。`);
    }
    evaluateObject(target);
    const coordinate = pointCoordsById.get(target.id);
    if (!coordinate) throw new Error(`点对象 "${target.name}" 当前无法求值。`);
    return [coordinate[0], coordinate[1]];
  };

  const supportingLineFromReference = (reference: unknown): AnalyticLine => {
    const target = resolveObjectReference(plane, reference);
    evaluateObject(target);
    const lines = (analyticById.get(target.id) ?? []).filter(
      (curve): curve is AnalyticLine => curve.kind === 'line',
    );
    if (lines.length !== 1) {
      throw new Error(`对象 "${target.name}" 必须是一条单一直线/射线/线段。`);
    }
    return lines[0];
  };

  const finiteSegmentFromReference = (
    reference: unknown,
  ): { start: [number, number]; end: [number, number]; length: number } => {
    const target = resolveObjectReference(plane, reference);
    evaluateObject(target);
    const lines = (analyticById.get(target.id) ?? []).filter(
      (curve): curve is AnalyticLine => curve.kind === 'line',
    );
    if (lines.length !== 1) {
      throw new Error(`对象 "${target.name}" 必须是单一有限线段。`);
    }
    const line = lines[0];
    if (
      !Number.isFinite(line.tMin) ||
      !Number.isFinite(line.tMax) ||
      line.tMax - line.tMin <= 1e-9
    ) {
      throw new Error(`对象 "${target.name}" 不是有限线段，不能作为长度来源。`);
    }
    const start: [number, number] = [
      line.origin[0] + line.direction[0] * line.tMin,
      line.origin[1] + line.direction[1] * line.tMin,
    ];
    const end: [number, number] = [
      line.origin[0] + line.direction[0] * line.tMax,
      line.origin[1] + line.direction[1] * line.tMax,
    ];
    return { start, end, length: line.tMax - line.tMin };
  };

  function evaluateObject(rawObject: EditorObject): LocalStroke[] {
    const cached = strokesById.get(rawObject.id);
    if (cached) return cached;
    if (evaluating.has(rawObject.id)) throw new Error('对象引用形成循环。');
    evaluating.add(rawObject.id);
    try {
      const object = resolveObjectForTimeline(rawObject, timeline);
      let rawStrokes: LocalStroke[] = [];
      const rawPoints: Array<[number, number]> = [];
      let pointCoordinate: [number, number] | null = null;
      let analyticDraft: AnalyticCurve[] | null = null;
      let rawStrokesAlreadyTransformed = false;

      if (object.type === 'intersections') {
        const a = resolveObjectReference(plane, object.params.a);
        const b = resolveObjectReference(plane, object.params.b);
        const strokesA = evaluateObject(a);
        const strokesB = evaluateObject(b);
        const points = intersectCurveObjects(
          analyticById.get(a.id),
          analyticById.get(b.id),
          strokesA,
          strokesB,
        );
        pointsById.set(object.id, points);
        rawPoints.push(...points);
        rawStrokes = markerStrokes(points, numericParam(object, 'markerRadius', 0.02));
      } else if (object.type === 'connect') {
        const source = resolveObjectReference(plane, object.params.source);
        if (source.type !== 'intersections') {
          throw new Error('交点集连图的来源必须是“交点集”对象。');
        }
        evaluateObject(source);
        const points = pointsById.get(source.id) ?? [];
        rawStrokes = buildConnectStrokes(
          points,
          typeof object.params.mode === 'string' ? object.params.mode : 'polygon',
          numericParam(object, 'step', 2),
        );
      } else if (object.type === 'intersectionPoint') {
        const a = resolveObjectReference(plane, object.params.a);
        const b = resolveObjectReference(plane, object.params.b);
        const strokesA = evaluateObject(a);
        const strokesB = evaluateObject(b);
        const points = intersectCurveObjects(
          analyticById.get(a.id),
          analyticById.get(b.id),
          strokesA,
          strokesB,
        );
        if (points.length > 0) {
          const anchorX = numericParam(object, 'anchorX', points[0][0]);
          const anchorY = numericParam(object, 'anchorY', points[0][1]);
          let chosen = points[0];
          let best = Number.POSITIVE_INFINITY;
          for (const point of points) {
            const distance = (point[0] - anchorX) ** 2 + (point[1] - anchorY) ** 2;
            if (distance < best) {
              best = distance;
              chosen = point;
            }
          }
          pointCoordinate = [chosen[0], chosen[1]];
          rawStrokes = markerStrokes(
            [chosen],
            numericParam(object, 'markerRadius', 0.02),
          );
        }
      } else if (object.type === 'curvePoint') {
        const source = resolveObjectReference(plane, object.params.source);
        evaluateObject(source);
        const sourceStrokes = strokesById.get(source.id) ?? [];
        const strokeId = numericParam(object, 'strokeId', 0);
        const sourceStroke =
          sourceStrokes.find((stroke) => stroke.id === strokeId) ?? sourceStrokes[0];
        if (sourceStroke) {
          const t = Math.max(0, Math.min(1, numericParam(object, 't', 0.5)));
          const point = pointAtStrokeFraction(sourceStroke, t);
          if (point) {
            pointCoordinate = [point[0], point[1]];
            rawStrokes = markerStrokes(
              [point],
              numericParam(object, 'markerRadius', 0.02),
            );
          }
        }
      } else if (object.type === 'vertexPoint') {
        const source = resolveObjectReference(plane, object.params.source);
        evaluateObject(source);
        if (source.type === 'polygon' || source.type === 'rectangle') {
          const sourceStrokes = strokesById.get(source.id) ?? [];
          const index = Math.round(numericParam(object, 'index', 0));
          const sourceStroke = sourceStrokes.find((stroke) => stroke.id === index);
          const vertex = sourceStroke?.points[0];
          if (vertex) {
            pointCoordinate = [vertex[0], vertex[1]];
            rawStrokes = markerStrokes(
              [[vertex[0], vertex[1]]],
              numericParam(object, 'markerRadius', 0.02),
            );
          }
        }
      } else if (
        object.type === 'geoLine' ||
        object.type === 'geoRay' ||
        object.type === 'geoSegment'
      ) {
        const kind =
          typeof object.params.kind === 'string'
            ? object.params.kind
            : object.params.b !== undefined
              ? 'twoPoints'
              : object.type === 'geoSegment'
                ? 'polar'
                : 'angle';
        const domain =
          object.type === 'geoLine'
            ? 'line'
            : object.type === 'geoRay'
              ? 'ray'
              : 'segment';
        let rawLine: AnalyticLine | null = null;
        if (kind === 'twoPoints') {
          const a = pointFromReference(object.params.a);
          const b = pointFromReference(object.params.b);
          rawLine =
            object.type === 'geoSegment'
              ? analyticSegment(a, b)
              : analyticLineLike(a, [b[0] - a[0], b[1] - a[1]], domain);
        } else if (kind === 'angle' || kind === 'polar') {
          const a = pointFromReference(object.params.a);
          const angle = numericParam(object, 'angleDeg', 0) * DEG_TO_RAD;
          const direction: [number, number] = [Math.cos(angle), Math.sin(angle)];
          rawLine = analyticLineLike(
            a,
            direction,
            object.type === 'geoSegment' ? 'segment' : domain,
            object.type === 'geoSegment'
              ? Math.max(1e-6, numericParam(object, 'length', 1))
              : undefined,
          );
        } else if (
          object.type === 'geoLine' &&
          (kind === 'parallel' || kind === 'perpendicular')
        ) {
          const anchor = pointFromReference(object.params.a);
          const directionLine = supportingLineFromReference(object.params.dir);
          let direction: [number, number] = [
            directionLine.direction[0],
            directionLine.direction[1],
          ];
          if (kind === 'perpendicular') direction = [-direction[1], direction[0]];
          rawLine = analyticLineLike(anchor, direction, 'line');
        } else if (object.type === 'geoLine' && kind === 'bisector') {
          const a = pointFromReference(object.params.a);
          const b = pointFromReference(object.params.b);
          const midpoint: [number, number] = [
            (a[0] + b[0]) / 2,
            (a[1] + b[1]) / 2,
          ];
          rawLine = analyticLineLike(
            midpoint,
            [-(b[1] - a[1]), b[0] - a[0]],
            'line',
          );
        } else {
          throw new Error(`无法识别 ${object.type} 的构造方式 "${kind}"。`);
        }
        if (!rawLine) throw new Error('定义点重合、半径为负或长度无效，无法构造线。');
        const group = groupByObjectId.get(object.id);
        const finalAnalytic = group
          ? transformAnalytic(
              rawLine,
              (point) => applyGroupTransform(group, point),
              group.scale,
            )
          : rawLine;
        analyticById.set(object.id, [finalAnalytic]);
        rawStrokes = strokesFromAnalytic([finalAnalytic]);
        rawStrokesAlreadyTransformed = true;
      } else if (object.type === 'geoCircle') {
        const mode = typeof object.params.mode === 'string' ? object.params.mode : '';
        let center: [number, number];
        let radius: number;
        if (mode === 'circum') {
          const a = pointFromReference(object.params.a);
          const b = pointFromReference(object.params.b);
          const c = pointFromReference(object.params.c);
          const determinant =
            2 *
            (a[0] * (b[1] - c[1]) +
              b[0] * (c[1] - a[1]) +
              c[0] * (a[1] - b[1]));
          if (Math.abs(determinant) <= 1e-9) {
            throw new Error('三点共线，无法确定外接圆。');
          }
          const a2 = a[0] * a[0] + a[1] * a[1];
          const b2 = b[0] * b[0] + b[1] * b[1];
          const c2 = c[0] * c[0] + c[1] * c[1];
          center = [
            (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) /
              determinant,
            (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) /
              determinant,
          ];
          radius = Math.hypot(a[0] - center[0], a[1] - center[1]);
        } else if (mode === 'centerThrough') {
          center = pointFromReference(object.params.a, '圆心');
          const through = pointFromReference(object.params.b, '圆上点');
          radius = Math.hypot(through[0] - center[0], through[1] - center[1]);
        } else if (mode === 'centerRadius') {
          center = pointFromReference(object.params.a, '圆心');
          radius = numericParam(object, 'radius', 1);
        } else if (mode === 'diameter') {
          const a = pointFromReference(object.params.a);
          const b = pointFromReference(object.params.b);
          center = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
          radius = Math.hypot(a[0] - b[0], a[1] - b[1]) / 2;
        } else if (mode === 'through2Radius' || mode === 'through2SegmentRadius') {
          const a = pointFromReference(object.params.a);
          const b = pointFromReference(object.params.b);
          radius =
            mode === 'through2SegmentRadius'
              ? finiteSegmentFromReference(object.params.segment).length
              : numericParam(object, 'radius', 1);
          const dx = b[0] - a[0];
          const dy = b[1] - a[1];
          const distance = Math.hypot(dx, dy);
          if (distance <= 1e-9) throw new Error('两个定义点重合，无法过点作圆。');
          if (radius < distance / 2 - 1e-9) {
            throw new Error('半径小于两点距离的一半，无法过这两点作圆。');
          }
          const midpoint: [number, number] = [
            (a[0] + b[0]) / 2,
            (a[1] + b[1]) / 2,
          ];
          const height = Math.sqrt(
            Math.max(0, radius * radius - (distance / 2) * (distance / 2)),
          );
          const side = numericParam(object, 'side', 1) < 0 ? -1 : 1;
          center = [
            midpoint[0] - (dy / distance) * height * side,
            midpoint[1] + (dx / distance) * height * side,
          ];
        } else if (mode === 'centerRadiusSegment') {
          center = pointFromReference(object.params.a, '圆心');
          radius = finiteSegmentFromReference(object.params.segment).length;
        } else if (mode === 'diameterSegment') {
          const segment = finiteSegmentFromReference(object.params.segment);
          center = [
            (segment.start[0] + segment.end[0]) / 2,
            (segment.start[1] + segment.end[1]) / 2,
          ];
          radius = segment.length / 2;
        } else if (mode === 'segmentRadius') {
          const segment = finiteSegmentFromReference(object.params.segment);
          center = [segment.start[0], segment.start[1]];
          radius = segment.length;
        } else {
          throw new Error(`无法识别圆的构造方式 "${mode}"。`);
        }
        const rawCircle = analyticCircle(center, radius);
        if (!rawCircle) throw new Error('半径必须为正数，无法构造圆。');
        rawStrokes = [
          { id: 0, points: sampleCircle(center, radius), closed: true },
        ];
        analyticDraft = [rawCircle];
      } else if (object.type === 'geoEllipse') {
        const mode = typeof object.params.mode === 'string' ? object.params.mode : '';
        let center: [number, number];
        let rx: number;
        let ry: number;
        let angleDeg = 0;
        if (mode === 'centerRadii') {
          center = pointFromReference(object.params.a, '椭圆中心');
          rx = numericParam(object, 'rx', 2);
          ry = numericParam(object, 'ry', 1);
          angleDeg = numericParam(object, 'angleDeg', 0);
        } else if (mode === 'axisEndpoints' || mode === 'axisEndpointsSegment') {
          const a = pointFromReference(object.params.a, '轴端点');
          const b = pointFromReference(object.params.b, '轴端点');
          const dx = b[0] - a[0];
          const dy = b[1] - a[1];
          const distance = Math.hypot(dx, dy);
          if (distance <= 1e-9) throw new Error('椭圆的两个轴端点重合，无法构造椭圆。');
          center = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
          rx = distance / 2;
          ry =
            mode === 'axisEndpointsSegment'
              ? finiteSegmentFromReference(object.params.segment).length
              : numericParam(object, 'ry', 1);
          angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
        } else if (mode === 'fociPoint') {
          const a = pointFromReference(object.params.a, '焦点');
          const b = pointFromReference(object.params.b, '焦点');
          const through = pointFromReference(object.params.c, '椭圆上的点');
          const dx = b[0] - a[0];
          const dy = b[1] - a[1];
          const focalDistance = Math.hypot(dx, dy);
          const halfFocal = focalDistance / 2;
          const sum = Math.hypot(through[0] - a[0], through[1] - a[1]) +
            Math.hypot(through[0] - b[0], through[1] - b[1]);
          const semiMajor = sum / 2;
          if (semiMajor <= halfFocal + 1e-9) {
            throw new Error('给定两个焦点和椭圆上的点无法确定非退化椭圆。');
          }
          center = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
          rx = semiMajor;
          ry = Math.sqrt(Math.max(0, semiMajor * semiMajor - halfFocal * halfFocal));
          angleDeg = focalDistance <= 1e-9 ? 0 : (Math.atan2(dy, dx) * 180) / Math.PI;
        } else {
          throw new Error(`无法识别椭圆的构造方式 "${mode}"。`);
        }
        if (!Number.isFinite(rx) || !Number.isFinite(ry) || rx <= 0 || ry <= 0) {
          throw new Error('椭圆的半轴必须为正数。');
        }
        rawStrokes = [sampleEllipseStroke(center, rx, ry, angleDeg)];
      } else if (object.type === 'geoRectangle') {
        const mode = typeof object.params.mode === 'string' ? object.params.mode : '';
        let corners: Array<[number, number]>;
        if (mode === 'diagonal') {
          const a = pointFromReference(object.params.a, '对角点');
          const b = pointFromReference(object.params.b, '对角点');
          if (Math.abs(a[0] - b[0]) <= 1e-9 || Math.abs(a[1] - b[1]) <= 1e-9) {
            throw new Error('轴向矩形的两个对角点必须分别有不同的 X 和 Y 坐标。');
          }
          corners = [
            [a[0], a[1]],
            [b[0], a[1]],
            [b[0], b[1]],
            [a[0], b[1]],
          ];
        } else if (mode === 'centerSize') {
          const center = pointFromReference(object.params.a, '矩形中心');
          const width = numericParam(object, 'width', 2);
          const height = numericParam(object, 'height', 1);
          if (width <= 0 || height <= 0) throw new Error('矩形的宽和高必须为正数。');
          const angle = numericParam(object, 'angleDeg', 0) * DEG_TO_RAD;
          const cos = Math.cos(angle);
          const sin = Math.sin(angle);
          corners = [
            [-width / 2, -height / 2],
            [width / 2, -height / 2],
            [width / 2, height / 2],
            [-width / 2, height / 2],
          ].map(([x, y]) => [
            center[0] + x * cos - y * sin,
            center[1] + x * sin + y * cos,
          ]);
        } else if (mode === 'sideHeight') {
          const a = pointFromReference(object.params.a, '矩形边端点');
          const b = pointFromReference(object.params.b, '矩形边端点');
          const dx = b[0] - a[0];
          const dy = b[1] - a[1];
          const distance = Math.hypot(dx, dy);
          if (distance <= 1e-9) throw new Error('矩形的一边两个端点重合。');
          const height = numericParam(object, 'height', 1);
          if (height <= 0) throw new Error('矩形的另一边长必须为正数。');
          const side = numericParam(object, 'side', 1) < 0 ? -1 : 1;
          const offset: [number, number] = [
            (-dy / distance) * height * side,
            (dx / distance) * height * side,
          ];
          corners = [
            [a[0], a[1]],
            [b[0], b[1]],
            [b[0] + offset[0], b[1] + offset[1]],
            [a[0] + offset[0], a[1] + offset[1]],
          ];
        } else if (mode === 'sidePoint') {
          const a = pointFromReference(object.params.a, '矩形边端点');
          const b = pointFromReference(object.params.b, '矩形边端点');
          const c = pointFromReference(object.params.c, '矩形第三点');
          const dx = b[0] - a[0];
          const dy = b[1] - a[1];
          const distance = Math.hypot(dx, dy);
          if (distance <= 1e-9) throw new Error('矩形的一边两个端点重合。');
          const normal: [number, number] = [-dy / distance, dx / distance];
          const signedHeight = (c[0] - a[0]) * normal[0] + (c[1] - a[1]) * normal[1];
          if (Math.abs(signedHeight) <= 1e-9) {
            throw new Error('矩形的第三点落在边所在直线上，无法确定另一边。');
          }
          const offset: [number, number] = [
            normal[0] * signedHeight,
            normal[1] * signedHeight,
          ];
          corners = [
            [a[0], a[1]],
            [b[0], b[1]],
            [b[0] + offset[0], b[1] + offset[1]],
            [a[0] + offset[0], a[1] + offset[1]],
          ];
        } else {
          throw new Error(`无法识别矩形的构造方式 "${mode}"。`);
        }
        rawStrokes = corners.map((start, index) => {
          const end = corners[(index + 1) % corners.length];
          return {
            id: index,
            points: [
              [start[0], start[1]],
              [end[0], end[1]],
            ],
            closed: false,
          };
        });
      } else if (object.type === 'geoMidpoint') {
        let midpoint: [number, number];
        if (typeof object.params.segment === 'string') {
          const segment = finiteSegmentFromReference(object.params.segment);
          midpoint = [
            (segment.start[0] + segment.end[0]) / 2,
            (segment.start[1] + segment.end[1]) / 2,
          ];
        } else {
          const a = pointFromReference(object.params.a);
          const b = pointFromReference(object.params.b);
          midpoint = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        }
        pointCoordinate = midpoint;
        rawStrokes = markerStrokes(
          [midpoint],
          numericParam(object, 'markerRadius', 0.02),
        );
      } else if (object.type === 'geoMirrorPoint') {
        const source = pointFromReference(object.params.source, '对称点来源');
        const axis = supportingLineFromReference(object.params.axis);
        const reflected = reflectPointAcrossLine(source, axis);
        pointCoordinate = reflected;
        rawStrokes = markerStrokes(
          [reflected],
          numericParam(object, 'markerRadius', 0.02),
        );
      } else if (object.type === 'geoMirror') {
        const source = resolveObjectReference(plane, object.params.source);
        if (POINT_LIKE_TYPES.has(source.type)) {
          throw new Error('点对象的镜像请使用“对称点”，不能直接生成曲线镜像。');
        }
        const sourceStrokes = evaluateObject(source);
        const axis = supportingLineFromReference(object.params.axis);
        const reflect = (point: LocalPoint): [number, number] =>
          reflectPointAcrossLine([point[0], point[1]], axis);
        rawStrokes = sourceStrokes.map((stroke) => ({
          ...stroke,
          points: stroke.points.map((point) => reflect(point)),
        }));
        const sourceAnalytic = analyticById.get(source.id);
        if (sourceAnalytic && sourceAnalytic.length > 0) {
          analyticDraft = sourceAnalytic.map((curve) => reflectAnalytic(curve, reflect));
        }
      } else if (object.type === 'geoCentralMirrorPoint') {
        const source = pointFromReference(object.params.source, '中心对称来源');
        const center = pointFromReference(object.params.center, '对称中心');
        const reflected: [number, number] = [
          2 * center[0] - source[0],
          2 * center[1] - source[1],
        ];
        pointCoordinate = reflected;
        rawStrokes = markerStrokes(
          [reflected],
          numericParam(object, 'markerRadius', 0.02),
        );
      } else if (object.type === 'geoCentralMirror') {
        const source = resolveObjectReference(plane, object.params.source);
        if (POINT_LIKE_TYPES.has(source.type)) {
          throw new Error('点对象的中心对称请使用“中心对称点”，不能直接生成曲线中心对称。');
        }
        const sourceStrokes = evaluateObject(source);
        const center = pointFromReference(object.params.center, '对称中心');
        const reflect = (point: LocalPoint): [number, number] => [
          2 * center[0] - point[0],
          2 * center[1] - point[1],
        ];
        rawStrokes = sourceStrokes.map((stroke) => ({
          ...stroke,
          points: stroke.points.map((point) => reflect(point)),
        }));
        const sourceAnalytic = analyticById.get(source.id);
        if (sourceAnalytic && sourceAnalytic.length > 0) {
          analyticDraft = sourceAnalytic.map((curve) => reflectAnalytic(curve, reflect));
        }
      } else if (
        object.type === 'geoRotatePoint' ||
        object.type === 'geoRotationalSymmetryPoint'
      ) {
        const source = pointFromReference(object.params.source, '旋转源点');
        const center = pointFromReference(object.params.center, '旋转中心');
        const angleDeg = numericParam(object, 'angleDeg', 90);
        const rotated = rotateLocalPoint(source, center, angleDeg);
        pointCoordinate = rotated;
        rawStrokes = markerStrokes(
          [rotated],
          numericParam(object, 'markerRadius', 0.02),
        );
      } else if (
        object.type === 'geoRotate' ||
        object.type === 'geoRotationalSymmetry'
      ) {
        const source = resolveObjectReference(plane, object.params.source);
        if (POINT_LIKE_TYPES.has(source.type)) {
          throw new Error('点对象的旋转请使用“旋转点/旋转对称点”，不能直接生成曲线旋转。');
        }
        const center = pointFromReference(object.params.center, '旋转中心');
        const angleDeg = numericParam(object, 'angleDeg', 90);
        const rotate = (point: LocalPoint): [number, number] =>
          rotateLocalPoint(point, center, angleDeg);
        const sourceStrokes = evaluateObject(source);
        rawStrokes = sourceStrokes.map((stroke) => ({
          ...stroke,
          points: stroke.points.map((point) => rotate(point)),
        }));
        const sourceAnalytic = analyticById.get(source.id);
        if (sourceAnalytic && sourceAnalytic.length > 0) {
          analyticDraft = sourceAnalytic.map((curve) => transformAnalytic(curve, rotate, 1));
        }
      } else if (object.type === 'geoPolygon') {
        const references =
          typeof object.params.points === 'string'
            ? object.params.points
                .split(',')
                .map((item) => item.trim())
                .filter(Boolean)
            : [];
        if (references.length < 3) throw new Error('多边形至少需要 3 个点。');
        const coordinates = references.map((reference) =>
          pointFromReference(reference, '多边形顶点'),
        );
        rawStrokes = coordinates.map((start, index) => ({
          id: index,
          points: [
            [start[0], start[1]],
            [coordinates[(index + 1) % coordinates.length][0], coordinates[(index + 1) % coordinates.length][1]],
          ],
          closed: false,
        }));
      } else if (object.type === 'pointChain') {
        const references =
          typeof object.params.points === 'string'
            ? object.params.points
                .split(',')
                .map((item) => item.trim())
                .filter(Boolean)
            : [];
        const coordinates: Array<[number, number]> = [];
        for (const reference of references) {
          const source = resolveObjectReference(plane, reference);
          if (!POINT_LIKE_TYPES.has(source.type)) {
            throw new Error(`点集连图只能引用点或交点对象，不能引用 "${source.name}"。`);
          }
          evaluateObject(source);
          const coordinate = pointCoordsById.get(source.id);
          if (coordinate) coordinates.push(coordinate);
        }
        rawStrokes = buildConnectStrokes(
          coordinates,
          typeof object.params.mode === 'string' ? object.params.mode : 'polygon',
          numericParam(object, 'step', 2),
        );
      } else if (object.type === 'planeIntersection') {
        // Automatic plane-intersection lines are resolved from the full
        // document before per-plane evaluation. A missing segment means the
        // referenced planes are parallel/coincident or no longer exist, so
        // render no stroke and report no error.
        const segment = planeIntersectionSegments.get(object.id);
        if (segment) {
          rawStrokes = [
            {
              id: 0,
              points: [segment[0], segment[1]],
              closed: false,
            },
          ];
        }
      } else {
        rawStrokes = buildPrimitiveStrokes(object, {
          time: timeline.time,
          variables: timeline.variables,
        });
        if (object.type === 'point') {
          pointCoordinate = [
            numericParam(object, 'x', 0),
            numericParam(object, 'y', 0),
          ];
        }
        if (object.type === 'circle') {
          const rawCircle = analyticCircle(
            [numericParam(object, 'cx', 0), numericParam(object, 'cy', 0)],
            numericParam(object, 'radius', 1.35),
          );
          if (rawCircle) analyticDraft = [rawCircle];
        }
      }

      const strokes = rawStrokesAlreadyTransformed
        ? rawStrokes
        : transformStrokes(object.id, rawStrokes);
      strokesById.set(object.id, strokes);
      if (analyticDraft) {
        const group = groupByObjectId.get(object.id);
        analyticById.set(
          object.id,
          group
            ? analyticDraft.map((curve) =>
                transformAnalytic(
                  curve,
                  (point) => applyGroupTransform(group, point),
                  group.scale,
                ),
              )
            : analyticDraft,
        );
      } else if (!analyticById.has(object.id)) {
        const segments: AnalyticCurve[] = [];
        for (const stroke of strokes) {
          if (stroke.points.length !== 2 || stroke.closed) continue;
          const segment = analyticSegment(stroke.points[0], stroke.points[1]);
          if (segment) segments.push(segment);
        }
        if (segments.length > 0) analyticById.set(object.id, segments);
      }
      if (object.type === 'intersections') {
        pointsById.set(
          object.id,
          rawPoints.map((point) => transformPoint(object.id, point)),
        );
      }
      if (pointCoordinate) {
        const transformed = transformPoint(object.id, pointCoordinate);
        pointCoordsById.set(object.id, transformed);
      }
      return strokes;
    } catch (error) {
      recordError(rawObject, error);
      strokesById.set(rawObject.id, []);
      pointsById.set(rawObject.id, []);
      pointCoordsById.delete(rawObject.id);
      analyticById.delete(rawObject.id);
      return [];
    } finally {
      evaluating.delete(rawObject.id);
    }
  }

  for (const object of plane.objects) evaluateObject(object);

  const allPointCoordinates = [...pointCoordsById.values()];
  const renderStrokesById = new Map<string, LocalStroke[]>();
  for (const object of plane.objects) {
    const canonical = strokesById.get(object.id) ?? [];
    const renderStrokes: LocalStroke[] = [];
    let splitPoints = allPointCoordinates;
    if (object.type === 'geoMirror') {
      try {
        const axis = supportingLineFromReference(object.params.axis);
        splitPoints = allPointCoordinates.concat(
          allPointCoordinates.map((point) => reflectPointAcrossLine(point, axis)),
        );
      } catch {
        // The mirror error is already reported by evaluation; keep fallback.
      }
    } else if (object.type === 'geoCentralMirror') {
      try {
        const center = pointFromReference(object.params.center, '对称中心');
        splitPoints = allPointCoordinates.concat(
          allPointCoordinates.map((point): [number, number] => [
            2 * center[0] - point[0],
            2 * center[1] - point[1],
          ]),
        );
      } catch {
        // The mirror error is already reported by evaluation; keep fallback.
      }
    } else if (
      object.type === 'geoRotate' ||
      object.type === 'geoRotationalSymmetry'
    ) {
      try {
        const center = pointFromReference(object.params.center, '旋转中心');
        const angleDeg = numericParam(object, 'angleDeg', 90);
        splitPoints = allPointCoordinates.concat(
          allPointCoordinates.map((point) =>
            rotateLocalPoint(point, center, angleDeg),
          ),
        );
      } catch {
        // The rotation error is already reported by evaluation; keep fallback.
      }
    }
    for (const stroke of canonical) {
      const pieces = UNSPLITTABLE_TYPES.has(object.type)
        ? [stroke]
        : splitStrokeAtPoints(stroke, splitPoints);
      for (const piece of pieces) {
        renderStrokes.push({ ...piece, id: renderStrokes.length });
      }
    }
    renderStrokesById.set(object.id, renderStrokes);
  }

  if (includeGuides) emitPlaneGuides(buffer, frame, plane.id === activePlaneId);

  let strokeCount = 0;
  for (const object of plane.objects) {
    const strokes = renderStrokesById.get(object.id) ?? [];
    for (const stroke of strokes) {
      if (stroke.points.length < 2) continue;
      emitStroke(buffer, frame, plane, object, stroke, pickSegments, undefined, undefined, includeGuides);
      strokeCount += 1;
    }
  }

  return {
    evaluation: { plane, frame, strokesById, renderStrokesById, pointCoordsById, analyticById },
    strokeCount,
  };
}

export function evaluateEditorDocument(
  buffer: GeometryBuffer,
  document: EditorDocument,
  options: EditorEvaluateOptions,
): EvaluatedDocument {
  buffer.reset();
  const includeGuides = options.includeGuides !== false;
  const errors: string[] = [];
  const timeline = evaluateTimeline(document, options.timelineTime ?? 0);
  if (!timeline.ok) {
    errors.push(`时间程序：${timeline.error ?? '存在错误。'}`);
  }
  const pickSegments: PickSegment[] = [];
  const planes =
    options.mode === '2d'
      ? document.planes.filter((plane) => plane.id === options.activePlaneId)
      : document.planes;
  // Intersection lines depend on two planes, so resolve them from the full
  // document once; 2D mode still renders only the active plane below.
  const planeIntersectionSegments = computePlaneIntersectionSegments(document);
  const planeEvaluations = new Map<string, PlaneEvaluation>();
  let strokeCount = 0;

  for (const plane of planes) {
    const { evaluation, strokeCount: planeStrokeCount } = evaluatePlane(
      plane,
      buffer,
      pickSegments,
      errors,
      options.activePlaneId,
      includeGuides,
      planeIntersectionSegments,
      timeline,
    );
    planeEvaluations.set(plane.id, evaluation);
    strokeCount += planeStrokeCount;
  }

  // Selection outline is an additive cyan overlay, not part of picking.
  for (const selected of options.selectedStrokes) {
    const evaluation = planeEvaluations.get(selected.planeId);
    if (!evaluation) continue;
    const strokes = evaluation.renderStrokesById.get(selected.objectId);
    const stroke = strokes?.find((candidate) => candidate.id === selected.strokeId);
    if (!stroke) continue;
    const object = evaluation.plane.objects.find(
      (candidate) => candidate.id === selected.objectId,
    );
    if (!object) continue;
    emitStroke(
      buffer,
      evaluation.frame,
      evaluation.plane,
      object,
      stroke,
      null,
      colorToEmission('#48d7ff', 1),
      Math.max(1.4, object.style.width + 1.1),
      includeGuides,
    );
  }

  const planeData = new Map<string, EvaluatedPlane>();
  for (const [planeId, evaluation] of planeEvaluations) {
      planeData.set(planeId, {
      frame: evaluation.frame,
      strokesByObject: evaluation.strokesById,
      renderStrokesByObject: evaluation.renderStrokesById,
      pointCoordsByObject: evaluation.pointCoordsById,
      analyticByObject: evaluation.analyticById,
    });
  }

  return {
    pickSegments,
    strokeCount,
    lineSegments: buffer.lineSegmentCount,
    glowLineSegments: buffer.glowLineSegmentCount,
    errors,
    planeData,
  };
}
