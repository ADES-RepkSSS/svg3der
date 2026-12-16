import { GeometryBuffer, RGBA, frameFromNormal } from './geometry';

export interface ConstellationSceneOptions {
  phase: number;
  /** Number of linked magic-circle planes per host surface (default 48). */
  planesPerHost?: number;
}

export interface ConstellationHostStats {
  kind: 'sphere' | 'ellipsoid' | 'paraboloid';
  planes: number;
}

export interface ConstellationSceneStats {
  lineSegments: number;
  fillTriangles: number;
  planeCount: number;
  hosts: ConstellationHostStats[];
}

type HostKind = 'sphere' | 'ellipsoid' | 'paraboloid';

interface HostPalette {
  accent: RGBA;
  bright: RGBA;
  mid: RGBA;
  deep: RGBA;
  faint: RGBA;
}

interface HostDefinition {
  kind: HostKind;
  center: [number, number, number];
  /** Sphere/ellipsoid semi-axes; for a sphere all three are equal. */
  semi: [number, number, number];
  /** z = c * (x^2 + y^2) for a paraboloid host. */
  paraboloidC: number;
  domainRadius: number;
  pulsePhase: number;
  patchRadius: number;
  palette: HostPalette;
}

const TAU = Math.PI * 2;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const DEFAULT_PLANES_PER_HOST = 48;

const HOSTS: HostDefinition[] = [
  {
    kind: 'sphere',
    center: [-2.2, 0.02, 0],
    semi: [1.14, 1.14, 1.14],
    paraboloidC: 0,
    domainRadius: 0,
    pulsePhase: 0.2,
    patchRadius: 0.14,
    palette: {
      accent: [2.0, 0.5, 0.07, 1],
      bright: [1.45, 0.33, 0.043, 1],
      mid: [0.78, 0.16, 0.019, 1],
      deep: [0.32, 0.062, 0.0075, 1],
      faint: [0.12, 0.026, 0.0035, 1],
    },
  },
  {
    kind: 'ellipsoid',
    center: [0.02, 0.06, -0.45],
    semi: [1.05, 1.32, 1.45],
    paraboloidC: 0,
    domainRadius: 0,
    pulsePhase: 1.4,
    patchRadius: 0.135,
    palette: {
      accent: [2.1, 0.42, 0.06, 1],
      bright: [1.5, 0.28, 0.036, 1],
      mid: [0.8, 0.135, 0.017, 1],
      deep: [0.33, 0.053, 0.007, 1],
      faint: [0.125, 0.022, 0.003, 1],
    },
  },
  {
    kind: 'paraboloid',
    center: [2.2, -0.04, -0.68],
    semi: [1, 1, 1],
    paraboloidC: 0.42,
    domainRadius: 1.12,
    pulsePhase: 2.6,
    patchRadius: 0.13,
    palette: {
      accent: [1.95, 0.55, 0.11, 1],
      bright: [1.4, 0.37, 0.06, 1],
      mid: [0.72, 0.18, 0.027, 1],
      deep: [0.3, 0.07, 0.011, 1],
      faint: [0.11, 0.027, 0.0045, 1],
    },
  },
];

interface SurfacePatch {
  hostIndex: number;
  hostKind: HostKind;
  palette: HostPalette;
  hx: number;
  hy: number;
  hz: number;
  /**
   * Sphere/ellipsoid: transformed unit-sphere direction and current
   * semi-axes. Paraboloid: unused (the local center below is used).
   */
  a: number;
  b: number;
  c: number;
  dirX: number;
  dirY: number;
  dirZ: number;
  /** Surface normal, and for the paraboloid the projection direction. */
  nx: number;
  ny: number;
  nz: number;
  rx: number;
  ry: number;
  rz: number;
  ux: number;
  uy: number;
  uz: number;
  /** Paraboloid local center: (lx, ly, c*(lx^2+ly^2)). */
  lx: number;
  ly: number;
  lz: number;
  curvature: number;
  worldX: number;
  worldY: number;
  worldZ: number;
}

