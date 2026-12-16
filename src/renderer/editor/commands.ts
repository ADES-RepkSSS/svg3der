import {
  addConnectObject,
  addConstructedObject,
  addGroup,
  addIntersectionObject,
  addPlane,
  addPointChainObject,
  addPrimitiveObject,
  clearStrokeStyle,
  deleteGroup,
  deleteObject,
  findGroup,
  findObject,
  getPlane,
  groupForObject,
  removeGroup,
  setObjectStyle,
  setPlaneField,
  setPlaneOrigin,
  setStrokeStyle,
  syncCornerPoints,
  uniqueObjectName,
  updateGroupField,
  updateObjectParam,
} from './document';
import { compileExpression } from './expression';
import type {
  EditorDocument,
  EditorObject,
  ObjectType,
  ParamDefinition,
  StrokeStyle,
} from './model';
import { OBJECT_SCHEMAS, getObjectSchema } from './schemas';
import { normalizeHexColor } from './style';
import { addPlaneFromGuide, addPlaneFromLineAndPoint } from './planeOps';
import { tryRunGeometryCommand } from './geometryCommands';
import {
  TIMELINE_MAX_DURATION,
  TIMELINE_MAX_SPEED,
  TIMELINE_MIN_DURATION,
  TIMELINE_MIN_SPEED,
  compileTimelineProgramCached,
  formatTimelineNumber,
  normalizeTimeline,
  parseTimelineProgramCommandLine,
} from './timeline';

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

export interface CommandCreatedObject {
  planeId: string;
  objectId: string;
  name: string;
}

export interface CommandOutcome {
  document: EditorDocument;
  activePlaneId: string;
  messages: string[];
  createdObject?: CommandCreatedObject;
  createdObjects?: CommandCreatedObject[];
  /** Ambiguous constructions: the user must choose one of these solutions. */
  choices?: CommandChoice[];
  /** Resolved role/side hint used when R repeats the last command. */
  repeatChoice?: string;
  error?: string;
}

export interface CommandChoice {
  key: string;
  label: string;
  detail?: string;
}

export interface CommandContext {
  /** Selected objects in UI selection order, used by selection-driven constructions. */
  selection?: string[];
  /** For ambiguous constructs, the key of the solution chosen by the user. */
  choice?: string;
  /** Timeline playhead in seconds, so geometry queries see current variable values. */
  timelineTime?: number;
}

export const COMMAND_ALIASES: Record<string, string> = {
  rect: 'rectangle',
  triangle: 'polygon',
  square: 'polygon',
  pentagon: 'polygon',
  hexagon: 'polygon',
};

export const NON_ADDABLE_OBJECT_TYPES = new Set<ObjectType>([
  'intersections',
  'connect',
  'curvePoint',
  'intersectionPoint',
  'pointChain',
  'vertexPoint',
  'starPolygon',
  'geoLine',
  'geoRay',
  'geoSegment',
  'geoCircle',
  'geoEllipse',
  'geoRectangle',
  'geoMidpoint',
  'geoPolygon',
  'geoMirror',
  'geoMirrorPoint',
  'geoCentralMirror',
  'geoCentralMirrorPoint',
  'geoRotate',
  'geoRotatePoint',
  'geoRotationalSymmetry',
  'geoRotationalSymmetryPoint',
  'planeIntersection',
]);

export const COMMAND_HELP = [
  '按 Space 打开快速命令。几何命令使用位置参数（不需要 x=、y=），并按选择顺序自动使用已选对象。',
  'point <x> <y>                创建自由点，例如 point 0 0。',
  'midpoint                     选中 2 个点，或选中 1 条线段，创建动态中点。',
  'line [角度°]                 选中 2 点作无限直线；或选中 1 点和角度（如 line 30）。',
  'ray [角度°]                  选中 2 点（第一个是起点）；或选中 1 点和角度。',
  'segment [长度 角度°]        选中 2 点；或选中 1 点和“长度 角度”（如 segment 2 30）。',
  'circle                      选中 3 点：外接圆；2 点：直径圆；2 点+半径或线段（有两个解，按 Enter 后在面板选择）；1 点+半径；1 点+线段；1 线段：直径圆。',
  'circle center|through|diameter|radius|circum [半径]  显式指定圆构造模式。',
  'circle center 2             选中 1 点：该点是圆心，半径为 2；circle center 选中 2 点：第一点圆心、第二点圆上。',
  'circle through              选中 2 点：第一点是圆上点、第二点是圆心。',
  'circle radius               选中 2 点+1 条线段：线段长作半径；或选中 1 点+1 条线段：点为圆心。',
  'polygon                      选中至少 3 个点，按选择顺序创建动态多边形。',
  'rectangle                    1 点+宽高（可加旋转角）；2 点=轴向对角矩形；2 点+高度/线段=一侧矩形（两个解，按 Enter 后在面板选择）；3 点=一边+第三点决定另一边。',
  'ellipse                      1 点+两个半轴（可加旋转角）；2 点+另一半轴/线段；3 点=前两点为焦点、第三点在椭圆上。',
  'parallel / perpendicular     选中 1 个点和 1 条线，创建过点平行线/垂线。',
  'bisector                     选中 2 个点，创建垂直平分线。',
  'mirror / reflect             选中对称轴和要镜像的对象；多条线时执行后选择轴，或用 mirror <轴名> 指定；辅助线和点均可作为轴/源。',
  'central / centersym / pointmirror  选中中心点和要中心对称的对象；多个点时执行后选择中心，或用 central <中心点名> 指定。',
  'rotate [角度°]               选中中心点和源对象：生成一份旋转副本；角度默认 90°，正值逆时针、负值顺时针；多个点时执行后选择中心，或用 rotate <中心点名> <角度> 指定。',
  'rotatesym [角度°]            整圈旋转对称：角度需整除 360°（如 30/45/60/72/90/120/180°），按角度补齐整圈副本；角度默认 90°。',
  'intersect / intersection     先选中 2 条线/曲线可创建全部交点对象（每个交点可被后续构造引用）。',
  '自由图元：未选中对象时直接输入 ellipse / rectangle 等图形名可创建默认自由图元；选中点后 ellipse / rectangle 作为动态构造命令。其他自由图形名（arc / star / rose / spiral / lissajous / heart / wave / parametric / polar）仍可直接创建。',
  'add <type> [name=xxx] [参数=值]      旧式自由图元创建方式；参数使用 key=value，例如 add circle radius=1.4。',
  'object add type=<类型> name=<名称> [参数=值|@引用]  显式创建任意类型对象（供回放/复制脚本使用）；@名字 表示引用当前平面对象，多个引用用逗号分隔。',
  'select <对象1> <对象2> ...        在当前平面按名称/ID 设置后续命令的选择；select（无参数）清空选择，select all 全选。',
  'triangle / square / pentagon / hexagon 是带边数的多边形快捷命令。',
  'set <对象> 参数=值 ...              修改自由图元参数，例如 set starWeb radius=1.2。',
  'style <对象> [color=#ffffff] [width=0.8] [glow=0] [opacity=1] [guide=true|false]',
  'segstyle <对象> <strokeId> color=#ffaa00 glow=0.8 width=1.2 guide=true',
  'clearseg <对象> <strokeId>         清除该线段的单独样式覆盖。',
  'guide=true 会把该线段变为紫色辅助线，并在 3D 预览/最终渲染中隐藏。',
  'copy / copyall / paste / pasteall / copyplane  复制选区、复制整面内容、粘贴对象、粘贴整面内容、将整面复制为新平面；复制/粘贴会生成可直接回放的命令并写入命令记录。',
  'corners <多边形或矩形>           为旧对象补齐所有拐角点对象。',
  'del <对象>                           删除对象。',
  'Delete / Backspace                  删除当前选中的对象（文本输入框中不触发）。',
  'R                                   重复上一次操作：沿用上一次命令与数值，使用当前选中对象；圆/矩形的方向解与对称角色的处理见文档。',
  'intersect <曲线A> <曲线B> [name=xxx] [markerRadius=0.02]   求交点并创建“交点集”对象。',
  'connect <交点点集> [mode=polygon|star|fan|web] [step=2] [name=xxx]  用交点创建新图案。',
  'chain <点1> <点2> ... [mode=polygon|star|fan|web] [step=2] [name=xxx]  用选中/命名的点或交点创建图案。',
  'plane add [name=xxx] [x=0] [y=0] [z=0] [yaw=0] [tilt=0] [roll=0]',
  'plane select <平面名>               切换当前平面。',
  'plane set [name=xxx] [x=0] [y=0] [z=0] [yaw=0] [tilt=0] [roll=0]',
  'plane from [二面角]          选中 1 条线和 1 个点后使用：线为交线，中心为所选点到交线的垂足；不输入二面角时默认 90° 垂直。',
  'plane from <线> <点> [二面角]  显式名称形式；同样默认 90° 垂直。',
  'plane hinge <辅助线或线段> [angle=90]   绕参考线旋转当前平面创建新平面。',
  'group add <对象1> <对象2> ... [name=xxx]   创建组。',
  'group set <组> [name=xxx] [pivotX=] [pivotY=] [offsetX=] [offsetY=] [rotationDeg=] [scale=]',
  'group ungroup <组>                  解组（保留对象）。',
  'group delete <组>                   删除组及成员对象。',
  'timeline set [duration=10] [loop=false] [speed=1]   设置时间轴时长（秒）、是否循环、播放速度；默认不循环、10 秒、1x。',
  'timeline program "<JSON 字符串>"    应用时间程序。程序每帧从 0 重算全部变量，可用 time（当前秒数）、数学函数与注释；支持变量赋值、if / else if / else、算术/比较/逻辑。换行在命令中用 \\n 表示；界面“应用”按钮会自动生成该命令。',
  '数值参数的 fx 表达式：所有可见数值/整数参数可切换为表达式（如 radius=a、x=sin(time)），可引用时间程序变量与 time；现有曲线表达式参数中的 t 仍是曲线局部参数。',
  '时间轴快捷键：全屏预览中空格播放/暂停，R 重置飞行镜头；鼠标拖动转向，WASD 移动，Q/E 升降，Shift 加速，滚轮前后。',
  'help                                显示本帮助。',
].join('\n');

