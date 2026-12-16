import { mat4 } from 'gl-matrix';
import type { EditorPlane, LocalPoint, PlaneFrame } from './model';

const DEG_TO_RAD = Math.PI / 180;

export function getPlaneFrame(plane: EditorPlane): PlaneFrame {
  const rotation = mat4.create();
  mat4.rotateY(rotation, rotation, plane.yawDeg * DEG_TO_RAD);
  mat4.rotateX(rotation, rotation, plane.tiltDeg * DEG_TO_RAD);
  mat4.rotateZ(rotation, rotation, plane.rollDeg * DEG_TO_RAD);
  return {
    ox: plane.origin[0],
    oy: plane.origin[1],
    oz: plane.origin[2],
    rx: rotation[0],
    ry: rotation[1],
    rz: rotation[2],
    ux: rotation[4],
    uy: rotation[5],
    uz: rotation[6],
    nx: rotation[8],
    ny: rotation[9],
    nz: rotation[10],
  };
}

export function localPointToWorld(
  frame: PlaneFrame,
  point: LocalPoint,
): [number, number, number] {
  return [
    frame.ox + frame.rx * point[0] + frame.ux * point[1],
    frame.oy + frame.ry * point[0] + frame.uy * point[1],
    frame.oz + frame.rz * point[0] + frame.uz * point[1],
  ];
}
