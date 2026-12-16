import { computeIntersectionPoints } from './constructors';
import type { LocalPoint, LocalStroke } from './model';

export type LineDomain = 'segment' | 'ray' | 'line';

export interface AnalyticLine {
  kind: 'line';
  origin: [number, number];
  /** Unit direction vector. */
  direction: [number, number];
  tMin: number;
  tMax: number;
}

export interface AnalyticCircle {
  kind: 'circle';
  center: [number, number];
  radius: number;
}

export type AnalyticCurve = AnalyticLine | AnalyticCircle;

const EPS = 1e-10;

export function analyticSegment(
  a: readonly [number, number],
  b: readonly [number, number],
): AnalyticLine | null {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length = Math.hypot(dx, dy);
  if (length <= EPS) return null;
  return {
    kind: 'line',
    origin: [a[0], a[1]],
    direction: [dx / length, dy / length],
    tMin: 0,
    tMax: length,
  };
}

export function analyticLineLike(
  origin: readonly [number, number],
  direction: [number, number],
  domain: LineDomain,
  length?: number,
): AnalyticLine | null {
  const norm = Math.hypot(direction[0], direction[1]);
  if (norm <= EPS) return null;
  const unit: [number, number] = [direction[0] / norm, direction[1] / norm];
  if (domain === 'segment') {
    const extent = length ?? 1;
    if (extent <= EPS) return null;
    return {
      kind: 'line',
      origin: [origin[0], origin[1]],
      direction: unit,
      tMin: 0,
      tMax: extent,
    };
  }
  return {
    kind: 'line',
    origin: [origin[0], origin[1]],
    direction: unit,
    tMin: domain === 'ray' ? 0 : Number.NEGATIVE_INFINITY,
    tMax: Number.POSITIVE_INFINITY,
  };
}

export function analyticCircle(
  center: readonly [number, number],
  radius: number,
): AnalyticCircle | null {
  if (!Number.isFinite(radius) || radius <= EPS) return null;
  return { kind: 'circle', center: [center[0], center[1]], radius };
}

function withinDomain(line: AnalyticLine, t: number): boolean {
  return t >= line.tMin - 1e-9 && t <= line.tMax + 1e-9;
}

function lineCircleIntersections(
  line: AnalyticLine,
  circle: AnalyticCircle,
): Array<[number, number]> {
  const ox = line.origin[0] - circle.center[0];
  const oy = line.origin[1] - circle.center[1];
  const dx = line.direction[0];
  const dy = line.direction[1];
  const b = 2 * (ox * dx + oy * dy);
  const c = ox * ox + oy * oy - circle.radius * circle.radius;
  const disc = b * b - 4 * c;
  if (disc < -1e-10) return [];
  const root = Math.sqrt(Math.max(0, disc));
  const values =
    root <= 1e-12 ? [-b / 2] : [(-b - root) / 2, (-b + root) / 2];
  const result: Array<[number, number]> = [];
  for (const t of values) {
    if (!withinDomain(line, t)) continue;
    result.push([line.origin[0] + dx * t, line.origin[1] + dy * t]);
  }
  return result;
}

function lineLineIntersections(
  a: AnalyticLine,
  b: AnalyticLine,
): Array<[number, number]> {
  const ax = a.direction[0];
  const ay = a.direction[1];
  const bx = b.direction[0];
  const by = b.direction[1];
  const cross = ax * by - ay * bx;
  if (Math.abs(cross) <= 1e-12) return [];
  const qx = b.origin[0] - a.origin[0];
  const qy = b.origin[1] - a.origin[1];
  const t = (qx * by - qy * bx) / cross;
  const s = (qx * ay - qy * ax) / cross;
  if (!withinDomain(a, t) || !withinDomain(b, s)) return [];
  return [[a.origin[0] + ax * t, a.origin[1] + ay * t]];
}

function circleCircleIntersections(
  a: AnalyticCircle,
  b: AnalyticCircle,
): Array<[number, number]> {
  const dx = b.center[0] - a.center[0];
  const dy = b.center[1] - a.center[1];
  const d = Math.hypot(dx, dy);
  if (d <= 1e-12) return [];
  if (d > a.radius + b.radius + 1e-9) return [];
  if (d < Math.abs(a.radius - b.radius) - 1e-9) return [];
  const along = (a.radius * a.radius - b.radius * b.radius + d * d) / (2 * d);
  const heightSquared = a.radius * a.radius - along * along;
  if (heightSquared < -1e-8) return [];
  const height = Math.sqrt(Math.max(0, heightSquared));
  const ux = dx / d;
  const uy = dy / d;
  const mx = a.center[0] + ux * along;
  const my = a.center[1] + uy * along;
  if (height <= 1e-11) return [[mx, my]];
  const px = -uy;
  const py = ux;
  return [
    [mx + px * height, my + py * height],
    [mx - px * height, my - py * height],
  ];
}

