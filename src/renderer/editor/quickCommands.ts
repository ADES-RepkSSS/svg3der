import type { EditorDocument, EditorObject, ObjectType } from './model';
import { PALETTE_GROUPS, getObjectSchema } from './schemas';

export interface CommandSuggestion {
  label: string;
  detail?: string;
  insertText: string;
}

export interface CommandHintState {
  usage: string;
  detail?: string;
  suggestions: CommandSuggestion[];
}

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

const SEGMENT_TYPES = new Set<ObjectType>(['line', 'guide', 'geoSegment']);

const GEOMETRY_COMMANDS: Array<{ name: string; detail: string }> = [
  { name: 'point', detail: 'point <x> <y> — 创建自由点' },
  { name: 'midpoint', detail: '选中 2 点或 1 条线段 — 创建动态中点' },
  { name: 'line', detail: '选中 2 点，或 1 点+角度 — 创建无限直线' },
  { name: 'ray', detail: '选中 2 点，或 1 点+角度 — 创建射线' },
  { name: 'segment', detail: '选中 2 点，或 1 点+长度+角度 — 创建动态线段' },
  { name: 'circle', detail: '选中点/线段，空格后输入 circle — 多种动态圆构造' },
  { name: 'rectangle', detail: '选中点构造动态矩形；未选点直接执行创建自由矩形' },
  { name: 'ellipse', detail: '选中点构造动态椭圆；未选点直接执行创建自由椭圆' },
  { name: 'polygon', detail: '选中 ≥3 点 — 创建动态多边形' },
  { name: 'parallel', detail: '选中 1 点+1 线 — 过点作平行线' },
  { name: 'perpendicular', detail: '选中 1 点+1 线 — 过点作垂线' },
  { name: 'bisector', detail: '选中 2 点 — 作垂直平分线' },
  { name: 'mirror', detail: '选中对称轴和对象 — 创建动态镜像' },
  { name: 'central', detail: '选中中心点和对象 — 创建中心对称' },
  { name: 'rotate', detail: '选中中心点和源对象 + 角度 — 生成一份旋转副本' },
  { name: 'rotatesym', detail: '选中中心点和源对象 + 角度 — 生成整圈旋转对称副本' },
  { name: 'intersect', detail: '选中 2 条线/曲线 — 创建所有交点对象' },
  { name: 'intersection', detail: '选中 2 条线/曲线 — 创建所有交点对象' },
  { name: 'help', detail: '显示完整命令帮助' },
];

const LEGACY_COMMANDS: Array<{ name: string; detail: string }> = [
  { name: 'set', detail: 'set <对象> 参数=值 — 修改参数' },
  { name: 'style', detail: 'style <对象> color=... guide=true|false — 对象默认样式' },
  { name: 'segstyle', detail: 'segstyle <对象> <strokeId> ... — 单段样式' },
  { name: 'del', detail: 'del <对象> — 删除对象' },
  { name: 'chain', detail: 'chain <点...> [mode=...] — 点集连图' },
  { name: 'plane', detail: 'plane add|select|set|hinge|from ... — 平面操作；plane from [二面角] 用已选线和点建平面（默认 90° 垂直）' },
  { name: 'group', detail: 'group add|set|ungroup|delete ... — 分组操作' },
  { name: 'corners', detail: 'corners <多边形> — 补齐拐角点' },
  { name: 'add', detail: 'add <type> ... — 旧的自由图元创建方式' },
];

const ALL_COMMANDS = [...GEOMETRY_COMMANDS, ...LEGACY_COMMANDS];

const FREE_SHAPES: ObjectType[] = PALETTE_GROUPS.flatMap((group) => group.types).filter(
  (type) => !['line', 'circle', 'polygon', 'point', 'rectangle', 'ellipse'].includes(type),
);

function splitInput(input: string): {
  tokens: string[];
  endsWithSpace: boolean;
  partial: string;
} {
  const endsWithSpace = /\s$/.test(input);
  const trimmed = input.trim();
  if (!trimmed) return { tokens: [], endsWithSpace, partial: '' };
  const tokens = trimmed.split(/\s+/);
  return { tokens, endsWithSpace, partial: endsWithSpace ? '' : tokens[tokens.length - 1] ?? '' };
}

