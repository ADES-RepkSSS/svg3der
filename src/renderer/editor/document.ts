import type {
  EditorDocument,
  EditorGroup,
  EditorObject,
  EditorPlane,
  ObjectType,
  StrokeStyle,
} from './model';
import { createDefaultParams, createObjectStyleForType, getObjectSchema } from './schemas';
import { createDefaultTimeline } from './timeline';

let idCounter = 0;

function newId(prefix: string): string {
  idCounter += 1;
  return `${prefix}_${idCounter.toString(36)}_${Date.now().toString(36)}`;
}

function makeObject(
  id: string,
  name: string,
  type: ObjectType,
  params: Record<string, number | string>,
  style: StrokeStyle = createObjectStyleForType(type),
): EditorObject {
  return {
    id,
    name,
    type,
    params: { ...createDefaultParams(type), ...params },
    style: { ...style },
    strokeStyles: {},
  };
}

export function createDefaultDocument(): EditorDocument {
  const main: EditorPlane = {
    id: 'plane-main',
    name: 'main',
    origin: [0, 0, 0],
    yawDeg: 0,
    tiltDeg: 0,
    rollDeg: 0,
    objects: [],
    groups: [],
  };
  return { planes: [main], timeline: createDefaultTimeline() };
}

function allNames(document: EditorDocument): Set<string> {
  const names = new Set<string>();
  for (const plane of document.planes) {
    for (const object of plane.objects) names.add(object.name);
  }
  return names;
}

function objectNamesInPlane(plane: EditorPlane | undefined): Set<string> {
  return new Set((plane?.objects ?? []).map((object) => object.name));
}

/**
 * Object names are unique inside a plane but may repeat in other planes.
 * Passing a planeId scopes the uniqueness check (the normal path); omitting it
 * keeps the historical document-wide check for callers outside a plane context.
 */
export function uniqueObjectName(
  document: EditorDocument,
  base: string,
  planeId?: string,
): string {
  const names = planeId ? objectNamesInPlane(getPlane(document, planeId)) : allNames(document);
  if (!names.has(base)) return base;
  let suffix = 2;
  while (names.has(`${base}${suffix}`)) suffix += 1;
  return `${base}${suffix}`;
}

export function uniquePlaneName(document: EditorDocument, base = 'plane'): string {
  const names = new Set(document.planes.map((plane) => plane.name));
  if (!names.has(base)) return base;
  let suffix = 2;
  while (names.has(`${base}${suffix}`)) suffix += 1;
  return `${base}${suffix}`;
}

export function getPlane(document: EditorDocument, planeId: string): EditorPlane | undefined {
  return document.planes.find((plane) => plane.id === planeId);
}

export function findObject(
  document: EditorDocument,
  planeId: string,
  reference: string,
): EditorObject | undefined {
  const plane = getPlane(document, planeId);
  if (!plane) return undefined;
  return plane.objects.find(
    (object) => object.name === reference || object.id === reference,
  );
}

export function findObjectEverywhere(
  document: EditorDocument,
  reference: string,
): { plane: EditorPlane; object: EditorObject } | undefined {
  for (const plane of document.planes) {
    const object = plane.objects.find(
      (candidate) => candidate.name === reference || candidate.id === reference,
    );
    if (object) return { plane, object };
  }
  return undefined;
}

function replacePlane(
  document: EditorDocument,
  planeId: string,
  updater: (plane: EditorPlane) => EditorPlane,
): EditorDocument {
  return {
    ...document,
    planes: document.planes.map((plane) => (plane.id === planeId ? updater(plane) : plane)),
  };
}

function replaceObject(
  document: EditorDocument,
  planeId: string,
  objectId: string,
  updater: (object: EditorObject) => EditorObject,
): EditorDocument {
  return replacePlane(document, planeId, (plane) => ({
    ...plane,
    objects: plane.objects.map((object) =>
      object.id === objectId ? updater(object) : object,
    ),
  }));
}

export function addPrimitiveObject(
  document: EditorDocument,
  planeId: string,
  type: ObjectType,
  name?: string,
): EditorDocument {
  const plane = getPlane(document, planeId);
  if (!plane) return document;
  const names = objectNamesInPlane(plane);
  const object = makeObject(
    newId('obj'),
    name && !names.has(name) ? name : uniqueObjectName(document, type, planeId),
    type,
    {},
  );
  let next = replacePlane(document, planeId, (target) => ({
    ...target,
    objects: [...target.objects, object],
  }));
  if (type === 'polygon' || type === 'rectangle') {
    next = syncCornerPoints(next, planeId, object.id);
  }
  return next;
}