function tokenizeCommand(line: string): { tokens: string[]; error?: string } {
  const tokens: string[] = [];
  let current = '';
  let started = false;
  let quote: string | null = null;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quote) {
      if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      started = true;
      continue;
    }
    // "#" begins a comment only at a token boundary, so unquoted hex colors
    // such as color=#ffaa00 remain valid values.
    if (char === '#' && !started) break;
    if (/\s/.test(char)) {
      if (started) {
        tokens.push(current);
        current = '';
        started = false;
      }
      continue;
    }
    current += char;
    started = true;
  }

  if (quote) return { tokens, error: '引号没有闭合。' };
  if (started) tokens.push(current);
  return { tokens };
}

function parseAssignments(
  tokens: string[],
  start: number,
): { values: Array<[string, string]>; error?: string } {
  const values: Array<[string, string]> = [];
  for (let i = start; i < tokens.length; i++) {
    const token = tokens[i];
    const equals = token.indexOf('=');
    if (equals <= 0) {
      return { values, error: `参数 "${token}" 应为 key=value。` };
    }
    const key = token.slice(0, equals).trim();
    const value = token.slice(equals + 1);
    if (!value) return { values, error: `参数 "${key}" 缺少值。` };
    values.push([key, value]);
  }
  return { values };
}

function numberValue(raw: string, label: string): { value?: number; error?: string } {
  const value = Number(raw);
  if (!Number.isFinite(value)) return { error: `${label} 不是有效数字："${raw}"。` };
  return { value };
}

function clampParam(definition: ParamDefinition, value: number): number {
  const rounded = definition.kind === 'integer' ? Math.round(value) : value;
  if (definition.min !== undefined && rounded < definition.min) return definition.min;
  if (definition.max !== undefined && rounded > definition.max) return definition.max;
  return rounded;
}

function parseParamValue(
  definition: ParamDefinition,
  raw: string,
): { value?: number | string; error?: string } {
  if (definition.kind === 'number' || definition.kind === 'integer') {
    const parsed = numberValue(raw, definition.label);
    if (!parsed.error) return { value: clampParam(definition, parsed.value!) };
    // Numeric params may also hold a time-program expression (fx mode).
    try {
      compileExpression(raw.trim());
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        error: `${definition.label} 不是有效数字或表达式："${raw}"（${message}）。`,
      };
    }
    return { value: raw.trim() };
  }
  if (definition.kind === 'expression') {
    try {
      compileExpression(raw);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { error: `${definition.label} 表达式无效：${message}` };
    }
    return { value: raw };
  }
  if (definition.kind === 'select') {
    if (!definition.options?.some((option) => option.value === raw)) {
      return { error: `${definition.label} 的取值 "${raw}" 无效。` };
    }
    return { value: raw };
  }
  return { error: `不支持的参数类型。` };
}

function objectByName(
  document: EditorDocument,
  planeId: string,
  reference: string,
): EditorObject | undefined {
  return findObject(document, planeId, reference);
}

function ensurePlane(document: EditorDocument, planeId: string): string | null {
  return getPlane(document, planeId) ? null : '当前平面不存在。';
}

function requireObject(
  document: EditorDocument,
  planeId: string,
  reference: string,
): { object?: EditorObject; error?: string } {
  const object = objectByName(document, planeId, reference);
  if (!object) return { error: `当前平面上找不到对象 "${reference}"。` };
  return { object };
}

function parseTimelineBoolean(raw: string): boolean | null {
  const value = raw.trim().toLowerCase();
  if (value === 'true' || value === '1' || value === 'on' || value === 'yes') return true;
  if (value === 'false' || value === '0' || value === 'off' || value === 'no') return false;
  return null;
}