function complete(input: string, replacement: string): string {
  if (!input.trim()) return `${replacement} `;
  if (/\s$/.test(input)) return `${input}${replacement} `;
  return `${input.replace(/\S+$/, replacement)} `;
}

function selectedObjects(
  document: EditorDocument,
  activePlaneId: string,
  selectionIds: string[] | undefined,
): EditorObject[] {
  if (!selectionIds || selectionIds.length === 0) return [];
  const plane = document.planes.find((candidate) => candidate.id === activePlaneId);
  if (!plane) return [];
  const objects: EditorObject[] = [];
  for (const id of selectionIds) {
    const object = plane.objects.find((candidate) => candidate.id === id);
    if (object) objects.push(object);
  }
  return objects;
}

function countByType(objects: EditorObject[]): {
  points: EditorObject[];
  segments: EditorObject[];
  lines: EditorObject[];
} {
  return {
    points: objects.filter((object) => POINT_TYPES.has(object.type)),
    segments: objects.filter((object) => SEGMENT_TYPES.has(object.type)),
    lines: objects.filter((object) => LINE_TYPES.has(object.type)),
  };
}

function geometryUsage(
  command: string,
  selected: EditorObject[],
): { usage: string; detail?: string } {
  const { points, segments, lines } = countByType(selected);
  if (command === 'point') {
    return { usage: 'point <x> <y>', detail: '自由点会出现在点文件夹中，可直接拖动。' };
  }
  if (command === 'midpoint') {
    if (points.length === 2 && selected.length === 2) {
      return { usage: 'midpoint  （使用已选 2 个点）' };
    }
    if (segments.length === 1 && selected.length === 1) {
      return { usage: 'midpoint  （使用已选线段的两个端点）' };
    }
    return { usage: 'midpoint', detail: '先选中 2 个点，或 1 条线段。' };
  }
  if (command === 'line' || command === 'ray') {
    if (points.length === 2 && selected.length === 2) {
      return {
        usage: `${command}  （过已选 2 个点${command === 'ray' ? '，第一个点为起点' : ''}）`,
      };
    }
    if (points.length === 1 && selected.length === 1) {
      return {
        usage: `${command} <角度°>`,
        detail: `过已选点，方向角以当前平面 X 轴为 0°，逆时针为正。`,
      };
    }
    return {
      usage: `${command}`,
      detail: `选中 2 个点，或选中 1 个点并在命令后输入角度，例如 ${command} 30。`,
    };
  }
  if (command === 'segment') {
    if (points.length === 2 && selected.length === 2) {
      return { usage: 'segment  （使用已选 2 个点）' };
    }
    if (points.length === 1 && selected.length === 1) {
      return {
        usage: 'segment <长度> <角度°>',
        detail: '从已选点出发，按长度和方向角创建动态线段。',
      };
    }
    return {
      usage: 'segment',
      detail: '选中 2 个点，或选中 1 个点后输入长度和角度（如 segment 2 30）。',
    };
  }
  if (command === 'circle') {
    if (points.length === 3 && selected.length === 3) {
      return { usage: 'circle  （3 个已选点 → 三点外接圆）' };
    }
    if (points.length === 2 && selected.length === 2) {
      return {
        usage: 'circle  （默认：两点直径圆） · circle <半径>（过这两点定半径圆）',
        detail:
          'circle center → 第一点为圆心、第二点为圆上点；circle through → 第一点为圆上点、第二点为圆心。circle <半径> 有两个圆：按 Enter 后在面板选择；选项标签会按 A→B 的实际朝向显示上方/下方、左侧/右侧或斜向位置。',
      };
    }
    if (points.length === 2 && segments.length === 1 && selected.length === 3) {
      return {
        usage: 'circle  （过两点，半径 = 已选线段长度）',
        detail:
          '有两个圆解：按 Enter 后在面板选择；选项标签会按 A→B 的实际朝向显示上方/下方或左侧/右侧。线段长度会实时驱动半径。',
      };
    }
    if (points.length === 1 && selected.length === 1) {
      return {
        usage: 'circle <半径>  （已选点为圆心）',
        detail:
          '已选 1 个点：该点作为圆心。把点当作圆上的点需要同时选中圆心点，并使用 circle through（第一个圆上点、第二个圆心）或 circle center（第一个圆心、第二个圆上点）。',
      };
    }
    if (points.length === 1 && segments.length === 1 && selected.length === 2) {
      return {
        usage: 'circle  （已选点为圆心，已选线段长度作半径）',
        detail: '也可用 circle radius 明确指定半径模式。',
      };
    }
    if (segments.length === 1 && selected.length === 1) {
      return {
        usage: 'circle  （线段作直径圆） · circle radius（线段作半径，起点为圆心）',
      };
    }
    return {
      usage: 'circle（圆构造）',
      detail:
        '3 点→外接圆；2 点→直径圆（或加半径/线段）；1 点+半径→圆心半径圆；1 点+线段→圆心+线段半径；1 线段→直径圆。',
    };
  }
  if (command === 'rectangle') {
    if (selected.length === 0) {
      return {
        usage: 'rectangle（未选中对象：直接执行创建自由矩形）',
        detail:
          '先选中点可构造动态矩形：1 点+宽高；2 点=对角点（轴向）；2 点+另一边长/线段（两个解，按 Enter 后选择）；3 点=前两点为一边、第三点决定另一边。',
      };
    }
    if (points.length === 1 && selected.length === 1) {
      return {
        usage: 'rectangle <宽> <高> [旋转角°]',
        detail: '以已选点为矩形中心；旋转角省略时为 0°。',
      };
    }
    if (points.length === 2 && segments.length === 0 && selected.length === 2) {
      return {
        usage: 'rectangle  （2 点：对角点，轴向矩形） · rectangle <另一边长>（两个解）',
        detail:
          '输入另一边长时，按 Enter 后在面板选择；选项标签会按 A→B 的实际朝向显示矩形在上方/下方或左侧/右侧。',
      };
    }
    if (points.length === 2 && segments.length === 1 && selected.length === 3) {
      return {
        usage: 'rectangle  （2 点+线段：线段长作另一边，两个解）',
        detail: '按 Enter 后在面板选择；选项标签会按 A→B 的实际朝向显示矩形在上方/下方或左侧/右侧。',
      };
    }
    if (points.length === 3 && segments.length === 0 && selected.length === 3) {
      return {
        usage: 'rectangle  （前两点为一边，第三点决定另一边）',
        detail: '第三点到边所在直线的垂距决定另一边长，方向由第三点所在侧决定。',
      };
    }
    return {
      usage: 'rectangle',
      detail:
        '选中 1 点+宽高；2 点=对角点；2 点+高度/线段；或 3 点=一边+第三点。',
    };
  }
  if (command === 'ellipse') {
    if (selected.length === 0) {
      return {
        usage: 'ellipse（未选中对象：直接执行创建自由椭圆）',
        detail:
          '先选中点可构造动态椭圆：1 点+两个半轴（可选旋转角）；2 点+另一半轴/线段；3 点=前两点为焦点、第三点在椭圆上。',
      };
    }
    if (points.length === 1 && selected.length === 1) {
      return {
        usage: 'ellipse <半轴X> <半轴Y> [旋转角°]',
        detail: '以已选点为中心；旋转角省略时为 0°。',
      };
    }
    if (points.length === 2 && segments.length === 0 && selected.length === 2) {
      return {
        usage: 'ellipse <另一半轴>  （前两点为一轴两端点）',
        detail: '另一个半轴长度唯一确定椭圆，不需要 left/right。',
      };
    }
    if (points.length === 2 && segments.length === 1 && selected.length === 3) {
      return {
        usage: 'ellipse  （2 点为一轴端点，线段长作另一半轴）',
        detail: '唯一确定椭圆。',
      };
    }
    if (points.length === 3 && segments.length === 0 && selected.length === 3) {
      return {
        usage: 'ellipse  （前两点为焦点，第三点在椭圆上）',
        detail: '三点唯一确定椭圆；焦点重合时退化为圆。',
      };
    }
    return {
      usage: 'ellipse',
      detail:
        '选中 1 点+两个半轴；2 点+另一半轴/线段；或 3 点=两焦点+椭圆上一点。',
    };
  }
  if (command === 'polygon') {
    if (points.length >= 3 && selected.length === points.length) {
      return { usage: `polygon  （使用已选 ${points.length} 个点）` };
    }
    return { usage: 'polygon', detail: '先选中至少 3 个点，点按选择顺序连接。' };
  }
  if (command === 'intersect' || command === 'intersection') {
    if (selected.length === 2 && points.length === 0) {
      return {
        usage: `${command}  （使用已选 2 个线/曲线对象）`,
        detail: '交点会作为独立的交点对象创建；多个交点全部创建。',
      };
    }
    return {
      usage: command,
      detail: '选中两条线/曲线对象，创建它们的全部交点。',
    };
  }
  if (command === 'parallel' || command === 'perpendicular' || command === 'perp') {
    if (points.length === 1 && lines.length === 1 && selected.length === 2) {
      return {
        usage: `${command}  （已选 1 个点+1 条线）`,
        detail: '创建过该点且与所选线平行/垂直的动态直线。',
      };
    }
    return {
      usage: command,
      detail: '选中 1 个点和 1 条直线/线段/射线。',
    };
  }
  if (command === 'bisector' || command === 'perpbisector') {
    if (points.length === 2 && selected.length === 2) {
      return { usage: `${command}  （已选 2 个点）` };
    }
    return { usage: command, detail: '选中 2 个点，作它们的垂直平分线。' };
  }
  if (command === 'mirror' || command === 'reflect' || command === 'symmetry') {
    if (lines.length === 1 && selected.length >= 2) {
      return { usage: `${command}  （唯一选中的线作为轴）` };
    }
    if (lines.length > 1 && selected.length >= 2) {
      return {
        usage: `${command}  （多条线：执行后选择轴，或 ${command} <轴名>）`,
        detail: '其余选中对象作为镜像源；可以在面板选择轴，也可以直接输入轴对象名。',
      };
    }
    return {
      usage: command,
      detail:
        '选中一条线作为对称轴，再选中一个或多个要镜像的对象；多条线时执行后选择轴，或直接输入 mirror <轴名>。辅助线、线段、射线和点都可以作为轴/源；镜像会继承源对象的默认样式（例如辅助线）。',
    };
  }
  if (
    command === 'central' ||
    command === 'centersym' ||
    command === 'centralsym' ||
    command === 'pointmirror'
  ) {
    if (selected.length >= 2) {
      if (points.length === 1) {
        return {
          usage: `${command}  （唯一选中的点 ${points[0].name} 作为中心）`,
        };
      }
      if (points.length > 1) {
        return {
          usage: `${command}  （多个点：执行后选择中心，或 ${command} <中心点名>）`,
          detail: '其余选中对象作为中心对称源；可以在面板选择中心，也可以直接输入中心点对象名。',
        };
      }
    }
    return {
      usage: command,
      detail:
        '选中一个点作为对称中心，再选中要中心对称的对象；多个点时执行后选择中心，或直接输入 central <中心点名>。',
    };
  }
  if (command === 'rotate' || command === 'rotatesym') {
    const orbit = command === 'rotatesym';
    const orbitNote = orbit
      ? '整圈旋转对称要求角度能整除 360°（如 30°、45°、60°、72°、90°、120°、180°），会补齐整圈副本；角度默认 90°。'
      : '生成一份旋转副本；角度默认 90°，正值逆时针、负值顺时针。';
    if (selected.length >= 2) {
      if (points.length === 1) {
        return {
          usage: `${command} [角度°]  （唯一选中的点 ${points[0].name} 作为旋转中心）`,
          detail: orbitNote,
        };
      }
      if (points.length > 1) {
        return {
          usage: `${command} [角度°]  （多个点：执行后选择中心，或 ${command} <中心点名> <角度>）`,
          detail: `${orbitNote} 其余选中对象作为旋转源。`,
        };
      }
    }
    return {
      usage: command,
      detail: `选中一个中心点和要旋转的对象；${orbitNote} 多个点时执行后选择中心，或直接输入 ${command} <中心点名> <角度>。`,
    };
  }
  if (command === 'help') {
    return { usage: 'help', detail: '显示完整命令帮助。' };
  }
  const legacy = LEGACY_COMMANDS.find((entry) => entry.name === command);
  if (legacy) return { usage: legacy.detail.split(' — ')[0], detail: legacy.detail.split(' — ')[1] };
  return { usage: command };
}

