export interface CircleDef {
  x: number;
  y: number;
  r: number;
}

export interface CircleArcConstraint extends CircleDef {
  /** Keep the parts of the source circle that are inside/outside this circle. */
  inside: boolean;
}

export interface ArcInterval {
  /** Radians; `end` may be greater than 2π on the wrap-around interval. */
  start: number;
  end: number;
}

const TAU = Math.PI * 2;

export function normalizeAngle(angle: number): number {
  const wrapped = angle % TAU;
  return wrapped < 0 ? wrapped + TAU : wrapped;
}

/**
 * Exact angular intervals of circle A that satisfy every circular
 * inside/outside constraint. Endpoints occur only where A intersects a
 * constraint circle, so the result is not affected by sample density.
 */
export function circleArcIntervals(
  cx: number,
  cy: number,
  radius: number,
  constraints: readonly CircleArcConstraint[],
): ArcInterval[] {
  const critical: number[] = [];
  for (const constraint of constraints) {
    const dx = constraint.x - cx;
    const dy = constraint.y - cy;
    const distance = Math.hypot(dx, dy);
    if (distance < 1e-9) continue;
    if (
      distance > radius + constraint.r + 1e-9 ||
      distance < Math.abs(radius - constraint.r) - 1e-9
    ) {
      continue;
    }
    const cosine =
      (distance * distance + radius * radius - constraint.r * constraint.r) /
      (2 * distance * radius);
    if (cosine <= -1 || cosine >= 1) continue;
    const direction = Math.atan2(dy, dx);
    const spread = Math.acos(cosine);
    critical.push(normalizeAngle(direction - spread), normalizeAngle(direction + spread));
  }

  const satisfies = (angle: number): boolean => {
    const x = cx + Math.cos(angle) * radius;
    const y = cy + Math.sin(angle) * radius;
    for (const constraint of constraints) {
      const distanceSquared =
        (x - constraint.x) * (x - constraint.x) +
        (y - constraint.y) * (y - constraint.y);
      const isInside = distanceSquared <= constraint.r * constraint.r + 1e-7;
      if (isInside !== constraint.inside) return false;
    }
    return true;
  };

  if (critical.length === 0) {
    return satisfies(0) ? [{ start: 0, end: TAU }] : [];
  }

  critical.sort((a, b) => a - b);
  const unique: number[] = [];
  for (const angle of critical) {
    if (unique.length === 0 || Math.abs(angle - unique[unique.length - 1]) > 1e-7) {
      unique.push(angle);
    }
  }

  const intervals: ArcInterval[] = [];
  for (let i = 0; i < unique.length; i++) {
    const start = unique[i];
    const end = i + 1 < unique.length ? unique[i + 1] : unique[0] + TAU;
    if (end - start < 1e-7) continue;
    if (satisfies((start + end) * 0.5)) {
      intervals.push({ start, end });
    }
  }
  return intervals;
}

export interface Segment2 {
  ax: number;
  ay: number;
  bx: number;
  by: number;
}

/**
 * Sample a circle and return contiguous runs that satisfy a point predicate.
 * Used for regions that are not circles (e.g. clipping a circular arc against
 * a polar heart region with holes).
 */
export function sampleCircleByPredicate(
  cx: number,
  cy: number,
  radius: number,
  steps: number,
  predicate: (x: number, y: number) => boolean,
): Segment2[] {
  const segments: Segment2[] = [];
  const step = TAU / steps;
  let previousAngle = 0;
  let previousX = cx + radius;
  let previousY = cy;
  let previousInside = predicate(previousX, previousY);

  for (let i = 1; i <= steps; i++) {
    const angle = step * i;
    const x = cx + Math.cos(angle) * radius;
    const y = cy + Math.sin(angle) * radius;
    const inside = predicate(x, y);
    const midX = cx + Math.cos((previousAngle + angle) * 0.5) * radius;
    const midY = cy + Math.sin((previousAngle + angle) * 0.5) * radius;
    if (previousInside || inside || predicate(midX, midY)) {
      segments.push({ ax: previousX, ay: previousY, bx: x, by: y });
    }
    previousAngle = angle;
    previousX = x;
    previousY = y;
    previousInside = inside;
  }
  return segments;
}