function normalize3(x: number, y: number, z: number): [number, number, number] {
  const length = Math.hypot(x, y, z) || 1;
  return [x / length, y / length, z / length];
}

/**
 * Map a local tangent-plane point (u, v) onto the host surface.
 *
 * Sphere/ellipsoid use a normalized-sphere projection: the tangent offset is
 * mapped into the unit sphere, projected radially, then rescaled by the
 * ellipsoid semi-axes. The paraboloid solves the ray/quadric intersection
 * along its surface normal.
 */
function mapPatchPoint(patch: SurfacePatch, u: number, v: number, out: number[]): void {
  const tx = patch.rx * u + patch.ux * v;
  const ty = patch.ry * u + patch.uy * v;
  const tz = patch.rz * u + patch.uz * v;

  if (patch.hostKind !== 'paraboloid') {
    const wx = tx / patch.a;
    const wy = ty / patch.b;
    const wz = tz / patch.c;
    let w2 = wx * wx + wy * wy + wz * wz;
    if (w2 > 0.997) w2 = 0.997;
    const radial = Math.sqrt(1 - w2);
    out[0] = patch.hx + patch.a * (radial * patch.dirX + wx);
    out[1] = patch.hy + patch.b * (radial * patch.dirY + wy);
    out[2] = patch.hz + patch.c * (radial * patch.dirZ + wz);
    return;
  }

  const c = patch.curvature;
  const qx = patch.lx + tx;
  const qy = patch.ly + ty;
  const qz = patch.lz + tz;
  const nx = patch.nx;
  const ny = patch.ny;
  const nz = patch.nz;
  const aQuad = -c * (nx * nx + ny * ny);
  const bQuad = nz - 2 * c * (qx * nx + qy * ny);
  const cQuad = qz - c * (qx * qx + qy * qy);
  let t = 0;
  if (Math.abs(aQuad) < 1e-9) {
    if (Math.abs(bQuad) > 1e-9) t = -cQuad / bQuad;
  } else {
    const discriminant = bQuad * bQuad - 4 * aQuad * cQuad;
    if (discriminant >= 0) {
      const sqrtD = Math.sqrt(discriminant);
      const t1 = (-bQuad + sqrtD) / (2 * aQuad);
      const t2 = (-bQuad - sqrtD) / (2 * aQuad);
      t = Math.abs(t1) <= Math.abs(t2) ? t1 : t2;
    }
  }
  out[0] = patch.hx + qx + t * nx;
  out[1] = patch.hy + qy + t * ny;
  out[2] = patch.hz + qz + t * nz;
}

function addMappedCircle(
  out: GeometryBuffer,
  patch: SurfacePatch,
  radius: number,
  segments: number,
  rotation: number,
  color: RGBA,
  width: number,
): void {
  let previous = [0, 0, 0];
  let current = [0, 0, 0];
  mapPatchPoint(patch, Math.cos(rotation) * radius, Math.sin(rotation) * radius, previous);
  for (let i = 1; i <= segments; i++) {
    const angle = rotation + (TAU * i) / segments;
    mapPatchPoint(patch, Math.cos(angle) * radius, Math.sin(angle) * radius, current);
    out.addLine(
      previous[0],
      previous[1],
      previous[2],
      current[0],
      current[1],
      current[2],
      color,
      width,
    );
    previous = current;
    current = [0, 0, 0];
  }
}

function addMappedStar(
  out: GeometryBuffer,
  patch: SurfacePatch,
  radius: number,
  points: number,
  step: number,
  rotation: number,
  color: RGBA,
  width: number,
): void {
  const a = [0, 0, 0];
  const b = [0, 0, 0];
  for (let i = 0; i < points; i++) {
    const a0 = rotation + (TAU * i) / points;
    const a1 = rotation + (TAU * ((i + step) % points)) / points;
    mapPatchPoint(patch, Math.cos(a0) * radius, Math.sin(a0) * radius, a);
    mapPatchPoint(patch, Math.cos(a1) * radius, Math.sin(a1) * radius, b);
    out.addLine(a[0], a[1], a[2], b[0], b[1], b[2], color, width);
  }
}

