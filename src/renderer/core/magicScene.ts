import {
  Frame3,
  GeometryBuffer,
  RGBA,
  frameFromNormal,
} from './geometry';

export type ScenePreset = 'standard' | 'stress';

export interface MagicSceneOptions {
  preset?: ScenePreset;
  /**
   * Normalized 0..1 phase. Used both for subtle motion and for changing
   * topology (medallion count, star step, satellite orbits).
   */
  phase?: number;
}

export interface SceneBuildStats {
  lineSegments: number;
  fillTriangles: number;
}

const CORE: RGBA = [3.2, 0.88, 0.13, 1];
const BRIGHT: RGBA = [2.35, 0.55, 0.075, 1];
const MID: RGBA = [1.25, 0.26, 0.03, 1];
const DEEP: RGBA = [0.52, 0.1, 0.011, 1];
const FAINT: RGBA = [0.19, 0.04, 0.0055, 1];
const RED_ACCENT: RGBA = [1.85, 0.16, 0.018, 1];

const GLOW_EDGE: RGBA = [0, 0, 0, 1];
const HAZE_GLOW: RGBA = [0.011, 0.0028, 0.0006, 1];
const CENTRAL_GLOW_A: RGBA = [0.035, 0.008, 0.0016, 1];
const CENTRAL_GLOW_B: RGBA = [0.023, 0.005, 0.001, 1];
const NODE_GLOW: RGBA = [0.045, 0.01, 0.0018, 1];
const OVERDRAW_GLOW: RGBA = [0.003, 0.0008, 0.0002, 1];

function addStar(
  out: GeometryBuffer,
  frame: Frame3,
  cx: number,
  cy: number,
  radius: number,
  points: number,
  step: number,
  rotation: number,
  color: RGBA,
  width: number,
): void {
  for (let i = 0; i < points; i++) {
    const a0 = rotation + (Math.PI * 2 * i) / points;
    const a1 = rotation + (Math.PI * 2 * ((i + step) % points)) / points;
    out.addPlaneLine(
      frame,
      cx + Math.cos(a0) * radius,
      cy + Math.sin(a0) * radius,
      cx + Math.cos(a1) * radius,
      cy + Math.sin(a1) * radius,
      color,
      width,
    );
  }
}

function addArc(
  out: GeometryBuffer,
  frame: Frame3,
  radius: number,
  from: number,
  to: number,
  segments: number,
  color: RGBA,
  width: number,
): void {
  let prevX = Math.cos(from) * radius;
  let prevY = Math.sin(from) * radius;
  for (let i = 1; i <= segments; i++) {
    const angle = from + ((to - from) * i) / segments;
    const x = Math.cos(angle) * radius;
    const y = Math.sin(angle) * radius;
    out.addPlaneLine(frame, prevX, prevY, x, y, color, width);
    prevX = x;
    prevY = y;
  }
}

function addTickRing(
  out: GeometryBuffer,
  frame: Frame3,
  r0: number,
  r1: number,
  count: number,
  rotation: number,
  color: RGBA,
  alternateColor: RGBA,
  width: number,
): void {
  for (let i = 0; i < count; i++) {
    const angle = rotation + (Math.PI * 2 * i) / count;
    const long = i % 4 === 0;
    const inner = long ? r0 : r0 + (r1 - r0) * 0.45;
    const c = long ? color : alternateColor;
    out.addPlaneLine(
      frame,
      Math.cos(angle) * inner,
      Math.sin(angle) * inner,
      Math.cos(angle) * r1,
      Math.sin(angle) * r1,
      c,
      long ? width : width * 0.82,
    );
  }
}

/**
 * Builds the reference-inspired stacked magic circle entirely on the CPU.
 * The geometry is deliberately authored as a data-only core so it can later
 * be moved behind a worker / WebAssembly boundary without changing the scene.
 */
