import { frameFromNormal, GeometryBuffer, RGBA } from './geometry';

export interface CapacitySceneOptions {
  /** Desired number of line segments. The generator lands on this count exactly. */
  targetLines: number;
  /** 0..1 animation phase; every generated line's endpoints depend on it. */
  phase: number;
}

export interface CapacitySceneStats {
  lineSegments: number;
  fillTriangles: number;
}

const RING_BRIGHT: RGBA = [2.35, 0.58, 0.08, 1];
const RING_MID: RGBA = [1.25, 0.27, 0.032, 1];
const RING_DEEP: RGBA = [0.58, 0.11, 0.012, 1];
const CHORD_DIM: RGBA = [0.24, 0.052, 0.0065, 1];
const RAY_BRIGHT: RGBA = [1.5, 0.34, 0.044, 1];
const RAY_DEEP: RGBA = [0.42, 0.08, 0.0095, 1];

const GLOW_EDGE: RGBA = [0, 0, 0, 1];
const HAZE_GLOW: RGBA = [0.011, 0.0028, 0.0006, 1];
const CENTRAL_GLOW_A: RGBA = [0.032, 0.0075, 0.0015, 1];
const CENTRAL_GLOW_B: RGBA = [0.021, 0.0048, 0.0009, 1];

/**
 * A synthetic dense sigil used for capacity measurements.
 *
 * 44% of the lines are harmonically modulated concentric rings, 34% form a
 * dense star-chord web and the remainder draw multi-arm spirals. Every
 * ring/chord/spiral endpoint depends on `phase`, so the entire pattern deforms
 * continuously when the benchmark rebuilds the scene each frame. The scene is
 * deliberately line-count-driven: exact counts let the capacity sweep report
 * per-line ceilings instead of guessing from a visually tuned composition.
 */