function addMappedTickRing(
  out: GeometryBuffer,
  patch: SurfacePatch,
  radius: number,
  count: number,
  rotation: number,
  color: RGBA,
  width: number,
): void {
  const a = [0, 0, 0];
  const b = [0, 0, 0];
  for (let i = 0; i < count; i++) {
    const angle = rotation + (TAU * i) / count;
    mapPatchPoint(patch, Math.cos(angle) * radius, Math.sin(angle) * radius, a);
    mapPatchPoint(patch, Math.cos(angle) * radius * 1.12, Math.sin(angle) * radius * 1.12, b);
    out.addLine(a[0], a[1], a[2], b[0], b[1], b[2], color, width);
  }
}

function drawHostWireframe(
  out: GeometryBuffer,
  host: HostDefinition,
  semiA: number,
  semiB: number,
  semiC: number,
  curvature: number,
  phase: number,
): void {
  const spin = phase * TAU;
  const [ox, oy, oz] = host.center;
  const color = host.palette.deep;
  const width = 0.42;

  if (host.kind === 'paraboloid') {
    const ringRadii = [0.34, 0.67, 1];
    for (const fraction of ringRadii) {
      const radius = host.domainRadius * fraction;
      const segments = 56;
      let py = curvature * radius * radius;
      let px = radius;
      for (let j = 1; j <= segments; j++) {
        const angle = (TAU * j) / segments;
        const nx = Math.cos(angle) * radius;
        const ny = Math.sin(angle) * radius;
        const nz = curvature * radius * radius;
        out.addLine(ox + px, oy + py, oz + nz, ox + nx, oy + ny, oz + nz, color, width);
        px = nx;
        py = ny;
      }
    }
    for (let k = 0; k < 8; k++) {
      const angle = (TAU * k) / 8 + spin * 0.08;
      const segments = 14;
      let prevX = Math.cos(angle) * 0;
      let prevY = Math.sin(angle) * 0;
      for (let j = 1; j <= segments; j++) {
        const radius = (host.domainRadius * j) / segments;
        const x = Math.cos(angle) * radius;
        const y = Math.sin(angle) * radius;
        const z = curvature * radius * radius;
        out.addLine(
          ox + prevX,
          oy + prevY,
          oz + curvature * (prevX * prevX + prevY * prevY),
          ox + x,
          oy + y,
          oz + z,
          color,
          width,
        );
        prevX = x;
        prevY = y;
      }
    }
    return;
  }

  const latitudeLevels = [-0.72, -0.36, 0, 0.36, 0.72];
  for (const unitY of latitudeLevels) {
    const ring = Math.sqrt(Math.max(0, 1 - unitY * unitY));
    const segments = 56;
    let prevX = ring;
    let prevZ = 0;
    for (let j = 1; j <= segments; j++) {
      const angle = (TAU * j) / segments;
      const x = Math.cos(angle) * ring;
      const z = Math.sin(angle) * ring;
      out.addLine(
        ox + semiA * prevX,
        oy + semiB * unitY,
        oz + semiC * prevZ,
        ox + semiA * x,
        oy + semiB * unitY,
        oz + semiC * z,
        color,
        width,
      );
      prevX = x;
      prevZ = z;
    }
  }
  const meridianSegments = 18;
  for (let m = 0; m < 6; m++) {
    const longitude = (Math.PI * m) / 6 + spin * 0.1;
    const cosLongitude = Math.cos(longitude);
    const sinLongitude = Math.sin(longitude);
    let prevX = cosLongitude;
    let prevY = -1;
    let prevZ = sinLongitude;
    for (let j = 1; j <= meridianSegments; j++) {
      const latitude = -Math.PI / 2 + (Math.PI * j) / meridianSegments;
      const cosLatitude = Math.cos(latitude);
      const x = cosLatitude * cosLongitude;
      const y = Math.sin(latitude);
      const z = cosLatitude * sinLongitude;
      out.addLine(
        ox + semiA * prevX,
        oy + semiB * prevY,
        oz + semiC * prevZ,
        ox + semiA * x,
        oy + semiB * y,
        oz + semiC * z,
        color,
        width,
      );
      prevX = x;
      prevY = y;
      prevZ = z;
    }
  }
}

