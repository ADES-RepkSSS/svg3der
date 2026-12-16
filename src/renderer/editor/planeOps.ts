import {
  addPlane,
  addPrimitiveObject,
  getPlane,
  updateObjectParam,
} from './document';
import { GeometryBuffer } from '../core/geometry';
import { evaluateEditorDocument } from './evaluate';
import type { EditorDocument, EditorObject, ObjectType } from './model';
import { getPlaneFrame, localPointToWorld } from './planeFrame';

const PLANE_LINE_TYPES = new Set<ObjectType>([
  'line',
  'guide',
  'geoLine',
  'geoRay',
  'geoSegment',
]);
const PLANE_POINT_TYPES = new Set<ObjectType>([
  'point',
  'intersectionPoint',
  'curvePoint',
  'vertexPoint',
  'geoMidpoint',
  'geoMirrorPoint',
  'geoCentralMirrorPoint',
  'geoRotatePoint',
  'geoRotationalSymmetryPoint',
]);

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function normalize(v: Vec3): Vec3 {
  const length = Math.hypot(v.x, v.y, v.z);
  if (length < 1e-8) return { x: 0, y: 0, z: 1 };
  return { x: v.x / length, y: v.y / length, z: v.z / length };
}

function rotateAroundAxis(v: Vec3, axis: Vec3, angle: number): Vec3 {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const axisCrossV = cross(axis, v);
  const axisDotV = dot(axis, v);
  return {
    x: v.x * cos + axisCrossV.x * sin + axis.x * axisDotV * (1 - cos),
    y: v.y * cos + axisCrossV.y * sin + axis.y * axisDotV * (1 - cos),
    z: v.z * cos + axisCrossV.z * sin + axis.z * axisDotV * (1 - cos),
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function basisToEuler(
  right: Vec3,
  up: Vec3,
  normal: Vec3,
): { yawDeg: number; tiltDeg: number; rollDeg: number } {
  const tilt = -Math.asin(clamp(normal.y, -1, 1));
  const horizontal = Math.hypot(normal.x, normal.z);
  let yaw: number;
  let roll: number;
  if (horizontal > 1e-6) {
    yaw = Math.atan2(normal.x, normal.z);
    roll = Math.atan2(right.y, up.y);
  } else {
    yaw = 0;
    roll = Math.atan2(-right.z, right.x);
  }
  return {
    yawDeg: (yaw * 180) / Math.PI,
    tiltDeg: (tilt * 180) / Math.PI,
    rollDeg: (roll * 180) / Math.PI,
  };
}

function referenceEndpoints(object: EditorObject): {
  a: [number, number];
  b: [number, number];
} {
  if (object.type !== 'guide' && object.type !== 'line') {
    throw new Error('创建平面的参考对象必须是线段或辅助线。');
  }
  const number = (key: string, fallback: number): number => {
    const value = object.params[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  };
  return {
    a: [number('x1', 0), number('y1', 0)],
    b: [number('x2', 0), number('y2', 0)],
  };
}

/**
 * Adds a plane by rotating the base plane about a local guide/line segment.
 * The new plane starts at the first endpoint of the reference segment to keep
 * the hinge line on both planes. A copy of the reference is added to the new
 * plane so the hinge remains visible.
 */
export function addPlaneFromGuide(
  document: EditorDocument,
  basePlaneId: string,
  objectId: string,
  angleDeg: number,
): { document: EditorDocument; planeId: string } {
  const base = getPlane(document, basePlaneId);
  if (!base) throw new Error('当前平面不存在。');
  const object = base.objects.find((candidate) => candidate.id === objectId);
  if (!object) throw new Error('找不到参考线段。');
  const endpoints = referenceEndpoints(object);
  const baseFrame = getPlaneFrame(base);
  const worldA = localPointToWorld(baseFrame, endpoints.a);
  const worldB = localPointToWorld(baseFrame, endpoints.b);
  const axis = normalize({
    x: worldB[0] - worldA[0],
    y: worldB[1] - worldA[1],
    z: worldB[2] - worldA[2],
  });
  if (Math.hypot(worldB[0] - worldA[0], worldB[1] - worldA[1], worldB[2] - worldA[2]) < 1e-5) {
    throw new Error('参考线段长度为零，无法确定旋转轴。');
  }

  const angle = (angleDeg * Math.PI) / 180;
  const baseRight: Vec3 = { x: baseFrame.rx, y: baseFrame.ry, z: baseFrame.rz };
  const baseUp: Vec3 = { x: baseFrame.ux, y: baseFrame.uy, z: baseFrame.uz };
  const baseNormal: Vec3 = { x: baseFrame.nx, y: baseFrame.ny, z: baseFrame.nz };
  const right = normalize(rotateAroundAxis(baseRight, axis, angle));
  const up = normalize(rotateAroundAxis(baseUp, axis, angle));
  const normal = normalize(rotateAroundAxis(baseNormal, axis, angle));
  const euler = basisToEuler(right, up, normal);

  let next = addPlane(document, {
    origin: worldA,
    yawDeg: euler.yawDeg,
    tiltDeg: euler.tiltDeg,
    rollDeg: euler.rollDeg,
  });
  const newPlane = next.planes[next.planes.length - 1];
  const localB: [number, number] = [
    (worldB[0] - worldA[0]) * right.x +
      (worldB[1] - worldA[1]) * right.y +
      (worldB[2] - worldA[2]) * right.z,
    (worldB[0] - worldA[0]) * up.x +
      (worldB[1] - worldA[1]) * up.y +
      (worldB[2] - worldA[2]) * up.z,
  ];

  next = addPrimitiveObject(next, newPlane.id, 'guide');
  const createdPlane = getPlane(next, newPlane.id);
  const hingeCopy = createdPlane?.objects[createdPlane.objects.length - 1];
  if (hingeCopy) {
    next = updateObjectParam(next, newPlane.id, hingeCopy.id, 'x1', 0);
    next = updateObjectParam(next, newPlane.id, hingeCopy.id, 'y1', 0);
    next = updateObjectParam(next, newPlane.id, hingeCopy.id, 'x2', localB[0]);
    next = updateObjectParam(next, newPlane.id, hingeCopy.id, 'y2', localB[1]);
  }
  return { document: next, planeId: newPlane.id };
}

export interface PlaneFromLinePointResult {
  document: EditorDocument;
  planeId: string;
  angleDeg: number;
  pointOnLine: boolean;
  footWorld: [number, number, number];
}

/**
 * Adds a plane whose intersection with the base plane is the supporting line
 * of a selected line-like object. The new plane is rotated about that line by
 * the supplied dihedral angle (90° by default), and its origin is the foot of
 * the perpendicular from the selected point to the intersection line.
 *
 * The new plane's local X axis points along the intersection line and its
 * origin is that foot; a construction guide marks the line through the origin.
 */
export function addPlaneFromLineAndPoint(
  document: EditorDocument,
  basePlaneId: string,
  lineObjectId: string,
  pointObjectId: string,
  angleDeg = 90,
): PlaneFromLinePointResult {
  const base = getPlane(document, basePlaneId);
  if (!base) throw new Error('当前平面不存在。');
  const lineObject = base.objects.find((candidate) => candidate.id === lineObjectId);
  if (!lineObject || !PLANE_LINE_TYPES.has(lineObject.type)) {
    throw new Error('交线参考对象必须是直线、射线、线段或辅助线。');
  }
  const pointObject = base.objects.find((candidate) => candidate.id === pointObjectId);
  if (!pointObject || !PLANE_POINT_TYPES.has(pointObject.type)) {
    throw new Error('中心参考对象必须是点、交点、中点、对称点或线上点。');
  }
  if (lineObject.id === pointObject.id) {
    throw new Error('交线和中心点不能是同一个对象。');
  }
  if (!Number.isFinite(angleDeg)) throw new Error('二面角必须是有限数字。');

  const evaluated = evaluateEditorDocument(new GeometryBuffer(), document, {
    mode: '2d',
    activePlaneId: basePlaneId,
    selectedStrokes: [],
  });
  const planeData = evaluated.planeData.get(basePlaneId);
  if (!planeData) throw new Error('当前平面求值失败，无法创建新平面。');
  const line = (planeData.analyticByObject.get(lineObject.id) ?? []).find(
    (curve) => curve.kind === 'line',
  );
  if (!line) throw new Error(`"${lineObject.name}" 当前不是一条单一有效直线/线段。`);
  const pointLocal = planeData.pointCoordsByObject.get(pointObject.id);
  if (!pointLocal) throw new Error(`"${pointObject.name}" 当前无法求值。`);

  const baseFrame = getPlaneFrame(base);
  const localA: [number, number] = [line.origin[0], line.origin[1]];
  const localB: [number, number] = [
    line.origin[0] + line.direction[0],
    line.origin[1] + line.direction[1],
  ];
  const worldA = localPointToWorld(baseFrame, localA);
  const worldB = localPointToWorld(baseFrame, localB);
  const worldPoint = localPointToWorld(baseFrame, pointLocal);
  const axis = normalize({
    x: worldB[0] - worldA[0],
    y: worldB[1] - worldA[1],
    z: worldB[2] - worldA[2],
  });
  const vx = worldPoint[0] - worldA[0];
  const vy = worldPoint[1] - worldA[1];
  const vz = worldPoint[2] - worldA[2];
  const projection = vx * axis.x + vy * axis.y + vz * axis.z;
  const foot: [number, number, number] = [
    worldA[0] + axis.x * projection,
    worldA[1] + axis.y * projection,
    worldA[2] + axis.z * projection,
  ];
  const pointOnLine =
    Math.hypot(worldPoint[0] - foot[0], worldPoint[1] - foot[1], worldPoint[2] - foot[2]) <=
    1e-6;

  const angle = (angleDeg * Math.PI) / 180;
  const baseNormal: Vec3 = { x: baseFrame.nx, y: baseFrame.ny, z: baseFrame.nz };
  // Positive dihedral rotation follows the selected line's direction.
  const normal = normalize(rotateAroundAxis(baseNormal, axis, angle));
  const right = axis;
  const up = normalize(cross(normal, right));
  const euler = basisToEuler(right, up, normal);

  let next = addPlane(document, {
    origin: foot,
    yawDeg: euler.yawDeg,
    tiltDeg: euler.tiltDeg,
    rollDeg: euler.rollDeg,
  });
  const newPlane = next.planes[next.planes.length - 1];

  // The new local X axis is the intersection line; mark it through the origin.
  const halfExtent = 2.2;
  next = addPrimitiveObject(next, newPlane.id, 'guide');
  const createdPlane = getPlane(next, newPlane.id);
  const hingeCopy = createdPlane?.objects[createdPlane.objects.length - 1];
  if (hingeCopy) {
    next = updateObjectParam(next, newPlane.id, hingeCopy.id, 'x1', -halfExtent);
    next = updateObjectParam(next, newPlane.id, hingeCopy.id, 'y1', 0);
    next = updateObjectParam(next, newPlane.id, hingeCopy.id, 'x2', halfExtent);
    next = updateObjectParam(next, newPlane.id, hingeCopy.id, 'y2', 0);
  }
  return {
    document: next,
    planeId: newPlane.id,
    angleDeg,
    pointOnLine,
    footWorld: foot,
  };
}
