import { compileExpression } from './expression';
import type { TimelineEnvironment } from './timeline';
import type { EditorObject, LocalPoint, LocalStroke, ObjectType } from './model';

const TAU = Math.PI * 2;
const DEG_TO_RAD = Math.PI / 180;

function numberParam(object: EditorObject, key: string, fallback: number): number {
  const value = object.params[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function stringParam(object: EditorObject, key: string, fallback: string): string {
  const value = object.params[key];
  return typeof value === 'string' ? value : fallback;
}

function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function circlePolyline(
  cx: number,
  cy: number,
  radius: number,
  segments: number,
  rotationRad = 0,
): LocalPoint[] {
  const count = clampInt(segments, 3, 16384);
  const points: LocalPoint[] = [];
  for (let i = 0; i < count; i++) {
    const angle = rotationRad + (i / count) * TAU;
    points.push([cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius]);
  }
  return points;
}

function lineStroke(id: number, points: LocalPoint[], closed = false): LocalStroke {
  return { id, points, closed };
}

function pushEdge(
  strokes: LocalStroke[],
  id: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): void {
  strokes.push({
    id,
    closed: false,
    points: [
      [x1, y1],
      [x2, y2],
    ],
  });
}

function rotatePoint(x: number, y: number, rotationRad: number): [number, number] {
  const c = Math.cos(rotationRad);
  const s = Math.sin(rotationRad);
  return [x * c - y * s, x * s + y * c];
}

/** Automatic circle-like tessellation based on a chord-error budget. */
function autoCurveSegments(radius: number, multiplier = 1): number {
  const r = Math.max(1e-6, Math.abs(radius));
  const error = 1e-4;
  const ratio = Math.min(0.999999999, Math.max(0, 1 - error / r));
  const angle = Math.acos(ratio);
  const count = angle <= 1e-12 ? 64 : Math.ceil(Math.PI / angle);
  return Math.max(24, Math.min(2048, Math.ceil(count * multiplier)));
}

function heartRadius(theta: number): number {
  const sinTheta = Math.sin(theta);
  return 2 - 2 * sinTheta + (sinTheta * Math.sqrt(Math.abs(Math.cos(theta)))) / (sinTheta + 1.4);
}

function primitiveStrokes(
  object: EditorObject,
  timeline?: TimelineEnvironment,
): LocalStroke[] {
  const type = object.type;
  switch (type) {
    case 'line': {
      return [
        lineStroke(0, [
          [numberParam(object, 'x1', -1.8), numberParam(object, 'y1', 0)],
          [numberParam(object, 'x2', 1.8), numberParam(object, 'y2', 0)],
        ]),
      ];
    }
    case 'guide': {
      return [
        lineStroke(0, [
          [numberParam(object, 'x1', -1.8), numberParam(object, 'y1', 0)],
          [numberParam(object, 'x2', 1.8), numberParam(object, 'y2', 0)],
        ]),
      ];
    }
    case 'circle': {
      const radius = Math.max(0.001, numberParam(object, 'radius', 1.35));
      return [
        lineStroke(
          0,
          circlePolyline(
            numberParam(object, 'cx', 0),
            numberParam(object, 'cy', 0),
            radius,
            autoCurveSegments(radius),
          ),
          true,
        ),
      ];
    }
    case 'ellipse': {
      const cx = numberParam(object, 'cx', 0);
      const cy = numberParam(object, 'cy', 0);
      const rx = Math.max(0.001, numberParam(object, 'rx', 1.35));
      const ry = Math.max(0.001, numberParam(object, 'ry', 0.82));
      const rotation = numberParam(object, 'rotationDeg', 0) * DEG_TO_RAD;
      const segments = autoCurveSegments(Math.max(rx, ry), 1);
      const points: LocalPoint[] = [];
      for (let i = 0; i < segments; i++) {
        const angle = (i / segments) * TAU;
        const [x, y] = rotatePoint(Math.cos(angle) * rx, Math.sin(angle) * ry, rotation);
        points.push([cx + x, cy + y]);
      }
      return [lineStroke(0, points, true)];
    }
    case 'arc': {
      const cx = numberParam(object, 'cx', 0);
      const cy = numberParam(object, 'cy', 0);
      const radius = Math.max(0.001, numberParam(object, 'radius', 1.2));
      const start = numberParam(object, 'startDeg', 20);
      const end = numberParam(object, 'endDeg', 200);
      const span = Math.abs(end - start);
      const count = Math.max(
        4,
        Math.min(4096, Math.ceil((span / 360) * autoCurveSegments(radius))),
      );
      const points: LocalPoint[] = [];
      for (let i = 0; i <= count; i++) {
        const angle = (start + ((end - start) * i) / count) * DEG_TO_RAD;
        points.push([cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius]);
      }
      return [lineStroke(0, points)];
    }
    case 'rectangle': {
      const cx = numberParam(object, 'cx', 0);
      const cy = numberParam(object, 'cy', 0);
      const width = numberParam(object, 'width', 2);
      const height = numberParam(object, 'height', 1.2);
      const rotation = numberParam(object, 'rotationDeg', 0) * DEG_TO_RAD;
      const corners: Array<[number, number]> = [
        [-width / 2, -height / 2],
        [width / 2, -height / 2],
        [width / 2, height / 2],
        [-width / 2, height / 2],
      ].map(([x, y]) => {
        const [rx, ry] = rotatePoint(x, y, rotation);
        return [cx + rx, cy + ry];
      });
      const strokes: LocalStroke[] = [];
      for (let i = 0; i < 4; i++) {
        const a = corners[i];
        const b = corners[(i + 1) % 4];
        pushEdge(strokes, i, a[0], a[1], b[0], b[1]);
      }
      return strokes;
    }
    case 'polygon': {
      const cx = numberParam(object, 'cx', 0);
      const cy = numberParam(object, 'cy', 0);
      const radius = Math.max(0.001, numberParam(object, 'radius', 1.15));
      const sides = clampInt(numberParam(object, 'sides', 6), 3, 128);
      const rotation = numberParam(object, 'rotationDeg', 0) * DEG_TO_RAD;
      const vertices: Array<[number, number]> = [];
      for (let i = 0; i < sides; i++) {
        const angle = rotation + (i / sides) * TAU;
        vertices.push([cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius]);
      }
      const strokes: LocalStroke[] = [];
      for (let i = 0; i < sides; i++) {
        const a = vertices[i];
        const b = vertices[(i + 1) % sides];
        pushEdge(strokes, i, a[0], a[1], b[0], b[1]);
      }
      return strokes;
    }
    case 'star': {
      const cx = numberParam(object, 'cx', 0);
      const cy = numberParam(object, 'cy', 0);
      const outer = Math.max(0.001, numberParam(object, 'outerRadius', 1.35));
      const inner = Math.max(0, numberParam(object, 'innerRadius', 0.56));
      const points = clampInt(numberParam(object, 'points', 6), 3, 128);
      const rotation = numberParam(object, 'rotationDeg', 0) * DEG_TO_RAD;
      const outerVertices: Array<[number, number]> = [];
      const innerVertices: Array<[number, number]> = [];
      for (let i = 0; i < points; i++) {
        const outerAngle = rotation + (i / points) * TAU;
        const innerAngle = outerAngle + Math.PI / points;
        outerVertices.push([
          cx + Math.cos(outerAngle) * outer,
          cy + Math.sin(outerAngle) * outer,
        ]);
        innerVertices.push([
          cx + Math.cos(innerAngle) * inner,
          cy + Math.sin(innerAngle) * inner,
        ]);
      }
      const strokes: LocalStroke[] = [];
      for (let i = 0; i < points; i++) {
        const outerA = outerVertices[i];
        const innerA = innerVertices[i];
        const outerB = outerVertices[(i + 1) % points];
        pushEdge(strokes, i * 2, outerA[0], outerA[1], innerA[0], innerA[1]);
        pushEdge(strokes, i * 2 + 1, innerA[0], innerA[1], outerB[0], outerB[1]);
      }
      return strokes;
    }
    case 'starPolygon': {
      const cx = numberParam(object, 'cx', 0);
      const cy = numberParam(object, 'cy', 0);
      const radius = Math.max(0.001, numberParam(object, 'radius', 1.3));
      const points = clampInt(numberParam(object, 'points', 12), 3, 128);
      const step = clampInt(numberParam(object, 'step', 5), 1, 63);
      const rotation = numberParam(object, 'rotationDeg', 0) * DEG_TO_RAD;
      const vertices: Array<[number, number]> = [];
      for (let i = 0; i < points; i++) {
        const angle = rotation + (i / points) * TAU;
        vertices.push([cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius]);
      }
      const strokes: LocalStroke[] = [];
      for (let i = 0; i < points; i++) {
        const a = vertices[i];
        const b = vertices[(i + step) % points];
        pushEdge(strokes, i, a[0], a[1], b[0], b[1]);
      }
      return strokes;
    }
    case 'point': {
      return [
        lineStroke(
          0,
          circlePolyline(
            numberParam(object, 'x', 0.5),
            numberParam(object, 'y', 0.5),
            Math.max(0.001, numberParam(object, 'radius', 0.02)),
            20,
          ),
          true,
        ),
      ];
    }
    case 'rose': {
      const cx = numberParam(object, 'cx', 0);
      const cy = numberParam(object, 'cy', 0);
      const radius = Math.max(0.001, numberParam(object, 'radius', 1.3));
      const petals = Math.max(1, numberParam(object, 'petals', 5));
      const rotation = numberParam(object, 'rotationDeg', 0) * DEG_TO_RAD;
      const segments = clampInt(numberParam(object, 'segments', 720), 16, 8192);
      const points: LocalPoint[] = [];
      for (let i = 0; i < segments; i++) {
        const theta = (i / segments) * TAU;
        const r = radius * Math.cos(petals * theta);
        const angle = theta + rotation;
        points.push([cx + Math.cos(angle) * r, cy + Math.sin(angle) * r]);
      }
      return [lineStroke(0, points, true)];
    }
    case 'spiral': {
      const cx = numberParam(object, 'cx', 0);
      const cy = numberParam(object, 'cy', 0);
      const r0 = numberParam(object, 'r0', 0.08);
      const r1 = numberParam(object, 'r1', 1.45);
      const turns = Math.max(0.01, numberParam(object, 'turns', 4.5));
      const rotation = numberParam(object, 'rotationDeg', 0) * DEG_TO_RAD;
      const segments = clampInt(numberParam(object, 'segments', 900), 8, 16384);
      const points: LocalPoint[] = [];
      for (let i = 0; i <= segments; i++) {
        const u = i / segments;
        const angle = rotation + u * turns * TAU;
        const r = r0 + (r1 - r0) * u;
        points.push([cx + Math.cos(angle) * r, cy + Math.sin(angle) * r]);
      }
      return [lineStroke(0, points)];
    }
    case 'lissajous': {
      const cx = numberParam(object, 'cx', 0);
      const cy = numberParam(object, 'cy', 0);
      const ax = numberParam(object, 'ax', 1.25);
      const ay = numberParam(object, 'ay', 1.0);
      const a = numberParam(object, 'a', 3);
      const b = numberParam(object, 'b', 2);
      const delta = numberParam(object, 'deltaDeg', 90) * DEG_TO_RAD;
      const segments = clampInt(numberParam(object, 'segments', 900), 16, 8192);
      const points: LocalPoint[] = [];
      for (let i = 0; i < segments; i++) {
        const t = (i / segments) * TAU;
        points.push([cx + ax * Math.sin(a * t + delta), cy + ay * Math.sin(b * t)]);
      }
      return [lineStroke(0, points, true)];
    }
    case 'heart': {
      const cx = numberParam(object, 'cx', 0);
      const cy = numberParam(object, 'cy', 0);
      const scale = Math.max(0.001, numberParam(object, 'scale', 0.44));
      const rotation = numberParam(object, 'rotationDeg', 0) * DEG_TO_RAD;
      const segments = clampInt(numberParam(object, 'segments', 512), 16, 4096);
      const points: LocalPoint[] = [];
      for (let i = 0; i < segments; i++) {
        const theta = (i / segments) * TAU;
        const r = heartRadius(theta);
        const [rx, ry] = rotatePoint(r * Math.cos(theta), r * Math.sin(theta), rotation);
        points.push([cx + rx * scale, cy + (ry + 1.6795) * scale]);
      }
      return [lineStroke(0, points, true)];
    }
    case 'wave': {
      const cx = numberParam(object, 'cx', 0);
      const cy = numberParam(object, 'cy', 0);
      const width = numberParam(object, 'width', 3.2);
      const amplitude = numberParam(object, 'amplitude', 0.42);
      const frequency = numberParam(object, 'frequency', 2.2);
      const phase = numberParam(object, 'phaseDeg', 0) * DEG_TO_RAD;
      const segments = clampInt(numberParam(object, 'segments', 420), 8, 8192);
      const points: LocalPoint[] = [];
      for (let i = 0; i <= segments; i++) {
        const u = i / segments;
        const x = (u - 0.5) * width;
        points.push([cx + x, cy + amplitude * Math.sin(frequency * x + phase)]);
      }
      return [lineStroke(0, points)];
    }
    case 'parametric': {
      const cx = numberParam(object, 'cx', 0);
      const cy = numberParam(object, 'cy', 0);
      const scale = numberParam(object, 'scale', 1);
      const t0 = numberParam(object, 't0', 0);
      const t1 = numberParam(object, 't1', TAU);
      const segments = clampInt(numberParam(object, 'segments', 720), 8, 16384);
      const xFn = compileExpression(stringParam(object, 'xExpr', 'cos(t)'));
      const yFn = compileExpression(stringParam(object, 'yExpr', 'sin(t)'));
      const env = {
        ...numericEnvironment(object),
        ...(timeline?.variables ?? {}),
        ...(timeline ? { time: timeline.time } : {}),
      };
      const points: LocalPoint[] = [];
      for (let i = 0; i <= segments; i++) {
        const t = t0 + ((t1 - t0) * i) / segments;
        const x = xFn({ ...env, t });
        const y = yFn({ ...env, t });
        if (Number.isFinite(x) && Number.isFinite(y)) {
          points.push([cx + x * scale, cy + y * scale]);
        }
      }
      if (points.length < 2) {
        throw new Error(`${object.name}: 参数方程没有产生足够的有效点。`);
      }
      return [lineStroke(0, points)];
    }
    case 'polar': {
      const cx = numberParam(object, 'cx', 0);
      const cy = numberParam(object, 'cy', 0);
      const scale = numberParam(object, 'scale', 1);
      const t0 = numberParam(object, 't0', 0);
      const t1 = numberParam(object, 't1', TAU);
      const segments = clampInt(numberParam(object, 'segments', 720), 8, 16384);
      const rFn = compileExpression(stringParam(object, 'rExpr', '1'));
      const env = {
        ...numericEnvironment(object),
        ...(timeline?.variables ?? {}),
        ...(timeline ? { time: timeline.time } : {}),
      };
      const points: LocalPoint[] = [];
      for (let i = 0; i <= segments; i++) {
        const t = t0 + ((t1 - t0) * i) / segments;
        const r = rFn({ ...env, t });
        if (!Number.isFinite(r)) continue;
        points.push([cx + Math.cos(t) * r * scale, cy + Math.sin(t) * r * scale]);
      }
      if (points.length < 2) {
        throw new Error(`${object.name}: 极坐标曲线没有产生足够的有效点。`);
      }
      return [lineStroke(0, points)];
    }
    default:
      return [];
  }
}

function numericEnvironment(object: EditorObject): Record<string, number> {
  const env: Record<string, number> = {};
  for (const [key, value] of Object.entries(object.params)) {
    if (typeof value === 'number' && Number.isFinite(value)) env[key] = value;
  }
  return env;
}

export function buildPrimitiveStrokes(
  object: EditorObject,
  timeline?: TimelineEnvironment,
): LocalStroke[] {
  const derived: ObjectType[] = [
    'curvePoint',
    'intersectionPoint',
    'pointChain',
    'vertexPoint',
    'intersections',
    'connect',
  ];
  if (derived.includes(object.type)) return [];
  return primitiveStrokes(object, timeline);
}

export function markerStrokes(points: Array<[number, number]>, radius: number): LocalStroke[] {
  const strokes: LocalStroke[] = [];
  const safeRadius = Math.max(0.001, radius);
  for (let index = 0; index < points.length; index++) {
    const point = points[index];
    strokes.push(
      lineStroke(index, circlePolyline(point[0], point[1], safeRadius, 18), true),
    );
  }
  return strokes;
}

function strokeSegments(stroke: LocalStroke): Array<[[number, number], [number, number]]> {
  const segments: Array<[[number, number], [number, number]]> = [];
  const count = stroke.points.length;
  if (count < 2) return segments;
  for (let i = 0; i + 1 < count; i++) {
    segments.push([
      [stroke.points[i][0], stroke.points[i][1]],
      [stroke.points[i + 1][0], stroke.points[i + 1][1]],
    ]);
  }
  if (stroke.closed) {
    segments.push([
      [stroke.points[count - 1][0], stroke.points[count - 1][1]],
      [stroke.points[0][0], stroke.points[0][1]],
    ]);
  }
  return segments;
}

/**
 * Polyline/polyline intersection. The result is in the same local coordinate
 * system as the two input stroke sets. This is deliberately sampled rather
 * than type-specific, so it works for expression curves, clipped strokes,
 * imported polylines and future Fourier paths alike.
 */
export function computeIntersectionPoints(
  aStrokes: LocalStroke[],
  bStrokes: LocalStroke[],
): Array<[number, number]> {
  const segmentsA = aStrokes.flatMap(strokeSegments);
  const segmentsB = bStrokes.flatMap(strokeSegments);
  const points: Array<[number, number]> = [];
  const epsilon = 1e-8;
  const dedupeDistance = 2e-4;

  for (const [a0, a1] of segmentsA) {
    const rX = a1[0] - a0[0];
    const rY = a1[1] - a0[1];
    for (const [b0, b1] of segmentsB) {
      const sX = b1[0] - b0[0];
      const sY = b1[1] - b0[1];
      const denom = rX * sY - rY * sX;
      if (Math.abs(denom) < epsilon) continue;
      const qX = b0[0] - a0[0];
      const qY = b0[1] - a0[1];
      const t = (qX * sY - qY * sX) / denom;
      const u = (qX * rY - qY * rX) / denom;
      if (t < -1e-6 || t > 1 + 1e-6 || u < -1e-6 || u > 1 + 1e-6) continue;
      const x = a0[0] + t * rX;
      const y = a0[1] + t * rY;
      if (
        points.some(
          (existing) =>
            Math.hypot(existing[0] - x, existing[1] - y) < dedupeDistance,
        )
      ) {
        continue;
      }
      points.push([x, y]);
      if (points.length >= 512) return points;
    }
  }
  return points;
}

export function buildConnectStrokes(
  points: Array<[number, number]>,
  mode: string,
  step: number,
): LocalStroke[] {
  if (points.length < 2) return [];
  const strokes: LocalStroke[] = [];
  if (mode === 'star') {
    const n = points.length;
    const stride = ((Math.round(step) % n) + n) % n || 1;
    for (let i = 0; i < n; i++) {
      const a = points[i];
      const b = points[(i + stride) % n];
      pushEdge(strokes, i, a[0], a[1], b[0], b[1]);
    }
    return strokes;
  }
  if (mode === 'fan') {
    const anchor = points[0];
    for (let i = 1; i < points.length; i++) {
      const point = points[i];
      pushEdge(strokes, i - 1, anchor[0], anchor[1], point[0], point[1]);
    }
    return strokes;
  }
  if (mode === 'web') {
    let id = 0;
    const limit = Math.min(points.length, 48);
    for (let i = 0; i < limit; i++) {
      for (let j = i + 1; j < limit; j++) {
        const a = points[i];
        const b = points[j];
        pushEdge(strokes, id, a[0], a[1], b[0], b[1]);
        id += 1;
        if (id >= 400) return strokes;
      }
    }
    return strokes;
  }
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    pushEdge(strokes, i, a[0], a[1], b[0], b[1]);
  }
  return strokes;
}

export function pointAtStrokeFraction(
  stroke: LocalStroke,
  fraction: number,
): [number, number] | null {
  const segments = strokeSegments(stroke);
  if (segments.length === 0) return null;
  const lengths = segments.map(([a, b]) => Math.hypot(b[0] - a[0], b[1] - a[1]));
  const total = lengths.reduce((sum, length) => sum + length, 0);
  if (total <= 1e-12) return null;
  let remaining = Math.max(0, Math.min(1, fraction)) * total;
  for (let index = 0; index < segments.length; index++) {
    const length = lengths[index];
    if (remaining <= length || index === segments.length - 1) {
      const localT = length <= 1e-12 ? 0 : Math.max(0, Math.min(1, remaining / length));
      const [a, b] = segments[index];
      return [a[0] + (b[0] - a[0]) * localT, a[1] + (b[1] - a[1]) * localT];
    }
    remaining -= length;
  }
  return null;
}

export function nearestStrokeFraction(
  stroke: LocalStroke,
  x: number,
  y: number,
): { t: number; distance: number } | null {
  const segments = strokeSegments(stroke);
  if (segments.length === 0) return null;
  const lengths = segments.map(([a, b]) => Math.hypot(b[0] - a[0], b[1] - a[1]));
  const total = lengths.reduce((sum, length) => sum + length, 0);
  if (total <= 1e-12) return null;
  let best: { t: number; distance: number } | null = null;
  let cumulative = 0;
  for (let index = 0; index < segments.length; index++) {
    const [a, b] = segments[index];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const denom = Math.max(dx * dx + dy * dy, 1e-12);
    const localT = Math.max(
      0,
      Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / denom),
    );
    const px = a[0] + dx * localT;
    const py = a[1] + dy * localT;
    const distance = Math.hypot(x - px, y - py);
    if (!best || distance < best.distance) {
      best = {
        t: (cumulative + lengths[index] * localT) / total,
        distance,
      };
    }
    cumulative += lengths[index];
  }
  return best;
}

