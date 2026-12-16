import {
  CircleArcConstraint,
  circleArcIntervals,
  sampleCircleByPredicate,
} from './curves';
import { Frame3, GeometryBuffer, RGBA, frameFromNormal } from './geometry';

export interface HeartSceneOptions {
  phase: number;
}

export interface HeartSceneStats {
  lineSegments: number;
  fillTriangles: number;
  planeCount: number;
  holeCount: number;
}

interface HoleDef {
  x: number;
  y: number;
  r: number;
}

// The polar heart is sampled around its polar origin (the top cleft). This
// scale/offset maps it into the same working area as the main magic scene.
const HEART_SCALE = 0.48;
const HEART_Y_SHIFT = 1.6795 * HEART_SCALE;
const HEART_SEGMENTS = 512;
const TAU = Math.PI * 2;

// The first five holes exist in the static design. The sixth and seventh are
// added when the phase crosses 0.36 and 0.62; every active hole gets its own
// tangent magic-circle subplane.
const HOLES: HoleDef[] = [
  { x: 0, y: 0.02, r: 0.25 },
  { x: -0.42, y: 0.15, r: 0.19 },
  { x: 0.42, y: 0.15, r: 0.19 },
  { x: -0.34, y: -0.24, r: 0.15 },
  { x: 0.34, y: -0.24, r: 0.15 },
  { x: 0, y: 0.43, r: 0.1 },
  { x: 0, y: -0.47, r: 0.14 },
];

const CORE: RGBA = [3.05, 0.82, 0.13, 1];
const BRIGHT: RGBA = [2.25, 0.52, 0.07, 1];
const MID: RGBA = [1.2, 0.25, 0.03, 1];
const DEEP: RGBA = [0.55, 0.11, 0.012, 1];
const FAINT: RGBA = [0.2, 0.045, 0.006, 1];
const RED_ACCENT: RGBA = [1.9, 0.18, 0.02, 1];
const GLOW_CENTER: RGBA = [0.018, 0.0045, 0.0009, 1];
const GLOW_EDGE: RGBA = [0, 0, 0, 1];

function heartBaseRadius(theta: number): number {
  const s = Math.sin(theta);
  const c = Math.cos(theta);
  return 2 - 2 * s + (s * Math.sqrt(Math.abs(c))) / (s + 1.4);
}

function heartRadius(theta: number, phase: number): number {
  const beat = 1 + 0.025 * Math.sin(theta * 2 + phase * TAU * 2);
  return heartBaseRadius(theta) * beat;
}

function heartWorldPoint(theta: number, phase: number): [number, number] {
  const r = heartRadius(theta, phase);
  return [HEART_SCALE * r * Math.cos(theta), HEART_Y_SHIFT + HEART_SCALE * r * Math.sin(theta)];
}

function isInsideHeart(x: number, y: number, phase: number): boolean {
  const localX = x / HEART_SCALE;
  const localY = (y - HEART_Y_SHIFT) / HEART_SCALE;
  const distance = Math.hypot(localX, localY);
  if (distance < 1e-7) return true;
  const theta = Math.atan2(localY, localX);
  return distance < heartRadius(theta, phase) - 0.004;
}

function activeHoles(phase: number): HoleDef[] {
  const count = 5 + (phase > 0.36 ? 1 : 0) + (phase > 0.62 ? 1 : 0);
  return HOLES.slice(0, count);
}

function isInsideAnyHole(x: number, y: number, holes: readonly HoleDef[]): boolean {
  for (const hole of holes) {
    const dx = x - hole.x;
    const dy = y - hole.y;
    if (dx * dx + dy * dy < hole.r * hole.r) return true;
  }
  return false;
}

function addArcInterval(
  out: GeometryBuffer,
  frame: Frame3,
  cx: number,
  cy: number,
  radius: number,
  start: number,
  end: number,
  color: RGBA,
  width: number,
  fullCircleSegments: number,
): void {
  const segments = Math.max(2, Math.ceil(((end - start) / TAU) * fullCircleSegments));
  let previousX = cx + Math.cos(start) * radius;
  let previousY = cy + Math.sin(start) * radius;
  for (let i = 1; i <= segments; i++) {
    const angle = start + ((end - start) * i) / segments;
    const x = cx + Math.cos(angle) * radius;
    const y = cy + Math.sin(angle) * radius;
    out.addPlaneLine(frame, previousX, previousY, x, y, color, width);
    previousX = x;
    previousY = y;
  }
}