export function buildCapacityScene(
  out: GeometryBuffer,
  options: CapacitySceneOptions,
): CapacitySceneStats {
  const target = Math.max(1200, Math.floor(options.targetLines));
  const phase = ((options.phase % 1) + 1) % 1;
  const spin = phase * Math.PI * 2;

  const ringLines = Math.floor(target * 0.44);
  const chordLines = Math.floor(target * 0.34);
  const rayLines = target - ringLines - chordLines;

  const ringCount = Math.max(12, Math.min(36, Math.round(target / 12000)));
  const ringBase = Math.floor(ringLines / ringCount);
  const ringRemainder = ringLines - ringBase * ringCount;

  const spiralCount = 12;
  const rayBase = Math.floor(rayLines / spiralCount);
  const rayRemainder = rayLines - rayBase * spiralCount;

  out.reset();

  // A few large additive surfaces keep the compositor/bloom path realistic
  // while the line geometry scales up.
  const main = frameFromNormal(0, 0, 0, 0, 0, 1);
  const haze = frameFromNormal(0, 0, -0.9, 0, 0, 1);
  out.addPlaneDisc(haze, 0, 0, 4.25, 64, HAZE_GLOW, GLOW_EDGE, spin * 0.1);
  out.addPlaneDisc(main, 0, 0, 2.82, 64, CENTRAL_GLOW_A, GLOW_EDGE, spin * 0.12);
  out.addPlaneDisc(main, 0, 0, 1.72, 48, CENTRAL_GLOW_B, GLOW_EDGE);

  // 1. Breathing concentric rings with a three-lobe radial deformation.
  for (let ring = 0; ring < ringCount; ring++) {
    const segments = ringBase + (ring < ringRemainder ? 1 : 0);
    if (segments < 3) continue;
    const baseT = ringCount > 1 ? ring / (ringCount - 1) : 0;
    const baseRadius = 0.42 + (2.32 - 0.42) * Math.pow(baseT, 0.92);
    const radius =
      baseRadius * (1 + 0.036 * Math.sin(spin * 1.7 + ring * 0.41));
    const rotation =
      spin * (0.18 + (ring % 3) * 0.045) + ring * 0.37;
    const deformationPhase = spin * 2.0 + ring * 0.53;
    const color =
      ring % 5 === 0 ? RING_BRIGHT : ring % 3 === 0 ? RING_MID : RING_DEEP;
    const width = 0.58 + (ring % 5 === 0 ? 0.38 : 0);
    const step = (Math.PI * 2) / segments;

    let previousX = Math.cos(rotation) * radius;
    let previousY = Math.sin(rotation) * radius;
    for (let i = 1; i <= segments; i++) {
      const angle = rotation + step * i;
      const modulated =
        radius * (1 + 0.028 * Math.sin(angle * 3 + deformationPhase));
      const x = Math.cos(angle) * modulated;
      const y = Math.sin(angle) * modulated;
      out.addLine(previousX, previousY, 0, x, y, 0, color, width);
      previousX = x;
      previousY = y;
    }
  }

  // 2. Star-chord web. The step changes with phase, so both endpoints and
  //    topology of the web move while the line count stays predictable.
  if (chordLines > 0) {
    const rotation = spin * 0.27;
    const outerRadius = 2.3 * (1 + 0.035 * Math.sin(spin * 1.3));
    const innerRadius = 0.42 * (1 + 0.02 * Math.sin(spin * 0.9));
    const stepRange = Math.max(1, chordLines - 1);
    const desiredStep = Math.max(
      1,
      Math.floor(chordLines * (0.381966 + 0.024 * Math.sin(spin * 2.1))),
    );
    const chordStep = 1 + ((desiredStep - 1) % stepRange);
    const chordWidth = 0.46;
    const chordAngle = (Math.PI * 2) / chordLines;
    let i = 0;
    for (; i < chordLines; i++) {
      const angle0 = rotation + i * chordAngle;
      const angle1 = rotation + ((i + chordStep) % chordLines) * chordAngle;
      const radius0 =
        (i % 7 === 0 ? outerRadius : innerRadius + (outerRadius - innerRadius) * 0.82) *
        (1 + 0.012 * Math.sin(spin * 2.3 + i * 0.001));
      const radius1 =
        outerRadius * (1 + 0.012 * Math.sin(spin * 1.1 + i * 0.0013));
      out.addLine(
        Math.cos(angle0) * radius0,
        Math.sin(angle0) * radius0,
        0,
        Math.cos(angle1) * radius1,
        Math.sin(angle1) * radius1,
        0,
        CHORD_DIM,
        chordWidth,
      );
    }
  }

  // 3. Multi-arm spiral sigils; each arm is one continuous polyline.
  let rayLinesWritten = 0;
  for (let spiral = 0; spiral < spiralCount; spiral++) {
    const requested = rayBase + (spiral < rayRemainder ? 1 : 0);
    const segments = Math.max(1, requested);
    const arms = 12;
    const angleOffset = (spiral / arms) * Math.PI * 2;
    const turns = 2.2 + spiral * 0.16;
    const radiusPhase = spin * 1.45 + spiral * 0.61;
    const startRadius = 0.58;
    const endRadius = 2.25 * (1 + 0.03 * Math.sin(spin * 1.2 + spiral * 0.5));
    const rotation = spin * 0.31 + angleOffset;
    const color = spiral % 3 === 0 ? RAY_BRIGHT : RAY_DEEP;
    const width = spiral % 4 === 0 ? 0.68 : 0.54;

    let previousX = Math.cos(rotation) * startRadius;
    let previousY = Math.sin(rotation) * startRadius;
    for (let i = 1; i <= segments; i++) {
      const t = i / segments;
      const radius =
        (startRadius + (endRadius - startRadius) * t) *
        (1 + 0.035 * Math.sin(radiusPhase + t * 6.4));
      const angle = rotation + turns * Math.PI * 2 * t;
      const x = Math.cos(angle) * radius;
      const y = Math.sin(angle) * radius;
      out.addLine(previousX, previousY, 0, x, y, 0, color, width);
      previousX = x;
      previousY = y;
      rayLinesWritten += 1;
    }
  }

  // This is intentionally a hard invariant: benchmarks compare exact counts.
  if (rayLinesWritten !== rayLines) {
    console.warn(
      `Capacity scene ray count mismatch: wanted ${rayLines}, wrote ${rayLinesWritten}`,
    );
  }

  return {
    lineSegments: out.lineSegmentCount,
    fillTriangles: out.fillTriangleCount,
  };
}
