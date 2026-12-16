import type {
  CommandChoice,
  CommandContext,
  CommandCreatedObject,
  CommandOutcome,
} from './commands';
import { GeometryBuffer } from '../core/geometry';
import { intersectCurveObjects } from './analytic';
import {
  addConstructedObject,
  addIntersectionPointObject,
  findObject,
  findObjectEverywhere,
  getPlane,
  setObjectStyle,
  uniqueObjectName,
} from './document';
import { evaluateEditorDocument } from './evaluate';
import type { EditorDocument, EditorObject, EvaluatedPlane, ObjectType } from './model';

/**
 * Timeline playhead for geometry queries during a synchronous command run.
 * Set by tryRunGeometryCommand from the command context; commands never run
 * concurrently, so a module slot keeps the many evaluation call sites simple.
 */
let geometryTimelineTime: number | undefined;

const POINT_TYPES = new Set<ObjectType>([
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

const LINE_TYPES = new Set<ObjectType>([
  'line',
  'guide',
  'geoLine',
  'geoRay',
  'geoSegment',
]);

const FINITE_SEGMENT_TYPES = new Set<ObjectType>([
  'line',
  'guide',
  'geoSegment',
]);

const GEOMETRY_COMMANDS = new Set([
  'point',
  'midpoint',
  'line',
  'ray',
  'segment',
  'circle',
  'polygon',
  'parallel',
  'perpendicular',
  'perp',
  'bisector',
  'perpbisector',
  'mirror',
  'reflect',
  'symmetry',
  'intersect',
  'intersection',
  'rectangle',
  'ellipse',
  'central',
  'centersym',
  'centralsym',
  'pointmirror',
  'rotate',
  'rotatesym',
]);

const LEGACY_ASSIGNMENT_COMMANDS = new Set(['point', 'line', 'circle', 'polygon']);
const MAX_ROTATION_COPIES = 72;

/** True for command lines whose behaviour depends on the current selection. */
export function isSelectionDrivenCommandLine(line: string): boolean {
  const words = line.trim().split(/\s+/);
  const first = words[0]?.toLowerCase();
  if (!first) return false;
  if (first === 'plane') return words[1]?.toLowerCase() === 'from';
  return GEOMETRY_COMMANDS.has(first);
}

interface ParsedCommand {
  tokens: string[];
  name?: string;
  error?: string;
}

function parseName(tokens: string[]): ParsedCommand {
  const remaining: string[] = [];
  let name: string | undefined;
  for (const token of tokens) {
    if (token.startsWith('name=')) {
      if (name !== undefined) return { tokens: remaining, error: '只能指定一个 name=。' };
      name = token.slice(5);
      if (!name) return { tokens: remaining, error: 'name= 后面缺少名称。' };
      continue;
    }
    remaining.push(token);
  }
  return { tokens: remaining, name };
}

function numberToken(token: string): number | null {
  const value = Number(token);
  return Number.isFinite(value) ? value : null;
}

function errorOutcome(
  document: EditorDocument,
  activePlaneId: string,
  error: string,
): CommandOutcome {
  return { document, activePlaneId, messages: [], error };
}

function resolveSelection(
  document: EditorDocument,
  activePlaneId: string,
  context: CommandContext,
): { objects: EditorObject[]; error?: string } {
  const ids = context.selection ?? [];
  if (ids.length === 0) return { objects: [] };
  const plane = getPlane(document, activePlaneId);
  if (!plane) return { objects: [], error: '当前平面不存在。' };
  const objects: EditorObject[] = [];
  for (const id of ids) {
    const local = plane.objects.find((object) => object.id === id);
    if (!local) {
      const elsewhere = findObjectEverywhere(document, id);
      if (elsewhere) {
        return {
          objects: [],
          error: `选中的 "${elsewhere.object.name}" 不在当前平面，不能用于当前平面的作图。`,
        };
      }
      return { objects: [], error: `选中的对象 "${id}" 不存在。` };
    }
    objects.push(local);
  }
  return { objects };
}

function ensureNameAvailable(
  document: EditorDocument,
  planeId: string,
  name: string | undefined,
): string | undefined {
  if (name && findObject(document, planeId, name)) {
    return `对象名 "${name}" 已存在。`;
  }
  return undefined;
}

function addOne(
  document: EditorDocument,
  planeId: string,
  type: ObjectType,
  baseName: string,
  requestedName: string | undefined,
  params: Record<string, number | string>,
): {
  document: EditorDocument;
  created?: EditorObject;
  createdEntry?: CommandCreatedObject;
  error?: string;
} {
  const nameError = ensureNameAvailable(document, planeId, requestedName);
  if (nameError) return { document, error: nameError };
  const finalName = requestedName ?? uniqueObjectName(document, baseName, planeId);
  let next = addConstructedObject(document, planeId, type, finalName, params);
  const created = getPlane(next, planeId)?.objects.find(
    (object) => object.name === finalName,
  );
  if (!created) return { document: next, error: '创建对象失败。' };
  return {
    document: next,
    created,
    createdEntry: {
      planeId,
      objectId: created.id,
      name: created.name,
    },
  };
}

function evaluatePlaneForGeometry(
  document: EditorDocument,
  planeId: string,
): { data?: EvaluatedPlane; error?: string } {
  const evaluated = evaluateEditorDocument(new GeometryBuffer(), document, {
    mode: '2d',
    activePlaneId: planeId,
    selectedStrokes: [],
    timelineTime: geometryTimelineTime,
  });
  const data = evaluated.planeData.get(planeId);
  if (!data) {
    return { error: evaluated.errors[0] ?? '当前平面求值失败，无法确定几何关系。' };
  }
  return { data };
}

function evaluatedPoint(
  data: EvaluatedPlane,
  objectId: string,
): [number, number] | null {
  return data.pointCoordsByObject.get(objectId) ?? null;
}

function evaluatedSegmentLength(
  data: EvaluatedPlane,
  objectId: string,
): number | null {
  const lines = (data.analyticByObject.get(objectId) ?? []).filter(
    (curve) => curve.kind === 'line',
  );
  if (lines.length !== 1) return null;
  const line = lines[0];
  if (!Number.isFinite(line.tMin) || !Number.isFinite(line.tMax)) return null;
  return line.tMax - line.tMin;
}

function splitSideTokens(tokens: string[]): {
  remaining: string[];
  side?: 1 | -1;
  error?: string;
} {
  const remaining: string[] = [];
  let side: 1 | -1 | undefined;
  for (const token of tokens) {
    const keyword = token.toLowerCase();
    if (keyword === 'left' || keyword === 'right') {
      const nextSide = keyword === 'left' ? 1 : -1;
      if (side !== undefined && side !== nextSide) {
        return { remaining, error: '同时指定了 left 和 right，无法确定方向。' };
      }
      side = nextSide;
      continue;
    }
    remaining.push(token);
  }
  return { remaining, side };
}

function contextSide(context: CommandContext): 1 | -1 | undefined {
  if (context.choice === 'left') return 1;
  if (context.choice === 'right') return -1;
  return undefined;
}

function resolveSide(
  tokens: string[],
  context: CommandContext,
): { tokens: string[]; side?: 1 | -1; error?: string } {
  const parsed = splitSideTokens(tokens);
  if (parsed.error) return { tokens: parsed.remaining, error: parsed.error };
  const fromContext = contextSide(context);
  if (context.choice && fromContext === undefined) {
    return { tokens: parsed.remaining, error: `无法识别的解选择 "${context.choice}"。` };
  }
  if (parsed.side !== undefined && fromContext !== undefined && parsed.side !== fromContext) {
    return { tokens: parsed.remaining, error: '命令中的 left/right 与所选解不一致。' };
  }
  return { tokens: parsed.remaining, side: parsed.side ?? fromContext };
}

function sideDirectionLabel(
  a: [number, number],
  b: [number, number],
  side: 1 | -1,
): string {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  // Left normal of A→B; multiply by side to get the actual solution direction.
  const nx = -dy * side;
  const ny = dx * side;
  const ax = Math.abs(nx);
  const ay = Math.abs(ny);
  if (ax <= 1e-9 && ay <= 1e-9) return '上方';
  if (ay > ax + 1e-9) return ny >= 0 ? '上方' : '下方';
  if (ax > ay + 1e-9) return nx >= 0 ? '右侧' : '左侧';
  const vertical = ny >= 0 ? '上' : '下';
  const horizontal = nx >= 0 ? '右' : '左';
  return `${horizontal}${vertical}方`;
}

function sideChoices(
  aName: string,
  bName: string,
  a: [number, number],
  b: [number, number],
  subject: string,
): CommandChoice[] {
  const leftDirection = sideDirectionLabel(a, b, 1);
  const rightDirection = sideDirectionLabel(a, b, -1);
  return [
    {
      key: 'left',
      label: `${subject}在 ${aName}→${bName} 的${leftDirection}`,
      detail: `以 ${aName}→${bName} 为基准，该解位于 ${leftDirection}。`,
    },
    {
      key: 'right',
      label: `${subject}在 ${aName}→${bName} 的${rightDirection}`,
      detail: `以 ${aName}→${bName} 为基准，该解位于 ${rightDirection}。`,
    },
  ];
}

function ambiguityOutcome(
  document: EditorDocument,
  planeId: string,
  message: string,
  choices: CommandChoice[],
): CommandOutcome {
  return {
    document,
    activePlaneId: planeId,
    messages: [
      `${message}请选择：点击面板中的解按钮；脚本中可用 left/right 指定相对 A→B 的方向。`,
    ],
    choices,
  };
}

function runCircle(
  document: EditorDocument,
  planeId: string,
  selected: EditorObject[],
  tokens: string[],
  requestedName: string | undefined,
  context: CommandContext,
): CommandOutcome {
  const points = selected.filter((object) => POINT_TYPES.has(object.type));
  const segments = selected.filter((object) => FINITE_SEGMENT_TYPES.has(object.type));
  const others = selected.filter(
    (object) => !POINT_TYPES.has(object.type) && !FINITE_SEGMENT_TYPES.has(object.type),
  );
  if (others.length > 0) {
    return errorOutcome(
      document,
      planeId,
      `圆只能使用点、线段或自由线段；选中的 "${others[0].name}"（${others[0].type}）不能被圆构造使用。`,
    );
  }
  const sideResult = resolveSide(tokens, context);
  if (sideResult.error) return errorOutcome(document, planeId, sideResult.error);
  const side = sideResult.side;
  let mode: string | null = null;
  const numbers: number[] = [];
  for (const token of sideResult.tokens) {
    const keyword = token.toLowerCase();
    if (['center', 'through', 'diameter', 'radius', 'circum'].includes(keyword)) {
      if (mode) {
        return errorOutcome(document, planeId, 'circle 同时指定了多个构造模式。');
      }
      mode = keyword;
      continue;
    }
    const value = numberToken(token);
    if (value === null) {
      return errorOutcome(
        document,
        planeId,
        `无法识别 circle 参数 "${token}"。可用模式：center / through / diameter / radius / circum，后跟半径数字。例如 circle 2。`,
      );
    }
    numbers.push(value);
  }
  if (numbers.length > 1) {
    return errorOutcome(document, planeId, 'circle 最多只能接受一个数值参数（半径）。');
  }
  const radiusValue = numbers[0];
  const fail = (message: string): CommandOutcome =>
    errorOutcome(document, planeId, `circle：${message}`);

  let params: Record<string, number | string> | null = null;
  let description = '';

  if (mode === 'circum') {
    if (points.length !== 3 || segments.length > 0 || radiusValue !== undefined) {
      return fail('circum 模式需要正好选中 3 个点。');
    }
    params = { mode: 'circum', a: points[0].id, b: points[1].id, c: points[2].id };
    description = '三点外接圆';
  } else if (mode === 'center') {
    if (points.length === 2 && segments.length === 0 && radiusValue === undefined) {
      params = { mode: 'centerThrough', a: points[0].id, b: points[1].id };
      description = '圆心+圆上点圆';
    } else if (points.length === 1 && segments.length === 0 && radiusValue !== undefined) {
      if (radiusValue <= 0) return fail('半径必须大于 0。');
      params = { mode: 'centerRadius', a: points[0].id, radius: radiusValue };
      description = '圆心+半径圆';
    } else if (points.length === 1 && segments.length === 1 && radiusValue === undefined) {
      params = { mode: 'centerRadiusSegment', a: points[0].id, segment: segments[0].id };
      description = '圆心+线段半径圆';
    } else {
      return fail(
        'center 模式用法：1 个点 + 半径数字；或 2 个点（第一个圆心、第二个圆上点）；或 1 个点 + 1 条线段（线段长度作半径）。',
      );
    }
  } else if (mode === 'through') {
    if (points.length === 2 && segments.length === 0 && radiusValue === undefined) {
      // First selected point is on the circle, second is the centre.
      params = { mode: 'centerThrough', a: points[1].id, b: points[0].id };
      description = '圆上点+圆心圆';
    } else {
      return fail(
        'through 模式需要选中 2 个点：第一个作为圆上的点，第二个作为圆心。仅有 1 个点+半径时请使用 circle（该点是圆心）。',
      );
    }
  } else if (mode === 'diameter') {
    if (points.length === 2 && segments.length === 0 && radiusValue === undefined) {
      params = { mode: 'diameter', a: points[0].id, b: points[1].id };
      description = '两点直径圆';
    } else if (points.length === 0 && segments.length === 1 && radiusValue === undefined) {
      params = { mode: 'diameterSegment', segment: segments[0].id };
      description = '线段直径圆';
    } else {
      return fail('diameter 模式需要正好选中 2 个点或 1 条线段。');
    }
  } else if (mode === 'radius') {
    if (points.length === 1 && segments.length === 0 && radiusValue !== undefined) {
      if (radiusValue <= 0) return fail('半径必须大于 0。');
      params = { mode: 'centerRadius', a: points[0].id, radius: radiusValue };
      description = '圆心+半径圆';
    } else if (points.length === 1 && segments.length === 1 && radiusValue === undefined) {
      params = { mode: 'centerRadiusSegment', a: points[0].id, segment: segments[0].id };
      description = '圆心+线段半径圆';
    } else if (points.length === 0 && segments.length === 1 && radiusValue === undefined) {
      params = { mode: 'segmentRadius', segment: segments[0].id };
      description = '线段半径圆';
    } else if (points.length === 2 && segments.length === 0 && radiusValue === undefined) {
      params = { mode: 'centerThrough', a: points[0].id, b: points[1].id };
      description = '圆心+圆上点圆';
    } else if (points.length === 2 && segments.length === 1 && radiusValue === undefined) {
      params = {
        mode: 'through2SegmentRadius',
        a: points[0].id,
        b: points[1].id,
        segment: segments[0].id,
        side: 1,
      };
      description = '过两点、线段长作半径圆';
    } else {
      return fail(
        'radius 模式用法：1 个点+半径数字；1 个点+1 条线段；只有 1 条线段；2 个点（第一个圆心、第二个圆上点）；或 2 个点+1 条线段（线段长作半径）。',
      );
    }
  } else {
    if (segments.length === 0) {
      if (points.length === 3 && radiusValue === undefined) {
        params = { mode: 'circum', a: points[0].id, b: points[1].id, c: points[2].id };
        description = '三点外接圆';
      } else if (points.length === 2 && radiusValue === undefined) {
        params = { mode: 'diameter', a: points[0].id, b: points[1].id };
        description = '两点直径圆';
      } else if (points.length === 2 && radiusValue !== undefined) {
        if (radiusValue <= 0) return fail('半径必须大于 0。');
        params = {
          mode: 'through2Radius',
          a: points[0].id,
          b: points[1].id,
          radius: radiusValue,
          side: 1,
        };
        description = '过两点定半径圆';
      } else if (points.length === 1 && radiusValue !== undefined) {
        if (radiusValue <= 0) return fail('半径必须大于 0。');
        params = { mode: 'centerRadius', a: points[0].id, radius: radiusValue };
        description = '圆心+半径圆';
      } else if (points.length === 1) {
        return fail('选中 1 个点时需要给出半径数字（如 circle 2），或再选一个点/一条线段。');
      } else {
        return fail('请选中 3 个点（三点外接圆），2 个点（直径/定半径），1 个点+半径，或 1 条线段。');
      }
    } else if (segments.length === 1) {
      if (points.length === 0 && radiusValue === undefined) {
        params = { mode: 'diameterSegment', segment: segments[0].id };
        description = '线段直径圆';
      } else if (points.length === 1 && radiusValue === undefined) {
        params = { mode: 'centerRadiusSegment', a: points[0].id, segment: segments[0].id };
        description = '圆心+线段半径圆';
      } else if (points.length === 2 && radiusValue === undefined) {
        params = {
          mode: 'through2SegmentRadius',
          a: points[0].id,
          b: points[1].id,
          segment: segments[0].id,
          side: 1,
        };
        description = '过两点、线段长作半径圆';
      } else {
        return fail(
          '使用 1 条线段时，可以只选线段（直径圆）、同时选 1 个圆心点，或同时选 2 个圆上点（线段长作半径）。',
        );
      }
    } else {
      return fail('一次圆构造最多只能使用一个源线段。');
    }
  }

  if (!params) return fail('构造参数不足。');
  let repeatChoice: string | undefined;
  if (params.mode === 'through2Radius' || params.mode === 'through2SegmentRadius') {
    const evaluated = evaluatePlaneForGeometry(document, planeId);
    if (evaluated.error || !evaluated.data) {
      return fail(evaluated.error ?? '无法求值圆的两个定义点。');
    }
    const aCoord = evaluatedPoint(evaluated.data, String(params.a));
    const bCoord = evaluatedPoint(evaluated.data, String(params.b));
    if (!aCoord || !bCoord) return fail('无法求值圆的两个定义点。');
    const distance = Math.hypot(bCoord[0] - aCoord[0], bCoord[1] - aCoord[1]);
    if (distance <= 1e-9) return fail('两个定义点重合，无法过点作圆。');
    const radius =
      params.mode === 'through2Radius'
        ? Number(params.radius)
        : evaluatedSegmentLength(evaluated.data, String(params.segment));
    if (radius === null || !Number.isFinite(radius) || radius <= 0) {
      return fail('半径必须大于 0，且线段长度必须有限。');
    }
    if (radius < distance / 2 - 1e-9) {
      return fail('半径小于两点距离的一半，无法过这两点作圆。');
    }
    if (side === undefined && radius > distance / 2 + 1e-9) {
      return ambiguityOutcome(
        document,
        planeId,
        `过 ${points[0].name}、${points[1].name} 且半径相同的圆有两个。`,
        sideChoices(
          points[0].name,
          points[1].name,
          aCoord,
          bCoord,
          '圆心',
        ),
      );
    }
    if (side !== undefined) {
      params.side = side;
      repeatChoice = side === 1 ? 'left' : 'right';
    }
  } else if (side !== undefined) {
    return fail('方向选择只用于“两点+半径”或“两点+线段半径”的圆构造。');
  }
  const created = addOne(document, planeId, 'geoCircle', 'circle', requestedName, params);
  if (created.error || !created.created || !created.createdEntry) {
    return errorOutcome(created.document, planeId, created.error ?? '创建圆失败。');
  }
  return {
    document: created.document,
    activePlaneId: planeId,
    messages: [`已创建圆（${description}）${created.created.name}。`],
    createdObject: created.createdEntry,
    createdObjects: [created.createdEntry],
    repeatChoice,
  };
}

function runRectangle(
  document: EditorDocument,
  planeId: string,
  selected: EditorObject[],
  tokens: string[],
  requestedName: string | undefined,
  context: CommandContext,
): CommandOutcome {
  const sideResult = resolveSide(tokens, context);
  if (sideResult.error) return errorOutcome(document, planeId, sideResult.error);
  const side = sideResult.side;
  const points = selected.filter((object) => POINT_TYPES.has(object.type));
  const segments = selected.filter((object) => FINITE_SEGMENT_TYPES.has(object.type));
  const others = selected.filter(
    (object) => !POINT_TYPES.has(object.type) && !FINITE_SEGMENT_TYPES.has(object.type),
  );
  const fail = (message: string): CommandOutcome =>
    errorOutcome(document, planeId, `rectangle：${message}`);
  if (others.length > 0) {
    return fail(`只能使用点或线段构造矩形，不能使用 "${others[0].name}"。`);
  }
  const numbers: number[] = [];
  for (const token of sideResult.tokens) {
    const value = numberToken(token);
    if (value === null) return fail(`无法识别参数 "${token}"。`);
    numbers.push(value);
  }
  let params: Record<string, number | string> | null = null;
  let description = '';
  let repeatChoice: string | undefined;
  if (selected.length === 1 && points.length === 1) {
    if (numbers.length !== 2 && numbers.length !== 3) {
      return fail('选中 1 个点时，需要输入“宽 高”或“宽 高 旋转角”，例如 rectangle 2 1。');
    }
    if (side !== undefined) return fail('方向选择只用于“两点+高度”的矩形构造。');
    const [width, height, angleDeg = 0] = numbers;
    if (width <= 0 || height <= 0) return fail('宽和高必须大于 0。');
    params = {
      mode: 'centerSize',
      a: points[0].id,
      width,
      height,
      angleDeg,
    };
    description = '中心+宽高矩形';
  } else if (selected.length === 2 && points.length === 2 && segments.length === 0) {
    if (numbers.length === 0) {
      if (side !== undefined) return fail('方向选择只用于“两点+高度”的矩形构造。');
      params = { mode: 'diagonal', a: points[0].id, b: points[1].id };
      description = '对角点轴向矩形';
    } else if (numbers.length === 1) {
      const height = numbers[0];
      if (height <= 0) return fail('另一边长必须大于 0。');
      const evaluated = evaluatePlaneForGeometry(document, planeId);
      if (evaluated.error || !evaluated.data) {
        return fail(evaluated.error ?? '无法求值矩形的两个定义点。');
      }
      const aCoord = evaluatedPoint(evaluated.data, points[0].id);
      const bCoord = evaluatedPoint(evaluated.data, points[1].id);
      if (!aCoord || !bCoord) return fail('无法求值矩形的两个定义点。');
      if (Math.hypot(bCoord[0] - aCoord[0], bCoord[1] - aCoord[1]) <= 1e-9) {
        return fail('两个定义点重合，无法构造矩形。');
      }
      if (side === undefined) {
        return ambiguityOutcome(
          document,
          planeId,
          `以 ${points[0].name}→${points[1].name} 为一边、另一边长为 ${height} 的矩形有两个。`,
          sideChoices(
            points[0].name,
            points[1].name,
            aCoord,
            bCoord,
            '矩形',
          ),
        );
      }
      params = {
        mode: 'sideHeight',
        a: points[0].id,
        b: points[1].id,
        height,
        side,
      };
      repeatChoice = side === 1 ? 'left' : 'right';
      description = '一边+另边长矩形';
    } else {
      return fail('选中 2 个点时，只能输入一个“另一边长”，或再选第 3 个点。');
    }
  } else if (
    selected.length === 3 &&
    points.length === 2 &&
    segments.length === 1
  ) {
    if (numbers.length > 0) return fail('选中 2 点+1 线段时，不能再输入数值。');
    const evaluated = evaluatePlaneForGeometry(document, planeId);
    if (evaluated.error || !evaluated.data) {
      return fail(evaluated.error ?? '无法求值矩形输入。');
    }
    const aCoord = evaluatedPoint(evaluated.data, points[0].id);
    const bCoord = evaluatedPoint(evaluated.data, points[1].id);
    const height = evaluatedSegmentLength(evaluated.data, segments[0].id);
    if (!aCoord || !bCoord || height === null) {
      return fail('无法求值矩形输入（点或线段）。');
    }
    if (Math.hypot(bCoord[0] - aCoord[0], bCoord[1] - aCoord[1]) <= 1e-9) {
      return fail('两个定义点重合，无法构造矩形。');
    }
    if (height <= 1e-9) return fail('线段长度必须大于 0。');
    if (side === undefined) {
      return ambiguityOutcome(
        document,
        planeId,
        `以 ${points[0].name}→${points[1].name} 为一边、${segments[0].name} 长度为另一边的矩形有两个。`,
        sideChoices(
          points[0].name,
          points[1].name,
          aCoord,
          bCoord,
          '矩形',
        ),
      );
    }
    params = {
      mode: 'sideHeight',
      a: points[0].id,
      b: points[1].id,
      height,
      side,
    };
    repeatChoice = side === 1 ? 'left' : 'right';
    description = '一边+线段长度矩形';
  } else if (selected.length === 3 && points.length === 3 && segments.length === 0) {
    if (numbers.length > 0) return fail('选中 3 个点时，不能再输入数值。');
    if (side !== undefined) return fail('三点矩形没有方向歧义，不需要 left/right。');
    params = {
      mode: 'sidePoint',
      a: points[0].id,
      b: points[1].id,
      c: points[2].id,
    };
    description = '三点矩形';
  } else {
    return fail(
      '用法：选中 1 点+宽高（可加旋转角）；2 点（对角点）；2 点+高度/线段；或 3 点（前两点为一边，第三点决定另一边）。',
    );
  }
  if (!params) return fail('构造参数不足。');
  const created = addOne(
    document,
    planeId,
    'geoRectangle',
    'rectangle',
    requestedName,
    params,
  );
  if (created.error || !created.created || !created.createdEntry) {
    return errorOutcome(created.document, planeId, created.error ?? '创建矩形失败。');
  }
  return {
    document: created.document,
    activePlaneId: planeId,
    messages: [`已创建矩形（${description}）${created.created.name}。`],
    createdObject: created.createdEntry,
    createdObjects: [created.createdEntry],
    repeatChoice,
  };
}

function runEllipse(
  document: EditorDocument,
  planeId: string,
  selected: EditorObject[],
  tokens: string[],
  requestedName: string | undefined,
  context: CommandContext,
): CommandOutcome {
  const sideResult = resolveSide(tokens, context);
  if (sideResult.error) return errorOutcome(document, planeId, sideResult.error);
  if (sideResult.side !== undefined) {
    return errorOutcome(
      document,
      planeId,
      'ellipse：当前椭圆构造均只有一个解，不需要 left/right。',
    );
  }
  const points = selected.filter((object) => POINT_TYPES.has(object.type));
  const segments = selected.filter((object) => FINITE_SEGMENT_TYPES.has(object.type));
  const others = selected.filter(
    (object) => !POINT_TYPES.has(object.type) && !FINITE_SEGMENT_TYPES.has(object.type),
  );
  const fail = (message: string): CommandOutcome =>
    errorOutcome(document, planeId, `ellipse：${message}`);
  if (others.length > 0) {
    return fail(`只能使用点或线段构造椭圆，不能使用 "${others[0].name}"。`);
  }
  const numbers: number[] = [];
  for (const token of sideResult.tokens) {
    const value = numberToken(token);
    if (value === null) return fail(`无法识别参数 "${token}"。`);
    numbers.push(value);
  }
  let params: Record<string, number | string> | null = null;
  let description = '';
  if (selected.length === 1 && points.length === 1) {
    if (numbers.length !== 2 && numbers.length !== 3) {
      return fail('选中 1 个点时，需要输入“半轴 rx 半轴 ry（可选旋转角）”，例如 ellipse 2 1。');
    }
    const [rx, ry, angleDeg = 0] = numbers;
    if (rx <= 0 || ry <= 0) return fail('两个半轴都必须大于 0。');
    params = { mode: 'centerRadii', a: points[0].id, rx, ry, angleDeg };
    description = '中心+两半轴椭圆';
  } else if (
    selected.length === 2 &&
    points.length === 2 &&
    segments.length === 0
  ) {
    if (numbers.length === 1) {
      const ry = numbers[0];
      if (ry <= 0) return fail('另一半轴必须大于 0。');
      params = { mode: 'axisEndpoints', a: points[0].id, b: points[1].id, ry };
      description = '一轴端点+另一半轴椭圆';
    } else {
      return fail(
        '选中 2 个点时，需要再输入另一半轴长度（如 ellipse 1），或再选 1 个点作为椭圆上一点；只选 2 点不能唯一确定椭圆。',
      );
    }
  } else if (
    selected.length === 3 &&
    points.length === 2 &&
    segments.length === 1
  ) {
    if (numbers.length > 0) return fail('选中 2 点+1 线段时，不能再输入数值。');
    const evaluated = evaluatePlaneForGeometry(document, planeId);
    if (evaluated.error || !evaluated.data) {
      return fail(evaluated.error ?? '无法求值椭圆输入。');
    }
    const length = evaluatedSegmentLength(evaluated.data, segments[0].id);
    if (length === null || length <= 1e-9) {
      return fail('线段长度必须有限且大于 0。');
    }
    params = {
      mode: 'axisEndpointsSegment',
      a: points[0].id,
      b: points[1].id,
      segment: segments[0].id,
    };
    description = '一轴端点+线段另一半轴椭圆';
  } else if (
    selected.length === 3 &&
    points.length === 3 &&
    segments.length === 0
  ) {
    if (numbers.length > 0) return fail('选中 3 个点时，不能再输入数值。');
    params = {
      mode: 'fociPoint',
      a: points[0].id,
      b: points[1].id,
      c: points[2].id,
    };
    description = '两焦点+椭圆上一点椭圆';
  } else {
    return fail(
      '用法：选中 1 点+两个半轴（可加旋转角）；2 点+另一半轴/线段；或 3 点（前两点为焦点、第三点在椭圆上）。',
    );
  }
  if (!params) return fail('构造参数不足。');
  const created = addOne(
    document,
    planeId,
    'geoEllipse',
    'ellipse',
    requestedName,
    params,
  );
  if (created.error || !created.created || !created.createdEntry) {
    return errorOutcome(created.document, planeId, created.error ?? '创建椭圆失败。');
  }
  return {
    document: created.document,
    activePlaneId: planeId,
    messages: [`已创建椭圆（${description}）${created.created.name}。`],
    createdObject: created.createdEntry,
    createdObjects: [created.createdEntry],
  };
}

export function tryRunGeometryCommand(
  tokens: string[],
  document: EditorDocument,
  activePlaneId: string,
  context: CommandContext,
): CommandOutcome | null {
  geometryTimelineTime = context.timelineTime;
  const command = tokens[0]?.toLowerCase();
  if (!command || !GEOMETRY_COMMANDS.has(command)) return null;
  const parsed = parseName(tokens.slice(1));
  if (parsed.error) return errorOutcome(document, activePlaneId, parsed.error);
  const rest = parsed.tokens;
  const selection = resolveSelection(document, activePlaneId, context);
  if (selection.error) return errorOutcome(document, activePlaneId, selection.error);
  const selected = selection.objects;

  // Rectangles/ellipses have always been available as free primitives. Keep
  // that behavior when nothing is selected; with a selection, the same names
  // drive the dynamic construction commands below.
  if ((command === 'rectangle' || command === 'ellipse') && selected.length === 0) {
    return null;
  }

  const hasAssignment = rest.some((token) => token.includes('='));
  if (hasAssignment) {
    if (selected.length === 0 && LEGACY_ASSIGNMENT_COMMANDS.has(command)) {
      // Keep old free-primitive command syntax working when there is no
      // selection; the new geometry path never advertises x= syntax.
      return null;
    }
    return errorOutcome(
      document,
      activePlaneId,
      '几何构造命令使用位置参数（例如 point 0 0、circle 2），不接受 x=、y= 或 radius= 这样的声明。',
    );
  }

  if (!getPlane(document, activePlaneId)) {
    return errorOutcome(document, activePlaneId, '当前平面不存在。');
  }

  if (command === 'point') {
    if (rest.length !== 2) {
      return errorOutcome(document, activePlaneId, '用法：point <x> <y> [name=点名称]');
    }
    const x = numberToken(rest[0]);
    const y = numberToken(rest[1]);
    if (x === null || y === null) {
      return errorOutcome(document, activePlaneId, 'point 的 x、y 必须是数字。');
    }
    const created = addOne(document, activePlaneId, 'point', 'point', parsed.name, { x, y });
    if (created.error || !created.created || !created.createdEntry) {
      return errorOutcome(created.document, activePlaneId, created.error ?? '创建点失败。');
    }
    return {
      document: created.document,
      activePlaneId,
      messages: [`已创建点 ${created.created.name} (${x}, ${y})。`],
      createdObject: created.createdEntry,
      createdObjects: [created.createdEntry],
    };
  }

  if (command === 'midpoint') {
    let params: Record<string, number | string>;
    if (selected.length === 2 && selected.every((object) => POINT_TYPES.has(object.type))) {
      params = { kind: 'points', a: selected[0].id, b: selected[1].id };
    } else if (selected.length === 1 && FINITE_SEGMENT_TYPES.has(selected[0].type)) {
      params = { kind: 'segment', segment: selected[0].id };
    } else {
      return errorOutcome(
        document,
        activePlaneId,
        'midpoint 需要正好选中 2 个点，或 1 条线段（自由线段/构造线段）。',
      );
    }
    if (rest.length > 0) {
      return errorOutcome(document, activePlaneId, 'midpoint 不接受额外参数。');
    }
    const created = addOne(document, activePlaneId, 'geoMidpoint', 'midpoint', parsed.name, params);
    if (created.error || !created.created || !created.createdEntry) {
      return errorOutcome(created.document, activePlaneId, created.error ?? '创建中点失败。');
    }
    return {
      document: created.document,
      activePlaneId,
      messages: [`已创建中点 ${created.created.name}。`],
      createdObject: created.createdEntry,
      createdObjects: [created.createdEntry],
    };
  }

  if (command === 'line' || command === 'ray' || command === 'segment') {
    if (selected.some((object) => !POINT_TYPES.has(object.type))) {
      return errorOutcome(
        document,
        activePlaneId,
        `${command} 的点参数只能来自点对象；请先选中正确的点。`,
      );
    }
    const numbers = rest.map(numberToken);
    if (numbers.some((value) => value === null)) {
      return errorOutcome(
        document,
        activePlaneId,
        `${command} 需要位置参数：两个已选点，或一个已选点加角度${command === 'segment' ? '和长度' : ''}。`,
      );
    }
    let params: Record<string, number | string>;
    if (command === 'segment') {
      if (selected.length === 2 && rest.length === 0) {
        if (selected[0].id === selected[1].id) {
          return errorOutcome(document, activePlaneId, '线段的两个端点不能是同一个点。');
        }
        params = { kind: 'twoPoints', a: selected[0].id, b: selected[1].id };
      } else if (selected.length === 1 && numbers.length === 2) {
        const length = numbers[0]!;
        const angle = numbers[1]!;
        if (length <= 0) return errorOutcome(document, activePlaneId, '线段长度必须大于 0。');
        params = { kind: 'polar', a: selected[0].id, length, angleDeg: angle };
      } else {
        return errorOutcome(
          document,
          activePlaneId,
          'segment 用法：选中 2 个点；或选中 1 个点并输入“长度 角度”，例如 segment 2 30。',
        );
      }
    } else {
      if (selected.length === 2 && rest.length === 0) {
        if (selected[0].id === selected[1].id) {
          return errorOutcome(document, activePlaneId, '定义直线的两个点不能相同。');
        }
        params = { kind: 'twoPoints', a: selected[0].id, b: selected[1].id };
      } else if (selected.length === 1 && numbers.length === 1) {
        params = { kind: 'angle', a: selected[0].id, angleDeg: numbers[0]! };
      } else {
        return errorOutcome(
          document,
          activePlaneId,
          `${command} 用法：选中 2 个点；或选中 1 个点并输入方向角，例如 ${command} 30。`,
        );
      }
    }
    const type: ObjectType = command === 'line' ? 'geoLine' : command === 'ray' ? 'geoRay' : 'geoSegment';
    const created = addOne(document, activePlaneId, type, command, parsed.name, params);
    if (created.error || !created.created || !created.createdEntry) {
      return errorOutcome(created.document, activePlaneId, created.error ?? '创建线失败。');
    }
    return {
      document: created.document,
      activePlaneId,
      messages: [
        `已创建${command === 'line' ? '直线' : command === 'ray' ? '射线' : '线段'} ${created.created.name}。`,
      ],
      createdObject: created.createdEntry,
      createdObjects: [created.createdEntry],
    };
  }

  if (command === 'circle') {
    return runCircle(document, activePlaneId, selected, rest, parsed.name, context);
  }

  if (command === 'rectangle') {
    return runRectangle(document, activePlaneId, selected, rest, parsed.name, context);
  }

  if (command === 'ellipse') {
    return runEllipse(document, activePlaneId, selected, rest, parsed.name, context);
  }

  if (command === 'intersect' || command === 'intersection') {
    if (command === 'intersect' && rest.length > 0) {
      // Legacy named form: intersect A B [name=...].
      return null;
    }
    if (command === 'intersect' && selected.length === 0) {
      return null;
    }
    if (rest.length > 0) {
      return errorOutcome(
        document,
        activePlaneId,
        `${command} 不接受额外参数；请先选中两条线/曲线，再使用 ${command}。`,
      );
    }
    if (
      selected.length !== 2 ||
      selected.some((object) => POINT_TYPES.has(object.type))
    ) {
      return errorOutcome(
        document,
        activePlaneId,
        `${command} 需要正好选中 2 个线/曲线对象；交点对象请用鼠标点击交点直接创建。`,
      );
    }
    const [a, b] = selected;
    const evaluated = evaluateEditorDocument(new GeometryBuffer(), document, {
      mode: '2d',
      activePlaneId,
      selectedStrokes: [],
      timelineTime: geometryTimelineTime,
    });
    const planeData = evaluated.planeData.get(activePlaneId);
    if (!planeData) return errorOutcome(document, activePlaneId, '当前平面求值失败。');
    const points = intersectCurveObjects(
      planeData.analyticByObject.get(a.id),
      planeData.analyticByObject.get(b.id),
      planeData.strokesByObject.get(a.id) ?? [],
      planeData.strokesByObject.get(b.id) ?? [],
    );
    if (points.length === 0) {
      return {
        document,
        activePlaneId,
        messages: [`${a.name} 与 ${b.name} 当前没有交点。`],
      };
    }
    if (parsed.name && points.length > 1) {
      return errorOutcome(
        document,
        activePlaneId,
        '两条对象有多个交点时不能为所有交点指定同一个 name=；去掉 name= 会自动命名。',
      );
    }
    const nameError = ensureNameAvailable(document, activePlaneId, parsed.name);
    if (nameError) return errorOutcome(document, activePlaneId, nameError);
    let next = document;
    const createdEntries: CommandCreatedObject[] = [];
    for (const point of points) {
      const name = parsed.name ?? uniqueObjectName(next, 'intersection', activePlaneId);
      next = addIntersectionPointObject(
        next,
        activePlaneId,
        a.id,
        b.id,
        point[0],
        point[1],
        name,
      );
      const created = getPlane(next, activePlaneId)?.objects.find(
        (object) => object.name === name && object.type === 'intersectionPoint',
      );
      if (created) {
        createdEntries.push({
          planeId: activePlaneId,
          objectId: created.id,
          name: created.name,
        });
      }
    }
    return {
      document: next,
      activePlaneId,
      messages: [
        `已创建 ${createdEntries.length} 个交点：${createdEntries
          .map((entry) => entry.name)
          .join(', ')}。`,
      ],
      createdObject: createdEntries[0],
      createdObjects: createdEntries,
    };
  }

  if (command === 'polygon') {
    if (
      selected.length < 3 ||
      selected.some((object) => !POINT_TYPES.has(object.type)) ||
      rest.length > 0
    ) {
      return errorOutcome(
        document,
        activePlaneId,
        'polygon 需要选中至少 3 个点，不能同时选入非点对象或额外参数。',
      );
    }
    const params = { points: selected.map((object) => object.id).join(',') };
    const created = addOne(document, activePlaneId, 'geoPolygon', 'polygon', parsed.name, params);
    if (created.error || !created.created || !created.createdEntry) {
      return errorOutcome(created.document, activePlaneId, created.error ?? '创建多边形失败。');
    }
    return {
      document: created.document,
      activePlaneId,
      messages: [`已由 ${selected.length} 个点创建多边形 ${created.created.name}。`],
      createdObject: created.createdEntry,
      createdObjects: [created.createdEntry],
    };
  }

  if (command === 'parallel' || command === 'perpendicular' || command === 'perp') {
    if (rest.length > 0) {
      return errorOutcome(document, activePlaneId, `${command} 不接受额外参数。`);
    }
    const points = selected.filter((object) => POINT_TYPES.has(object.type));
    const lines = selected.filter((object) => LINE_TYPES.has(object.type));
    if (selected.length !== 2 || points.length !== 1 || lines.length !== 1) {
      return errorOutcome(
        document,
        activePlaneId,
        `${command} 需要正好选中 1 个点和 1 条直线/线段/射线。`,
      );
    }
    const params: Record<string, number | string> = {
      kind: command === 'parallel' ? 'parallel' : 'perpendicular',
      a: points[0].id,
      dir: lines[0].id,
    };
    const created = addOne(document, activePlaneId, 'geoLine', 'line', parsed.name, params);
    if (created.error || !created.created || !created.createdEntry) {
      return errorOutcome(created.document, activePlaneId, created.error ?? '创建线失败。');
    }
    return {
      document: created.document,
      activePlaneId,
      messages: [`已创建${command === 'parallel' ? '平行线' : '垂线'} ${created.created.name}。`],
      createdObject: created.createdEntry,
      createdObjects: [created.createdEntry],
    };
  }

  if (command === 'bisector' || command === 'perpbisector') {
    if (rest.length > 0 || selected.length !== 2 || !selected.every((object) => POINT_TYPES.has(object.type))) {
      return errorOutcome(
        document,
        activePlaneId,
        `${command} 需要正好选中 2 个点，不接受额外参数。`,
      );
    }
    const params = { kind: 'bisector', a: selected[0].id, b: selected[1].id };
    const created = addOne(document, activePlaneId, 'geoLine', 'bisector', parsed.name, params);
    if (created.error || !created.created || !created.createdEntry) {
      return errorOutcome(created.document, activePlaneId, created.error ?? '创建中垂线失败。');
    }
    return {
      document: created.document,
      activePlaneId,
      messages: [`已创建垂直平分线 ${created.created.name}。`],
      createdObject: created.createdEntry,
      createdObjects: [created.createdEntry],
    };
  }

  if (command === 'mirror' || command === 'reflect' || command === 'symmetry') {
    if (rest.length > 1) {
      return errorOutcome(
        document,
        activePlaneId,
        `${command} 最多接受一个可选对称轴对象名：${command} <轴名>。`,
      );
    }
    const plane = getPlane(document, activePlaneId);
    const lineCandidates = selected.filter((object) => LINE_TYPES.has(object.type));
    let axis: EditorObject | undefined;
    let axisFromExplicit = false;
    if (rest.length === 1) {
      const reference = rest[0];
      axis =
        lineCandidates.find(
          (object) => object.name === reference || object.id === reference,
        ) ??
        plane?.objects.find(
          (object) =>
            LINE_TYPES.has(object.type) &&
            (object.name === reference || object.id === reference),
        );
      if (!axis) {
        return errorOutcome(
          document,
          activePlaneId,
          `${command} 的对称轴 "${reference}" 必须是当前平面的直线/射线/线段/辅助线。`,
        );
      }
      axisFromExplicit = true;
    } else if (context.choice?.startsWith('axis:')) {
      const id = context.choice.slice('axis:'.length);
      axis =
        lineCandidates.find((object) => object.id === id) ??
        plane?.objects.find(
          (object) => LINE_TYPES.has(object.type) && object.id === id,
        );
      if (!axis) {
        return errorOutcome(
          document,
          activePlaneId,
          `${command} 的所选对称轴已不在选择中，请重新选择。`,
        );
      }
    } else if (lineCandidates.length === 1) {
      axis = lineCandidates[0];
    } else if (lineCandidates.length > 1) {
      return {
        document,
        activePlaneId,
        messages: [
          `选中了多条线，请选择对称轴；也可以输入 ${command} <轴名> 直接指定。`,
        ],
        choices: lineCandidates.map((line) => ({
          key: `axis:${line.id}`,
          label: `以 ${line.name} 为轴`,
          detail: `其余 ${Math.max(0, selected.length - 1)} 个选中对象作为镜像源。`,
        })),
      };
    } else {
      return errorOutcome(
        document,
        activePlaneId,
        `${command} 需要选中一条直线/线段/射线作为对称轴，并选中要镜像的对象。`,
      );
    }
    if (!axis) {
      return errorOutcome(document, activePlaneId, `${command} 未能确定对称轴。`);
    }
    const sources = selected.filter((object) => object.id !== axis.id);
    if (sources.length === 0) {
      return errorOutcome(
        document,
        activePlaneId,
        `${command} 还需要至少一个要镜像的点或对象。`,
      );
    }
    if (parsed.name && sources.length > 1) {
      return errorOutcome(document, activePlaneId, '镜像多个对象时不要指定单一 name=。');
    }
    let next = document;
    const createdEntries: CommandCreatedObject[] = [];
    const createdNames: string[] = [];
    for (let index = 0; index < sources.length; index++) {
      const source = sources[index];
      const isPoint = POINT_TYPES.has(source.type);
      const type: ObjectType = isPoint ? 'geoMirrorPoint' : 'geoMirror';
      const requestedName = sources.length === 1 ? parsed.name : undefined;
      const baseName = isPoint ? 'mirrorPoint' : 'mirror';
      const params: Record<string, number | string> = {
        source: source.id,
        axis: axis.id,
      };
      if (isPoint && typeof source.params.markerRadius === 'number') {
        params.markerRadius = source.params.markerRadius;
      }
      const result = addOne(next, activePlaneId, type, baseName, requestedName, params);
      if (result.error || !result.created || !result.createdEntry) {
        return errorOutcome(next, activePlaneId, result.error ?? '创建镜像失败。');
      }
      next = result.document;
      next = setObjectStyle(next, activePlaneId, result.createdEntry.objectId, {
        ...source.style,
      });
      createdEntries.push(result.createdEntry);
      createdNames.push(result.created.name);
    }
    return {
      document: next,
      activePlaneId,
      messages: [`已关于 ${axis.name} 创建镜像：${createdNames.join(', ')}。`],
      createdObject: createdEntries[0],
      createdObjects: createdEntries,
      repeatChoice: axisFromExplicit ? undefined : `axis:${axis.id}`,
    };
  }

  if (
    command === 'central' ||
    command === 'centersym' ||
    command === 'centralsym' ||
    command === 'pointmirror'
  ) {
    if (rest.length > 1) {
      return errorOutcome(
        document,
        activePlaneId,
        `${command} 最多接受一个可选中心点对象名：${command} <中心点名>。`,
      );
    }
    const plane = getPlane(document, activePlaneId);
    const pointCandidates = selected.filter((object) => POINT_TYPES.has(object.type));
    let center: EditorObject | undefined;
    let centerFromExplicit = false;
    if (rest.length === 1) {
      const reference = rest[0];
      center =
        pointCandidates.find(
          (object) => object.name === reference || object.id === reference,
        ) ??
        plane?.objects.find(
          (object) =>
            POINT_TYPES.has(object.type) &&
            (object.name === reference || object.id === reference),
        );
      if (!center) {
        return errorOutcome(
          document,
          activePlaneId,
          `${command} 的对称中心 "${reference}" 必须是当前平面的点对象。`,
        );
      }
      centerFromExplicit = true;
    } else if (context.choice?.startsWith('center:')) {
      const id = context.choice.slice('center:'.length);
      center =
        pointCandidates.find((object) => object.id === id) ??
        plane?.objects.find(
          (object) => POINT_TYPES.has(object.type) && object.id === id,
        );
      if (!center) {
        return errorOutcome(
          document,
          activePlaneId,
          `${command} 的所选中心点已不在选择中，请重新选择。`,
        );
      }
    } else if (pointCandidates.length === 1) {
      center = pointCandidates[0];
    } else if (pointCandidates.length > 1) {
      return {
        document,
        activePlaneId,
        messages: [
          `选中了多个点，请选择对称中心；也可以输入 ${command} <中心点名> 直接指定。`,
        ],
        choices: pointCandidates.map((point) => ({
          key: `center:${point.id}`,
          label: `以 ${point.name} 为中心`,
          detail: `其余 ${Math.max(0, selected.length - 1)} 个选中对象作为中心对称源。`,
        })),
      };
    } else {
      return errorOutcome(
        document,
        activePlaneId,
        `${command} 需要选中一个点作为对称中心，并选中要中心对称的对象。`,
      );
    }
    if (!center) {
      return errorOutcome(document, activePlaneId, `${command} 未能确定对称中心。`);
    }
    const sources = selected.filter((object) => object.id !== center.id);
    if (sources.length === 0) {
      return errorOutcome(
        document,
        activePlaneId,
        `${command} 还需要至少一个要中心对称的点或对象。`,
      );
    }
    if (parsed.name && sources.length > 1) {
      return errorOutcome(document, activePlaneId, '中心对称多个对象时不要指定单一 name=。');
    }
    let next = document;
    const createdEntries: CommandCreatedObject[] = [];
    const createdNames: string[] = [];
    for (const source of sources) {
      const isPoint = POINT_TYPES.has(source.type);
      const type: ObjectType = isPoint
        ? 'geoCentralMirrorPoint'
        : 'geoCentralMirror';
      const requestedName = sources.length === 1 ? parsed.name : undefined;
      const baseName = isPoint ? 'centralMirrorPoint' : 'centralMirror';
      const params: Record<string, number | string> = {
        source: source.id,
        center: center.id,
      };
      if (isPoint && typeof source.params.markerRadius === 'number') {
        params.markerRadius = source.params.markerRadius;
      }
      const result = addOne(next, activePlaneId, type, baseName, requestedName, params);
      if (result.error || !result.created || !result.createdEntry) {
        return errorOutcome(next, activePlaneId, result.error ?? '创建中心对称失败。');
      }
      next = result.document;
      next = setObjectStyle(next, activePlaneId, result.createdEntry.objectId, {
        ...source.style,
      });
      createdEntries.push(result.createdEntry);
      createdNames.push(result.created.name);
    }
    return {
      document: next,
      activePlaneId,
      messages: [`已关于 ${center.name} 创建中心对称：${createdNames.join(', ')}。`],
      createdObject: createdEntries[0],
      createdObjects: createdEntries,
      repeatChoice: centerFromExplicit ? undefined : `center:${center.id}`,
    };
  }

  if (command === 'rotate' || command === 'rotatesym') {
    const orbit = command === 'rotatesym';
    const plane = getPlane(document, activePlaneId);
    let angle: number | null = null;
    let centerReference: string | null = null;
    for (const token of rest) {
      const value = numberToken(token);
      if (value !== null) {
        if (angle !== null) {
          return errorOutcome(
            document,
            activePlaneId,
            `${command} 只能接受一个旋转角度；可另加一个中心点对象名。`,
          );
        }
        angle = value;
      } else {
        if (centerReference !== null) {
          return errorOutcome(
            document,
            activePlaneId,
            `${command} 只能接受一个可选中心点对象名：${command} <中心点名> <角度>。`,
          );
        }
        centerReference = token;
      }
    }
    let effectiveAngle = angle ?? 90;
    if (!Number.isFinite(effectiveAngle)) {
      return errorOutcome(document, activePlaneId, `${command} 的旋转角必须是有限数字。`);
    }
    const pointCandidates = selected.filter((object) => POINT_TYPES.has(object.type));
    let center: EditorObject | undefined;
    let centerFromExplicit = false;
    if (centerReference !== null) {
      center =
        pointCandidates.find(
          (object) =>
            object.name === centerReference || object.id === centerReference,
        ) ??
        plane?.objects.find(
          (object) =>
            POINT_TYPES.has(object.type) &&
            (object.name === centerReference || object.id === centerReference),
        );
      if (!center) {
        return errorOutcome(
          document,
          activePlaneId,
          `${command} 的旋转中心 "${centerReference}" 必须是当前平面的点对象。`,
        );
      }
      centerFromExplicit = true;
    } else if (context.choice?.startsWith('center:')) {
      const id = context.choice.slice('center:'.length);
      center =
        pointCandidates.find((object) => object.id === id) ??
        plane?.objects.find(
          (object) => POINT_TYPES.has(object.type) && object.id === id,
        );
      if (!center) {
        return errorOutcome(
          document,
          activePlaneId,
          `${command} 的所选旋转中心已不在选择中，请重新选择。`,
        );
      }
    } else if (pointCandidates.length === 1) {
      center = pointCandidates[0];
    } else if (pointCandidates.length > 1) {
      return {
        document,
        activePlaneId,
        messages: [
          `选中了多个点，请选择旋转中心；也可以输入 ${command} <中心点名> ${effectiveAngle} 直接指定。`,
        ],
        choices: pointCandidates.map((point) => ({
          key: `center:${point.id}`,
          label: `以 ${point.name} 为中心`,
          detail: `其余 ${Math.max(0, selected.length - 1)} 个选中对象作为旋转源。`,
        })),
      };
    } else {
      return errorOutcome(
        document,
        activePlaneId,
        `${command} 需要选中一个点作为旋转中心，并选中要旋转的对象。`,
      );
    }
    if (!center) {
      return errorOutcome(document, activePlaneId, `${command} 未能确定旋转中心。`);
    }
    const sources = selected.filter((object) => object.id !== center.id);
    if (sources.length === 0) {
      return errorOutcome(
        document,
        activePlaneId,
        `${command} 还需要至少一个要旋转的源对象。`,
      );
    }

    let copiesPerSource = 1;
    let order = 1;
    let stepAngle = effectiveAngle;
    if (orbit) {
      const absAngle = Math.abs(effectiveAngle);
      if (absAngle <= 1e-9) {
        return errorOutcome(
          document,
          activePlaneId,
          '整圈旋转对称的旋转角不能为 0°。',
        );
      }
      const turns = 360 / absAngle;
      order = Math.round(turns);
      if (order < 2 || Math.abs(turns - order) > 1e-6) {
        return errorOutcome(
          document,
          activePlaneId,
          '整圈旋转对称需要旋转角能整除 360°（例如 30°、45°、60°、72°、90°、120°、180°）。',
        );
      }
      copiesPerSource = order - 1;
      stepAngle = absAngle;
      if (copiesPerSource * sources.length > MAX_ROTATION_COPIES) {
        return errorOutcome(
          document,
          activePlaneId,
          `整圈旋转对称一次最多生成 ${MAX_ROTATION_COPIES} 个副本；请增大旋转角或减少源对象。`,
        );
      }
    } else {
      if (
        Math.abs(effectiveAngle) <= 1e-9 ||
        Math.abs(effectiveAngle % 360) <= 1e-9
      ) {
        return errorOutcome(
          document,
          activePlaneId,
          '单次旋转的角度不能为 0° 或 360° 的整数倍。',
        );
      }
    }

    const totalCopies = sources.length * copiesPerSource;
    if (parsed.name && totalCopies > 1) {
      return errorOutcome(
        document,
        activePlaneId,
        '旋转生成多个副本时不要指定单一 name=。',
      );
    }
    let next = document;
    const createdEntries: CommandCreatedObject[] = [];
    const createdNames: string[] = [];
    for (const source of sources) {
      const isPoint = POINT_TYPES.has(source.type);
      for (let step = 1; step <= copiesPerSource; step++) {
        const type: ObjectType = orbit
          ? isPoint
            ? 'geoRotationalSymmetryPoint'
            : 'geoRotationalSymmetry'
          : isPoint
            ? 'geoRotatePoint'
            : 'geoRotate';
        const baseName = orbit
          ? isPoint
            ? 'rotationSymmetryPoint'
            : 'rotationSymmetry'
          : isPoint
            ? 'rotatePoint'
            : 'rotate';
        const requestedName = totalCopies === 1 ? parsed.name : undefined;
        const params: Record<string, number | string> = {
          source: source.id,
          center: center.id,
          angleDeg: orbit ? step * stepAngle : effectiveAngle,
        };
        if (orbit) {
          params.stepAngleDeg = stepAngle;
          params.stepIndex = step;
          params.stepCount = copiesPerSource;
        }
        if (isPoint && typeof source.params.markerRadius === 'number') {
          params.markerRadius = source.params.markerRadius;
        }
        const result = addOne(next, activePlaneId, type, baseName, requestedName, params);
        if (result.error || !result.created || !result.createdEntry) {
          return errorOutcome(next, activePlaneId, result.error ?? '创建旋转副本失败。');
        }
        next = result.document;
        next = setObjectStyle(next, activePlaneId, result.createdEntry.objectId, {
          ...source.style,
        });
        createdEntries.push(result.createdEntry);
        createdNames.push(result.created.name);
      }
    }
    return {
      document: next,
      activePlaneId,
      messages: orbit
        ? [
            `已围绕 ${center.name} 以 ${stepAngle}° 步长创建整圈旋转对称（${order} 等分，共 ${createdEntries.length} 个副本）：${createdNames.join(', ')}。`,
          ]
        : [
            `已围绕 ${center.name} 旋转 ${effectiveAngle}° 创建 ${createdEntries.length} 个旋转副本：${createdNames.join(', ')}。`,
          ],
      createdObject: createdEntries[0],
      createdObjects: createdEntries,
      repeatChoice: centerFromExplicit ? undefined : `center:${center.id}`,
    };
  }

  return null;
}