function applyTimelineSetCommand(
  document: EditorDocument,
  activePlaneId: string,
  tokens: string[],
): CommandOutcome {
  const messages: string[] = [];
  const parsed = parseAssignments(tokens, 2);
  if (parsed.error) return { document, activePlaneId, messages, error: parsed.error };
  if (parsed.values.length === 0) {
    return {
      document,
      activePlaneId,
      messages,
      error: 'timeline set 用法：timeline set [duration=10] [loop=false] [speed=1]。',
    };
  }
  const timeline = normalizeTimeline(document.timeline);
  const changes: string[] = [];
  for (const [key, raw] of parsed.values) {
    if (key === 'duration') {
      const value = Number(raw);
      if (!Number.isFinite(value) || value <= 0) {
        return { document, activePlaneId, messages, error: `时长 "${raw}" 必须是大于 0 的数字。` };
      }
      timeline.duration = Math.min(
        TIMELINE_MAX_DURATION,
        Math.max(TIMELINE_MIN_DURATION, value),
      );
      changes.push(`时长 ${formatTimelineNumber(timeline.duration)} 秒`);
      continue;
    }
    if (key === 'loop') {
      const parsedBoolean = parseTimelineBoolean(raw);
      if (parsedBoolean === null) {
        return { document, activePlaneId, messages, error: `loop "${raw}" 应为 true 或 false。` };
      }
      timeline.loop = parsedBoolean;
      changes.push(parsedBoolean ? '循环 开' : '循环 关');
      continue;
    }
    if (key === 'speed') {
      const value = Number(raw);
      if (!Number.isFinite(value) || value <= 0) {
        return { document, activePlaneId, messages, error: `速度 "${raw}" 必须是大于 0 的数字。` };
      }
      timeline.speed = Math.min(TIMELINE_MAX_SPEED, Math.max(TIMELINE_MIN_SPEED, value));
      changes.push(`速度 ${formatTimelineNumber(timeline.speed)}x`);
      continue;
    }
    return {
      document,
      activePlaneId,
      messages,
      error: `未知时间轴字段 "${key}"；支持 duration、loop、speed。`,
    };
  }
  return {
    document: { ...document, timeline },
    activePlaneId,
    messages: [`已更新时间轴：${changes.join('、')}。`],
  };
}

function applyTimelineProgram(
  document: EditorDocument,
  activePlaneId: string,
  source: string,
): CommandOutcome {
  const normalized = source.replace(/\r\n?/g, '\n');
  const compiled = compileTimelineProgramCached(normalized);
  if (!compiled.program) {
    return {
      document,
      activePlaneId,
      messages: [],
      error: `时间程序无效：${compiled.error ?? '请检查程序语法。'}`,
    };
  }
  const timeline = { ...normalizeTimeline(document.timeline), program: normalized };
  const names = compiled.variableNames;
  return {
    document: { ...document, timeline },
    activePlaneId,
    messages: [
      names.length > 0
        ? `已应用时间程序；变量：${names.join('、')}。`
        : '已应用时间程序（没有定义变量，可在参数表达式中直接使用 time）。',
    ],
  };
}

function parseStyleAssignment(
  key: string,
  raw: string,
): { patch?: Partial<StrokeStyle>; error?: string } {
  if (key === 'color') {
    const color = normalizeHexColor(raw);
    if (!color) return { error: `颜色 "${raw}" 必须是 #rrggbb 或 #rgb。` };
    return { patch: { color } };
  }
  if (key === 'width') {
    const parsed = numberValue(raw, '线宽');
    if (parsed.error) return parsed;
    if (parsed.value! < 0.05 || parsed.value! > 20) {
      return { error: '线宽必须在 0.05..20 之间。' };
    }
    return { patch: { width: parsed.value! } };
  }
  if (key === 'glow' || key === 'opacity') {
    const parsed = numberValue(raw, key === 'glow' ? '辉光' : '不透明度');
    if (parsed.error) return parsed;
    if (parsed.value! < 0 || parsed.value! > 1) {
      return { error: `${key === 'glow' ? '辉光' : '不透明度'}必须在 0..1 之间。` };
    }
    return { patch: { [key]: parsed.value! } as Partial<StrokeStyle> };
  }
  if (key === 'guide') {
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1' || normalized === 'on') {
      return { patch: { guide: true } };
    }
    if (normalized === 'false' || normalized === '0' || normalized === 'off') {
      return { patch: { guide: false } };
    }
    return { error: `guide 必须是 true 或 false："${raw}"。` };
  }
  return { error: `未知样式字段 "${key}"。` };
}

function parseStyleAssignments(
  values: Array<[string, string]>,
): { patch?: Partial<StrokeStyle>; assignments: Array<[string, string]>; error?: string } {
  const patch: Partial<StrokeStyle> = {};
  const remaining: Array<[string, string]> = [];
  for (const [key, value] of values) {
    if (
      key === 'color' ||
      key === 'width' ||
      key === 'glow' ||
      key === 'opacity' ||
      key === 'guide'
    ) {
      const parsed = parseStyleAssignment(key, value);
      if (parsed.error) return { assignments: remaining, error: parsed.error };
      Object.assign(patch, parsed.patch);
    } else {
      remaining.push([key, value]);
    }
  }
  return { patch, assignments: remaining };
}

function addParamValues(
  document: EditorDocument,
  planeId: string,
  objectId: string,
  schemaType: ObjectType,
  values: Array<[string, string]>,
): { document: EditorDocument; error?: string; assignments: number } {
  const schema = getObjectSchema(schemaType);
  const definitions = new Map(schema.params.map((param) => [param.key, param]));
  let next = document;
  for (const [key, raw] of values) {
    const definition = definitions.get(key);
    if (!definition) {
      return {
        document: next,
        error: `${schema.label} 没有参数 "${key}"。可用参数：${schema.params
          .map((param) => param.key)
          .join(', ')}。`,
        assignments: 0,
      };
    }
    const parsed = parseParamValue(definition, raw);
    if (parsed.error) return { document: next, error: parsed.error, assignments: 0 };
    next = updateObjectParam(next, planeId, objectId, key, parsed.value!);
  }
  return { document: next, assignments: values.length };
}