function pathMetrics(stroke: LocalStroke): {
  segments: Array<[[number, number], [number, number]]>;
  lengths: number[];
  total: number;
} {
  const segments = strokeSegments(stroke);
  const lengths = segments.map(([a, b]) => Math.hypot(b[0] - a[0], b[1] - a[1]));
  return {
    segments,
    lengths,
    total: lengths.reduce((sum, length) => sum + length, 0),
  };
}

function extractPath(
  stroke: LocalStroke,
  startFraction: number,
  endFraction: number,
): Array<[number, number]> {
  const metrics = pathMetrics(stroke);
  if (metrics.total <= 1e-12 || endFraction <= startFraction + 1e-9) return [];
  const points: Array<[number, number]> = [];
  const append = (point: [number, number]): void => {
    const previous = points[points.length - 1];
    if (!previous || Math.hypot(previous[0] - point[0], previous[1] - point[1]) > 1e-6) {
      points.push(point);
    }
  };
  let cumulative = 0;
  for (let index = 0; index < metrics.segments.length; index++) {
    const length = metrics.lengths[index];
    const segmentStart = cumulative / metrics.total;
    cumulative += length;
    const segmentEnd = cumulative / metrics.total;
    const low = Math.max(startFraction, segmentStart);
    const high = Math.min(endFraction, segmentEnd);
    if (high - low <= 1e-9) continue;
    const [a, b] = metrics.segments[index];
    const span = Math.max(1e-12, segmentEnd - segmentStart);
    const localLow = Math.max(0, Math.min(1, (low - segmentStart) / span));
    const localHigh = Math.max(0, Math.min(1, (high - segmentStart) / span));
    append([a[0] + (b[0] - a[0]) * localLow, a[1] + (b[1] - a[1]) * localLow]);
    append([a[0] + (b[0] - a[0]) * localHigh, a[1] + (b[1] - a[1]) * localHigh]);
  }
  return points;
}