export function buildMagicScene(out: GeometryBuffer, options: MagicSceneOptions = {}): SceneBuildStats {
  const preset = options.preset ?? 'standard';
  const phase = ((options.phase ?? 0.16) % 1 + 1) % 1;
  const stress = preset === 'stress';
  const spin = phase * Math.PI * 2;
  const pulse = 1 + Math.sin(spin * 2) * 0.012;

  const mainSegments = stress ? 384 : 256;
  const nodeSegments = stress ? 128 : 80;
  const starK = 5 - (Math.floor(phase * 3 + 0.2) % 3);
  const satelliteCount = stress ? 8 : 4;
  const medallionBase = stress ? 12 : 8;
  const medallionExtra = stress ? 6 : 4;
  const medallionCount = medallionBase + (phase > 0.55 ? medallionExtra : 0);
  const tickCount = stress ? 168 : 96;

  out.reset();

  const main = frameFromNormal(0, 0, 0, 0, 0, 1);
  const back = frameFromNormal(0, 0, -0.88, 0.11, 0.075, 1);
  const haze = frameFromNormal(0, 0, -1.2, 0, 0, 1);

  // Low-frequency volumetric haze; large additive surfaces are intentional:
  // they are exactly the kind of overdraw the benchmark needs to capture.
  out.addPlaneDisc(haze, 0, 0, 4.25, 96, HAZE_GLOW, GLOW_EDGE, spin * 0.1);
  if (stress) {
    for (let i = 0; i < 9; i++) {
      out.addPlaneDisc(
        haze,
        0,
        0,
        3.3 + i * 0.07,
        48,
        OVERDRAW_GLOW,
        GLOW_EDGE,
        i * 1.7 + spin * 0.05,
      );
    }
  }

  // Distant scaffold.
  out.addPlaneCircle(back, 0, 0, 2.78, mainSegments, FAINT, 0.9, 0.2);
  out.addPlaneCircle(back, 0, 0, 2.58, mainSegments, DEEP, 1.0, 0);
  addStar(out, back, 0, 0, 2.62, 16, 7, 0.2 + phase * 0.12, FAINT, 0.8);
  addStar(out, back, 0, 0, 2.4, 12, 5, -0.15 - phase * 0.08, FAINT, 0.75);

  // Central volumes.
  out.addPlaneDisc(main, 0, 0, 2.82, 96, CENTRAL_GLOW_A, GLOW_EDGE, spin * 0.15);
  out.addPlaneDisc(main, 0, 0, 1.72, 64, CENTRAL_GLOW_B, GLOW_EDGE);

  // Main outer rings.
  out.addPlaneCircle(main, 0, 0, 2.06 * pulse, mainSegments, CORE, 2.2, spin * 0.05);
  out.addPlaneCircle(main, 0, 0, 1.992, mainSegments, RED_ACCENT, 1.05, 0.3);
  out.addPlaneCircle(main, 0, 0, 1.87, mainSegments, MID, 1.0, 0.55);
  out.addPlaneCircle(main, 0, 0, 1.78, mainSegments, FAINT, 0.75, 0);

  // Broken outer arcs between the satellites.
  for (let i = 0; i < 12; i++) {
    const from = i * (Math.PI / 6) + spin * 0.09;
    addArc(out, main, 2.3 * pulse, from, from + Math.PI / 6 - 0.095, 16, MID, 1.1);
    addArc(out, main, 2.235, from + 0.19, from + Math.PI / 6 - 0.19, 10, DEEP, 0.8);
  }

  addTickRing(out, main, 2.095, 2.195, tickCount, spin * 0.02, MID, DEEP, 1.0);
  addTickRing(out, main, 1.95, 1.885, 56, -spin * 0.03, DEEP, FAINT, 0.85);

  // Dense star web.
  addStar(out, main, 0, 0, 2.0, 24, 11, 0.14 + phase * 0.1, FAINT, 0.72);
  addStar(out, main, 0, 0, 1.64, 12, starK, phase * 0.1, BRIGHT, 1.45);

  // Middle rings.
  out.addPlaneCircle(main, 0, 0, 1.5, mainSegments, RED_ACCENT, 1.1, 0);
  out.addPlaneCircle(main, 0, 0, 1.4, mainSegments, MID, 0.85, 0);
  out.addPlaneCircle(main, 0, 0, 1.16, mainSegments, BRIGHT, 1.15, 0);
  out.addPlaneCircle(main, 0, 0, 0.9, 192, BRIGHT, 1.3, 0);
  out.addPlaneCircle(main, 0, 0, 0.69, 160, MID, 0.9, 0);
  out.addPlaneCircle(main, 0, 0, 0.47, 128, CORE, 1.35, 0);
  out.addPlaneCircle(main, 0, 0, 0.25, 96, MID, 0.9, 0);

  // Spokes.
  for (let i = 0; i < 24; i++) {
    const angle = phase * 0.12 + (i * Math.PI * 2) / 24;
    const inner = i % 2 === 0 ? 1.7 : 1.76;
    out.addPlaneLine(
      main,
      Math.cos(angle) * inner,
      Math.sin(angle) * inner,
      Math.cos(angle) * 1.83,
      Math.sin(angle) * 1.83,
      i % 2 === 0 ? DEEP : FAINT,
      0.8,
    );
  }
  for (let i = 0; i < 12; i++) {
    const angle = -phase * 0.16 + (i * Math.PI * 2) / 12;
    out.addPlaneLine(
      main,
      Math.cos(angle) * 0.7,
      Math.sin(angle) * 0.7,
      Math.cos(angle) * 0.87,
      Math.sin(angle) * 0.87,
      MID,
      0.9,
    );
  }

  // Small medallions; the count is a function of phase so rebuilding tests
  // real topology/instance-count changes rather than only rotations.
  for (let i = 0; i < medallionCount; i++) {
    const angle = phase * 0.55 + (i * Math.PI * 2) / medallionCount;
    const cx = Math.cos(angle) * 1.66;
    const cy = Math.sin(angle) * 1.66;
    const rot = phase * 1.4 + i * 0.4;
    out.addPlaneCircle(main, cx, cy, 0.15, 40, BRIGHT, 1.1, rot);
    out.addPlaneCircle(main, cx, cy, 0.088, 24, MID, 0.8, -rot);
    addStar(out, main, cx, cy, 0.105, 6, 2, rot, DEEP, 0.75);
  }

  // Center sigil.
  addStar(out, main, 0, 0, 0.62, 6, 2, -phase * 0.45, CORE, 1.35);
  addStar(out, main, 0, 0, 0.36, 4, 1, Math.PI / 4 + phase * 0.2, RED_ACCENT, 1.0);
  out.addPlaneCircle(main, 0, 0, 0.09, 32, CORE, 1.0, 0);

  // Satellite medallions arranged like facets around the main sigil.
  const centers: [number, number, number][] = [];
  const startAngle = satelliteCount === 4 ? Math.PI / 4 : Math.PI / 8;
  for (let i = 0; i < satelliteCount; i++) {
    const angle = startAngle + phase * 0.22 + (i * Math.PI * 2) / satelliteCount;
    const radialX = Math.cos(angle);
    const radialY = Math.sin(angle);
    const radius = 2.63 + Math.sin(spin + i * 1.7) * 0.025;
    const z = -0.29 + Math.sin(spin * 0.5 + i * 1.3) * 0.06;
    const frame = frameFromNormal(
      radialX * radius,
      radialY * radius,
      z,
      radialX * 0.8,
      radialY * 0.8,
      1,
    );
    centers.push([frame.ox, frame.oy, frame.oz]);

    out.addPlaneDisc(frame, 0, 0, 0.92, 64, NODE_GLOW, GLOW_EDGE, spin * 0.1);
    out.addPlaneCircle(frame, 0, 0, 0.49, nodeSegments, CORE, 2.0, 0);
    out.addPlaneCircle(frame, 0, 0, 0.41, nodeSegments, MID, 1.0, 0);
    out.addPlaneCircle(frame, 0, 0, 0.27, nodeSegments / 2, DEEP, 1.0, 0);
    addStar(out, frame, 0, 0, 0.365, 6, 2, phase * 1.1 + i * 0.35, RED_ACCENT, 1.15);
    addStar(out, frame, 0, 0, 0.2, 4, 1, -phase * 0.8 + i * 0.2, BRIGHT, 0.95);
    addTickRing(out, frame, 0.445, 0.48, 16, i * 0.3, FAINT, FAINT, 0.72);
  }

  // Polyhedral connectors around the satellites.
  for (let i = 0; i < centers.length; i++) {
    const a = centers[i];
    const b = centers[(i + 1) % centers.length];
    out.addLine(a[0], a[1], a[2], b[0], b[1], b[2], DEEP, 1.05);
    out.addLine(0, 0, -0.52, a[0], a[1], a[2], FAINT, 0.72);
  }

  // Extra geometry to give the stress preset a meaningful headroom workout.
  if (stress) {
    for (let layer = 0; layer < 4; layer++) {
      const r = 1.1 + layer * 0.18;
      addStar(out, main, 0, 0, r, 48, 19, phase * 0.2 + layer * 0.11, FAINT, 0.62);
      out.addPlaneCircle(main, 0, 0, r + 0.08, mainSegments, FAINT, 0.62, phase * 0.1);
    }
  }

  return {
    lineSegments: out.lineSegmentCount,
    fillTriangles: out.fillTriangleCount,
  };
}