/** Add an object with construction references/modes (hidden params included). */
export function addConstructedObject(
  document: EditorDocument,
  planeId: string,
  type: ObjectType,
  name: string | undefined,
  params: Record<string, number | string>,
): EditorDocument {
  const plane = getPlane(document, planeId);
  if (!plane) return document;
  const names = objectNamesInPlane(plane);
  const finalName =
    name && !names.has(name) ? name : uniqueObjectName(document, type, planeId);
  const object = makeObject(newId('obj'), finalName, type, params);
  return replacePlane(document, planeId, (target) => ({
    ...target,
    objects: [...target.objects, object],
  }));
}

/**
 * Ensures polygon/rectangle corner points exist and removes obsolete corner
 * points after a side-count change.
 */
export function syncCornerPoints(
  document: EditorDocument,
  planeId: string,
  sourceId: string,
): EditorDocument {
  const plane = getPlane(document, planeId);
  const source = plane?.objects.find((object) => object.id === sourceId);
  if (!plane || !source) return document;
  if (source.type !== 'polygon' && source.type !== 'rectangle') return document;
  const sides =
    source.type === 'rectangle'
      ? 4
      : Math.max(3, Math.min(64, Math.round(Number(source.params.sides ?? 6))));
  let next = document;
  const existing = new Set<number>();
  for (const object of plane.objects) {
    if (object.type !== 'vertexPoint' || object.params.source !== sourceId) continue;
    const index = Number(object.params.index);
    if (!Number.isInteger(index) || index < 0 || index >= sides) continue;
    existing.add(index);
  }
  next = replacePlane(next, planeId, (target) => ({
    ...target,
    objects: target.objects.filter((object) => {
      if (object.type !== 'vertexPoint' || object.params.source !== sourceId) return true;
      const index = Number(object.params.index);
      return Number.isInteger(index) && index >= 0 && index < sides;
    }),
  }));
  for (let index = 0; index < sides; index++) {
    if (existing.has(index)) continue;
    const base = `${source.name}_v${index + 1}`;
    const vertex = makeObject(
      newId('obj'),
      uniqueObjectName(next, base, planeId),
      'vertexPoint',
      { source: sourceId, index, markerRadius: 0.02 },
    );
    next = replacePlane(next, planeId, (target) => ({
      ...target,
      objects: [...target.objects, vertex],
    }));
  }
  return next;
}

export function addIntersectionObject(
  document: EditorDocument,
  planeId: string,
  sourceA: string,
  sourceB: string,
  name?: string,
): EditorDocument {
  const plane = getPlane(document, planeId);
  if (!plane) return document;
  const names = objectNamesInPlane(plane);
  const object = makeObject(
    newId('obj'),
    name && !names.has(name)
      ? name
      : uniqueObjectName(document, 'intersections', planeId),
    'intersections',
    { a: sourceA, b: sourceB, markerRadius: 0.02 },
  );
  return replacePlane(document, planeId, (target) => ({
    ...target,
    objects: [...target.objects, object],
  }));
}

export function addConnectObject(
  document: EditorDocument,
  planeId: string,
  source: string,
  mode = 'polygon',
  step = 2,
  name?: string,
): EditorDocument {
  const plane = getPlane(document, planeId);
  if (!plane) return document;
  const names = objectNamesInPlane(plane);
  const object = makeObject(
    newId('obj'),
    name && !names.has(name) ? name : uniqueObjectName(document, 'connect', planeId),
    'connect',
    { source, mode, step },
  );
  return replacePlane(document, planeId, (target) => ({
    ...target,
    objects: [...target.objects, object],
  }));
}

export function addIntersectionPointObject(
  document: EditorDocument,
  planeId: string,
  sourceA: string,
  sourceB: string,
  anchorX: number,
  anchorY: number,
  name?: string,
): EditorDocument {
  const plane = getPlane(document, planeId);
  if (!plane) return document;
  const names = objectNamesInPlane(plane);
  const object = makeObject(
    newId('obj'),
    name && !names.has(name)
      ? name
      : uniqueObjectName(document, 'intersection', planeId),
    'intersectionPoint',
    { a: sourceA, b: sourceB, anchorX, anchorY, markerRadius: 0.02 },
  );
  return replacePlane(document, planeId, (target) => ({
    ...target,
    objects: [...target.objects, object],
  }));
}

export function addCurvePointObject(
  document: EditorDocument,
  planeId: string,
  source: string,
  strokeId: number,
  t: number,
  name?: string,
): EditorDocument {
  const plane = getPlane(document, planeId);
  if (!plane) return document;
  const names = objectNamesInPlane(plane);
  const object = makeObject(
    newId('obj'),
    name && !names.has(name)
      ? name
      : uniqueObjectName(document, 'curvePoint', planeId),
    'curvePoint',
    { source, strokeId, t, markerRadius: 0.02 },
  );
  return replacePlane(document, planeId, (target) => ({
    ...target,
    objects: [...target.objects, object],
  }));
}

