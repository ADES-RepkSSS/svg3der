import { mat4, vec3 } from 'gl-matrix';

export type ViewMode = '3d' | '2d';
export type CameraFraming = 'magic' | 'heart' | 'constellation' | 'editor';

export interface CameraViewState {
  zoom: number;
  /** 2D: world-plane center. 3D: camera-screen-plane pan offset in world units. */
  panX: number;
  panY: number;
  yawOffset: number;
  elevationOffset: number;
}

export interface CameraFramingConfig {
  halfHeight2D: number;
  distance: number;
  yawBase: number;
  yawAmplitude: number;
  elevationBase: number;
  elevationAmplitude: number;
  targetZ: number;
  fovRadians: number;
}

export interface CameraPose {
  viewProj: Float32Array;
  eye: [number, number, number];
}

export function createDefaultCameraView(): CameraViewState {
  return { zoom: 1, panX: 0, panY: 0, yawOffset: 0, elevationOffset: 0 };
}

export function getCameraFraming(framing: CameraFraming): CameraFramingConfig {
  if (framing === 'editor') {
    return {
      halfHeight2D: 2.05,
      distance: 11.5,
      yawBase: 0.34,
      yawAmplitude: 0,
      elevationBase: 0.22,
      elevationAmplitude: 0,
      targetZ: 0,
      fovRadians: (38 * Math.PI) / 180,
    };
  }
  if (framing === 'heart') {
    return {
      halfHeight2D: 1.98,
      distance: 6.45,
      yawBase: 0.22,
      yawAmplitude: 0.32,
      elevationBase: 0.09,
      elevationAmplitude: 0.045,
      targetZ: 0,
      fovRadians: (38 * Math.PI) / 180,
    };
  }
  if (framing === 'constellation') {
    return {
      halfHeight2D: 4.25,
      distance: 13.2,
      yawBase: 0.25,
      yawAmplitude: 0.36,
      elevationBase: 0.105,
      elevationAmplitude: 0.04,
      targetZ: -0.15,
      fovRadians: (38 * Math.PI) / 180,
    };
  }
  return {
    halfHeight2D: 3.72,
    distance: 11.5,
    yawBase: 0.32,
    yawAmplitude: 0.55,
    elevationBase: 0.12,
    elevationAmplitude: 0.06,
    targetZ: -0.1,
    fovRadians: (38 * Math.PI) / 180,
  };
}

export function computeCameraPose(
  mode: ViewMode,
  width: number,
  height: number,
  time: number,
  framing: CameraFraming = 'magic',
  viewState?: CameraViewState,
): CameraPose {
  const aspect = width / Math.max(1, height);
  const proj = mat4.create();
  const view = mat4.create();
  const viewProj = mat4.create();
  const config = getCameraFraming(framing);
  const zoom = Math.max(0.05, viewState?.zoom ?? 1);
  const panX = viewState?.panX ?? 0;
  const panY = viewState?.panY ?? 0;

  if (mode === '2d') {
    const halfHeight = config.halfHeight2D / zoom;
    const halfWidth = halfHeight * aspect;
    mat4.orthoZO(
      proj,
      panX - halfWidth,
      panX + halfWidth,
      panY - halfHeight,
      panY + halfHeight,
      0.1,
      50,
    );
    mat4.lookAt(
      view,
      vec3.fromValues(panX, panY, 12),
      vec3.fromValues(panX, panY, 0),
      vec3.fromValues(0, 1, 0),
    );
    mat4.multiply(viewProj, proj, view);
    return { viewProj: viewProj as Float32Array, eye: [panX, panY, 12] };
  }

  // Stay in a three-quarter front arc by default. User orbit offsets can move
  // away from that default for arbitrary-region inspection.
  const yaw =
    config.yawBase +
    Math.sin(time * 0.22) * config.yawAmplitude +
    (viewState?.yawOffset ?? 0);
  const elevation = Math.max(
    -1.35,
    Math.min(
      1.35,
      config.elevationBase +
        Math.sin(time * 0.17) * config.elevationAmplitude +
        (viewState?.elevationOffset ?? 0),
    ),
  );
  const distance = config.distance / zoom;
  const cosElevation = Math.cos(elevation);
  const sinElevation = Math.sin(elevation);
  const sinYaw = Math.sin(yaw);
  const cosYaw = Math.cos(yaw);

  const dirX = sinYaw * cosElevation;
  const dirY = sinElevation;
  const dirZ = cosYaw * cosElevation;
  const rightX = cosYaw;
  const rightZ = -sinYaw;
  const upX = -sinYaw * sinElevation;
  const upY = cosElevation;
  const upZ = -cosYaw * sinElevation;

  const targetX = panX * rightX + panY * upX;
  const targetY = panY * upY;
  const targetZ = config.targetZ + panX * rightZ + panY * upZ;
  const eye: [number, number, number] = [
    targetX + dirX * distance,
    targetY + dirY * distance,
    targetZ + dirZ * distance,
  ];

  mat4.perspectiveZO(proj, config.fovRadians, aspect, 0.1, 120);
  mat4.lookAt(
    view,
    vec3.fromValues(eye[0], eye[1], eye[2]),
    vec3.fromValues(targetX, targetY, targetZ),
    vec3.fromValues(0, 1, 0),
  );
  mat4.multiply(viewProj, proj, view);
  return { viewProj: viewProj as Float32Array, eye };
}

