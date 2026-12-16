import { uniquePlaneName } from './document';
import type { EditorDocument, EditorGroup, EditorObject, EditorPlane } from './model';

/**
 * A self-contained snapshot of objects (and groups) that can be replayed with
 * `object add` / `style` / `segstyle` / `group` commands. The bundle keeps the
 * original source IDs and names; target names are assigned when serializing so
 * same-plane copies and name collisions can be renamed without touching the
 * source objects.
 */
export interface CopyBundle {
  mode: 'objects' | 'plane';
  sourcePlaneId: string;
  sourcePlaneName: string;
  /** Objects in dependency order (referenced objects before their users). */
  objects: EditorObject[];
  groups: EditorGroup[];
}

export interface CopyBundleResult {
  bundle?: CopyBundle;
  error?: string;
}

export interface SerializeCopyOptions {
  targetObjectNames: Set<string>;
  targetGroupNames: Set<string>;
}

export interface SerializedCopy {
  commands: string;
  objectCount: number;
  groupCount: number;
  nameMap: Map<string, string>;
  groupNameMap: Map<string, string>;
}

export interface NewPlaneCopy {
  commands: string;
  newPlaneName: string;
  objectCount: number;
  groupCount: number;
}

const PLANE_INTERSECTION_TYPE = 'planeIntersection';

function cloneObject(object: EditorObject): EditorObject {
  return {
    ...object,
    params: { ...object.params },
    style: { ...object.style },
    strokeStyles: Object.fromEntries(
      Object.entries(object.strokeStyles).map(([key, value]) => [key, { ...value }]),
    ),
  };
}

function cloneGroup(group: EditorGroup): EditorGroup {
  return { ...group, objectIds: [...group.objectIds] };
}

function objectReferences(object: EditorObject, planeObjectIds: Set<string>): string[] {
  const references: string[] = [];
  for (const value of Object.values(object.params)) {
    if (typeof value !== 'string') continue;
    const parts = value
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    if (parts.length === 0) continue;
    if (!parts.every((part) => planeObjectIds.has(part))) continue;
    for (const part of parts) {
      if (!references.includes(part)) references.push(part);
    }
  }
  return references;
}

/**
 * Collects the dependency closure for a selection (or the whole plane). Groups
 * are kept intact for any included object that belongs to one, because group
 * transforms affect the geometry/dependencies of their members.
 */
export function collectCopyBundle(
  document: EditorDocument,
  planeId: string,
  selectedIds: string[],
  options: { wholePlane?: boolean } = {},
): CopyBundleResult {
  const plane = document.planes.find((candidate) => candidate.id === planeId);
  if (!plane) return { error: '当前平面不存在。' };
  const eligibleObjects = plane.objects.filter(
    (object) => object.type !== PLANE_INTERSECTION_TYPE,
  );
  const eligibleById = new Map(eligibleObjects.map((object) => [object.id, object]));
  const eligibleIds = new Set(eligibleById.keys());
  const allPlaneIds = new Set(plane.objects.map((object) => object.id));
  const groupByObjectId = new Map<string, EditorGroup>();
  for (const group of plane.groups) {
    for (const objectId of group.objectIds) {
      if (!groupByObjectId.has(objectId)) groupByObjectId.set(objectId, group);
    }
  }

  let initialRoots: string[];
  if (options.wholePlane) {
    initialRoots = eligibleObjects.map((object) => object.id);
  } else {
    const selectedObjects = selectedIds
      .map((id) => plane.objects.find((object) => object.id === id))
      .filter((object): object is EditorObject => Boolean(object));
    if (selectedObjects.length === 0) {
      return { error: '没有可复制的选中对象。' };
    }
    initialRoots = selectedObjects
      .filter((object) => object.type !== PLANE_INTERSECTION_TYPE)
      .map((object) => object.id);
    if (initialRoots.length === 0) {
      return { error: '交线对象由平面自动生成，不能被复制。' };
    }
  }

  // Worklist: follow dependencies and include complete groups touched by any
  // included object.
  const included = new Set<string>();
  const queued = new Set<string>();
  const queue: string[] = [];
  const enqueue = (id: string): void => {
    if (!queued.has(id)) {
      queued.add(id);
      queue.push(id);
    }
  };
  for (const id of initialRoots) enqueue(id);
  for (let index = 0; index < queue.length; index += 1) {
    const id = queue[index];
    const object = eligibleById.get(id);
    if (!object) continue;
    included.add(id);
    const group = groupByObjectId.get(id);
    if (group) {
      for (const memberId of group.objectIds) {
        if (eligibleIds.has(memberId)) enqueue(memberId);
      }
    }
    for (const reference of objectReferences(object, allPlaneIds)) {
      if (!eligibleIds.has(reference)) {
        return {
          error: `对象 "${object.name}" 依赖交线对象，交线由平面自动维护，无法一并复制。`,
        };
      }
      enqueue(reference);
    }
  }

  // Validate every reference of included objects resolves inside the bundle.
  for (const id of included) {
    const object = eligibleById.get(id);
    if (!object) continue;
    for (const reference of objectReferences(object, allPlaneIds)) {
      if (!eligibleIds.has(reference) || !included.has(reference)) {
        return {
          error: `对象 "${object.name}" 依赖的交线/对象无法复制（由平面自动维护或已不存在）。`,
        };
      }
    }
  }

  // Dependency-first ordering (DFS postorder).
  const ordered: string[] = [];
  const orderedSet = new Set<string>();
  const visiting = new Set<string>();
  const visit = (id: string): string | undefined => {
    if (orderedSet.has(id)) return undefined;
    if (visiting.has(id)) return '对象依赖出现循环，无法生成复制脚本。';
    visiting.add(id);
    const object = eligibleById.get(id);
    if (object) {
      for (const reference of objectReferences(object, allPlaneIds)) {
        const error = visit(reference);
        if (error) return error;
      }
    }
    visiting.delete(id);
    orderedSet.add(id);
    ordered.push(id);
    return undefined;
  };
  for (const root of initialRoots) {
    const error = visit(root);
    if (error) return { error };
  }
  for (const object of eligibleObjects) {
    if (included.has(object.id) && !orderedSet.has(object.id)) {
      const error = visit(object.id);
      if (error) return { error };
    }
  }

  const includedGroups: EditorGroup[] = [];
  for (const group of plane.groups) {
    const memberIds = group.objectIds.filter((id) => included.has(id));
    if (memberIds.length < 2) continue;
    includedGroups.push({ ...cloneGroup(group), objectIds: memberIds });
  }

  return {
    bundle: {
      mode: options.wholePlane ? 'plane' : 'objects',
      sourcePlaneId: plane.id,
      sourcePlaneName: plane.name,
      objects: ordered
        .map((id) => eligibleById.get(id))
        .filter((object): object is EditorObject => Boolean(object))
        .map(cloneObject),
      groups: includedGroups.map(cloneGroup),
    },
  };
}

