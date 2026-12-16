import { addConstructedObject, uniqueObjectName } from './document';
import type {
  EditorDocument,
  EditorGroup,
  EditorObject,
  EditorPlane,
} from './model';
import { getPlaneFrame } from './planeFrame';

/**
 * Half-length (in world units) of the visible auto intersection-line segment.
 * The segment is centered at the point on the intersection line closest to the
 * midpoint of the two plane origins, so it sits near both planes.
 */
export const PLANE_INTERSECTION_HALF_EXTENT = 4.0;

/** Cross-product magnitude below which two plane normals count as parallel. */
const PARALLEL_CROSS_EPSILON = 1e-6;

type Vec3 = [number, number, number];

export interface PlaneIntersectionLine {
  /** Point on the intersection line closest to the midpoint of the plane origins. */
  point: [number, number, number];
  /** Unit direction of the intersection line (`nA × nB`, normalized). */
  direction: [number, number, number];
  /** Half-length of the visible segment centered at `point`. */
  halfExtent: number;
}

/** Local-space endpoints `[start, end]` of an intersection line on its owner plane. */
export type PlaneIntersectionSegment = [[number, number], [number, number]];

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function normalize3(vector: Vec3): Vec3 | null {
  const length = Math.hypot(vector[0], vector[1], vector[2]);
  if (!Number.isFinite(length) || length < 1e-12) return null;
  return [vector[0] / length, vector[1] / length, vector[2] / length];
}

/**
 * Computes the exact world-space intersection line of two planes.
 *
 * Returns `null` when the planes are parallel or coincident (their normals are
 * parallel), because there is no unique intersection line in that case.
 * `direction` is `nA × nB` normalized. `point` is the point on the line closest
 * to the midpoint of the two plane origins (equivalently, the midpoint of both
 * origins projected onto the line); the visible segment is
 * `point ± direction * halfExtent`.
 */
export function computePlaneIntersectionWorld(
  planeA: EditorPlane,
  planeB: EditorPlane,
): PlaneIntersectionLine | null {
  const frameA = getPlaneFrame(planeA);
  const frameB = getPlaneFrame(planeB);
  const normalA = normalize3([frameA.nx, frameA.ny, frameA.nz]);
  const normalB = normalize3([frameB.nx, frameB.ny, frameB.nz]);
  if (!normalA || !normalB) return null;

  const cross = cross3(normalA, normalB);
  const crossLength = Math.hypot(cross[0], cross[1], cross[2]);
  // Parallel (including coincident) planes have parallel normals: no line.
  if (!Number.isFinite(crossLength) || crossLength < PARALLEL_CROSS_EPSILON) {
    return null;
  }
  const direction: Vec3 = [
    cross[0] / crossLength,
    cross[1] / crossLength,
    cross[2] / crossLength,
  ];

  const originA = planeA.origin;
  const originB = planeB.origin;
  const midpoint: Vec3 = [
    (originA[0] + originB[0]) * 0.5,
    (originA[1] + originB[1]) * 0.5,
    (originA[2] + originB[2]) * 0.5,
  ];

  // Plane equations: nA·p = hA and nB·p = hB. The closest point on their
  // intersection line to the midpoint m is p = m - λA·nA - λB·nB, where
  // [1 c; c 1]·[λA; λB] = [rA; rB], with c = nA·nB, rA = nA·m - hA and
  // rB = nB·m - hB. det = 1 - c² = |nA × nB|²; using crossLength² avoids
  // cancellation when the normals are nearly parallel.
  const hA = dot3(normalA, originA);
  const hB = dot3(normalB, originB);
  const residualA = dot3(normalA, midpoint) - hA;
  const residualB = dot3(normalB, midpoint) - hB;
  const cosine = dot3(normalA, normalB);
  const determinant = crossLength * crossLength;
  const lambdaA = (residualA - cosine * residualB) / determinant;
  const lambdaB = (residualB - cosine * residualA) / determinant;
  const point: Vec3 = [
    midpoint[0] - lambdaA * normalA[0] - lambdaB * normalB[0],
    midpoint[1] - lambdaA * normalA[1] - lambdaB * normalB[1],
    midpoint[2] - lambdaA * normalA[2] - lambdaB * normalB[2],
  ];
  if (!point.every((value) => Number.isFinite(value))) return null;

  return { point, direction, halfExtent: PLANE_INTERSECTION_HALF_EXTENT };
}

function worldLineToLocalSegment(
  ownerPlane: EditorPlane,
  line: PlaneIntersectionLine,
): PlaneIntersectionSegment {
  const frame = getPlaneFrame(ownerPlane);
  const toLocal = (world: Vec3): [number, number] => {
    const dx = world[0] - frame.ox;
    const dy = world[1] - frame.oy;
    const dz = world[2] - frame.oz;
    return [
      dx * frame.rx + dy * frame.ry + dz * frame.rz,
      dx * frame.ux + dy * frame.uy + dz * frame.uz,
    ];
  };
  const { point, direction, halfExtent } = line;
  const start = toLocal([
    point[0] - direction[0] * halfExtent,
    point[1] - direction[1] * halfExtent,
    point[2] - direction[2] * halfExtent,
  ]);
  const end = toLocal([
    point[0] + direction[0] * halfExtent,
    point[1] + direction[1] * halfExtent,
    point[2] + direction[2] * halfExtent,
  ]);
  return [start, end];
}

