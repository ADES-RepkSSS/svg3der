import { mat4, vec3 } from 'gl-matrix';
import { computeCameraPose, getCameraFraming } from '../core/camera';
import type { CameraPose, CameraViewState, ViewMode } from '../core/camera';
import type { EditorPlane } from './model';
import { getPlaneFrame } from './planeFrame';

export const EDITOR_2D_HALF_HEIGHT = getCameraFraming('editor').halfHeight2D;

export function computeEditorCameraPose(
  mode: ViewMode,
  width: number,
  height: number,
  activePlane: EditorPlane,
  viewState: CameraViewState,
): CameraPose {
  if (mode === '3d') {
    return computeCameraPose('3d', width, height, 0, 'editor', viewState);
  }

  const aspect = width / Math.max(1, height);
  const zoom = Math.max(0.05, viewState.zoom);
  const halfHeight = EDITOR_2D_HALF_HEIGHT / zoom;
  const halfWidth = halfHeight * aspect;
  const frame = getPlaneFrame(activePlane);
  const proj = mat4.create();
  const view = mat4.create();
  const viewProj = mat4.create();

  mat4.orthoZO(
    proj,
    viewState.panX - halfWidth,
    viewState.panX + halfWidth,
    viewState.panY - halfHeight,
    viewState.panY + halfHeight,
    0.1,
    80,
  );
  const eye = vec3.fromValues(
    frame.ox + frame.nx * 12,
    frame.oy + frame.ny * 12,
    frame.oz + frame.nz * 12,
  );
  const target = vec3.fromValues(frame.ox, frame.oy, frame.oz);
  const up = vec3.fromValues(frame.ux, frame.uy, frame.uz);
  mat4.lookAt(view, eye, target, up);
  mat4.multiply(viewProj, proj, view);
  return {
    viewProj: viewProj as Float32Array,
    eye: [eye[0], eye[1], eye[2]],
  };
}

/** Exact active-plane local extents at the current zoom. */
export function editor2DHalfExtents(viewState: CameraViewState, aspect: number): {
  halfWidth: number;
  halfHeight: number;
} {
  const halfHeight = EDITOR_2D_HALF_HEIGHT / Math.max(0.05, viewState.zoom);
  return { halfWidth: halfHeight * aspect, halfHeight };
}