function runSingle(
  tokens: string[],
  document: EditorDocument,
  activePlaneId: string,
  context: CommandContext = {},
): CommandOutcome {
  const messages: string[] = [];
  let command = tokens[0]?.toLowerCase();
  if (!command) return { document, activePlaneId, messages };

  if (command === 'help') {
    return { document, activePlaneId, messages: [COMMAND_HELP] };
  }

  if (command === 'timeline') {
    const sub = tokens[1]?.toLowerCase();
    if (sub === 'set') return applyTimelineSetCommand(document, activePlaneId, tokens);
    return {
      document,
      activePlaneId,
      messages,
      error:
        'timeline 用法：timeline set [duration=10] [loop=false] [speed=1]；或 timeline program "<程序>"。',
    };
  }

  if (command === 'plane') {
    const sub = tokens[1]?.toLowerCase();
    if (sub === 'select') {
      const reference = tokens[2];
      const plane = document.planes.find(
        (candidate) => candidate.name === reference || candidate.id === reference,
      );
      if (!plane) return { document, activePlaneId, messages, error: `找不到平面 "${reference ?? ''}"。` };
      return {
        document,
        activePlaneId: plane.id,
        messages: [`已切换到平面 ${plane.name}。`],
      };
    }
    if (sub === 'add') {
      const parsed = parseAssignments(tokens, 2);
      if (parsed.error) return { document, activePlaneId, messages, error: parsed.error };
      const assignments = new Map(parsed.values);
      const knownPlaneKeys = new Set(['name', 'x', 'y', 'z', 'yaw', 'tilt', 'roll']);
      for (const [key] of parsed.values) {
        if (!knownPlaneKeys.has(key)) {
          return { document, activePlaneId, messages, error: `未知平面字段 "${key}"。` };
        }
      }
      const name = assignments.get('name');
      if (name && document.planes.some((plane) => plane.name === name)) {
        return { document, activePlaneId, messages, error: `平面名 "${name}" 已存在。` };
      }
      const numericKeys = ['x', 'y', 'z', 'yaw', 'tilt', 'roll'] as const;
      const nums: Record<string, number> = {};
      for (const key of numericKeys) {
        if (!assignments.has(key)) continue;
        const value = numberValue(assignments.get(key)!, key);
        if (value.error) return { document, activePlaneId, messages, error: value.error };
        nums[key] = value.value!;
      }
      const origin: [number, number, number] = [nums.x ?? 0, nums.y ?? 0, nums.z ?? 0];
      const next = addPlane(document, {
        name,
        origin,
        yawDeg: nums.yaw ?? 0,
        tiltDeg: nums.tilt ?? 0,
        rollDeg: nums.roll ?? 0,
      });
      const created = next.planes[next.planes.length - 1];
      return {
        document: next,
        activePlaneId: created.id,
        messages: [`已创建平面 ${created.name} 并设为当前平面。`],
      };
    }
    if (sub === 'set') {
      const parsed = parseAssignments(tokens, 2);
      if (parsed.error) return { document, activePlaneId, messages, error: parsed.error };
      const plane = getPlane(document, activePlaneId);
      if (!plane) return { document, activePlaneId, messages, error: '当前平面不存在。' };
      let next = document;
      for (const [key, raw] of parsed.values) {
        if (key === 'name') {
          if (raw !== plane.name && document.planes.some((candidate) => candidate.name === raw)) {
            return { document: next, activePlaneId, messages, error: `平面名 "${raw}" 已存在。` };
          }
          next = setPlaneField(next, activePlaneId, 'name', raw);
          continue;
        }
        if (key === 'x' || key === 'y' || key === 'z') {
          const parsedNumber = numberValue(raw, key);
          if (parsedNumber.error) return { document: next, activePlaneId, messages, error: parsedNumber.error };
          const axis = key === 'x' ? 0 : key === 'y' ? 1 : 2;
          next = setPlaneOrigin(next, activePlaneId, axis, parsedNumber.value!);
          continue;
        }
        if (key === 'yaw' || key === 'tilt' || key === 'roll') {
          const parsedNumber = numberValue(raw, key);
          if (parsedNumber.error) return { document: next, activePlaneId, messages, error: parsedNumber.error };
          const field = key === 'yaw' ? 'yawDeg' : key === 'tilt' ? 'tiltDeg' : 'rollDeg';
          next = setPlaneField(next, activePlaneId, field, parsedNumber.value!);
          continue;
        }
        return { document: next, activePlaneId, messages, error: `未知平面字段 "${key}"。` };
      }
      return { document: next, activePlaneId, messages: ['已更新当前平面。'] };
    }
    if (sub === 'from') {
      const plane = getPlane(document, activePlaneId);
      if (!plane) return { document, activePlaneId, messages, error: '当前平面不存在。' };
      let angle = 90;
      let angleFromAssignment = false;
      const positional: string[] = [];
      for (const token of tokens.slice(2)) {
        if (token.includes('=')) {
          const separator = token.indexOf('=');
          const key = token.slice(0, separator).toLowerCase();
          const raw = token.slice(separator + 1);
          if (key !== 'angle') {
            return {
              document,
              activePlaneId,
              messages,
              error: `未知字段 "${key}"；plane from 只接受二面角参数 angle（也可用位置参数）。`,
            };
          }
          const value = numberValue(raw, 'angle');
          if (value.error) return { document, activePlaneId, messages, error: value.error };
          angle = value.value!;
          angleFromAssignment = true;
        } else {
          positional.push(token);
        }
      }
      const numericToken = (token: string): number | null => {
        if (!token.trim()) return null;
        const value = Number(token);
        return Number.isFinite(value) ? value : null;
      };
      let references: EditorObject[] | null = null;
      let positionalAngle: number | null = null;
      if (positional.length === 0) {
        // Selection-driven form: plane from [angle]
      } else if (positional.length === 1) {
        const value = numericToken(positional[0]);
        if (value === null) {
          return {
            document,
            activePlaneId,
            messages,
            error: 'plane from 用法：选中 1 条线和 1 个点后输入 plane from [二面角]；或 plane from <线> <点> [二面角]。',
          };
        }
        positionalAngle = value;
      } else {
        if (positional.length > 3) {
          return {
            document,
            activePlaneId,
            messages,
            error: 'plane from 用法：plane from <线> <点> [二面角]。',
          };
        }
        if (positional.length === 3) {
          const value = numericToken(positional[2]);
          if (value === null) {
            return { document, activePlaneId, messages, error: 'plane from 的二面角必须是数字。' };
          }
          positionalAngle = value;
        }
        references = [];
        for (const reference of positional.slice(0, 2)) {
          const found = plane.objects.find(
            (object) => object.name === reference || object.id === reference,
          );
          if (!found) {
            return {
              document,
              activePlaneId,
              messages,
              error: `当前平面上找不到对象 "${reference}"。`,
            };
          }
          references.push(found);
        }
      }
      if (positionalAngle !== null && angleFromAssignment) {
        return {
          document,
          activePlaneId,
          messages,
          error: 'plane from 的 angle 同时用了位置参数和 angle=，请只保留一种。',
        };
      }
      if (positionalAngle !== null) angle = positionalAngle;
      if (!references) {
        const selectedIds = context.selection ?? [];
        if (selectedIds.length !== 2) {
          return {
            document,
            activePlaneId,
            messages,
            error: 'plane from 需要选中 1 条线（直线/射线/线段/辅助线）和 1 个点；或使用 plane from <线> <点> [二面角]。',
          };
        }
        references = [];
        for (const id of selectedIds) {
          const found = plane.objects.find((object) => object.id === id);
          if (!found) {
            return {
              document,
              activePlaneId,
              messages,
              error: `选中的对象 "${id}" 不在当前平面。`,
            };
          }
          references.push(found);
        }
      }
      const lineObject = references.find((object) => PLANE_LINE_TYPES.has(object.type));
      const pointObject = references.find((object) => PLANE_POINT_TYPES.has(object.type));
      if (
        references.length !== 2 ||
        !lineObject ||
        !pointObject ||
        lineObject.id === pointObject.id
      ) {
        return {
          document,
          activePlaneId,
          messages,
          error:
            'plane from 需要正好 1 条线（直线/射线/线段/辅助线）和 1 个点（含交点/中点/对称点）。',
        };
      }
      try {
        const result = addPlaneFromLineAndPoint(
          document,
          activePlaneId,
          lineObject.id,
          pointObject.id,
          angle,
          context.timelineTime,
        );
        return {
          document: result.document,
          activePlaneId: result.planeId,
          messages: [
            `已由交线 ${lineObject.name} 和点 ${pointObject.name} 创建新平面（二面角 ${angle}°${
              result.pointOnLine ? '，中心为所选点' : '，中心为所选点到交线的垂足'
            }）。`,
          ],
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { document, activePlaneId, messages, error: message };
      }
    }
    if (sub === 'hinge') {
      const reference = tokens[2];
      if (!reference) {
        return {
          document,
          activePlaneId,
          messages,
          error: '用法：plane hinge <辅助线或线段> [angle=90]',
        };
      }
      const plane = getPlane(document, activePlaneId);
      if (!plane) return { document, activePlaneId, messages, error: '当前平面不存在。' };
      const referenceObject = plane.objects.find(
        (object) => object.name === reference || object.id === reference,
      );
      if (!referenceObject) {
        return { document, activePlaneId, messages, error: `当前平面上找不到对象 "${reference}"。` };
      }
      if (referenceObject.type !== 'guide' && referenceObject.type !== 'line') {
        return { document, activePlaneId, messages, error: '参考对象必须是辅助线或线段。' };
      }
      const parsed = parseAssignments(tokens, 3);
      if (parsed.error) return { document, activePlaneId, messages, error: parsed.error };
      let angle = 90;
      for (const [key, raw] of parsed.values) {
        if (key !== 'angle') {
          return { document, activePlaneId, messages, error: `未知字段 "${key}"。` };
        }
        const value = numberValue(raw, 'angle');
        if (value.error) return { document, activePlaneId, messages, error: value.error };
        angle = value.value!;
      }
      try {
        const result = addPlaneFromGuide(document, activePlaneId, referenceObject.id, angle);
        return {
          document: result.document,
          activePlaneId: result.planeId,
          messages: [`已绕 ${referenceObject.name} 旋转 ${angle}° 创建新平面。`],
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { document, activePlaneId, messages, error: message };
      }
    }
    return { document, activePlaneId, messages, error: '用法：plane add|select|set|hinge|from ...' };
  }

  if (command === 'object' || command === 'obj') {
    if (tokens[1]?.toLowerCase() !== 'add') {
      return {
        document,
        activePlaneId,
        messages,
        error: '用法：object add type=<类型> name=<名称> [参数=值|@引用] ...',
      };
    }
    const parsed = parseAssignments(tokens, 2);
    if (parsed.error) return { document, activePlaneId, messages, error: parsed.error };
    const assignments = new Map(parsed.values);
    const typeRaw = assignments.get('type');
    const name = assignments.get('name');
    if (!typeRaw) {
      return { document, activePlaneId, messages, error: 'object add 需要 type=<类型>。' };
    }
    if (!(typeRaw in OBJECT_SCHEMAS)) {
      return { document, activePlaneId, messages, error: `未知对象类型 "${typeRaw}"。` };
    }
    const type = typeRaw as ObjectType;
    if (type === 'planeIntersection') {
      return {
        document,
        activePlaneId,
        messages,
        error: '交线对象由平面自动维护，不能用 object add 直接创建。',
      };
    }
    if (!name) {
      return { document, activePlaneId, messages, error: 'object add 需要 name=<名称>。' };
    }
    if (findObject(document, activePlaneId, name)) {
      return {
        document,
        activePlaneId,
        messages,
        error: `对象名 "${name}" 已存在。`,
      };
    }
    const schema = getObjectSchema(type);
    const definitions = new Map(schema.params.map((param) => [param.key, param]));
    const singleRefKeys = new Set(['source', 'center', 'axis', 'a', 'b', 'c', 'segment']);
    const listRefKeys = new Set(['points']);
    const stringKeys = new Set(['mode', 'kind']);
    const params: Record<string, number | string> = {};
    const resolveReference = (raw: string, key: string): { id?: string; error?: string } => {
      const reference = raw.startsWith('@') ? raw.slice(1) : raw;
      const found = findObject(document, activePlaneId, reference.trim());
      if (!found) {
        return { error: `object add 的 ${key} 引用了不存在的对象 "${reference}"。` };
      }
      return { id: found.id };
    };
    for (const [key, raw] of parsed.values) {
      if (key === 'type' || key === 'name') continue;
      if (singleRefKeys.has(key)) {
        const resolved = resolveReference(raw, key);
        if (resolved.error) return { document, activePlaneId, messages, error: resolved.error };
        params[key] = resolved.id!;
        continue;
      }
      if (listRefKeys.has(key)) {
        const references = (raw.startsWith('@') ? raw.slice(1) : raw)
          .split(',')
          .map((part) => part.trim())
          .filter(Boolean);
        if (references.length === 0) {
          return { document, activePlaneId, messages, error: `object add 的 ${key} 缺少引用对象。` };
        }
        const ids: string[] = [];
        for (const reference of references) {
          const resolved = resolveReference(reference, key);
          if (resolved.error) return { document, activePlaneId, messages, error: resolved.error };
          ids.push(resolved.id!);
        }
        params[key] = ids.join(',');
        continue;
      }
      const definition = definitions.get(key);
      if (definition) {
        const parsedValue = parseParamValue(definition, raw);
        if (parsedValue.error) {
          return { document, activePlaneId, messages, error: parsedValue.error };
        }
        params[key] = parsedValue.value!;
        continue;
      }
      if (stringKeys.has(key)) {
        params[key] = raw;
        continue;
      }
      const numeric = Number(raw);
      params[key] = raw.trim() !== '' && Number.isFinite(numeric) ? numeric : raw;
    }
    const next = addConstructedObject(document, activePlaneId, type, name, params);
    const created = getPlane(next, activePlaneId)?.objects.find((object) => object.name === name);
    if (!created) {
      return { document: next, activePlaneId, messages, error: 'object add 创建对象失败。' };
    }
    return {
      document: next,
      activePlaneId,
      messages: [`已创建 ${schema.label} ${name}。`],
      createdObject: { planeId: activePlaneId, objectId: created.id, name },
    };
  }

  const geometryOutcome = tryRunGeometryCommand(
    tokens,
    document,
    activePlaneId,
    context,
  );
  if (geometryOutcome) return geometryOutcome;

  // Shape names are also direct drawing commands: "circle radius=1.4".
  const alias = command ? COMMAND_ALIASES[command] : undefined;
  if (alias) {
    const side =
      command === 'triangle' ? 3 : command === 'square' ? 4 : command === 'pentagon' ? 5 : 6;
    tokens = alias === 'polygon' ? ['add', 'polygon', `sides=${side}`, ...tokens.slice(1)] : ['add', alias, ...tokens.slice(1)];
    command = 'add';
  } else if (
    command &&
    command in OBJECT_SCHEMAS &&
    !NON_ADDABLE_OBJECT_TYPES.has(command as ObjectType)
  ) {
    tokens = ['add', command, ...tokens.slice(1)];
    command = 'add';
  }

  const planeError = ensurePlane(document, activePlaneId);
  if (planeError) return { document, activePlaneId, messages, error: planeError };

  if (command === 'corners') {
    const objectRef = tokens[1];
    if (!objectRef) {
      return { document, activePlaneId, messages, error: '用法：corners <多边形或矩形>' };
    }
    const found = requireObject(document, activePlaneId, objectRef);
    if (found.error) return { document, activePlaneId, messages, error: found.error };
    if (found.object!.type !== 'polygon' && found.object!.type !== 'rectangle') {
      return { document, activePlaneId, messages, error: '只有多边形或矩形可以生成拐角点。' };
    }
    const next = syncCornerPoints(document, activePlaneId, found.object!.id);
    return {
      document: next,
      activePlaneId,
      messages: [`已为 ${found.object!.name} 补齐拐角点。`],
    };
  }

  if (command === 'add') {
    const type = tokens[1] as ObjectType | undefined;
    if (!type || !(type in OBJECT_SCHEMAS)) {
      return { document, activePlaneId, messages, error: `未知对象类型 "${type ?? ''}"。可用类型见帮助。` };
    }
    if (type === 'starPolygon') {
      return {
        document,
        activePlaneId,
        messages,
        error: '星形多边形构造函数已移除；新图案请用 polygon/star 或直线组合绘制。',
      };
    }
    if (NON_ADDABLE_OBJECT_TYPES.has(type)) {
      return {
        document,
        activePlaneId,
        messages,
        error: `"${type}" 是派生对象，请通过视口交点点击、chain 命令或对应操作创建。`,
      };
    }
    const parsed = parseAssignments(tokens, 2);
    if (parsed.error) return { document, activePlaneId, messages, error: parsed.error };
    const assignments = new Map(parsed.values);
    const schema = getObjectSchema(type);
    const explicitName = assignments.get('name');
    if (explicitName && findObject(document, activePlaneId, explicitName)) {
      return { document, activePlaneId, messages, error: `对象名 "${explicitName}" 已存在。` };
    }
    const finalName = explicitName ?? uniqueObjectName(document, type, activePlaneId);
    let next = addPrimitiveObject(document, activePlaneId, type, finalName);
    const created = objectByName(next, activePlaneId, finalName);
    if (!created) return { document, activePlaneId, messages, error: '创建对象失败。' };
    const updates = parsed.values.filter(([key]) => key !== 'name');
    const applied = addParamValues(next, activePlaneId, created.id, type, updates);
    if (applied.error) return { document: applied.document, activePlaneId, messages, error: applied.error };
    next = applied.document;
    return {
      document: next,
      activePlaneId,
      messages: [`已添加 ${schema.label} ${finalName}。`],
      createdObject: { planeId: activePlaneId, objectId: created.id, name: finalName },
    };
  }

  if (command === 'set') {
    const objectRef = tokens[1];
    if (!objectRef) return { document, activePlaneId, messages, error: '用法：set <对象> key=value ...' };
    const found = requireObject(document, activePlaneId, objectRef);
    if (found.error) return { document, activePlaneId, messages, error: found.error };
    const object = found.object!;
    const parsed = parseAssignments(tokens, 2);
    if (parsed.error) return { document, activePlaneId, messages, error: parsed.error };
    const applied = addParamValues(document, activePlaneId, object.id, object.type, parsed.values);
    if (applied.error) return { document: applied.document, activePlaneId, messages, error: applied.error };
    return { document: applied.document, activePlaneId, messages: [`已更新 ${object.name}。`] };
  }

  if (command === 'style') {
    const objectRef = tokens[1];
    if (!objectRef) return { document, activePlaneId, messages, error: '用法：style <对象> color=... glow=...' };
    const found = requireObject(document, activePlaneId, objectRef);
    if (found.error) return { document, activePlaneId, messages, error: found.error };
    const parsed = parseAssignments(tokens, 2);
    if (parsed.error) return { document, activePlaneId, messages, error: parsed.error };
    const style = parseStyleAssignments(parsed.values);
    if (style.error) return { document, activePlaneId, messages, error: style.error };
    if (style.assignments.length > 0) {
      return { document, activePlaneId, messages, error: `未知样式字段 "${style.assignments[0][0]}".` };
    }
    const next = setObjectStyle(document, activePlaneId, found.object!.id, style.patch!);
    return { document: next, activePlaneId, messages: [`已更新 ${found.object!.name} 的默认样式。`] };
  }

  if (command === 'segstyle') {
    const objectRef = tokens[1];
    if (!objectRef) {
      return { document, activePlaneId, messages, error: '用法：segstyle <对象> <strokeId> color=... glow=...' };
    }
    const found = requireObject(document, activePlaneId, objectRef);
    if (found.error) return { document, activePlaneId, messages, error: found.error };
    const strokeId = Number(tokens[2]);
    if (!Number.isInteger(strokeId) || strokeId < 0) {
      return { document, activePlaneId, messages, error: 'strokeId 必须是非负整数。' };
    }
    const parsed = parseAssignments(tokens, 3);
    if (parsed.error) return { document, activePlaneId, messages, error: parsed.error };
    const style = parseStyleAssignments(parsed.values);
    if (style.error) return { document, activePlaneId, messages, error: style.error };
    if (style.assignments.length > 0) {
      return { document, activePlaneId, messages, error: `未知样式字段 "${style.assignments[0][0]}".` };
    }
    const next = setStrokeStyle(document, activePlaneId, found.object!.id, strokeId, style.patch!);
    return {
      document: next,
      activePlaneId,
      messages: [`已更新 ${found.object!.name} 的 stroke ${strokeId} 样式。`],
    };
  }

  if (command === 'clearseg' || command === 'segclear') {
    const objectRef = tokens[1];
    if (!objectRef) {
      return {
        document,
        activePlaneId,
        messages,
        error: '用法：clearseg <对象> <strokeId>',
      };
    }
    const found = requireObject(document, activePlaneId, objectRef);
    if (found.error) return { document, activePlaneId, messages, error: found.error };
    const strokeId = Number(tokens[2]);
    if (!Number.isInteger(strokeId) || strokeId < 0) {
      return {
        document,
        activePlaneId,
        messages,
        error: 'strokeId 必须是非负整数。',
      };
    }
    const next = clearStrokeStyle(document, activePlaneId, found.object!.id, strokeId);
    return {
      document: next,
      activePlaneId,
      messages: [`已清除 ${found.object!.name} 的 stroke ${strokeId} 样式覆盖。`],
    };
  }

  if (command === 'del' || command === 'delete') {
    const objectRef = tokens[1];
    if (!objectRef) return { document, activePlaneId, messages, error: '用法：del <对象>' };
    const found = requireObject(document, activePlaneId, objectRef);
    if (found.error) return { document, activePlaneId, messages, error: found.error };
    if (found.object!.type === 'planeIntersection') {
      return {
        document,
        activePlaneId,
        messages,
        error: '交线对象由平面自动维护，不能删除；可在右侧切换为辅助线或修改样式。',
      };
    }
    const next = deleteObject(document, activePlaneId, found.object!.id);
    return { document: next, activePlaneId, messages: [`已删除 ${found.object!.name}。`] };
  }

  if (command === 'group') {
    const sub = tokens[1]?.toLowerCase();
    const plane = getPlane(document, activePlaneId);
    if (!plane) return { document, activePlaneId, messages, error: '当前平面不存在。' };
    if (sub === 'add') {
      let assignmentStart = 2;
      while (assignmentStart < tokens.length && !tokens[assignmentStart].includes('=')) {
        assignmentStart += 1;
      }
      const references = tokens.slice(2, assignmentStart);
      if (references.length < 2) {
        return {
          document,
          activePlaneId,
          messages,
          error: '用法：group add <对象1> <对象2> ... [name=xxx]',
        };
      }
      const objects: EditorObject[] = [];
      for (const reference of references) {
        const found = requireObject(document, activePlaneId, reference);
        if (found.error) return { document, activePlaneId, messages, error: found.error };
        if (groupForObject(plane, found.object!.id)) {
          return {
            document,
            activePlaneId,
            messages,
            error: `对象 "${found.object!.name}" 已经在其他组中。`,
          };
        }
        objects.push(found.object!);
      }
      const parsed = parseAssignments(tokens, assignmentStart);
      if (parsed.error) return { document, activePlaneId, messages, error: parsed.error };
      const assignments = new Map(parsed.values);
      for (const [key] of parsed.values) {
        if (key !== 'name') {
          return { document, activePlaneId, messages, error: `未知组字段 "${key}"。` };
        }
      }
      const explicitName = assignments.get('name');
      if (explicitName && plane.groups.some((group) => group.name === explicitName)) {
        return { document, activePlaneId, messages, error: `组名 "${explicitName}" 已存在。` };
      }
      const next = addGroup(
        document,
        activePlaneId,
        objects.map((object) => object.id),
        explicitName,
      );
      if (next === document) return { document, activePlaneId, messages, error: '创建组失败。' };
      const createdPlane = getPlane(next, activePlaneId);
      const createdGroup = createdPlane?.groups[createdPlane.groups.length - 1];
      return {
        document: next,
        activePlaneId,
        messages: [`已创建组 ${createdGroup?.name ?? explicitName ?? ''}。`],
      };
    }
    if (sub === 'set') {
      const groupRef = tokens[2];
      if (!groupRef) {
        return {
          document,
          activePlaneId,
          messages,
          error:
            '用法：group set <组> [name=xxx] [pivotX=] [pivotY=] [offsetX=] [offsetY=] [rotationDeg=] [scale=]',
        };
      }
      const group = findGroup(plane, groupRef);
      if (!group) return { document, activePlaneId, messages, error: `找不到组 "${groupRef}"。` };
      const parsed = parseAssignments(tokens, 3);
      if (parsed.error) return { document, activePlaneId, messages, error: parsed.error };
      let next = document;
      for (const [key, raw] of parsed.values) {
        if (key === 'name') {
          if (
            raw !== group.name &&
            plane.groups.some((candidate) => candidate.name === raw)
          ) {
            return { document: next, activePlaneId, messages, error: `组名 "${raw}" 已存在。` };
          }
          next = updateGroupField(next, activePlaneId, group.id, 'name', raw);
          continue;
        }
        if (key === 'pivotX' || key === 'pivotY' || key === 'offsetX' || key === 'offsetY' || key === 'rotationDeg' || key === 'scale') {
          const value = numberValue(raw, key);
          if (value.error) return { document: next, activePlaneId, messages, error: value.error };
          next = updateGroupField(next, activePlaneId, group.id, key, value.value!);
          continue;
        }
        return { document: next, activePlaneId, messages, error: `未知组字段 "${key}"。` };
      }
      return { document: next, activePlaneId, messages: [`已更新组 ${group.name}。`] };
    }
    if (sub === 'ungroup' || sub === 'delete') {
      const groupRef = tokens[2];
      if (!groupRef) {
        return { document, activePlaneId, messages, error: `用法：group ${sub} <组>` };
      }
      const group = findGroup(plane, groupRef);
      if (!group) return { document, activePlaneId, messages, error: `找不到组 "${groupRef}"。` };
      const next =
        sub === 'delete'
          ? deleteGroup(document, activePlaneId, group.id, true)
          : removeGroup(document, activePlaneId, group.id);
      return {
        document: next,
        activePlaneId,
        messages: [
          sub === 'delete'
            ? `已删除组 ${group.name} 及成员对象。`
            : `已解组 ${group.name}。`,
        ],
      };
    }
    return {
      document,
      activePlaneId,
      messages,
      error: '用法：group add|set|ungroup|delete ...',
    };
  }

  if (command === 'intersect') {
    const aRef = tokens[1];
    const bRef = tokens[2];
    if (!aRef || !bRef) {
      return {
        document,
        activePlaneId,
        messages,
        error: '用法：intersect <曲线A> <曲线B> [name=xxx] [markerRadius=0.02]',
      };
    }
    const a = requireObject(document, activePlaneId, aRef);
    if (a.error) return { document, activePlaneId, messages, error: a.error };
    const b = requireObject(document, activePlaneId, bRef);
    if (b.error) return { document, activePlaneId, messages, error: b.error };
    const parsed = parseAssignments(tokens, 3);
    if (parsed.error) return { document, activePlaneId, messages, error: parsed.error };
    const assignments = new Map(parsed.values);
    const explicitName = assignments.get('name');
    if (explicitName && findObject(document, activePlaneId, explicitName)) {
      return { document, activePlaneId, messages, error: `对象名 "${explicitName}" 已存在。` };
    }
    const finalName = explicitName ?? uniqueObjectName(document, 'intersections', activePlaneId);
    let next = addIntersectionObject(document, activePlaneId, a.object!.id, b.object!.id, finalName);
    const created = objectByName(next, activePlaneId, finalName);
    if (!created) return { document: next, activePlaneId, messages, error: '创建交点对象失败。' };
    const schema = getObjectSchema('intersections');
    const definitions = new Map(schema.params.map((param) => [param.key, param]));
    for (const [key, raw] of parsed.values) {
      if (key === 'name') continue;
      const definition = definitions.get(key);
      if (!definition) {
        return {
          document: next,
          activePlaneId,
          messages,
          error: `intersections 没有参数 "${key}"。`,
        };
      }
      const value = parseParamValue(definition, raw);
      if (value.error) return { document: next, activePlaneId, messages, error: value.error };
      next = updateObjectParam(next, activePlaneId, created.id, key, value.value!);
    }
    return {
      document: next,
      activePlaneId,
      messages: [`已创建交点对象 ${finalName}（${a.object!.name} × ${b.object!.name}）。`],
      createdObject: { planeId: activePlaneId, objectId: created.id, name: finalName },
    };
  }

  if (command === 'connect') {
    const sourceRef = tokens[1];
    if (!sourceRef) {
      return { document, activePlaneId, messages, error: '用法：connect <交点点集> [mode=polygon|star|fan|web] [step=2]' };
    }
    const source = requireObject(document, activePlaneId, sourceRef);
    if (source.error) return { document, activePlaneId, messages, error: source.error };
    if (source.object!.type !== 'intersections') {
      return { document, activePlaneId, messages, error: 'connect 的来源必须是“曲线交点”对象。' };
    }
    const parsed = parseAssignments(tokens, 2);
    if (parsed.error) return { document, activePlaneId, messages, error: parsed.error };
    const assignments = new Map(parsed.values);
    const explicitName = assignments.get('name');
    if (explicitName && findObject(document, activePlaneId, explicitName)) {
      return { document, activePlaneId, messages, error: `对象名 "${explicitName}" 已存在。` };
    }
    const mode = assignments.get('mode') ?? 'polygon';
    if (!['polygon', 'star', 'fan', 'web'].includes(mode)) {
      return { document, activePlaneId, messages, error: `连接方式 "${mode}" 无效。` };
    }
    const stepValue = numberValue(assignments.get('step') ?? '2', 'step');
    if (stepValue.error) return { document, activePlaneId, messages, error: stepValue.error };
    if (stepValue.value! < 1 || stepValue.value! > 16) {
      return { document, activePlaneId, messages, error: 'step 必须在 1..16 之间。' };
    }
    const finalName = explicitName ?? uniqueObjectName(document, 'connect', activePlaneId);
    let next = addConnectObject(
      document,
      activePlaneId,
      source.object!.id,
      mode,
      Math.round(stepValue.value!),
      finalName,
    );
    const created = objectByName(next, activePlaneId, finalName);
    if (created) {
      next = updateObjectParam(next, activePlaneId, created.id, 'mode', mode);
      next = updateObjectParam(next, activePlaneId, created.id, 'step', Math.round(stepValue.value!));
    }
    return {
      document: next,
      activePlaneId,
      messages: [`已创建 ${finalName}（${mode}）。`],
      createdObject: created
        ? { planeId: activePlaneId, objectId: created.id, name: finalName }
        : undefined,
    };
  }

  if (command === 'chain') {
    let assignmentStart = 1;
    while (
      assignmentStart < tokens.length &&
      !tokens[assignmentStart].includes('=')
    ) {
      assignmentStart += 1;
    }
    const references = tokens.slice(1, assignmentStart);
    if (references.length < 2) {
      return {
        document,
        activePlaneId,
        messages,
        error: '用法：chain <点1> <点2> ... [mode=polygon|star|fan|web] [step=2] [name=xxx]',
      };
    }
    const sources: EditorObject[] = [];
    for (const reference of references) {
      const found = requireObject(document, activePlaneId, reference);
      if (found.error) return { document, activePlaneId, messages, error: found.error };
      if (
        found.object!.type !== 'point' &&
        found.object!.type !== 'intersectionPoint' &&
        found.object!.type !== 'curvePoint' &&
        found.object!.type !== 'vertexPoint' &&
        found.object!.type !== 'geoMidpoint' &&
        found.object!.type !== 'geoMirrorPoint' &&
        found.object!.type !== 'geoCentralMirrorPoint' &&
        found.object!.type !== 'geoRotatePoint' &&
        found.object!.type !== 'geoRotationalSymmetryPoint'
      ) {
        return {
          document,
          activePlaneId,
          messages,
          error: `chain 只能连接点或交点对象，不能连接 "${found.object!.name}"。`,
        };
      }
      sources.push(found.object!);
    }
    const parsed = parseAssignments(tokens, assignmentStart);
    if (parsed.error) return { document, activePlaneId, messages, error: parsed.error };
    const assignments = new Map(parsed.values);
    const explicitName = assignments.get('name');
    if (explicitName && findObject(document, activePlaneId, explicitName)) {
      return { document, activePlaneId, messages, error: `对象名 "${explicitName}" 已存在。` };
    }
    const mode = assignments.get('mode') ?? 'polygon';
    if (!['polygon', 'star', 'fan', 'web'].includes(mode)) {
      return { document, activePlaneId, messages, error: `连接方式 "${mode}" 无效。` };
    }
    const stepValue = numberValue(assignments.get('step') ?? '2', 'step');
    if (stepValue.error) return { document, activePlaneId, messages, error: stepValue.error };
    const step = Math.max(1, Math.min(16, Math.round(stepValue.value!)));
    const finalName = explicitName ?? uniqueObjectName(document, 'chain', activePlaneId);
    const next = addPointChainObject(
      document,
      activePlaneId,
      sources.map((source) => source.id),
      mode,
      step,
      finalName,
    );
    const created = objectByName(next, activePlaneId, finalName);
    return {
      document: next,
      activePlaneId,
      messages: [`已由 ${sources.map((source) => source.name).join(', ')} 创建 ${finalName}（${mode}）。`],
      createdObject: created ? { planeId: activePlaneId, objectId: created.id, name: finalName } : undefined,
    };
  }

  return {
    document,
    activePlaneId,
    messages,
    error: `未知命令 "${command}"。输入 help 查看命令。`,
  };
}

export function executeProgram(
  source: string,
  document: EditorDocument,
  activePlaneId: string,
  context: CommandContext = {},
): CommandOutcome {
  let currentDocument = document;
  let currentPlaneId = activePlaneId;
  const messages: string[] = [];
  let createdObject: CommandCreatedObject | undefined;
  const createdObjects: CommandCreatedObject[] = [];
  let repeatChoice: string | undefined;
  let activeSelection = context.selection ?? [];
  const lines = source.split(/\r?\n/);
  for (let lineNumber = 0; lineNumber < lines.length; lineNumber++) {
    const line = lines[lineNumber].trim();
    if (!line || line.startsWith('#')) continue;
    const programCommand = parseTimelineProgramCommandLine(line);
    if (programCommand.matched) {
      if (programCommand.error || programCommand.source === undefined) {
        return {
          document: currentDocument,
          activePlaneId: currentPlaneId,
          messages,
          createdObject,
          createdObjects,
          error: `第 ${lineNumber + 1} 行：${programCommand.error ?? '时间程序缺少内容。'}`,
        };
      }
      const programOutcome = applyTimelineProgram(
        currentDocument,
        currentPlaneId,
        programCommand.source,
      );
      messages.push(...programOutcome.messages);
      currentDocument = programOutcome.document;
      if (programOutcome.error) {
        return {
          document: currentDocument,
          activePlaneId: currentPlaneId,
          messages,
          createdObject,
          createdObjects,
          error: `第 ${lineNumber + 1} 行：${programOutcome.error}`,
        };
      }
      continue;
    }
    const tokenized = tokenizeCommand(line);
    if (tokenized.error) {
      return {
        document: currentDocument,
        activePlaneId: currentPlaneId,
        messages,
        createdObject,
        createdObjects,
        error: `第 ${lineNumber + 1} 行：${tokenized.error}`,
      };
    }
    if (tokenized.tokens.length === 0) continue;
    const firstToken = tokenized.tokens[0]?.toLowerCase();
    if (firstToken === 'select') {
      const plane = getPlane(currentDocument, currentPlaneId);
      if (!plane) {
        return {
          document: currentDocument,
          activePlaneId: currentPlaneId,
          messages,
          createdObject,
          createdObjects,
          error: `第 ${lineNumber + 1} 行：当前平面不存在。`,
        };
      }
      const references = tokenized.tokens.slice(1);
      if (references.length === 0) {
        activeSelection = [];
        continue;
      }
      if (references.length === 1) {
        const lower = references[0].toLowerCase();
        if (lower === 'none' || lower === 'clear') {
          activeSelection = [];
          continue;
        }
        if (lower === 'all' && !findObject(currentDocument, currentPlaneId, references[0])) {
          activeSelection = plane.objects.map((object) => object.id);
          continue;
        }
      }
      const ids: string[] = [];
      for (const reference of references) {
        const found = findObject(currentDocument, currentPlaneId, reference);
        if (!found) {
          return {
            document: currentDocument,
            activePlaneId: currentPlaneId,
            messages,
            createdObject,
            createdObjects,
            error: `第 ${lineNumber + 1} 行：当前平面上找不到对象 "${reference}"。`,
          };
        }
        ids.push(found.id);
      }
      activeSelection = ids;
      continue;
    }
    const previousPlaneId = currentPlaneId;
    const outcome = runSingle(
      tokenized.tokens,
      currentDocument,
      currentPlaneId,
      { ...context, selection: activeSelection },
    );
    messages.push(...outcome.messages);
    if (outcome.createdObjects && outcome.createdObjects.length > 0) {
      createdObjects.push(...outcome.createdObjects);
      createdObject = outcome.createdObjects[outcome.createdObjects.length - 1];
    } else if (outcome.createdObject) {
      createdObjects.push(outcome.createdObject);
      createdObject = outcome.createdObject;
    }
    currentDocument = outcome.document;
    currentPlaneId = outcome.activePlaneId;
    if (currentPlaneId !== previousPlaneId) activeSelection = [];
    repeatChoice = outcome.repeatChoice;
    if (outcome.choices && outcome.choices.length > 0) {
      return {
        document: currentDocument,
        activePlaneId: currentPlaneId,
        messages,
        createdObject,
        createdObjects,
        choices: outcome.choices,
        repeatChoice,
        error: outcome.error,
      };
    }
    if (outcome.error) {
      return {
        document: currentDocument,
        activePlaneId: currentPlaneId,
        messages,
        createdObject,
        createdObjects,
        repeatChoice,
        error: `第 ${lineNumber + 1} 行：${outcome.error}`,
      };
    }
  }
  return {
    document: currentDocument,
    activePlaneId: currentPlaneId,
    messages,
    createdObject,
    createdObjects,
    repeatChoice,
  };
}