/**
 * Converts the world intersection line of `planeA` and `planeB` into the local
 * coordinates of `ownerPlane` and returns the two segment endpoints. `ownerPlane`
 * is normally one of the two intersecting planes (the plane that stores the
 * object); when it is, both endpoints lie exactly on its local plane. Returns
 * `null` when the two planes are parallel or coincident.
 */
export function planeIntersectionLocalSegment(
  ownerPlane: EditorPlane,
  planeA: EditorPlane,
  planeB: EditorPlane,
): PlaneIntersectionSegment | null {
  const line = computePlaneIntersectionWorld(planeA, planeB);
  if (!line) return null;
  return worldLineToLocalSegment(ownerPlane, line);
}

interface PlaneIntersectionRefs {
  planeA: string;
  planeB: string;
}

/**
 * Reads the hidden plane-id references (`params.planeA` / `params.planeB`) of a
 * planeIntersection object. Returns `null` when they are missing, malformed, or
 * refer to the same plane.
 */
function readPlaneIntersectionRefs(
  object: EditorObject,
): PlaneIntersectionRefs | null {
  if (object.type !== 'planeIntersection') return null;
  const rawA = object.params.planeA;
  const rawB = object.params.planeB;
  if (typeof rawA !== 'string' || typeof rawB !== 'string') return null;
  const planeA = rawA.trim();
  const planeB = rawB.trim();
  if (!planeA || !planeB || planeA === planeB) return null;
  return { planeA, planeB };
}

/**
 * Key for an unordered pair of plane ids. Plane ids are opaque; JSON encoding
 * avoids delimiter collisions with arbitrary ids.
 */
function planePairKey(idA: string, idB: string): string {
  const [first, second] = idA <= idB ? [idA, idB] : [idB, idA];
  return JSON.stringify([first, second]);
}

/**
 * Precomputes the local-space line segment for every `planeIntersection` object
 * in the document, keyed by object id. The evaluator calls this once per
 * evaluation so individual planes do not need access to the full document.
 *
 * Objects whose referenced planes are missing or parallel/coincident are left
 * out of the map: the evaluator then renders no stroke and reports no error for
 * them (`syncPlaneIntersections` removes such stale/dangling objects).
 */
export function computePlaneIntersectionSegments(
  document: EditorDocument,
): Map<string, PlaneIntersectionSegment> {
  const segments = new Map<string, PlaneIntersectionSegment>();
  const planesById = new Map<string, EditorPlane>();
  for (const plane of document.planes) planesById.set(plane.id, plane);
  for (const ownerPlane of document.planes) {
    for (const object of ownerPlane.objects) {
      if (object.type !== 'planeIntersection') continue;
      const refs = readPlaneIntersectionRefs(object);
      if (!refs) continue;
      const planeA = planesById.get(refs.planeA);
      const planeB = planesById.get(refs.planeB);
      if (!planeA || !planeB) continue;
      const segment = planeIntersectionLocalSegment(ownerPlane, planeA, planeB);
      if (segment) segments.set(object.id, segment);
    }
  }
  return segments;
}

interface ExistingPlaneIntersection {
  ownerPlaneId: string;
  objectId: string;
}

interface PendingPlaneIntersection {
  ownerPlaneId: string;
  planeA: string;
  planeB: string;
  baseName: string;
}

function planeLabel(plane: EditorPlane): string {
  const name = plane.name.trim();
  return name || plane.id;
}

/** Distinctive auto name for a line, e.g. `交线 main × plane2`. */
function planeIntersectionBaseName(
  planeA: EditorPlane,
  planeB: EditorPlane,
): string {
  return `交线 ${planeLabel(planeA)} × ${planeLabel(planeB)}`;
}

/**
 * Removes the given object ids from a plane while preserving the order of the
 * remaining objects. Group memberships that pointed at removed objects are
 * cleaned up the same way `deleteObject` does: groups left with fewer than two
 * members are dropped.
 */
function removeObjectsFromPlane(
  plane: EditorPlane,
  removeIds: ReadonlySet<string>,
): EditorPlane {
  const objects = plane.objects.filter((object) => !removeIds.has(object.id));
  let groups: EditorGroup[] = plane.groups;
  let groupsChanged = false;
  const cleanedGroups: EditorGroup[] = [];
  for (const group of plane.groups) {
    if (!group.objectIds.some((objectId) => removeIds.has(objectId))) {
      cleanedGroups.push(group);
      continue;
    }
    groupsChanged = true;
    const remaining = group.objectIds.filter(
      (objectId) => !removeIds.has(objectId),
    );
    if (remaining.length >= 2) {
      cleanedGroups.push({ ...group, objectIds: remaining });
    }
  }
  if (groupsChanged) groups = cleanedGroups;
  if (objects.length === plane.objects.length && !groupsChanged) return plane;
  return { ...plane, objects, groups };
}