export function addPointChainObject(
  document: EditorDocument,
  planeId: string,
  pointIds: string[],
  mode = 'polygon',
  step = 2,
  name?: string,
): EditorDocument {
  const plane = getPlane(document, planeId);
  if (!plane) return document;
  const names = objectNamesInPlane(plane);
  const object = makeObject(
    newId('obj'),
    name && !names.has(name)
      ? name
      : uniqueObjectName(document, 'chain', planeId),
    'pointChain',
    { points: pointIds.join(','), mode, step },
  );
  return replacePlane(document, planeId, (target) => ({
    ...target,
    objects: [...target.objects, object],
  }));
}

export function addPlane(
  document: EditorDocument,
  overrides: Partial<Pick<EditorPlane, 'name' | 'origin' | 'yawDeg' | 'tiltDeg' | 'rollDeg'>> = {},
): EditorDocument {
  const name = overrides.name
    ? allPlaneNames(document).has(overrides.name)
      ? uniquePlaneName(document, overrides.name)
      : overrides.name
    : uniquePlaneName(document);
  const plane: EditorPlane = {
    id: newId('plane'),
    name,
    origin: overrides.origin ?? [0, 0, 0],
    yawDeg: overrides.yawDeg ?? 0,
    tiltDeg: overrides.tiltDeg ?? 0,
    rollDeg: overrides.rollDeg ?? 0,
    objects: [],
    groups: [],
  };
  return { ...document, planes: [...document.planes, plane] };
}

function allPlaneNames(document: EditorDocument): Set<string> {
  return new Set(document.planes.map((plane) => plane.name));
}

export function deleteObject(
  document: EditorDocument,
  planeId: string,
  objectId: string,
): EditorDocument {
  return replacePlane(document, planeId, (plane) => {
    const group = plane.groups.find((candidate) => candidate.objectIds.includes(objectId));
    const target = plane.objects.find((object) => object.id === objectId);
    return {
      ...plane,
      objects: plane.objects.filter((object) => {
        if (object.id === objectId) return false;
        if (
          target &&
          (target.type === 'polygon' || target.type === 'rectangle') &&
          object.type === 'vertexPoint' &&
          object.params.source === objectId
        ) {
          return false;
        }
        return true;
      }),
      groups: group
        ? plane.groups
            .map((candidate) =>
              candidate.id === group.id
                ? {
                    ...candidate,
                    objectIds: candidate.objectIds.filter((id) => id !== objectId),
                  }
                : candidate,
            )
            .filter((candidate) => candidate.objectIds.length >= 2)
        : plane.groups,
    };
  });
}

export function updateObjectParam(
  document: EditorDocument,
  planeId: string,
  objectId: string,
  key: string,
  value: number | string,
): EditorDocument {
  const next = replaceObject(document, planeId, objectId, (object) => ({
    ...object,
    params: { ...object.params, [key]: value },
  }));
  if (key === 'sides') {
    const plane = getPlane(next, planeId);
    const object = plane?.objects.find((candidate) => candidate.id === objectId);
    if (object?.type === 'polygon') {
      return syncCornerPoints(next, planeId, objectId);
    }
  }
  return next;
}

export function setObjectStyle(
  document: EditorDocument,
  planeId: string,
  objectId: string,
  patch: Partial<StrokeStyle>,
): EditorDocument {
  return replaceObject(document, planeId, objectId, (object) => ({
    ...object,
    style: { ...object.style, ...patch },
  }));
}

export function setStrokeStyle(
  document: EditorDocument,
  planeId: string,
  objectId: string,
  strokeId: number,
  patch: Partial<StrokeStyle>,
): EditorDocument {
  return replaceObject(document, planeId, objectId, (object) => ({
    ...object,
    strokeStyles: {
      ...object.strokeStyles,
      [String(strokeId)]: {
        ...(object.strokeStyles[String(strokeId)] ?? {}),
        ...patch,
      },
    },
  }));
}

export function clearStrokeStyle(
  document: EditorDocument,
  planeId: string,
  objectId: string,
  strokeId: number,
): EditorDocument {
  return replaceObject(document, planeId, objectId, (object) => {
    if (!(String(strokeId) in object.strokeStyles)) return object;
    const next = { ...object.strokeStyles };
    delete next[String(strokeId)];
    return { ...object, strokeStyles: next };
  });
}

export function setPlaneField<K extends 'name' | 'yawDeg' | 'tiltDeg' | 'rollDeg'>(
  document: EditorDocument,
  planeId: string,
  key: K,
  value: EditorPlane[K],
): EditorDocument {
  return replacePlane(document, planeId, (plane) => ({ ...plane, [key]: value }));
}

export function setPlaneOrigin(
  document: EditorDocument,
  planeId: string,
  axis: 0 | 1 | 2,
  value: number,
): EditorDocument {
  return replacePlane(document, planeId, (plane) => {
    const origin: [number, number, number] = [...plane.origin];
    origin[axis] = value;
    return { ...plane, origin };
  });
}

