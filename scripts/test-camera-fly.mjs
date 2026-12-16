import assert from 'node:assert/strict';
import { createServer } from 'vite';

const server = await createServer({
  appType: 'custom',
  server: { middlewareMode: true },
  logLevel: 'error',
});

const PITCH_LIMIT = 1.45;
const NEAR = 0.1;
const FAR = 120;

function close(actual, expected, tolerance, message) {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance,
    `${message}: expected ${expected}, got ${actual} (tolerance ${tolerance})`,
  );
}

function closeVec(actual, expected, tolerance, message) {
  assert.equal(actual.length, expected.length, `${message}: length`);
  for (let i = 0; i < expected.length; i += 1) {
    close(actual[i], expected[i], tolerance, `${message}[${i}]`);
  }
}

const length3 = (v) => Math.hypot(v[0], v[1], v[2]);
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale3 = (v, s) => [v[0] * s, v[1] * s, v[2] * s];
const normalize3 = (v) => {
  const len = length3(v);
  return [v[0] / len, v[1] / len, v[2] / len];
};

// Independent restatement of the documented fly-camera basis:
// forward = [-sin(yaw)cos(pitch), sin(pitch), -cos(yaw)cos(pitch)]
// right   = [cos(yaw), 0, -sin(yaw)]
function forwardOf(state) {
  return [
    -Math.sin(state.yaw) * Math.cos(state.pitch),
    Math.sin(state.pitch),
    -Math.cos(state.yaw) * Math.cos(state.pitch),
  ];
}

function rightOf(yaw) {
  return [Math.cos(yaw), 0, -Math.sin(yaw)];
}

// Column-major mat4 * vec4 followed by the perspective divide. gl-matrix
// stores column c in indices c*4 .. c*4+3.
function project(viewProj, point) {
  const [x, y, z] = point;
  const clipX = viewProj[0] * x + viewProj[4] * y + viewProj[8] * z + viewProj[12];
  const clipY = viewProj[1] * x + viewProj[5] * y + viewProj[9] * z + viewProj[13];
  const clipZ = viewProj[2] * x + viewProj[6] * y + viewProj[10] * z + viewProj[14];
  const clipW = viewProj[3] * x + viewProj[7] * y + viewProj[11] * z + viewProj[15];
  return [clipX / clipW, clipY / clipW, clipZ / clipW];
}