function drawPattern(
  out: GeometryBuffer,
  patch: SurfacePatch,
  patchIndex: number,
  phase: number,
  patchRadius: number,
  starStep: number,
): void {
  const spin = phase * TAU;
  const localSpin =
    spin * (0.48 + (patchIndex % 3) * 0.08) +
    patchIndex * GOLDEN_ANGLE * 0.35 +
    patch.hostIndex * 0.7;
  const neighborLink =
    1 + 0.055 * Math.sin(spin * 2 + patchIndex * GOLDEN_ANGLE * TAU + patch.hostIndex);
  const radius = patchRadius * neighborLink;
  const palette = patch.palette;

  addMappedCircle(out, patch, radius, 44, localSpin, palette.accent, 1.0);
  addMappedCircle(out, patch, radius * 0.72, 28, -localSpin * 0.8, palette.bright, 0.8);
  addMappedCircle(out, patch, radius * 0.34, 18, localSpin * 1.2, palette.mid, 0.7);
  addMappedStar(
    out,
    patch,
    radius * 0.64,
    10,
    starStep,
    -localSpin * 0.55,
    palette.bright,
    0.86,
  );
  addMappedTickRing(out, patch, radius * 0.82, 12, localSpin * 0.65, palette.deep, 0.62);
  addMappedStar(out, patch, radius * 0.42, 4, 1, localSpin * 0.8, palette.deep, 0.68);
}

/**
 * 144 linked magic-circle planes mounted as curved patches on three hosts:
 * 48 on a sphere, 48 on an ellipsoid of revolution and 48 on a paraboloid of
 * revolution. Every plane's pattern is linearly independent but its phase,
 * pulse, star topology and local center are driven by shared parameters, which
 * makes it a complete project-level linked-plane stress sample.
 */