export type GroupNumericField =
  | 'pivotX'
  | 'pivotY'
  | 'offsetX'
  | 'offsetY'
  | 'rotationDeg'
  | 'scale';

export function findGroup(plane: EditorPlane, reference: string): EditorGroup | undefined {
  return plane.groups.find(
    (group) => group.id === reference || group.name === reference,
  );
}

export function groupForObject(plane: EditorPlane, objectId: string): EditorGroup | undefined {
  return plane.groups.find((group) => group.objectIds.includes(objectId));
}

export function uniqueGroupName(
  document: EditorDocument,
  planeId: string,
  base = 'group',
): string {
  const names = new Set(getPlane(document, planeId)?.groups.map((group) => group.name) ?? []);
  if (!names.has(base)) return base;
  let suffix = 2;
  while (names.has(`${base}${suffix}`)) suffix += 1;
  return `${base}${suffix}`;
}

export function approximateObjectCenter(object: EditorObject): [number, number] | null {
  const params = object.params;
  const number = (key: string): number | null => {
    const value = params[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  };
  if (object.type === 'point') {
    return [number('x') ?? 0, number('y') ?? 0];
  }
  if (object.type === 'line' || object.type === 'guide') {
    return [
      ((number('x1') ?? 0) + (number('x2') ?? 0)) / 2,
      ((number('y1') ?? 0) + (number('y2') ?? 0)) / 2,
    ];
  }
  if (
    object.type === 'circle' ||
    object.type === 'ellipse' ||
    object.type === 'arc' ||
    object.type === 'rectangle' ||
    object.type === 'polygon' ||
    object.type === 'star' ||
    object.type === 'starPolygon' ||
    object.type === 'rose' ||
    object.type === 'spiral' ||
    object.type === 'lissajous' ||
    object.type === 'heart' ||
    object.type === 'wave' ||
    object.type === 'parametric' ||
    object.type === 'polar'
  ) {
    return [number('cx') ?? 0, number('cy') ?? 0];
  }
  return null;
}

export function addGroup(
  document: EditorDocument,
  planeId: string,
  objectIds: string[],
  name?: string,
): EditorDocument {
  const plane = getPlane(document, planeId);
  if (!plane) return document;
  const alreadyGrouped = new Set(plane.groups.flatMap((group) => group.objectIds));
  const wanted = new Set(objectIds);
  const members = plane.objects
    .filter((object) => wanted.has(object.id) && !alreadyGrouped.has(object.id))
    .map((object) => object.id);
  if (members.length < 2) return document;

  const centers = plane.objects
    .filter((object) => members.includes(object.id))
    .map((object) => approximateObjectCenter(object))
    .filter((center): center is [number, number] => center !== null);
  const pivotX = centers.length
    ? centers.reduce((sum, center) => sum + center[0], 0) / centers.length
    : 0;
  const pivotY = centers.length
    ? centers.reduce((sum, center) => sum + center[1], 0) / centers.length
    : 0;
  const groupName =
    name && !plane.groups.some((group) => group.name === name)
      ? name
      : uniqueGroupName(document, planeId);
  const group: EditorGroup = {
    id: newId('group'),
    name: groupName,
    objectIds: members,
    pivotX,
    pivotY,
    offsetX: 0,
    offsetY: 0,
    rotationDeg: 0,
    scale: 1,
  };
  return replacePlane(document, planeId, (target) => ({
    ...target,
    groups: [...target.groups, group],
  }));
}

export function updateGroupField(
  document: EditorDocument,
  planeId: string,
  groupId: string,
  key: GroupNumericField | 'name',
  value: number | string,
): EditorDocument {
  return replacePlane(document, planeId, (plane) => ({
    ...plane,
    groups: plane.groups.map((group) =>
      group.id === groupId ? { ...group, [key]: value } : group,
    ),
  }));
}

export function removeGroup(
  document: EditorDocument,
  planeId: string,
  groupId: string,
): EditorDocument {
  return replacePlane(document, planeId, (plane) => ({
    ...plane,
    groups: plane.groups.filter((group) => group.id !== groupId),
  }));
}

export function deleteGroup(
  document: EditorDocument,
  planeId: string,
  groupId: string,
  deleteMembers: boolean,
): EditorDocument {
  const plane = getPlane(document, planeId);
  const group = plane?.groups.find((candidate) => candidate.id === groupId);
  if (!plane || !group) return document;
  let next = removeGroup(document, planeId, groupId);
  if (deleteMembers) {
    for (const objectId of group.objectIds) {
      next = deleteObject(next, planeId, objectId);
    }
  }
  return next;
}

export function schemaLabel(type: ObjectType): string {
  return getObjectSchema(type).label;
}
