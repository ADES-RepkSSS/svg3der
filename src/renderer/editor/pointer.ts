import { mat4, vec4 } from 'gl-matrix';
import { getCameraFraming } from '../core/camera';
import type { CameraViewState, ViewMode } from '../core/camera';
import type { EditorPlane, LocalPoint } from './model';
import { projectPoint } from './picking';
import { getPlaneFrame, localPointToWorld } from './planeFrame';

export function editorLocalToScreen(
  mode: ViewMode,
  width: number,
  height: number,
  plane: EditorPlane,
  point: LocalPoint,
  view: CameraViewState,
  viewProj: Float32Array,
): [number, number] | null {
  if (mode === '2d') {
    const halfHeight =
      getCameraFraming('editor').halfHeight2D / Math.max(0.05, view.zoom);
    const scale = height / (2 * halfHeight);
    return [
      width / 2 + (point[0] - view.panX) * scale,
      height / 2 - (point[1] - view.panY) * scale,
    ];
  }
  const frame = getPlaneFrame(plane);
  const world = localPointToWorld(frame, point);
  return projectPoint(viewProj, world[0], world[1], world[2], width, height);
}

export function editorScreenToLocal(
  mode: ViewMode,
  width: number,
  height: number,
  plane: EditorPlane,
  x: number,
  y: number,
  view: CameraViewState,
  viewProj: Float32Array,
): [number, number] | null {
  if (mode === '2d') {
    const halfHeight =
      getCameraFraming('editor').halfHeight2D / Math.max(0.05, view.zoom);
    const scale = height / (2 * halfHeight);
    return [
      view.panX + (x - width / 2) / scale,
      view.panY + (height / 2 - y) / scale,
    ];
  }
  const inverse = mat4.create();
  if (!mat4.invert(inverse, viewProj as unknown as mat4)) return null;
  const unproject = (ndcZ: number): [number, number, number] | null => {
    const value = vec4.fromValues(
      (x / width) * 2 - 1,
      1 - (y / height) * 2,
      ndcZ,
      1,
    );
    vec4.transformMat4(value, value, inverse);
    if (Math.abs(value[3]) < 1e-9) return null;
    return [value[0] / value[3], value[1] / value[3], value[2] / value[3]];
  };
  // WebGPU clip-space depth is 0..1.
  const near = unproject(0);
  const far = unproject(1);
  if (!near || !far) return null;
  const dx = far[0] - near[0];
  const dy = far[1] - near[1];
  const dz = far[2] - near[2];
  const frame = getPlaneFrame(plane);
  const denominator = dx * frame.nx + dy * frame.ny + dz * frame.nz;
  if (Math.abs(denominator) < 1e-9) return null;
  const t =
    ((frame.ox - near[0]) * frame.nx +
      (frame.oy - near[1]) * frame.ny +
      (frame.oz - near[2]) * frame.nz) /
    denominator;
  const worldX = near[0] + dx * t;
  const worldY = near[1] + dy * t;
  const worldZ = near[2] + dz * t;
  const localX =
    (worldX - frame.ox) * frame.rx +
    (worldY - frame.oy) * frame.ry +
    (worldZ - frame.oz) * frame.rz;
  const localY =
    (worldX - frame.ox) * frame.ux +
    (worldY - frame.oy) * frame.uy +
    (worldZ - frame.oz) * frame.uz;
  return [localX, localY];
}