function commandSuggestions(input: string, prefix: string): CommandSuggestion[] {
  const lower = prefix.toLowerCase();
  const matching = ALL_COMMANDS.filter(
    (command) => !lower || command.name.startsWith(lower),
  );
  const shapeMatching = FREE_SHAPES.filter(
    (type) => !lower || type.toLowerCase().startsWith(lower),
  );
  return [
    ...matching.map((command) => ({
      label: command.name,
      detail: command.detail,
      insertText: complete(input, command.name),
    })),
    ...shapeMatching.map((type) => ({
      label: type,
      detail: `${getObjectSchema(type).label}（自由图元）`,
      insertText: complete(input, type),
    })),
  ].slice(0, 12);
}

export function getCommandHintState(
  input: string,
  document: EditorDocument,
  activePlaneId: string,
  selectionIds?: string[],
): CommandHintState {
  const { tokens, endsWithSpace } = splitInput(input);
  const selected = selectedObjects(document, activePlaneId, selectionIds);
  const first = tokens[0]?.toLowerCase() ?? '';
  const selectionNote =
    selected.length > 0
      ? `已选 ${selected.length} 个对象：${selected.map((object, index) => `${index + 1}.${object.name}`).join(' ')}`
      : '未选择对象';

  if (!first) {
    return {
      usage: `空格打开命令；几何命令会自动使用已选对象。${selectionNote}`,
      detail:
        '按位置参数输入，例如 point 0 0、line 30、circle 2。选中对象后直接输入构造命令即可。',
      suggestions: commandSuggestions(input, ''),
    };
  }

  const exact = ALL_COMMANDS.find((command) => command.name === first);
  if (!exact && !FREE_SHAPES.some((type) => type === first) && !endsWithSpace) {
    // Still typing the first word.
    return {
      usage: `未知命令 "${first}"。`,
      detail: '选择下方命令，或继续输入。几何构造会使用已选对象。',
      suggestions: commandSuggestions(input, first),
    };
  }

  if (exact) {
    const geometric = GEOMETRY_COMMANDS.some((command) => command.name === first);
    if (geometric) {
      const state = geometryUsage(first, selected);
      return {
        usage: state.usage,
        detail: state.detail ?? selectionNote,
        suggestions: [],
      };
    }
    const state = geometryUsage(first, selected);
    return {
      usage: state.usage,
      detail: state.detail,
      suggestions: [],
    };
  }

  const shape = FREE_SHAPES.find((type) => type === first);
  if (shape) {
    return {
      usage: `${first}  （自由图元；直接用图形名创建，参数在右侧面板修改）`,
      detail: getObjectSchema(shape).description,
      suggestions: [],
    };
  }

  // If the user is partway through a first token, suggest completions.
  if (tokens.length === 1 && !endsWithSpace) {
    return {
      usage: `命令：${first}…`,
      detail: 'Tab 采用第一条提示。',
      suggestions: commandSuggestions(input, first),
    };
  }

  // Free shapes still accept optional legacy name= suffix and direct params,
  // but hints do not advertise x=/y= declarations.
  return {
    usage: `输入帮助：${first}`,
    detail: '几何命令不使用 x=/y= 声明；使用已选对象和位置参数。',
    suggestions: [],
  };
}

export const QUICK_COMMAND_NAMES = ALL_COMMANDS.map((command) => command.name);