function addMiniSigil(
  out: GeometryBuffer,
  frame: Frame3,
  radius: number,
  phase: number,
  accent: RGBA,
  segments: number,
): void {
  out.addPlaneCircle(frame, 0, 0, radius, segments, accent, 1.2, 0);
  out.addPlaneCircle(frame, 0, 0, radius * 0.72, Math.max(16, segments / 2), BRIGHT, 0.8, 0.2);
  out.addPlaneCircle(frame, 0, 0, radius * 0.34, Math.max(12, segments / 4), MID, 0.75, 0);
  // A six-point star nested inside the tangent subplane.
  const starPoints = 6;
  for (let i = 0; i < starPoints; i++) {
    const a0 = phase * 1.6 + (TAU * i) / starPoints;
    const a1 = phase * 1.6 + (TAU * ((i + 2) % starPoints)) / starPoints;
    out.addPlaneLine(
      frame,
      Math.cos(a0) * radius * 0.58,
      Math.sin(a0) * radius * 0.58,
      Math.cos(a1) * radius * 0.58,
      Math.sin(a1) * radius * 0.58,
      BRIGHT,
      0.85,
    );
  }
  for (let i = 0; i < 8; i++) {
    const angle = -phase * 0.8 + (TAU * i) / 8;
    out.addPlaneLine(
      frame,
      Math.cos(angle) * radius * 0.8,
      Math.sin(angle) * radius * 0.8,
      Math.cos(angle) * radius * 0.92,
      Math.sin(angle) * radius * 0.92,
      DEEP,
      0.7,
    );
  }
}

/**
 * Polar heart + dynamic holes + tangent baby planes + circular arc fragments.
 *
 * The scene exercises:
 *  - polar r(θ) heart sampling with a live beat deformation;
 *  - a circle clipped by two other circles (exact angular intervals);
 *  - circles clipped by the heart region minus active holes (point predicate);
 *  - a dynamic number of subplanes, one tangent magic circle per hole.
 */