// Independent restatement of computeCameraPose's 3D orbit target/distance for
// the 'editor' framing (zero orbit amplitudes, so time does not matter).
function editorOrbit(camera, view) {
  const config = camera.getCameraFraming('editor');
  const yaw = config.yawBase + view.yawOffset;
  const elevation = Math.max(
    -1.35,
    Math.min(1.35, config.elevationBase + view.elevationOffset),
  );
  const sinYaw = Math.sin(yaw);
  const cosYaw = Math.cos(yaw);
  const sinElevation = Math.sin(elevation);
  const cosElevation = Math.cos(elevation);
  const right = [cosYaw, 0, -sinYaw];
  const up = [-sinYaw * sinElevation, cosElevation, -cosYaw * sinElevation];
  return {
    yaw,
    elevation,
    right,
    up,
    distance: config.distance / Math.max(0.05, view.zoom),
    target: [
      view.panX * right[0] + view.panY * up[0],
      view.panY * up[1],
      config.targetZ + view.panX * right[2] + view.panY * up[2],
    ],
  };
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function maxAbsDiff(a, b) {
  let max = 0;
  for (let i = 0; i < a.length; i += 1) max = Math.max(max, Math.abs(a[i] - b[i]));
  return max;
}

try {
  const camera = await server.ssrLoadModule('/src/renderer/core/camera.ts');

  // --- Existing camera API stays intact -------------------------------------
  for (const name of [
    'createFreeCameraFromView',
    'computeFreeCameraPose',
    'rotateFreeCamera',
    'moveFreeCamera',
    'computeCameraPose',
    'getCameraFraming',
    'createDefaultCameraView',
  ]) {
    assert.equal(typeof camera[name], 'function', `${name} must be exported`);
  }
  const editorConfig = camera.getCameraFraming('editor');
  assert.equal(editorConfig.distance, 11.5);
  assert.equal(editorConfig.yawBase, 0.34);
  assert.equal(editorConfig.elevationBase, 0.22);
  assert.ok(Math.abs(editorConfig.fovRadians - (38 * Math.PI) / 180) < 1e-15);
  const defaults = camera.createDefaultCameraView();
  assert.deepEqual(defaults, { zoom: 1, panX: 0, panY: 0, yawOffset: 0, elevationOffset: 0 });
  const pose2d = camera.computeCameraPose('2d', 800, 600, 0, 'editor', defaults);
  assert.deepEqual(pose2d.eye, [0, 0, 12], 'existing 2D camera eye must be unchanged');

  // --- Default editor view -> initial fly camera ----------------------------
  const orbitPose = camera.computeCameraPose('3d', 1280, 720, 0, 'editor', defaults);
  const fly = camera.createFreeCameraFromView(defaults);
  closeVec(fly.position, orbitPose.eye, 1e-6, 'default fly position vs computeCameraPose eye');

  const expectedEye = [
    Math.sin(0.34) * Math.cos(0.22) * 11.5,
    Math.sin(0.22) * 11.5,
    Math.cos(0.34) * Math.cos(0.22) * 11.5,
  ];
  closeVec(fly.position, expectedEye, 1e-9, 'default fly position formula');
  close(fly.yaw, 0.34, 1e-12, 'default fly yaw = yawBase');
  close(fly.pitch, -0.22, 1e-12, 'default fly pitch = -elevationBase');

  const defaultForward = forwardOf(fly);
  closeVec(
    defaultForward,
    [
      -Math.sin(0.34) * Math.cos(0.22),
      -Math.sin(0.22),
      -Math.cos(0.34) * Math.cos(0.22),
    ],
    1e-12,
    'default forward follows the documented convention',
  );
  const defaultTarget = [0, 0, 0];
  const defaultToTarget = normalize3(sub3(defaultTarget, fly.position));
  assert.ok(
    dot3(defaultForward, defaultToTarget) > 0.999,
    'default fly forward must point at the orbit target',
  );
  close(dot3(defaultForward, defaultToTarget), 1, 1e-9, 'default forward/target alignment');
  closeVec(
    [
      fly.position[0] + defaultForward[0] * 11.5,
      fly.position[1] + defaultForward[1] * 11.5,
      fly.position[2] + defaultForward[2] * 11.5,
    ],
    defaultTarget,
    1e-9,
    'orbit target must lie one orbit distance ahead of the fly camera',
  );

  // The initial free-camera projection must match the editor's orbit
  // projection, so the fullscreen preview opens on the exact editor view.
  const defaultFreePose = camera.computeFreeCameraPose(1280, 720, fly, 'editor');
  let maxViewProjDelta = maxAbsDiff(defaultFreePose.viewProj, orbitPose.viewProj);
  let maxNdcDelta = 0;
  assert.ok(
    maxViewProjDelta < 1e-5,
    `default free-camera viewProj must match the orbit viewProj (delta ${maxViewProjDelta})`,
  );
  closeVec(defaultFreePose.eye, fly.position, 1e-12, 'free pose eye equals state position');

  // --- Panned / zoomed / rotated / clamped orbit views ----------------------
  const viewCases = [
    {
      label: 'panned + zoomed + rotated',
      view: { zoom: 1.7, panX: 0.8, panY: -0.5, yawOffset: 0.4, elevationOffset: -0.6 },
    },
    {
      label: 'inverted yaw + high elevation',
      view: { zoom: 0.55, panX: -1.2, panY: 1.4, yawOffset: -2.3, elevationOffset: 1.05 },
    },
    {
      label: 'elevation clamped high',
      view: { zoom: 2.2, panX: 0.3, panY: 0.2, yawOffset: 0.1, elevationOffset: 5 },
    },
    {
      label: 'elevation clamped low',
      view: { zoom: 1.15, panX: -0.4, panY: 0.9, yawOffset: -0.7, elevationOffset: -5 },
    },
    {
      label: 'zoom clamped low',
      view: { zoom: 0.01, panX: 0.5, panY: -0.6, yawOffset: 1.2, elevationOffset: -0.3 },
    },
    {
      label: 'zoomed in',
      view: { zoom: 3.4, panX: 1.5, panY: -1.1, yawOffset: -0.9, elevationOffset: 0.8 },
    },
  ];

  for (const { label, view } of viewCases) {
    const caseOrbitPose = camera.computeCameraPose('3d', 1024, 768, 0, 'editor', view);
    const state = camera.createFreeCameraFromView(view);
    closeVec(state.position, caseOrbitPose.eye, 1e-6, `${label}: position vs computeCameraPose eye`);

    const orbit = editorOrbit(camera, view);
    const forward = forwardOf(state);
    close(state.yaw, orbit.yaw, 1e-12, `${label}: fly yaw = orbit yaw`);
    close(state.pitch, -orbit.elevation, 1e-12, `${label}: fly pitch = -orbit elevation`);
    assert.ok(
      Math.abs(state.pitch) <= PITCH_LIMIT,
      `${label}: initial pitch must stay inside the fly-camera clamp`,
    );

    const toTarget = normalize3(sub3(orbit.target, state.position));
    assert.ok(
      dot3(forward, toTarget) > 0.999,
      `${label}: forward must point at the orbit target (dot ${dot3(forward, toTarget)})`,
    );
    close(dot3(forward, toTarget), 1, 1e-9, `${label}: forward/target alignment`);
    closeVec(
      [
        state.position[0] + forward[0] * orbit.distance,
        state.position[1] + forward[1] * orbit.distance,
        state.position[2] + forward[2] * orbit.distance,
      ],
      orbit.target,
      1e-9,
      `${label}: target ahead at orbit distance`,
    );

    const freePose = camera.computeFreeCameraPose(1024, 768, state, 'editor');
    // Project the target with both matrices (matrix entries may differ in the
    // last float bits because the eye is recomputed from a unit forward).
    const targetFromFree = project(freePose.viewProj, orbit.target);
    const targetFromOrbit = project(caseOrbitPose.viewProj, orbit.target);
    close(targetFromFree[0], targetFromOrbit[0], 1e-4, `${label}: target ndc x matches orbit view`);
    close(targetFromFree[1], targetFromOrbit[1], 1e-4, `${label}: target ndc y matches orbit view`);

    // Compare projected samples across the view. This is the observable
    // meaning of "starts on the same view", and it stays meaningful when the
    // camera is very far from the target.
    const samplePoints = [
      orbit.target,
      [
        orbit.target[0] + orbit.right[0] * 0.8 + orbit.up[0] * 0.5,
        orbit.target[1] + orbit.right[1] * 0.8 + orbit.up[1] * 0.5,
        orbit.target[2] + orbit.right[2] * 0.8 + orbit.up[2] * 0.5,
      ],
      [
        orbit.target[0] - orbit.right[0] * 0.6 - orbit.up[0] * 0.4,
        orbit.target[1] - orbit.right[1] * 0.6 - orbit.up[1] * 0.4,
        orbit.target[2] - orbit.right[2] * 0.6 - orbit.up[2] * 0.4,
      ],
      [
        state.position[0] + forward[0] * Math.min(orbit.distance, 5) + orbit.right[0] * 0.3,
        state.position[1] + forward[1] * Math.min(orbit.distance, 5) + orbit.right[1] * 0.3,
        state.position[2] + forward[2] * Math.min(orbit.distance, 5) + orbit.right[2] * 0.3,
      ],
      [
        state.position[0] + forward[0] * Math.min(orbit.distance, 20) - orbit.up[0] * 0.4,
        state.position[1] + forward[1] * Math.min(orbit.distance, 20) - orbit.up[1] * 0.4,
        state.position[2] + forward[2] * Math.min(orbit.distance, 20) - orbit.up[2] * 0.4,
      ],
    ];
    let caseNdcDelta = 0;
    for (const point of samplePoints) {
      const fromFree = project(freePose.viewProj, point);
      const fromOrbit = project(caseOrbitPose.viewProj, point);
      for (let axis = 0; axis < 3; axis += 1) {
        caseNdcDelta = Math.max(caseNdcDelta, Math.abs(fromFree[axis] - fromOrbit[axis]));
      }
    }
    maxNdcDelta = Math.max(maxNdcDelta, caseNdcDelta);
    assert.ok(
      caseNdcDelta < 1e-4,
      `${label}: free and orbit projections must agree (max NDC delta ${caseNdcDelta})`,
    );

    // Raw matrix entries also match at normal viewing distances. At the
    // zoom-clamped case the eye is 230 units out, so lookAt's float32
    // center (= eye + forward) loses ~1e-5 of direction precision and the
    // raw translation entries drift even though the projected view matches.
    const eyeMagnitude = length3(state.position);
    if (eyeMagnitude < 50) {
      const viewProjDelta = maxAbsDiff(freePose.viewProj, caseOrbitPose.viewProj);
      maxViewProjDelta = Math.max(maxViewProjDelta, viewProjDelta);
      assert.ok(
        viewProjDelta < 1e-4,
        `${label}: free viewProj must match the orbit viewProj (delta ${viewProjDelta})`,
      );
    }
  }

  // --- Screen-space convention: forward = -Z, right = +X at yaw 0 -----------
  const originState = { position: [0, 0, 0], yaw: 0, pitch: 0 };
  const originPose = camera.computeFreeCameraPose(800, 600, originState);
  const originFov = camera.getCameraFraming('editor').fovRadians;
  const originAspect = 800 / 600;
  const originAhead = project(originPose.viewProj, [0, 0, -5]);
  close(originAhead[0], 0, 1e-6, 'yaw 0: -Z point at NDC center x');
  close(originAhead[1], 0, 1e-6, 'yaw 0: -Z point at NDC center y');
  assert.ok(originAhead[2] > 0 && originAhead[2] < 1, 'yaw 0: -Z point lies in front of the camera');

  const originRightEdge = project(originPose.viewProj, [
    5 * Math.tan(originFov / 2) * originAspect,
    0,
    -5,
  ]);
  close(originRightEdge[0], 1, 1e-5, 'yaw 0: +X offset maps to the right NDC edge');
  close(originRightEdge[1], 0, 1e-5, 'yaw 0: +X offset stays on the horizontal centerline');
  const originTopEdge = project(originPose.viewProj, [0, 5 * Math.tan(originFov / 2), -5]);
  close(originTopEdge[1], 1, 1e-5, 'yaw 0: +Y offset maps to the top NDC edge');

  // Point directly in front of an arbitrary pose projects to the NDC center.
  const arbitrary = { position: [2, 3, 4], yaw: 0.7, pitch: 0.2 };
  const arbitraryPose = camera.computeFreeCameraPose(1024, 768, arbitrary, 'editor');
  const arbitraryForward = forwardOf(arbitrary);
  const arbitraryAhead = project(
    arbitraryPose.viewProj,
    scale3(arbitraryForward, 5).map((component, index) => component + arbitrary.position[index]),
  );
  close(arbitraryAhead[0], 0, 1e-5, 'arbitrary pose: point ahead at NDC center x');
  close(arbitraryAhead[1], 0, 1e-5, 'arbitrary pose: point ahead at NDC center y');
  assert.ok(arbitraryAhead[2] > 0 && arbitraryAhead[2] < 1, 'arbitrary pose: point ahead in depth range');

  // A point on the camera's documented right vector projects to +NDC x.
  for (const state of [
    { position: [0, 0, 0], yaw: 0, pitch: 0 },
    { position: [0, 0, 0], yaw: Math.PI / 2, pitch: 0 },
    { position: [1, 2, 3], yaw: 0.42, pitch: 0.28 },
  ]) {
    const fov = camera.getCameraFraming('editor').fovRadians;
    const pose = camera.computeFreeCameraPose(800, 600, state);
    const forward = forwardOf(state);
    const right = rightOf(state.yaw);
    const halfWidth = 5 * Math.tan(fov / 2) * (800 / 600);
    const edgePoint = [
      state.position[0] + forward[0] * 5 + right[0] * halfWidth,
      state.position[1] + forward[1] * 5 + right[1] * halfWidth,
      state.position[2] + forward[2] * 5 + right[2] * halfWidth,
    ];
    const ndc = project(pose.viewProj, edgePoint);
    close(ndc[0], 1, 1e-4, `right vector maps to +NDC x (yaw ${state.yaw})`);
    close(ndc[1], 0, 1e-4, `right vector stays on the horizontal centerline (yaw ${state.yaw})`);
  }

  // Near/far + framing FOV/aspect.
  const nearNdc = project(originPose.viewProj, [0, 0, -NEAR]);
  close(nearNdc[2], 0, 1e-4, 'near plane maps to NDC z 0 (perspectiveZO)');
  const farNdc = project(originPose.viewProj, [0, 0, -FAR]);
  close(farNdc[2], 1, 1e-4, 'far plane maps to NDC z 1 (perspectiveZO)');
  assert.ok(project(originPose.viewProj, [0, 0, -0.05])[2] < 0, 'points before near clip at z < 0');
  assert.ok(project(originPose.viewProj, [0, 0, -200])[2] > 1, 'points beyond far clip at z > 1');

  for (const framing of ['editor', 'magic', 'heart', 'constellation']) {
    const fov = camera.getCameraFraming(framing).fovRadians;
    const pose = camera.computeFreeCameraPose(800, 600, originState, framing);
    const topEdge = project(pose.viewProj, [0, 5 * Math.tan(fov / 2), -5]);
    close(topEdge[1], 1, 1e-5, `${framing}: top edge NDC y uses the framing fov`);
  }

  // height <= 0 clamps to 1 so the aspect never divides by zero or flips sign.
  const heightZero = camera.computeFreeCameraPose(800, 0, originState);
  const heightOne = camera.computeFreeCameraPose(800, 1, originState);
  const heightNegative = camera.computeFreeCameraPose(800, -4, originState);
  assert.deepEqual(Array.from(heightZero.viewProj), Array.from(heightOne.viewProj));
  assert.deepEqual(Array.from(heightNegative.viewProj), Array.from(heightOne.viewProj));
  for (const value of heightZero.viewProj) {
    assert.ok(Number.isFinite(value), 'aspect clamp must keep the projection finite');
  }

  // Default framing is 'editor' (matches an explicit request for it).
  assert.deepEqual(
    Array.from(camera.computeFreeCameraPose(800, 600, arbitrary).viewProj),
    Array.from(camera.computeFreeCameraPose(800, 600, arbitrary, 'editor').viewProj),
  );

  // --- Pitch clamping and look direction ------------------------------------
  const baseState = { position: [1.5, -0.75, 4.25], yaw: 0.3, pitch: 0 };
  const baseSnapshot = structuredClone(baseState);
  const clampedUp = camera.rotateFreeCamera(baseState, 0, 2.5);
  close(clampedUp.pitch, PITCH_LIMIT, 1e-12, 'pitch clamps at +1.45');
  const clampedDown = camera.rotateFreeCamera(baseState, 0, -2.5);
  close(clampedDown.pitch, -PITCH_LIMIT, 1e-12, 'pitch clamps at -1.45');
  close(camera.rotateFreeCamera({ ...baseState, pitch: 1.4 }, 0, 0.2).pitch, PITCH_LIMIT, 1e-12);
  close(camera.rotateFreeCamera({ ...baseState, pitch: -1.4 }, 0, -0.2).pitch, -PITCH_LIMIT, 1e-12);

  const pitchedUp = camera.rotateFreeCamera(baseState, 0, 0.35);
  close(pitchedUp.pitch, 0.35, 1e-12, 'pitch adds delta inside the clamp');
  close(forwardOf(pitchedUp)[1], Math.sin(0.35), 1e-12, 'positive pitch raises forward.y');
  assert.ok(forwardOf(pitchedUp)[1] > 0, 'positive pitch must look up');
  const pitchedDown = camera.rotateFreeCamera(baseState, 0, -0.35);
  assert.ok(forwardOf(pitchedDown)[1] < 0, 'negative pitch must look down');
  close(forwardOf(clampedUp)[1], Math.sin(PITCH_LIMIT), 1e-12, 'clamped-up forward stays finite/up');
  close(forwardOf(clampedDown)[1], Math.sin(-PITCH_LIMIT), 1e-12, 'clamped-down forward stays finite/down');
  closeVec(clampedUp.position, baseState.position, 1e-12, 'rotation preserves position');
  closeVec(clampedDown.position, baseState.position, 1e-12, 'clamped rotation preserves position');
  close(clampedUp.yaw, baseState.yaw, 1e-12, 'zero yaw delta keeps yaw');
  assert.deepEqual(baseState, baseSnapshot, 'rotateFreeCamera must not mutate its state input');
  assert.notEqual(clampedUp, baseState, 'rotateFreeCamera must return a new state');
  assert.notEqual(clampedUp.position, baseState.position, 'rotateFreeCamera must copy position');

  // --- Yaw sign: positive deltaYaw turns left (toward -X when facing -Z) -----
  const yawZero = { position: [0, 0, 0], yaw: 0, pitch: 0 };
  const turnedLeft = camera.rotateFreeCamera(yawZero, 0.1, 0);
  close(turnedLeft.yaw, 0.1, 1e-12, 'positive yaw delta is added');
  assert.ok(forwardOf(turnedLeft)[0] < 0, 'positive deltaYaw turns left toward -X');
  closeVec(
    forwardOf(turnedLeft),
    [-Math.sin(0.1), 0, -Math.cos(0.1)],
    1e-12,
    'positive yaw forward',
  );
  closeVec(rightOf(turnedLeft.yaw), [Math.cos(0.1), 0, -Math.sin(0.1)], 1e-12, 'positive yaw right');
  assert.ok(dot3(forwardOf(turnedLeft), rightOf(0)) < 0, 'left turn moves forward away from +X');

  const turnedRight = camera.rotateFreeCamera(yawZero, -0.1, 0);
  assert.ok(forwardOf(turnedRight)[0] > 0, 'negative deltaYaw turns right toward +X');
  closeVec(
    forwardOf(turnedRight),
    [Math.sin(0.1), 0, -Math.cos(0.1)],
    1e-12,
    'negative yaw forward',
  );

  // A quarter turn left: old left (-X) becomes forward and old forward (-Z)
  // becomes right, which pins down the handedness of positive yaw.
  const quarterLeft = camera.rotateFreeCamera(yawZero, Math.PI / 2, 0);
  closeVec(forwardOf(quarterLeft), [-1, 0, 0], 1e-12, '90 deg left forward');
  closeVec(rightOf(quarterLeft.yaw), [0, 0, -1], 1e-12, '90 deg left right');
  close(quarterLeft.yaw, Math.PI / 2, 1e-12, 'quarter turn yaw delta');

  // Yaw is not required to wrap; a full turn must reproduce the same forward.
  const fullTurn = camera.rotateFreeCamera(yawZero, Math.PI * 2, 0);
  closeVec(forwardOf(fullTurn), [0, 0, -1], 1e-9, 'full yaw turn reproduces the forward vector');

  // --- WASD/EQ movement ------------------------------------------------------
  const MOVE_SPEED = 7.5;
  const MOVE_DT = 0.4;
  const STEP = MOVE_SPEED * MOVE_DT;
  const moveState = { position: [2.5, -1.25, 4.5], yaw: 0.42, pitch: 0.28 };
  const moveForward = forwardOf(moveState);
  const moveRight = rightOf(moveState.yaw);
  const moved = (input, state = moveState, speed = MOVE_SPEED, dt = MOVE_DT) =>
    camera.moveFreeCamera(state, input, speed, dt);
  const displacement = (input, state = moveState) =>
    sub3(moved(input, state).position, state.position);

  closeVec(
    displacement({ forward: 1, right: 0, up: 0 }),
    scale3(moveForward, STEP),
    1e-9,
    'W moves along the camera forward',
  );
  closeVec(
    displacement({ forward: -1, right: 0, up: 0 }),
    scale3(moveForward, -STEP),
    1e-9,
    'S moves against the camera forward',
  );
  closeVec(
    displacement({ forward: 0, right: 1, up: 0 }),
    scale3(moveRight, STEP),
    1e-9,
    'D moves along the camera right',
  );
  closeVec(
    displacement({ forward: 0, right: -1, up: 0 }),
    scale3(moveRight, -STEP),
    1e-9,
    'A moves against the camera right',
  );
  closeVec(
    displacement({ forward: 0, right: 0, up: 1 }),
    [0, STEP, 0],
    1e-9,
    'E moves along world +Y',
  );
  closeVec(
    displacement({ forward: 0, right: 0, up: -1 }),
    [0, -STEP, 0],
    1e-9,
    'Q moves along world -Y',
  );
  const rightMove = moved({ forward: 0, right: 1, up: 0 });
  close(rightMove.position[1], moveState.position[1], 1e-12, 'D keeps the camera height');

  // Cardinal axes at yaw 0: W = -Z, D = +X, E = +Y, and opposites.
  const cardinalState = { position: [0, 0, 0], yaw: 0, pitch: 0 };
  const cardinalDelta = (input) =>
    sub3(moved(input, cardinalState, 2.5, 1).position, cardinalState.position);
  closeVec(cardinalDelta({ forward: 1, right: 0, up: 0 }), [0, 0, -2.5], 1e-12, 'W at yaw 0 = -Z');
  closeVec(cardinalDelta({ forward: -1, right: 0, up: 0 }), [0, 0, 2.5], 1e-12, 'S at yaw 0 = +Z');
  closeVec(cardinalDelta({ forward: 0, right: 1, up: 0 }), [2.5, 0, 0], 1e-12, 'D at yaw 0 = +X');
  closeVec(cardinalDelta({ forward: 0, right: -1, up: 0 }), [-2.5, 0, 0], 1e-12, 'A at yaw 0 = -X');
  closeVec(cardinalDelta({ forward: 0, right: 0, up: 1 }), [0, 2.5, 0], 1e-12, 'E = +Y');
  closeVec(cardinalDelta({ forward: 0, right: 0, up: -1 }), [0, -2.5, 0], 1e-12, 'Q = -Y');

  // Exhaustive digital-input check: every non-zero {-1,0,1}^3 combination is
  // unit speed at most, moves exactly along the combined direction, and is not
  // faster than a single axis.
  let combos = 0;
  for (const forwardInput of [-1, 0, 1]) {
    for (const rightInput of [-1, 0, 1]) {
      for (const upInput of [-1, 0, 1]) {
        if (forwardInput === 0 && rightInput === 0 && upInput === 0) continue;
        const input = { forward: forwardInput, right: rightInput, up: upInput };
        const delta = displacement(input);
        const raw = [
          forwardInput * moveForward[0] + rightInput * moveRight[0],
          forwardInput * moveForward[1] + upInput,
          forwardInput * moveForward[2] + rightInput * moveRight[2],
        ];
        const rawLength = length3(raw);
        const deltaLength = length3(delta);
        const label = `input (${forwardInput},${rightInput},${upInput})`;
        close(deltaLength, Math.min(1, rawLength) * STEP, 1e-9, `${label}: speed`);
        close(dot3(normalize3(delta), normalize3(raw)), 1, 1e-9, `${label}: direction`);
        assert.ok(deltaLength <= STEP + 1e-9, `${label}: must not exceed unit speed`);
        combos += 1;
      }
    }
  }
  const diagonalW = displacement({ forward: 1, right: 1, up: 0 });
  close(length3(diagonalW), STEP, 1e-9, 'W+D diagonal is normalized to unit speed');
  const diagonalWE = displacement({ forward: 1, right: 0, up: 1 });
  close(length3(diagonalWE), STEP, 1e-9, 'W+E diagonal is normalized to unit speed');
  const diagonalAll = displacement({ forward: 1, right: 1, up: 1 });
  close(length3(diagonalAll), STEP, 1e-9, 'W+D+E is normalized to unit speed');

  // Sub-unit analog input is *not* scaled up to full speed.
  const halfForward = displacement({ forward: 0.5, right: 0, up: 0 });
  closeVec(halfForward, scale3(moveForward, 0.5 * STEP), 1e-9, 'half W moves half a step');
  const partialDiagonal = displacement({ forward: 0.5, right: 0.5, up: 0 });
  close(length3(partialDiagonal), Math.SQRT1_2 * STEP, 1e-9, 'sub-unit diagonal stays proportionally slow');
  const overUnitPartial = displacement({ forward: 0.8, right: 0.8, up: 0 });
  close(length3(overUnitPartial), STEP, 1e-9, 'diagonal crossing unit length is normalized');

  // dt handling and preserved orientation.
  const still = moved({ forward: 1, right: 1, up: 1 }, moveState, MOVE_SPEED, 0);
  assert.deepEqual(still.position, moveState.position, 'dt = 0 must not move');
  assert.equal(still.yaw, moveState.yaw, 'dt = 0 preserves yaw');
  assert.equal(still.pitch, moveState.pitch, 'dt = 0 preserves pitch');
  assert.notEqual(still, moveState);
  const rewound = moved({ forward: 1, right: -1, up: 1 }, moveState, MOVE_SPEED, -3);
  assert.deepEqual(rewound.position, moveState.position, 'negative dt must not move');
  const zeroSpeed = moved({ forward: 1, right: 0, up: 0 }, moveState, 0, 2);
  assert.deepEqual(zeroSpeed.position, moveState.position, 'zero speed must not move');
  const movedState = moved({ forward: 1, right: -0.5, up: 0.25 });
  assert.equal(movedState.yaw, moveState.yaw, 'movement preserves yaw');
  assert.equal(movedState.pitch, moveState.pitch, 'movement preserves pitch');
  assert.notEqual(movedState, moveState);
  assert.notEqual(movedState.position, moveState.position);
  assert.deepEqual(moveState.position, [2.5, -1.25, 4.5], 'moveFreeCamera must not mutate its state input');

  // --- Inputs are never mutated (frozen inputs would throw on writes) --------
  const frozenState = deepFreeze({ position: [1.5, -0.75, 4.25], yaw: 0.3, pitch: 0.1 });
  const frozenInput = deepFreeze({ forward: 1, right: -1, up: 0.5 });
  const frozenView = deepFreeze({
    zoom: 1.25,
    panX: 0.2,
    panY: -0.3,
    yawOffset: 0.15,
    elevationOffset: 0.05,
  });
  const frozenStateSnapshot = {
    position: [1.5, -0.75, 4.25],
    yaw: 0.3,
    pitch: 0.1,
  };
  const frozenInputSnapshot = { forward: 1, right: -1, up: 0.5 };
  const frozenViewSnapshot = {
    zoom: 1.25,
    panX: 0.2,
    panY: -0.3,
    yawOffset: 0.15,
    elevationOffset: 0.05,
  };

  const frozenRotated = camera.rotateFreeCamera(frozenState, 0.2, -0.05);
  assert.deepEqual(frozenState, frozenStateSnapshot, 'rotateFreeCamera must not mutate state');
  close(frozenRotated.yaw, 0.5, 1e-12, 'frozen rotation yaw');
  close(frozenRotated.pitch, 0.05, 1e-12, 'frozen rotation pitch');
  assert.deepEqual(frozenRotated.position, frozenStateSnapshot.position);

  const frozenMoved = camera.moveFreeCamera(frozenState, frozenInput, 4, 0.25);
  assert.deepEqual(frozenState, frozenStateSnapshot, 'moveFreeCamera must not mutate state');
  assert.deepEqual(frozenInput, frozenInputSnapshot, 'moveFreeCamera must not mutate input');
  assert.notEqual(frozenMoved, frozenState);
  assert.notEqual(frozenMoved.position, frozenState.position);

  const frozenFly = camera.createFreeCameraFromView(frozenView);
  assert.deepEqual(frozenView, frozenViewSnapshot, 'createFreeCameraFromView must not mutate viewState');
  const frozenFlyOrbit = camera.computeCameraPose('3d', 800, 600, 0, 'editor', frozenViewSnapshot);
  closeVec(frozenFly.position, frozenFlyOrbit.eye, 1e-6, 'frozen view -> fly position');

  const frozenPose = camera.computeFreeCameraPose(640, 480, frozenState, 'editor');
  assert.deepEqual(frozenState, frozenStateSnapshot, 'computeFreeCameraPose must not mutate state');
  assert.deepEqual(frozenPose.eye, frozenStateSnapshot.position, 'pose eye equals state position');
  assert.equal(frozenPose.viewProj.length, 16);
  assert.ok(ArrayBuffer.isView(frozenPose.viewProj), 'viewProj must be a typed array');
  for (const value of frozenPose.viewProj) {
    assert.ok(Number.isFinite(value), 'viewProj must contain only finite values');
  }

  console.log(
    `Camera fly OK: default eye [${fly.position.map((v) => v.toFixed(4)).join(', ')}], ` +
      `${viewCases.length + 1} orbit->fly views, ${combos} WASD/EQ combos, ` +
      `pitch clamp +/-${PITCH_LIMIT}, max viewProj delta ${maxViewProjDelta.toExponential(2)}, ` +
      `max NDC delta ${maxNdcDelta.toExponential(2)}.`,
  );
} finally {
  await server.close();
}