export function buildConstellationScene(
  out: GeometryBuffer,
  options: ConstellationSceneOptions,
): ConstellationSceneStats {
  const phase = ((options.phase % 1) + 1) % 1;
  const spin = phase * TAU;
  const planesPerHost = Math.max(8, Math.floor(options.planesPerHost ?? DEFAULT_PLANES_PER_HOST));
  const starStep = phase > 0.5 ? 4 : 3;
  out.reset();

  const patches: SurfacePatch[] = [];
  const hosts: ConstellationHostStats[] = [];
  let totalPlanes = 0;

  for (let hostIndex = 0; hostIndex < HOSTS.length; hostIndex++) {
    const host = HOSTS[hostIndex];
    const pulse = Math.sin(spin + host.pulsePhase);
    const hostPatches: SurfacePatch[] = [];

    if (host.kind === 'paraboloid') {
      const curvature = host.paraboloidC * (1 + 0.035 * pulse);
      drawHostWireframe(out, host, 1, 1, 1, curvature, phase);
      for (let i = 0; i < planesPerHost; i++) {
        const localRadius = host.domainRadius * Math.sqrt((i + 0.5) / planesPerHost);
        const angle = GOLDEN_ANGLE * i + spin * 0.2;
        const lx = Math.cos(angle) * localRadius;
        const ly = Math.sin(angle) * localRadius;
        const lz = curvature * (lx * lx + ly * ly);
        const worldX = host.center[0] + lx;
        const worldY = host.center[1] + ly;
        const worldZ = host.center[2] + lz;
        const normal = normalize3(-2 * curvature * lx, -2 * curvature * ly, 1);
        const frame = frameFromNormal(worldX, worldY, worldZ, normal[0], normal[1], normal[2]);
        hostPatches.push({
          hostIndex,
          hostKind: host.kind,
          palette: host.palette,
          hx: host.center[0],
          hy: host.center[1],
          hz: host.center[2],
          a: 1,
          b: 1,
          c: 1,
          dirX: 0,
          dirY: 0,
          dirZ: 0,
          nx: normal[0],
          ny: normal[1],
          nz: normal[2],
          rx: frame.rx,
          ry: frame.ry,
          rz: frame.rz,
          ux: frame.ux,
          uy: frame.uy,
          uz: frame.uz,
          lx,
          ly,
          lz,
          curvature,
          worldX,
          worldY,
          worldZ,
        });
      }
    } else {
      const pulseX = 1 + 0.028 * pulse;
      const pulseY = 1 + 0.028 * pulse;
      const pulseZ = host.kind === 'ellipsoid' ? 1 - 0.022 * pulse : pulseX;
      const semiA = host.semi[0] * pulseX;
      const semiB = host.semi[1] * pulseY;
      const semiC = host.semi[2] * pulseZ;
      drawHostWireframe(out, host, semiA, semiB, semiC, 0, phase);
      for (let i = 0; i < planesPerHost; i++) {
        const unitY = 1 - (2 * (i + 0.5)) / planesPerHost;
        const ring = Math.sqrt(Math.max(0, 1 - unitY * unitY));
        const angle = GOLDEN_ANGLE * i + spin * 0.22;
        const dirX = Math.cos(angle) * ring;
        const dirY = unitY;
        const dirZ = Math.sin(angle) * ring;
        const worldX = host.center[0] + semiA * dirX;
        const worldY = host.center[1] + semiB * dirY;
        const worldZ = host.center[2] + semiC * dirZ;
        const normal = normalize3(dirX / semiA, dirY / semiB, dirZ / semiC);
        const frame = frameFromNormal(worldX, worldY, worldZ, normal[0], normal[1], normal[2]);
        hostPatches.push({
          hostIndex,
          hostKind: host.kind,
          palette: host.palette,
          hx: host.center[0],
          hy: host.center[1],
          hz: host.center[2],
          a: semiA,
          b: semiB,
          c: semiC,
          dirX,
          dirY,
          dirZ,
          nx: normal[0],
          ny: normal[1],
          nz: normal[2],
          rx: frame.rx,
          ry: frame.ry,
          rz: frame.rz,
          ux: frame.ux,
          uy: frame.uy,
          uz: frame.uz,
          lx: 0,
          ly: 0,
          lz: 0,
          curvature: 0,
          worldX,
          worldY,
          worldZ,
        });
      }
    }

    let previous: SurfacePatch | null = null;
    for (let i = 0; i < hostPatches.length; i++) {
      const patch = hostPatches[i];
      drawPattern(out, patch, i, phase, host.patchRadius, starStep);
      if (previous) {
        out.addLine(
          previous.worldX,
          previous.worldY,
          previous.worldZ,
          patch.worldX,
          patch.worldY,
          patch.worldZ,
          host.palette.faint,
          0.52,
        );
      }
      previous = patch;
    }
    totalPlanes += hostPatches.length;
    hosts.push({ kind: host.kind, planes: hostPatches.length });
    patches.push(...hostPatches);
  }

  // The patches array is kept as the authoritative plane list; this return
  // keeps future editor code from needing to re-derive the count.
  void patches;
  return {
    lineSegments: out.lineSegmentCount,
    fillTriangles: out.fillTriangleCount,
    planeCount: totalPlanes,
    hosts,
  };
}