/** Exact intersections for analytic primitives (line/ray/segment and circles). */
export function intersectAnalytic(
  a: AnalyticCurve,
  b: AnalyticCurve,
): Array<[number, number]> {
  if (a.kind === 'line' && b.kind === 'line') return lineLineIntersections(a, b);
  if (a.kind === 'line' && b.kind === 'circle') return lineCircleIntersections(a, b);
  if (a.kind === 'circle' && b.kind === 'line') return lineCircleIntersections(b, a);
  return circleCircleIntersections(a as AnalyticCircle, b as AnalyticCircle);
}

function dedupePoints(points: Array<[number, number]>): Array<[number, number]> {
  const result: Array<[number, number]> = [];
  for (const point of points) {
    if (
      result.some(
        (existing) =>
          Math.hypot(existing[0] - point[0], existing[1] - point[1]) <= 1e-9,
      )
    ) {
      continue;
    }
    result.push(point);
  }
  return result;
}

export function intersectAnalyticCollections(
  a: AnalyticCurve[],
  b: AnalyticCurve[],
): Array<[number, number]> {
  const points: Array<[number, number]> = [];
  for (const left of a) {
    for (const right of b) {
      points.push(...intersectAnalytic(left, right));
    }
  }
  return dedupePoints(points);
}

/**
 * Prefer analytic intersections when both sides have analytic descriptions;
 * otherwise fall back to high-resolution polyline intersections for sampled
 * curves.
 */
export function intersectCurveObjects(
  analyticA: AnalyticCurve[] | undefined,
  analyticB: AnalyticCurve[] | undefined,
  strokesA: LocalStroke[],
  strokesB: LocalStroke[],
): Array<[number, number]> {
  if (analyticA && analyticB && analyticA.length > 0 && analyticB.length > 0) {
    return intersectAnalyticCollections(analyticA, analyticB);
  }
  return computeIntersectionPoints(strokesA, strokesB);
}

export function reflectAnalytic(
  curve: AnalyticCurve,
  reflect: (point: [number, number]) => [number, number],
): AnalyticCurve {
  if (curve.kind === 'circle') {
    return {
      kind: 'circle',
      center: reflect(curve.center),
      radius: curve.radius,
    };
  }
  const origin = reflect(curve.origin);
  const along = reflect([
    curve.origin[0] + curve.direction[0],
    curve.origin[1] + curve.direction[1],
  ]);
  const dx = along[0] - origin[0];
  const dy = along[1] - origin[1];
  const length = Math.hypot(dx, dy);
  return {
    kind: 'line',
    origin,
    direction:
      length <= 1e-12 ? [curve.direction[0], curve.direction[1]] : [dx / length, dy / length],
    tMin: curve.tMin,
    tMax: curve.tMax,
  };
}

export function reflectPointAcrossLine(
  point: [number, number],
  line: AnalyticLine,
): [number, number] {
  const vx = point[0] - line.origin[0];
  const vy = point[1] - line.origin[1];
  const projection = vx * line.direction[0] + vy * line.direction[1];
  const foot: [number, number] = [
    line.origin[0] + line.direction[0] * projection,
    line.origin[1] + line.direction[1] * projection,
  ];
  return [2 * foot[0] - point[0], 2 * foot[1] - point[1]];
}

export function transformAnalytic(
  curve: AnalyticCurve,
  mapPoint: (point: [number, number]) => [number, number],
  scale = 1,
): AnalyticCurve {
  const absoluteScale = Math.abs(scale);
  if (curve.kind === 'circle') {
    return {
      kind: 'circle',
      center: mapPoint(curve.center),
      radius: curve.radius * absoluteScale,
    };
  }
  const origin = mapPoint(curve.origin);
  const along = mapPoint([
    curve.origin[0] + curve.direction[0],
    curve.origin[1] + curve.direction[1],
  ]);
  const dx = along[0] - origin[0];
  const dy = along[1] - origin[1];
  const length = Math.hypot(dx, dy);
  return {
    kind: 'line',
    origin,
    direction:
      length <= 1e-12 ? [curve.direction[0], curve.direction[1]] : [dx / length, dy / length],
    tMin: curve.tMin * absoluteScale,
    tMax: curve.tMax * absoluteScale,
  };
}

/**
 * Automatic tessellation based on a chord-error budget. The document keeps
 * analytic definitions; only the render mesh uses this polyline approximation.
 */
export function autoCircleSegments(radius: number): number {
  const r = Math.max(1e-6, Math.abs(radius));
  // Absolute local-space chord error; larger geometry gets proportionally more
  // segments automatically, independent of a manually maintained counter.
  const error = 1e-4;
  const ratio = Math.min(0.999999999, Math.max(0, 1 - error / r));
  const angle = Math.acos(ratio);
  const count = angle <= 1e-12 ? 64 : Math.ceil(Math.PI / angle);
  return Math.max(24, Math.min(1024, count));
}

export function sampleCircle(
  center: [number, number],
  radius: number,
): LocalPoint[] {
  const segments = autoCircleSegments(radius);
  const points: LocalPoint[] = [];
  for (let i = 0; i < segments; i++) {
    const angle = (i / segments) * Math.PI * 2;
    points.push([center[0] + Math.cos(angle) * radius, center[1] + Math.sin(angle) * radius]);
  }
  return points;
}
