export const LINE_FLOAT_STRIDE = 12;
export const FILL_FLOAT_STRIDE = 7;

export type RGBA = readonly [number, number, number, number];

export interface Frame3 {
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

export function normalize3(x: number, y: number, z: number): [number, number, number] {
  const length = Math.hypot(x, y, z) || 1;
  return [x / length, y / length, z / length];
}

export function cross3(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
): [number, number, number] {
  return [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
}

/** A plane whose local +X is screen-right-ish, +Y is screen-up-ish and normal = right × up. */
export function frameFromNormal(
  ox: number,
  oy: number,
  oz: number,
  nx: number,
  ny: number,
  nz: number,
): Frame3 {
  const [nnx, nny, nnz] = normalize3(nx, ny, nz);
  let rx = nnz;
  let ry = 0;
  let rz = -nnx;
  if (Math.hypot(rx, ry, rz) < 1e-5) {
    rx = 1;
    ry = 0;
    rz = 0;
  } else {
    [rx, ry, rz] = normalize3(rx, ry, rz);
  }
  const [ux, uy, uz] = cross3(nnx, nny, nnz, rx, ry, rz);
  return { ox, oy, oz, rx, ry, rz, ux, uy, uz, nx: nnx, ny: nny, nz: nnz };
}

export class GeometryBuffer {
  lineData = new Float32Array(4096);
  glowLineData = new Float32Array(1024);
  fillData = new Float32Array(4096);
  lineFloatCount = 0;
  glowLineFloatCount = 0;
  fillFloatCount = 0;

  reset(): void {
    this.lineFloatCount = 0;
    this.glowLineFloatCount = 0;
    this.fillFloatCount = 0;
  }

  get lineSegmentCount(): number {
    return this.lineFloatCount / LINE_FLOAT_STRIDE;
  }

  get glowLineSegmentCount(): number {
    return this.glowLineFloatCount / LINE_FLOAT_STRIDE;
  }

  get fillTriangleCount(): number {
    return this.fillFloatCount / (FILL_FLOAT_STRIDE * 3);
  }

  private ensureLines(extra: number): void {
    const needed = this.lineFloatCount + extra;
    if (needed <= this.lineData.length) return;
    let next = this.lineData.length || 4096;
    while (next < needed) next *= 2;
    const grown = new Float32Array(next);
    grown.set(this.lineData);
    this.lineData = grown;
  }

  private ensureFills(extra: number): void {
    const needed = this.fillFloatCount + extra;
    if (needed <= this.fillData.length) return;
    let next = this.fillData.length || 4096;
    while (next < needed) next *= 2;
    const grown = new Float32Array(next);
    grown.set(this.fillData);
    this.fillData = grown;
  }

  private ensureGlowLines(extra: number): void {
    const needed = this.glowLineFloatCount + extra;
    if (needed <= this.glowLineData.length) return;
    let next = this.glowLineData.length || 1024;
    while (next < needed) next *= 2;
    const grown = new Float32Array(next);
    grown.set(this.glowLineData);
    this.glowLineData = grown;
  }

  addLine(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    color: RGBA,
    width: number,
  ): void {
    this.ensureLines(LINE_FLOAT_STRIDE);
    const d = this.lineData;
    let i = this.lineFloatCount;
    d[i++] = ax;
    d[i++] = ay;
    d[i++] = az;
    d[i++] = bx;
    d[i++] = by;
    d[i++] = bz;
    d[i++] = color[0];
    d[i++] = color[1];
    d[i++] = color[2];
    d[i++] = color[3];
    d[i++] = width;
    d[i++] = 0;
    this.lineFloatCount = i;
  }

  /**
   * A second line stream rendered with a soft wide halo. Lab/sample scenes use
   * only the core stream; the editor emits halo instances for strokes whose
   * per-segment glow is enabled.
   */
  addGlowLine(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    color: RGBA,
    width: number,
  ): void {
    this.ensureGlowLines(LINE_FLOAT_STRIDE);
    const d = this.glowLineData;
    let i = this.glowLineFloatCount;
    d[i++] = ax;
    d[i++] = ay;
    d[i++] = az;
    d[i++] = bx;
    d[i++] = by;
    d[i++] = bz;
    d[i++] = color[0];
    d[i++] = color[1];
    d[i++] = color[2];
    d[i++] = color[3];
    d[i++] = width;
    d[i++] = 0;
    this.glowLineFloatCount = i;
  }

  addPlaneLine(
    frame: Frame3,
    ax: number,
    ay: number,
    bx: number,
    by: number,
    color: RGBA,
    width: number,
  ): void {
    const aWorldX = frame.ox + frame.rx * ax + frame.ux * ay;
    const aWorldY = frame.oy + frame.ry * ax + frame.uy * ay;
    const aWorldZ = frame.oz + frame.rz * ax + frame.uz * ay;
    const bWorldX = frame.ox + frame.rx * bx + frame.ux * by;
    const bWorldY = frame.oy + frame.ry * bx + frame.uy * by;
    const bWorldZ = frame.oz + frame.rz * bx + frame.uz * by;
    this.addLine(aWorldX, aWorldY, aWorldZ, bWorldX, bWorldY, bWorldZ, color, width);
  }

  addPlaneCircle(
    frame: Frame3,
    cx: number,
    cy: number,
    radius: number,
    segments: number,
    color: RGBA,
    width: number,
    rotation = 0,
  ): void {
    if (segments < 3) return;
    let prevX = cx + Math.cos(rotation) * radius;
    let prevY = cy + Math.sin(rotation) * radius;
    for (let i = 1; i <= segments; i++) {
      const angle = rotation + (Math.PI * 2 * i) / segments;
      const x = cx + Math.cos(angle) * radius;
      const y = cy + Math.sin(angle) * radius;
      this.addPlaneLine(frame, prevX, prevY, x, y, color, width);
      prevX = x;
      prevY = y;
    }
  }

  addPlanePolyline(
    frame: Frame3,
    points: readonly (readonly [number, number])[],
    closed: boolean,
    color: RGBA,
    width: number,
  ): void {
    const count = points.length;
    if (count < 2) return;
    for (let i = 0; i < count; i++) {
      const a = points[i];
      const b = points[(i + 1) % count];
      if (!closed && i === count - 1) break;
      this.addPlaneLine(frame, a[0], a[1], b[0], b[1], color, width);
    }
  }

  addFillTriangle(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number,
    colorA: RGBA,
    colorB: RGBA,
    colorC: RGBA,
  ): void {
    this.ensureFills(FILL_FLOAT_STRIDE * 3);
    const d = this.fillData;
    let i = this.fillFloatCount;
    d[i++] = ax;
    d[i++] = ay;
    d[i++] = az;
    d[i++] = colorA[0];
    d[i++] = colorA[1];
    d[i++] = colorA[2];
    d[i++] = colorA[3];
    d[i++] = bx;
    d[i++] = by;
    d[i++] = bz;
    d[i++] = colorB[0];
    d[i++] = colorB[1];
    d[i++] = colorB[2];
    d[i++] = colorB[3];
    d[i++] = cx;
    d[i++] = cy;
    d[i++] = cz;
    d[i++] = colorC[0];
    d[i++] = colorC[1];
    d[i++] = colorC[2];
    d[i++] = colorC[3];
    this.fillFloatCount = i;
  }

  addPlaneDisc(
    frame: Frame3,
    cx: number,
    cy: number,
    radius: number,
    segments: number,
    centerColor: RGBA,
    edgeColor: RGBA,
    rotation = 0,
  ): void {
    const centerX = frame.ox + frame.rx * cx + frame.ux * cy;
    const centerY = frame.oy + frame.ry * cx + frame.uy * cy;
    const centerZ = frame.oz + frame.rz * cx + frame.uz * cy;
    let prevX = cx + Math.cos(rotation) * radius;
    let prevY = cy + Math.sin(rotation) * radius;
    for (let i = 1; i <= segments; i++) {
      const angle = rotation + (Math.PI * 2 * i) / segments;
      const x = cx + Math.cos(angle) * radius;
      const y = cy + Math.sin(angle) * radius;
      const aX = frame.ox + frame.rx * prevX + frame.ux * prevY;
      const aY = frame.oy + frame.ry * prevX + frame.uy * prevY;
      const aZ = frame.oz + frame.rz * prevX + frame.uz * prevY;
      const bX = frame.ox + frame.rx * x + frame.ux * y;
      const bY = frame.oy + frame.ry * x + frame.uy * y;
      const bZ = frame.oz + frame.rz * x + frame.uz * y;
      this.addFillTriangle(
        centerX,
        centerY,
        centerZ,
        aX,
        aY,
        aZ,
        bX,
        bY,
        bZ,
        centerColor,
        edgeColor,
        edgeColor,
      );
      prevX = x;
      prevY = y;
    }
  }
}
