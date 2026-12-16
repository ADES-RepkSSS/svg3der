import type { PickSegment } from './model';

export interface PickHit {
  planeId: string;
  objectId: string;
  strokeId: number;
  distance: number;
}

export interface NearbyObject {
  planeId: string;
  objectId: string;
  distance: number;
}

export interface ClosestSegmentPoint {
  planeId: string;
  objectId: string;
  strokeId: number;
  distance: number;
  x: number;
  y: number;
  z: number;
}

export function projectPoint(
  viewProj: Float32Array,
  x: number,
  y: number,
  z: number,
  width: number,
  height: number,
): [number, number] | null {
  const clipX = viewProj[0] * x + viewProj[4] * y + viewProj[8] * z + viewProj[12];
  const clipY = viewProj[1] * x + viewProj[5] * y + viewProj[9] * z + viewProj[13];
  const clipW = viewProj[3] * x + viewProj[7] * y + viewProj[11] * z + viewProj[15];
  if (clipW <= 1e-5) return null;
  const ndcX = clipX / clipW;
  const ndcY = clipY / clipW;
  if (!Number.isFinite(ndcX) || !Number.isFinite(ndcY)) return null;
  return [(ndcX * 0.5 + 0.5) * width, (0.5 - ndcY * 0.5) * height];
}

function segmentParameter(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const denom = Math.max(dx * dx + dy * dy, 1e-8);
  return Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / denom));
}

function pointSegmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const denom = Math.max(dx * dx + dy * dy, 1e-8);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / denom));
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

export function pickStroke(
  segments: PickSegment[],
  viewProj: Float32Array,
  pointerX: number,
  pointerY: number,
  width: number,
  height: number,
  tolerancePx = 7,
): PickHit | null {
  let best: PickHit | null = null;
  let bestDistance = tolerancePx;
  for (const segment of segments) {
    const a = projectPoint(viewProj, segment.ax, segment.ay, segment.az, width, height);
    if (!a) continue;
    const b = projectPoint(viewProj, segment.bx, segment.by, segment.bz, width, height);
    if (!b) continue;
    const distance = pointSegmentDistance(pointerX, pointerY, a[0], a[1], b[0], b[1]);
    if (distance > bestDistance) continue;
    bestDistance = distance;
    best = {
      planeId: segment.planeId,
      objectId: segment.objectId,
      strokeId: segment.strokeId,
      distance,
    };
  }
  return best;
}

export function pickNearbyObjects(
  segments: PickSegment[],
  viewProj: Float32Array,
  pointerX: number,
  pointerY: number,
  width: number,
  height: number,
  tolerancePx = 10,
  maxObjects = 8,
): NearbyObject[] {
  const bestByObject = new Map<string, NearbyObject>();
  for (const segment of segments) {
    const a = projectPoint(viewProj, segment.ax, segment.ay, segment.az, width, height);
    if (!a) continue;
    const b = projectPoint(viewProj, segment.bx, segment.by, segment.bz, width, height);
    if (!b) continue;
    const distance = pointSegmentDistance(pointerX, pointerY, a[0], a[1], b[0], b[1]);
    if (distance > tolerancePx) continue;
    const key = `${segment.planeId}\u0000${segment.objectId}`;
    const previous = bestByObject.get(key);
    if (!previous || distance < previous.distance) {
      bestByObject.set(key, {
        planeId: segment.planeId,
        objectId: segment.objectId,
        distance,
      });
    }
  }
  return [...bestByObject.values()]
    .sort((a, b) => a.distance - b.distance)
    .slice(0, maxObjects);
}

export function pickClosestSegmentPoint(
  segments: PickSegment[],
  viewProj: Float32Array,
  pointerX: number,
  pointerY: number,
  width: number,
  height: number,
  tolerancePx = 12,
): ClosestSegmentPoint | null {
  let best: ClosestSegmentPoint | null = null;
  let bestDistance = tolerancePx;
  for (const segment of segments) {
    const a = projectPoint(viewProj, segment.ax, segment.ay, segment.az, width, height);
    if (!a) continue;
    const b = projectPoint(viewProj, segment.bx, segment.by, segment.bz, width, height);
    if (!b) continue;
    const t = segmentParameter(pointerX, pointerY, a[0], a[1], b[0], b[1]);
    const distance = Math.hypot(
      pointerX - (a[0] + (b[0] - a[0]) * t),
      pointerY - (a[1] + (b[1] - a[1]) * t),
    );
    if (distance > bestDistance) continue;
    bestDistance = distance;
    best = {
      planeId: segment.planeId,
      objectId: segment.objectId,
      strokeId: segment.strokeId,
      distance,
      x: segment.ax + (segment.bx - segment.ax) * t,
      y: segment.ay + (segment.by - segment.ay) * t,
      z: segment.az + (segment.bz - segment.az) * t,
    };
  }
  return best;
}