export function buildHeartScene(out: GeometryBuffer, options: HeartSceneOptions): HeartSceneStats {
  const phase = ((options.phase % 1) + 1) % 1;
  const spin = phase * TAU;
  const main = frameFromNormal(0, 0, 0, 0, 0, 1);
  const holes = activeHoles(phase);
  out.reset();

  const core = [0, HEART_Y_SHIFT] as const;

  // Faint heart volume. Fanning from the polar origin is valid because the
  // heart region is star-shaped about that point.
  let prevX = heartWorldPoint(0, phase)[0];
  let prevY = heartWorldPoint(0, phase)[1];
  const outlinePoints: [number, number][] = [];
  for (let i = 0; i <= HEART_SEGMENTS; i++) {
    const point = heartWorldPoint((TAU * i) / HEART_SEGMENTS, phase);
    if (i > 0) {
      out.addPlaneLine(main, prevX, prevY, point[0], point[1], i % 8 === 0 ? CORE : BRIGHT, i % 8 === 0 ? 2.0 : 1.25);
    }
    outlinePoints.push(point);
    prevX = point[0];
    prevY = point[1];
    if (i > 0) {
      const prev = outlinePoints[i - 1];
      out.addFillTriangle(
        core[0],
        core[1],
        0,
        prev[0],
        prev[1],
        0,
        point[0],
        point[1],
        0,
        GLOW_CENTER,
        GLOW_EDGE,
        GLOW_EDGE,
      );
    }
  }

  // Outer sigil rings around the heart.
  out.addPlaneCircle(main, 0, 0, 1.34, 256, MID, 0.9, spin * 0.025);
  out.addPlaneCircle(main, 0, 0, 1.44, 256, DEEP, 0.85, 0);
  const tickCount = 72;
  for (let i = 0; i < tickCount; i++) {
    const angle = spin * 0.03 + (TAU * i) / tickCount;
    const inner = i % 6 === 0 ? 1.44 : 1.47;
    out.addPlaneLine(
      main,
      Math.cos(angle) * inner,
      Math.sin(angle) * inner,
      Math.cos(angle) * 1.52,
      Math.sin(angle) * 1.52,
      i % 6 === 0 ? BRIGHT : DEEP,
      i % 6 === 0 ? 0.95 : 0.7,
    );
  }

  // Exact arc selection: a whole circle minus two cutting circles. The cutter
  // outlines are intentionally thin and dim so the remaining arcs read clearly.
  const cutterOffset = 0.78 + 0.035 * Math.sin(spin * 1.4);
  const cutterRadius = 0.95;
  const cutterY = -0.12 + 0.05 * Math.sin(spin * 1.1);
  const cutters: CircleArcConstraint[] = [
    { x: -cutterOffset, y: cutterY, r: cutterRadius, inside: false },
    { x: cutterOffset, y: cutterY, r: cutterRadius, inside: false },
  ];
  out.addPlaneCircle(main, -cutterOffset, cutterY, cutterRadius, 160, FAINT, 0.65, 0);
  out.addPlaneCircle(main, cutterOffset, cutterY, cutterRadius, 160, FAINT, 0.65, 0);
  const sourceRadius = 1.62 + 0.03 * Math.sin(spin);
  const arcIntervals = circleArcIntervals(0, 0, sourceRadius, cutters);
  for (const interval of arcIntervals) {
    addArcInterval(out, main, 0, 0, sourceRadius, interval.start, interval.end, CORE, 1.4, 256);
  }

  // Heart-clipped arcs: only the portions of these circles that are inside
  // the heart and outside every currently active hole are kept.
  const clippedCircles: Array<{ x: number; y: number; r: number; color: RGBA; width: number }> = [
    { x: 0, y: 0.02, r: 0.98, color: DEEP, width: 0.7 },
    { x: -0.58 + 0.05 * Math.sin(spin * 1.2), y: 0.2, r: 0.9, color: DEEP, width: 0.7 },
    { x: 0.58 - 0.05 * Math.sin(spin * 1.2), y: 0.2, r: 0.9, color: MID, width: 0.72 },
    { x: 0, y: -0.08, r: 1.18 + 0.025 * Math.sin(spin), color: MID, width: 0.75 },
  ];
  for (const circle of clippedCircles) {
    const segments = sampleCircleByPredicate(
      circle.x,
      circle.y,
      circle.r,
      384,
      (x, y) => isInsideHeart(x, y, phase) && !isInsideAnyHole(x, y, holes),
    );
    for (const segment of segments) {
      out.addPlaneLine(main, segment.ax, segment.ay, segment.bx, segment.by, circle.color, circle.width);
    }
  }

  // Each active hole gets one tangent magic-circle plane. The circle sits
  // inside the hole and touches the hole boundary at the point farthest from
  // the hole center; its direction rolls slowly with phase.
  const planeCenters: [number, number][] = [];
  for (let i = 0; i < holes.length; i++) {
    const hole = holes[i];
    out.addPlaneCircle(main, hole.x, hole.y, hole.r, 128, RED_ACCENT, 1.1, 0);
    // Link the main heart plane to the per-hole subplane.
    const linkTargetX = hole.x;
    const linkTargetY = hole.y;
    out.addPlaneLine(main, 0, 0, linkTargetX, linkTargetY, FAINT, 0.65);

    const direction = spin * 0.55 + i * 1.27;
    const childRadius = hole.r * 0.58;
    const childCenterDistance = hole.r - childRadius;
    const childX = hole.x + Math.cos(direction) * childCenterDistance;
    const childY = hole.y + Math.sin(direction) * childCenterDistance;
    planeCenters.push([childX, childY]);

    const subplane = frameFromNormal(childX, childY, 0.024 + i * 0.006, 0, 0, 1);
    // The hole edge is also present on the child plane, making the tangency
    // relation legible without relying on a constraint solver.
    out.addPlaneCircle(subplane, 0, 0, hole.r, 96, DEEP, 0.65, 0);
    addMiniSigil(out, subplane, childRadius, phase + i * 0.11, i % 2 === 0 ? CORE : BRIGHT, 40);
  }

  // A few inter-plane links between neighboring hole planes.
  for (let i = 0; i + 1 < planeCenters.length; i++) {
    const a = planeCenters[i];
    const b = planeCenters[i + 1];
    out.addPlaneLine(main, a[0], a[1], b[0], b[1], FAINT, 0.55);
  }

  return {
    lineSegments: out.lineSegmentCount,
    fillTriangles: out.fillTriangleCount,
    planeCount: 1 + holes.length,
    holeCount: holes.length,
  };
}