/**
 * Splits a logical stroke at point-like coordinates lying on it. Each returned
 * stroke gets a temporary id that the caller can renumber. If there are not
 * enough interior breakpoints (e.g. a closed circle with one point), the
 * original stroke is returned unchanged.
 */
export function splitStrokeAtPoints(
  stroke: LocalStroke,
  points: Array<[number, number]>,
  tolerance = 0.003,
): LocalStroke[] {
  if (stroke.points.length < 2) return [stroke];
  const breakFractions: number[] = [];
  for (const point of points) {
    const nearest = nearestStrokeFraction(stroke, point[0], point[1]);
    if (!nearest || nearest.distance > tolerance) continue;
    if (stroke.closed) {
      if (nearest.t > 1e-4 && nearest.t < 1 - 1e-4) breakFractions.push(nearest.t);
    } else if (nearest.t > 1e-4 && nearest.t < 1 - 1e-4) {
      breakFractions.push(nearest.t);
    }
  }
  const sorted = [...new Set(breakFractions)].sort((a, b) => a - b);
  const breaks = sorted.filter(
    (value, index) => index === 0 || value - sorted[index - 1] > 1e-4,
  );
  if (stroke.closed) {
    if (breaks.length < 2) return [stroke];
    const chunks: LocalStroke[] = [];
    for (let index = 0; index < breaks.length; index++) {
      const start = breaks[index];
      const end =
        index + 1 < breaks.length ? breaks[index + 1] : breaks[0] + 1;
      let path: Array<[number, number]>;
      if (end <= 1) {
        path = extractPath(stroke, start, end);
      } else {
        const first = extractPath(stroke, start, 1);
        const second = extractPath(stroke, 0, end - 1);
        path = [...first];
        for (const point of second) {
          const previous = path[path.length - 1];
          if (
            !previous ||
            Math.hypot(previous[0] - point[0], previous[1] - point[1]) > 1e-6
          ) {
            path.push(point);
          }
        }
      }
      if (path.length >= 2) chunks.push({ id: 0, points: path, closed: false });
    }
    return chunks.length >= 2 ? chunks : [stroke];
  }
  if (breaks.length === 0) return [stroke];
  const boundaries = [0, ...breaks, 1];
  const chunks: LocalStroke[] = [];
  for (let index = 1; index < boundaries.length; index++) {
    const path = extractPath(stroke, boundaries[index - 1], boundaries[index]);
    if (path.length >= 2) chunks.push({ id: 0, points: path, closed: false });
  }
  return chunks.length >= 2 ? chunks : [stroke];
}