/**
 * Reconciles the auto-generated `planeIntersection` objects of a document with
 * its current planes.
 *
 * - Every unordered pair of distinct planes that intersects has exactly one
 *   intersection-line object somewhere in the document (`planeA`/`planeB` may
 *   be stored in either order; newly created objects store the earlier plane as
 *   `planeA` and the later plane as `planeB`).
 * - An existing object for a pair is kept as-is (its owner plane, style and
 *   guide flag are preserved); if several exist, the first in document order is
 *   kept and the rest are removed.
 * - A missing object is appended to the later plane (higher index), named
 *   `交线 <earlier> × <later>` via `uniqueObjectName` in that plane, and gets
 *   the default red style from `createObjectStyleForType('planeIntersection')`.
 * - Objects for parallel/coincident pairs, pairs with a missing plane, or
 *   malformed references are removed.
 *
 * The function is pure and idempotent: when nothing needs to change, the input
 * document reference is returned; otherwise a new document is returned with
 * object order preserved as much as possible. New objects are appended at the
 * end of their owner plane.
 */
export function syncPlaneIntersections(
  document: EditorDocument,
): EditorDocument {
  const { planes } = document;
  if (planes.length === 0) return document;

  const planesById = new Map<string, EditorPlane>();
  for (const plane of planes) planesById.set(plane.id, plane);

  // Cache pair intersection tests: each pair is checked from both the
  // existing-object scan and the all-pairs scan.
  const intersectionCache = new Map<string, boolean>();
  const pairIntersects = (idA: string, idB: string): boolean => {
    const key = planePairKey(idA, idB);
    const cached = intersectionCache.get(key);
    if (cached !== undefined) return cached;
    const planeA = planesById.get(idA);
    const planeB = planesById.get(idB);
    const intersects =
      planeA !== undefined &&
      planeB !== undefined &&
      computePlaneIntersectionWorld(planeA, planeB) !== null;
    intersectionCache.set(key, intersects);
    return intersects;
  };

  const removalsByPlane = new Map<string, Set<string>>();
  const scheduleRemoval = (ownerPlaneId: string, objectId: string): void => {
    let ids = removalsByPlane.get(ownerPlaneId);
    if (!ids) {
      ids = new Set<string>();
      removalsByPlane.set(ownerPlaneId, ids);
    }
    ids.add(objectId);
  };

  // 1. Classify existing objects in document order: valid intersecting pairs
  //    are grouped by unordered pair; everything else is scheduled for removal.
  const existingByPair = new Map<string, ExistingPlaneIntersection[]>();
  for (const ownerPlane of planes) {
    for (const object of ownerPlane.objects) {
      if (object.type !== 'planeIntersection') continue;
      const refs = readPlaneIntersectionRefs(object);
      if (
        !refs ||
        !planesById.has(refs.planeA) ||
        !planesById.has(refs.planeB) ||
        !pairIntersects(refs.planeA, refs.planeB)
      ) {
        scheduleRemoval(ownerPlane.id, object.id);
        continue;
      }
      const key = planePairKey(refs.planeA, refs.planeB);
      const entry: ExistingPlaneIntersection = {
        ownerPlaneId: ownerPlane.id,
        objectId: object.id,
      };
      const bucket = existingByPair.get(key);
      if (bucket) bucket.push(entry);
      else existingByPair.set(key, [entry]);
    }
  }

  // 2. Keep the first object of each pair; remove duplicates.
  const satisfiedPairs = new Set<string>();
  for (const [key, bucket] of existingByPair) {
    satisfiedPairs.add(key);
    for (let index = 1; index < bucket.length; index++) {
      scheduleRemoval(bucket[index].ownerPlaneId, bucket[index].objectId);
    }
  }

  // 3. Every intersecting pair without an object needs a new line, stored on
  //    the later plane (higher index).
  const pending: PendingPlaneIntersection[] = [];
  for (let i = 0; i < planes.length; i++) {
    for (let j = i + 1; j < planes.length; j++) {
      const earlier = planes[i];
      const later = planes[j];
      if (!pairIntersects(earlier.id, later.id)) continue;
      if (satisfiedPairs.has(planePairKey(earlier.id, later.id))) continue;
      pending.push({
        ownerPlaneId: later.id,
        planeA: earlier.id,
        planeB: later.id,
        baseName: planeIntersectionBaseName(earlier, later),
      });
    }
  }

  // 4. Apply removals first, so freed names can be reused and additions see
  //    the final per-plane name sets.
  let next = document;
  if (removalsByPlane.size > 0) {
    next = {
      ...document,
      planes: document.planes.map((plane) => {
        const removeIds = removalsByPlane.get(plane.id);
        return removeIds && removeIds.size > 0
          ? removeObjectsFromPlane(plane, removeIds)
          : plane;
      }),
    };
  }

  // 5. Append missing intersection lines to their owner planes in pair order.
  for (const item of pending) {
    const name = uniqueObjectName(next, item.baseName, item.ownerPlaneId);
    next = addConstructedObject(
      next,
      item.ownerPlaneId,
      'planeIntersection',
      name,
      { planeA: item.planeA, planeB: item.planeB },
    );
  }

  return next;
}