function copyName(base: string, used: Set<string>): string {
  let suffix = 1;
  while (true) {
    const candidate = suffix === 1 ? `${base}_copy` : `${base}_copy${suffix}`;
    if (!used.has(candidate)) return candidate;
    suffix += 1;
  }
}

function formatNumber(value: number): string {
  if (Object.is(value, -0)) return '0';
  return String(value);
}

function quoteToken(value: string): string {
  if (value.length > 0 && /^[^\s"'#]+$/.test(value)) return value;
  if (!value.includes('"')) return `"${value}"`;
  if (!value.includes("'")) return `'${value}'`;
  throw new Error(`名称或参数值包含双引号和单引号，无法序列化为命令：${value}`);
}

function quoteAssignmentValue(value: string): string {
  return quoteToken(value);
}

export function commandQuoteToken(value: string): string {
  return quoteToken(value);
}

export function commandQuoteValue(value: string): string {
  return quoteAssignmentValue(value);
}

export function commandNumber(value: number): string {
  return formatNumber(value);
}

function referenceName(name: string): string {
  return `@${name}`;
}

/**
 * Serializes a copy bundle to self-contained commands. Target plane objects
 * are expected to be active. Existing target names cause copied objects (and
 * groups) to be renamed with a `_copy` suffix and all references are remapped.
 */
export function serializeCopyBundle(
  bundle: CopyBundle,
  options: SerializeCopyOptions,
): SerializedCopy {
  const usedObjectNames = new Set(options.targetObjectNames);
  const nameMap = new Map<string, string>();
  for (const object of bundle.objects) {
    let name = object.name;
    if (usedObjectNames.has(name)) name = copyName(name, usedObjectNames);
    usedObjectNames.add(name);
    nameMap.set(object.id, name);
  }

  const bundleIds = new Set(bundle.objects.map((object) => object.id));
  const commands: string[] = [];
  for (const object of bundle.objects) {
    const targetName = nameMap.get(object.id)!;
    const assignments: string[] = [];
    for (const [key, value] of Object.entries(object.params)) {
      if (key === 'type' || key === 'name') continue;
      let serialized: string;
      if (typeof value === 'number') {
        serialized = formatNumber(value);
      } else {
        const parts = value
          .split(',')
          .map((part) => part.trim())
          .filter(Boolean);
        const isReferenceList =
          parts.length > 0 && parts.every((part) => bundleIds.has(part));
        if (isReferenceList) {
          const mapped = parts.map((part) => {
            const name = nameMap.get(part);
            if (!name) throw new Error(`缺少引用对象的复制名称："${part}"。`);
            return referenceName(name);
          });
          serialized = quoteAssignmentValue(mapped.join(','));
        } else {
          serialized = quoteAssignmentValue(value);
        }
      }
      assignments.push(`${key}=${serialized}`);
    }
    commands.push(
      `object add type=${object.type} name=${quoteAssignmentValue(targetName)}${
        assignments.length > 0 ? ` ${assignments.join(' ')}` : ''
      }`,
    );
    commands.push(
      `style ${quoteToken(targetName)} color=${object.style.color} width=${formatNumber(
        object.style.width,
      )} glow=${formatNumber(object.style.glow)} opacity=${formatNumber(
        object.style.opacity,
      )} guide=${object.style.guide === true ? 'true' : 'false'}`,
    );
    for (const [strokeKey, override] of Object.entries(object.strokeStyles)) {
      const fields: string[] = [];
      if (override.color !== undefined) fields.push(`color=${override.color}`);
      if (override.width !== undefined) fields.push(`width=${formatNumber(override.width)}`);
      if (override.glow !== undefined) fields.push(`glow=${formatNumber(override.glow)}`);
      if (override.opacity !== undefined) {
        fields.push(`opacity=${formatNumber(override.opacity)}`);
      }
      if (override.guide !== undefined) fields.push(`guide=${override.guide ? 'true' : 'false'}`);
      if (fields.length === 0) continue;
      commands.push(
        `segstyle ${quoteToken(targetName)} ${strokeKey} ${fields.join(' ')}`,
      );
    }
  }

  const usedGroupNames = new Set(options.targetGroupNames);
  const groupNameMap = new Map<string, string>();
  for (const group of bundle.groups) {
    let name = group.name;
    if (usedGroupNames.has(name)) name = copyName(name, usedGroupNames);
    usedGroupNames.add(name);
    groupNameMap.set(group.id, name);
  }

  const serializedGroups: string[] = [];
  for (const group of bundle.groups) {
    const targetGroupName = groupNameMap.get(group.id)!;
    const memberNames = group.objectIds
      .map((id) => nameMap.get(id))
      .filter((name): name is string => Boolean(name));
    if (memberNames.length < 2) continue;
    serializedGroups.push(
      `group add ${memberNames.map(quoteToken).join(' ')} name=${quoteAssignmentValue(
        targetGroupName,
      )}`,
    );
    serializedGroups.push(
      `group set ${quoteToken(targetGroupName)} pivotX=${formatNumber(
        group.pivotX,
      )} pivotY=${formatNumber(group.pivotY)} offsetX=${formatNumber(
        group.offsetX,
      )} offsetY=${formatNumber(group.offsetY)} rotationDeg=${formatNumber(
        group.rotationDeg,
      )} scale=${formatNumber(group.scale)}`,
    );
  }
  commands.push(...serializedGroups);

  return {
    commands: commands.join('\n'),
    objectCount: bundle.objects.length,
    groupCount: bundle.groups.length,
    nameMap,
    groupNameMap,
  };
}

export function serializeBundleWithSourceNames(bundle: CopyBundle): SerializedCopy {
  return serializeCopyBundle(bundle, {
    targetObjectNames: new Set<string>(),
    targetGroupNames: new Set<string>(),
  });
}

/**
 * Serializes only the given (new) objects using the current names of all
 * objects in the plane for references. References to pre-existing objects are
 * emitted as `@name`; the caller must ensure those objects already exist when
 * the script is replayed (for example, they are earlier journal entries).
 */
export function serializeObjectsForLog(
  document: EditorDocument,
  planeId: string,
  objectIds: string[],
): string {
  const plane = document.planes.find((candidate) => candidate.id === planeId);
  if (!plane) return '';
  const allObjects = new Map(plane.objects.map((object) => [object.id, object]));
  const allIds = new Set(allObjects.keys());
  const wanted = new Set(objectIds.filter((id) => allIds.has(id)));
  if (wanted.size === 0) return '';
  const nameById = new Map(plane.objects.map((object) => [object.id, object.name]));
  const ordered: string[] = [];
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const visit = (id: string): void => {
    if (visited.has(id) || visiting.has(id)) return;
    visiting.add(id);
    const object = allObjects.get(id);
    if (object) {
      for (const reference of objectReferences(object, allIds)) {
        if (wanted.has(reference)) visit(reference);
      }
    }
    visiting.delete(id);
    visited.add(id);
    ordered.push(id);
  };
  for (const id of objectIds) if (wanted.has(id)) visit(id);
  for (const id of wanted) if (!visited.has(id)) visit(id);

  const commands: string[] = [];
  for (const id of ordered) {
    const object = allObjects.get(id);
    if (!object) continue;
    const targetName = object.name;
    const assignments: string[] = [];
    for (const [key, value] of Object.entries(object.params)) {
      if (key === 'type' || key === 'name') continue;
      let serialized: string;
      if (typeof value === 'number') {
        serialized = formatNumber(value);
      } else {
        const parts = value
          .split(',')
          .map((part) => part.trim())
          .filter(Boolean);
        const isReferenceList =
          parts.length > 0 && parts.every((part) => allIds.has(part));
        if (isReferenceList) {
          const names = parts.map((part) => {
            const name = nameById.get(part);
            if (!name) throw new Error(`缺少引用对象的名称："${part}"。`);
            return referenceName(name);
          });
          serialized = quoteAssignmentValue(names.join(','));
        } else {
          serialized = quoteAssignmentValue(value);
        }
      }
      assignments.push(`${key}=${serialized}`);
    }
    commands.push(
      `object add type=${object.type} name=${quoteAssignmentValue(targetName)}${
        assignments.length > 0 ? ` ${assignments.join(' ')}` : ''
      }`,
    );
    commands.push(
      `style ${quoteToken(targetName)} color=${object.style.color} width=${formatNumber(
        object.style.width,
      )} glow=${formatNumber(object.style.glow)} opacity=${formatNumber(
        object.style.opacity,
      )} guide=${object.style.guide === true ? 'true' : 'false'}`,
    );
    for (const [strokeKey, override] of Object.entries(object.strokeStyles)) {
      const fields: string[] = [];
      if (override.color !== undefined) fields.push(`color=${override.color}`);
      if (override.width !== undefined) fields.push(`width=${formatNumber(override.width)}`);
      if (override.glow !== undefined) fields.push(`glow=${formatNumber(override.glow)}`);
      if (override.opacity !== undefined) {
        fields.push(`opacity=${formatNumber(override.opacity)}`);
      }
      if (override.guide !== undefined) fields.push(`guide=${override.guide ? 'true' : 'false'}`);
      if (fields.length > 0) {
        commands.push(`segstyle ${quoteToken(targetName)} ${strokeKey} ${fields.join(' ')}`);
      }
    }
  }
  return commands.join('\n');
}

/**
 * Generates a self-contained script that creates a new plane at the source
 * plane's transform and reproduces all of its objects and groups.
 */
export function buildNewPlaneCopyScript(
  document: EditorDocument,
  sourcePlaneId: string,
): NewPlaneCopy {
  const sourcePlane = document.planes.find((plane) => plane.id === sourcePlaneId);
  if (!sourcePlane) throw new Error('当前平面不存在。');
  const collected = collectCopyBundle(document, sourcePlaneId, [], { wholePlane: true });
  if (collected.error || !collected.bundle) {
    throw new Error(collected.error ?? '收集整面对象失败。');
  }
  const newPlaneName = uniquePlaneName(document, `${sourcePlane.name}_copy`);
  const serialized = serializeCopyBundle(collected.bundle, {
    targetObjectNames: new Set<string>(),
    targetGroupNames: new Set<string>(),
  });
  const planeCommand = `plane add name=${quoteAssignmentValue(newPlaneName)} x=${formatNumber(
    sourcePlane.origin[0],
  )} y=${formatNumber(sourcePlane.origin[1])} z=${formatNumber(
    sourcePlane.origin[2],
  )} yaw=${formatNumber(sourcePlane.yawDeg)} tilt=${formatNumber(
    sourcePlane.tiltDeg,
  )} roll=${formatNumber(sourcePlane.rollDeg)}`;
  return {
    commands: serialized.commands
      ? `${planeCommand}\n${serialized.commands}`
      : planeCommand,
    newPlaneName,
    objectCount: serialized.objectCount,
    groupCount: serialized.groupCount,
  };
}

/** Returns the plane with the given ID or throws a descriptive error. */
export function requireSourcePlane(document: EditorDocument, planeId: string): EditorPlane {
  const plane = document.planes.find((candidate) => candidate.id === planeId);
  if (!plane) throw new Error('当前平面不存在。');
  return plane;
}

/** Object names currently present in a target plane. */
export function targetObjectNames(document: EditorDocument, planeId: string | null): Set<string> {
  if (!planeId) return new Set<string>();
  const plane = document.planes.find((candidate) => candidate.id === planeId);
  return new Set((plane?.objects ?? []).map((object) => object.name));
}

/** Group names currently present in a target plane. */
export function targetGroupNames(document: EditorDocument, planeId: string | null): Set<string> {
  if (!planeId) return new Set<string>();
  const plane = document.planes.find((candidate) => candidate.id === planeId);
  return new Set((plane?.groups ?? []).map((group) => group.name));
}