// --- Free-fly camera (fullscreen 3D preview) --------------------------------

export interface FreeCameraState {
  /** Camera eye in world coordinates. */
  position: [number, number, number];
  /** Radians; yaw 0 faces -Z. */
  yaw: number;
  /** Radians; positive looks up. Clamped by rotateFreeCamera. */
  pitch: number;
}

export interface FreeCameraInput {
  /** -1..1 (W positive, S negative). */
  forward: number;
  /** -1..1 (D positive, A negative). */
  right: number;
  /** -1..1 (E positive, Q negative). */
  up: number;
}

const FREE_CAMERA_PITCH_LIMIT = 1.45;

/**
 * Fly-camera forward for the shared convention: yaw 0 faces -Z, pitch > 0
 * looks up, and +X is right when yaw is 0.
 */
function freeCameraForward(yaw: number, pitch: number): [number, number, number] {
  const cosPitch = Math.cos(pitch);
  return [-Math.sin(yaw) * cosPitch, Math.sin(pitch), -Math.cos(yaw) * cosPitch];
}

/**
 * Seed a free-fly camera from the editor's 3D orbit view so the fullscreen
 * preview opens on exactly the same view as the editor view / 3D inset.
 */
export function createFreeCameraFromView(viewState: CameraViewState): FreeCameraState {
  const config = getCameraFraming('editor');
  const zoom = Math.max(0.05, viewState?.zoom ?? 1);
  const panX = viewState?.panX ?? 0;
  const panY = viewState?.panY ?? 0;
  // 'editor' framing has zero orbit amplitudes, so time never affects the
  // initial pose. These mirror computeCameraPose's 3D path exactly.
  const yaw = config.yawBase + (viewState?.yawOffset ?? 0);
  const elevation = Math.max(
    -1.35,
    Math.min(1.35, config.elevationBase + (viewState?.elevationOffset ?? 0)),
  );
  const distance = config.distance / zoom;
  const cosElevation = Math.cos(elevation);
  const sinElevation = Math.sin(elevation);
  const sinYaw = Math.sin(yaw);
  const cosYaw = Math.cos(yaw);

  const dirX = sinYaw * cosElevation;
  const dirY = sinElevation;
  const dirZ = cosYaw * cosElevation;
  const rightX = cosYaw;
  const rightZ = -sinYaw;
  const upX = -sinYaw * sinElevation;
  const upY = cosElevation;
  const upZ = -cosYaw * sinElevation;

  const targetX = panX * rightX + panY * upX;
  const targetY = panY * upY;
  const targetZ = config.targetZ + panX * rightZ + panY * upZ;

  return {
    position: [
      targetX + dirX * distance,
      targetY + dirY * distance,
      targetZ + dirZ * distance,
    ],
    // The orbit camera sits at target + dir * distance, so the fly forward
    // (from eye toward target) is -dir. With the fly convention above that is
    // yaw = orbit yaw and pitch = -elevation.
    yaw,
    pitch: -elevation,
  };
}

export function computeFreeCameraPose(
  width: number,
  height: number,
  state: FreeCameraState,
  framing: CameraFraming = 'editor',
): CameraPose {
  const aspect = width / Math.max(1, height);
  const config = getCameraFraming(framing);
  const forward = freeCameraForward(state.yaw, state.pitch);
  const eyeX = state.position[0];
  const eyeY = state.position[1];
  const eyeZ = state.position[2];
  const proj = mat4.create();
  const view = mat4.create();
  const viewProj = mat4.create();

  mat4.perspectiveZO(proj, config.fovRadians, aspect, 0.1, 120);
  mat4.lookAt(
    view,
    vec3.fromValues(eyeX, eyeY, eyeZ),
    vec3.fromValues(eyeX + forward[0], eyeY + forward[1], eyeZ + forward[2]),
    vec3.fromValues(0, 1, 0),
  );
  mat4.multiply(viewProj, proj, view);
  return { viewProj: viewProj as Float32Array, eye: [eyeX, eyeY, eyeZ] };
}

export function rotateFreeCamera(
  state: FreeCameraState,
  deltaYaw: number,
  deltaPitch: number,
): FreeCameraState {
  return {
    position: [state.position[0], state.position[1], state.position[2]],
    yaw: state.yaw + deltaYaw,
    pitch: Math.max(
      -FREE_CAMERA_PITCH_LIMIT,
      Math.min(FREE_CAMERA_PITCH_LIMIT, state.pitch + deltaPitch),
    ),
  };
}

export function moveFreeCamera(
  state: FreeCameraState,
  input: FreeCameraInput,
  speed: number,
  dt: number,
): FreeCameraState {
  const forward = freeCameraForward(state.yaw, state.pitch);
  const rightX = Math.cos(state.yaw);
  const rightZ = -Math.sin(state.yaw);
  let dx = input.forward * forward[0] + input.right * rightX;
  let dy = input.forward * forward[1] + input.up;
  let dz = input.forward * forward[2] + input.right * rightZ;
  const length = Math.hypot(dx, dy, dz);
  if (length > 1) {
    dx /= length;
    dy /= length;
    dz /= length;
  }
  const step = speed * Math.max(0, dt);
  return {
    position: [
      state.position[0] + dx * step,
      state.position[1] + dy * step,
      state.position[2] + dz * step,
    ],
    yaw: state.yaw,
    pitch: state.pitch,
  };
}
