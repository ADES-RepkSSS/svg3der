import type { CameraViewState, ViewMode } from '../core/camera';
import type {
  EditorDocument,
  EditorGroup,
  EditorObject,
  EditorPlane,
  ObjectType,
  StrokeStyle,
} from './model';
import { DEFAULT_STROKE_STYLE, OBJECT_SCHEMAS } from './schemas';
import { normalizeHexColor } from './style';
import { normalizeTimeline } from './timeline';

export const PROJECT_FORMAT = 'svg3der-project';
export const PROJECT_VERSION = 1;

export interface ProjectFileV1 {
  format: typeof PROJECT_FORMAT;
  version: typeof PROJECT_VERSION;
  document: EditorDocument;
  activePlaneId: string;
  mode: ViewMode;
  view?: CameraViewState;
}

export function serializeProject(
  document: EditorDocument,
  activePlaneId: string,
  mode: ViewMode,
  view: CameraViewState,
): string {
  const file: ProjectFileV1 = {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    document,
    activePlaneId,
    mode,
    view: { ...view },
  };
  return JSON.stringify(file, null, 2);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function normalizeStyle(value: unknown, fallback: StrokeStyle): StrokeStyle {
  if (!isRecord(value)) return { ...fallback };
  const color = typeof value.color === 'string' ? normalizeHexColor(value.color) : null;
  return {
    color: color ?? fallback.color,
    width: Math.max(0.05, Math.min(20, finiteNumber(value.width, fallback.width))),
    glow: Math.max(0, Math.min(1, finiteNumber(value.glow, fallback.glow))),
    opacity: Math.max(0, Math.min(1, finiteNumber(value.opacity, fallback.opacity))),
    guide: typeof value.guide === 'boolean' ? value.guide : fallback.guide === true,
  };
}

function normalizeObject(value: unknown, planeLabel: string): EditorObject {
  if (!isRecord(value) || typeof value.type !== 'string') {
    throw new Error(`${planeLabel} 中存在无效对象。`);
  }
  if (!(value.type in OBJECT_SCHEMAS)) {
    throw new Error(`${planeLabel} 中存在未知对象类型 "${value.type}"。`);
  }
  const type = value.type as ObjectType;
  const id = typeof value.id === 'string' && value.id ? value.id : `loaded_${Math.random().toString(36).slice(2, 9)}`;
  const name = typeof value.name === 'string' && value.name ? value.name : type;
  const rawParams = isRecord(value.params) ? value.params : {};
  const params: Record<string, number | string> = {};
  for (const [key, raw] of Object.entries(rawParams)) {
    if (typeof raw === 'number' || typeof raw === 'string') params[key] = raw;
  }
  for (const definition of OBJECT_SCHEMAS[type].params) {
    if (!(definition.key in params)) params[definition.key] = definition.default;
  }
  const style = normalizeStyle(value.style, DEFAULT_STROKE_STYLE);
  const strokeStyles: Record<string, Partial<StrokeStyle>> = {};
  if (isRecord(value.strokeStyles)) {
    for (const [key, raw] of Object.entries(value.strokeStyles)) {
      if (!isRecord(raw)) continue;
      const patch: Partial<StrokeStyle> = {};
      const color = typeof raw.color === 'string' ? normalizeHexColor(raw.color) : null;
      if (color) patch.color = color;
      if (typeof raw.width === 'number' && Number.isFinite(raw.width)) {
        patch.width = Math.max(0.05, Math.min(20, raw.width));
      }
      if (typeof raw.glow === 'number' && Number.isFinite(raw.glow)) {
        patch.glow = Math.max(0, Math.min(1, raw.glow));
      }
      if (typeof raw.opacity === 'number' && Number.isFinite(raw.opacity)) {
        patch.opacity = Math.max(0, Math.min(1, raw.opacity));
      }
      if (typeof raw.guide === 'boolean') patch.guide = raw.guide;
      strokeStyles[key] = patch;
    }
  }
  return { id, name, type, params, style, strokeStyles };
}

function normalizeGroup(value: unknown, planeLabel: string): EditorGroup {
  if (!isRecord(value)) throw new Error(`${planeLabel} 中存在无效组。`);
  const id =
    typeof value.id === 'string' && value.id
      ? value.id
      : `loaded_group_${Math.random().toString(36).slice(2, 9)}`;
  const objectIds = Array.isArray(value.objectIds)
    ? value.objectIds.filter((item): item is string => typeof item === 'string')
    : [];
  return {
    id,
    name: typeof value.name === 'string' && value.name ? value.name : 'group',
    objectIds,
    pivotX: finiteNumber(value.pivotX, 0),
    pivotY: finiteNumber(value.pivotY, 0),
    offsetX: finiteNumber(value.offsetX, 0),
    offsetY: finiteNumber(value.offsetY, 0),
    rotationDeg: finiteNumber(value.rotationDeg, 0),
    scale: finiteNumber(value.scale, 1),
  };
}

function normalizePlane(value: unknown, index: number): EditorPlane {
  if (!isRecord(value)) throw new Error(`第 ${index + 1} 个平面无效。`);
  const name = typeof value.name === 'string' && value.name ? value.name : `plane${index + 1}`;
  const id =
    typeof value.id === 'string' && value.id
      ? value.id
      : `loaded_plane_${index}_${Math.random().toString(36).slice(2, 9)}`;
  const rawOrigin = Array.isArray(value.origin) ? value.origin : [];
  const origin: [number, number, number] = [
    finiteNumber(rawOrigin[0], 0),
    finiteNumber(rawOrigin[1], 0),
    finiteNumber(rawOrigin[2], 0),
  ];
  const objects = Array.isArray(value.objects)
    ? value.objects.map((object) => normalizeObject(object, name))
    : [];
  const objectIds = new Set(objects.map((object) => object.id));
  const groups = Array.isArray(value.groups)
    ? value.groups
        .map((group) => normalizeGroup(group, name))
        .map((group) => ({
          ...group,
          objectIds: group.objectIds.filter((objectId) => objectIds.has(objectId)),
        }))
        .filter((group) => group.objectIds.length >= 2)
    : [];
  return {
    id,
    name,
    origin,
    yawDeg: finiteNumber(value.yawDeg, 0),
    tiltDeg: finiteNumber(value.tiltDeg, 0),
    rollDeg: finiteNumber(value.rollDeg, 0),
    objects,
    groups,
  };
}

export function parseProject(text: string): ProjectFileV1 {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new Error('文件不是有效的 JSON。');
  }
  if (!isRecord(parsed) || parsed.format !== PROJECT_FORMAT) {
    throw new Error('不是 SVG3DER 工程文件。');
  }
  if (parsed.version !== PROJECT_VERSION) {
    throw new Error(`不支持的工程版本：${String(parsed.version)}。`);
  }
  if (!isRecord(parsed.document) || !Array.isArray(parsed.document.planes)) {
    throw new Error('工程文件缺少平面数据。');
  }
  const planes = parsed.document.planes.map((plane, index) => normalizePlane(plane, index));
  if (planes.length === 0) throw new Error('工程文件中没有平面。');
  const timeline = normalizeTimeline(parsed.document.timeline);
  const activePlaneId =
    typeof parsed.activePlaneId === 'string' &&
    planes.some((plane) => plane.id === parsed.activePlaneId)
      ? parsed.activePlaneId
      : planes[0].id;
  const mode: ViewMode = parsed.mode === '3d' ? '3d' : '2d';
  const rawView = isRecord(parsed.view) ? parsed.view : {};
  const view: CameraViewState = {
    zoom: Math.max(0.05, finiteNumber(rawView.zoom, 1)),
    panX: finiteNumber(rawView.panX, 0),
    panY: finiteNumber(rawView.panY, 0),
    yawOffset: finiteNumber(rawView.yawOffset, 0),
    elevationOffset: finiteNumber(rawView.elevationOffset, 0),
  };
  return {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    document: { planes, timeline },
    activePlaneId,
    mode,
    view,
  };
}
