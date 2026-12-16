import type {
  EditorObject,
  ObjectSchema,
  ObjectType,
  ParamDefinition,
  StrokeStyle,
} from './model';

export const DEFAULT_STROKE_STYLE: StrokeStyle = {
  color: '#ffffff',
  width: 0.82,
  glow: 0,
  opacity: 1,
  guide: false,
};

const num = (
  key: string,
  label: string,
  value: number,
  options: Partial<ParamDefinition> = {},
): ParamDefinition => ({ key, label, kind: 'number', default: value, ...options });

const integer = (
  key: string,
  label: string,
  value: number,
  min: number,
  max: number,
): ParamDefinition => ({ key, label, kind: 'integer', default: value, min, max, step: 1 });

const expression = (key: string, label: string, value: string): ParamDefinition => ({
  key,
  label,
  kind: 'expression',
  default: value,
});

const CENTER: ParamDefinition[] = [
  num('cx', '中心 X', 0, { min: -4, max: 4, step: 0.01, slider: true }),
  num('cy', '中心 Y', 0, { min: -4, max: 4, step: 0.01, slider: true }),
];

const SEGMENTS = (value = 256): ParamDefinition =>
  integer('segments', '采样段数', value, 8, 4096);

export const OBJECT_SCHEMAS: Record<ObjectType, ObjectSchema> = {
  line: {
    type: 'line',
    label: '自由线段',
    group: 'basic',
    description: '用坐标参数描述的有限线段；可单独选中并着色。',
    params: [
      num('x1', '起点 X', -1.8, { min: -4, max: 4, step: 0.01, slider: true }),
      num('y1', '起点 Y', 0, { min: -4, max: 4, step: 0.01, slider: true }),
      num('x2', '终点 X', 1.8, { min: -4, max: 4, step: 0.01, slider: true }),
      num('y2', '终点 Y', 0, { min: -4, max: 4, step: 0.01, slider: true }),
    ],
  },
  guide: {
    type: 'guide',
    label: '辅助线',
    group: 'basic',
    description: '构造参考线段；可用于吸附取点、辅助定位和创建新平面。',
    params: [
      num('x1', '起点 X', -1.8, { min: -4, max: 4, step: 0.01, slider: true }),
      num('y1', '起点 Y', 0, { min: -4, max: 4, step: 0.01, slider: true }),
      num('x2', '终点 X', 1.8, { min: -4, max: 4, step: 0.01, slider: true }),
      num('y2', '终点 Y', 0, { min: -4, max: 4, step: 0.01, slider: true }),
    ],
  },
  circle: {
    type: 'circle',
    label: '自由圆',
    group: 'basic',
    description: '用圆心/半径坐标参数描述的圆。',
    params: [
      ...CENTER,
      num('radius', '半径', 1.35, { min: 0.02, max: 4, step: 0.01, slider: true }),
      SEGMENTS(192),
    ],
  },
  ellipse: {
    type: 'ellipse',
    label: '椭圆',
    group: 'basic',
    description: '可旋转的椭圆。',
    params: [
      ...CENTER,
      num('rx', 'X 半轴', 1.35, { min: 0.02, max: 4, step: 0.01, slider: true }),
      num('ry', 'Y 半轴', 0.82, { min: 0.02, max: 4, step: 0.01, slider: true }),
      num('rotationDeg', '旋转°', 0, { min: -360, max: 360, step: 1, slider: true }),
      SEGMENTS(220),
    ],
  },
  arc: {
    type: 'arc',
    label: '圆弧',
    group: 'basic',
    description: '按起止角截取的一段圆弧。',
    params: [
      ...CENTER,
      num('radius', '半径', 1.2, { min: 0.02, max: 4, step: 0.01, slider: true }),
      num('startDeg', '起始角°', 20, { min: -720, max: 720, step: 1, slider: true }),
      num('endDeg', '结束角°', 200, { min: -720, max: 720, step: 1, slider: true }),
    ],
  },
  rectangle: {
    type: 'rectangle',
    label: '矩形',
    group: 'basic',
    description: '四条边各自可选中的矩形；建矩形时自动生成拐角点。',
    params: [
      ...CENTER,
      num('width', '宽度', 2.0, { min: 0.02, max: 8, step: 0.01, slider: true }),
      num('height', '高度', 1.2, { min: 0.02, max: 8, step: 0.01, slider: true }),
      num('rotationDeg', '旋转°', 0, { min: -360, max: 360, step: 1, slider: true }),
    ],
  },
  polygon: {
    type: 'polygon',
    label: '正多边形',
    group: 'basic',
    description: '每条边是一个独立的可选线段。',
    params: [
      ...CENTER,
      num('radius', '外接圆半径', 1.15, { min: 0.02, max: 4, step: 0.01, slider: true }),
      integer('sides', '边数', 6, 3, 64),
      num('rotationDeg', '旋转°', 0, { min: -360, max: 360, step: 1, slider: true }),
    ],
  },
  star: {
    type: 'star',
    label: '星形',
    group: 'basic',
    description: '外顶点/内顶点交替的经典星形；每条边可独立选择。',
    params: [
      ...CENTER,
      num('outerRadius', '外半径', 1.35, { min: 0.02, max: 4, step: 0.01, slider: true }),
      num('innerRadius', '内半径', 0.56, { min: 0, max: 4, step: 0.01, slider: true }),
      integer('points', '角数', 6, 3, 32),
      num('rotationDeg', '旋转°', 0, { min: -360, max: 360, step: 1, slider: true }),
    ],
  },
  starPolygon: {
    type: 'starPolygon',
    label: '星形多边形',
    group: 'basic',
    description: '按步长连接正多边形顶点的弦；适合做魔法阵星图。',
    params: [
      ...CENTER,
      num('radius', '半径', 1.3, { min: 0.02, max: 4, step: 0.01, slider: true }),
      integer('points', '顶点数', 12, 3, 64),
      integer('step', '连接步长', 5, 1, 31),
      num('rotationDeg', '旋转°', 0, { min: -360, max: 360, step: 1, slider: true }),
    ],
  },
  point: {
    type: 'point',
    label: '点',
    group: 'basic',
    description: '一个点标记，可拖入其他构造。',
    params: [
      num('x', 'X', 0.5, { min: -4, max: 4, step: 0.01, slider: true }),
      num('y', 'Y', 0.5, { min: -4, max: 4, step: 0.01, slider: true }),
      num('radius', '标记半径', 0.02, { min: 0.005, max: 0.2, step: 0.005, slider: true }),
    ],
  },
  rose: {
    type: 'rose',
    label: '玫瑰线',
    group: 'curves',
    description: 'r = R·cos(kθ) 的极坐标玫瑰线。',
    params: [
      ...CENTER,
      num('radius', '半径', 1.3, { min: 0.02, max: 4, step: 0.01, slider: true }),
      integer('petals', '瓣数', 5, 1, 32),
      num('rotationDeg', '旋转°', 0, { min: -360, max: 360, step: 1, slider: true }),
      SEGMENTS(720),
    ],
  },
  spiral: {
    type: 'spiral',
    label: '螺旋线',
    group: 'curves',
    description: '阿基米德螺旋。',
    params: [
      ...CENTER,
      num('r0', '起始半径', 0.08, { min: 0, max: 4, step: 0.01, slider: true }),
      num('r1', '结束半径', 1.45, { min: 0, max: 4, step: 0.01, slider: true }),
      num('turns', '圈数', 4.5, { min: 0.1, max: 32, step: 0.1, slider: true }),
      num('rotationDeg', '旋转°', 0, { min: -360, max: 360, step: 1, slider: true }),
      SEGMENTS(900),
    ],
  },
  lissajous: {
    type: 'lissajous',
    label: '利萨如图形',
    group: 'curves',
    description: 'x = Ax·sin(a t + δ)，y = Ay·sin(b t)。',
    params: [
      ...CENTER,
      num('ax', 'X 振幅', 1.25, { min: 0.01, max: 4, step: 0.01, slider: true }),
      num('ay', 'Y 振幅', 1.0, { min: 0.01, max: 4, step: 0.01, slider: true }),
      num('a', 'X 频率', 3, { min: 0.1, max: 24, step: 0.1, slider: true }),
      num('b', 'Y 频率', 2, { min: 0.1, max: 24, step: 0.1, slider: true }),
      num('deltaDeg', '相位差°', 90, { min: -360, max: 360, step: 1, slider: true }),
      SEGMENTS(900),
    ],
  },
  heart: {
    type: 'heart',
    label: '心形线',
    group: 'curves',
    description: '极坐标心形曲线，可动态缩放和旋转。',
    params: [
      ...CENTER,
      num('scale', '缩放', 0.44, { min: 0.05, max: 1.5, step: 0.005, slider: true }),
      num('rotationDeg', '旋转°', 0, { min: -360, max: 360, step: 1, slider: true }),
      SEGMENTS(512),
    ],
  },
  wave: {
    type: 'wave',
    label: '正弦波',
    group: 'curves',
    description: '有限宽度的正弦曲线。',
    params: [
      ...CENTER,
      num('width', '宽度', 3.2, { min: 0.1, max: 8, step: 0.01, slider: true }),
      num('amplitude', '振幅', 0.42, { min: 0, max: 2, step: 0.01, slider: true }),
      num('frequency', '频率', 2.2, { min: 0.05, max: 16, step: 0.01, slider: true }),
      num('phaseDeg', '相位°', 0, { min: -360, max: 360, step: 1, slider: true }),
      SEGMENTS(420),
    ],
  },
  parametric: {
    type: 'parametric',
    label: '参数方程曲线',
    group: 'curves',
    description: 'x(t)、y(t) 表达式；变量 t、pi 及数值参数。',
    params: [
      ...CENTER,
      num('scale', '缩放', 1, { min: 0.05, max: 4, step: 0.01, slider: true }),
      num('t0', 't 起点', 0, { min: -20, max: 20, step: 0.01 }),
      num('t1', 't 终点', Math.PI * 2, { min: -20, max: 20, step: 0.01 }),
      expression('xExpr', 'x(t) 表达式', 'cos(t) + 0.18*cos(9*t)'),
      expression('yExpr', 'y(t) 表达式', 'sin(t) + 0.18*sin(9*t)'),
      SEGMENTS(720),
    ],
  },
  polar: {
    type: 'polar',
    label: '极坐标曲线',
    group: 'curves',
    description: 'r(θ) 表达式，θ 使用变量 t。',
    params: [
      ...CENTER,
      num('scale', '缩放', 1, { min: 0.05, max: 4, step: 0.01, slider: true }),
      num('t0', 'θ 起点', 0, { min: -20, max: 20, step: 0.01 }),
      num('t1', 'θ 终点', Math.PI * 2, { min: -20, max: 20, step: 0.01 }),
      expression('rExpr', 'r(t) 表达式', '0.8 + 0.22*cos(7*t)'),
      SEGMENTS(720),
    ],
  },
  vertexPoint: {
    type: 'vertexPoint',
    label: '顶点',
    group: 'derived',
    description: '依附于多边形/矩形拐角的点对象，随拐角变化。',
    params: [
      num('markerRadius', '标记半径', 0.02, { min: 0.005, max: 0.2, step: 0.005, slider: true }),
    ],
  },
  curvePoint: {
    type: 'curvePoint',
    label: '线上点',
    group: 'derived',
    description: '依附于曲线/辅助线位置参数的构造点；随源曲线变化，可沿曲线滑动。',
    params: [
      num('t', '沿曲线位置', 0.5, { min: 0, max: 1, step: 0.001, slider: true }),
      num('markerRadius', '标记半径', 0.02, { min: 0.005, max: 0.2, step: 0.005, slider: true }),
    ],
  },
  intersectionPoint: {
    type: 'intersectionPoint',
    label: '交点',
    group: 'derived',
    description: '两条曲线的一个交点；由视口中直接点击交叉处创建，并随源曲线变化。',
    params: [
      num('markerRadius', '交点标记半径', 0.02, {
        min: 0.005,
        max: 0.2,
        step: 0.005,
        slider: true,
      }),
    ],
  },
  pointChain: {
    type: 'pointChain',
    label: '点集连图',
    group: 'derived',
    description: '用选中的点/交点对象创建多边形、星形、扇形或网状连线。',
    params: [
      {
        key: 'mode',
        label: '连接方式',
        kind: 'select',
        default: 'polygon',
        options: [
          { value: 'polygon', label: '按顺序闭合成多边形' },
          { value: 'star', label: '按步长连成星形' },
          { value: 'fan', label: '从首点扇形连接' },
          { value: 'web', label: '全连接网' },
        ],
      },
      integer('step', '步长', 2, 1, 16),
    ],
  },
  intersections: {
    type: 'intersections',
    label: '交点集',
    group: 'derived',
    description: '取两条曲线的交点并标记；由“求交点”命令创建。',
    params: [num('markerRadius', '交点标记半径', 0.02, { min: 0.005, max: 0.2, step: 0.005, slider: true })],
  },
  connect: {
    type: 'connect',
    label: '交点集连图',
    group: 'derived',
    description: '使用交点集合创建多边形、星形、扇形或网状连线。',
    params: [
      {
        key: 'mode',
        label: '连接方式',
        kind: 'select',
        default: 'polygon',
        options: [
          { value: 'polygon', label: '按顺序闭合成多边形' },
          { value: 'star', label: '按步长连成星形' },
          { value: 'fan', label: '从首点扇形连接' },
          { value: 'web', label: '全连接网' },
        ],
      },
      integer('step', '步长', 2, 1, 16),
    ],
  },
  geoLine: {
    type: 'geoLine',
    label: '直线',
    group: 'derived',
    description: '由选中点、角度或平行/垂直关系动态确定的无限直线。',
    params: [
      num('angleDeg', '方向角°', 0, { min: -360, max: 360, step: 1 }),
    ],
  },
  geoRay: {
    type: 'geoRay',
    label: '射线',
    group: 'derived',
    description: '从一个点出发的无限射线，方向由另一点或角度确定。',
    params: [
      num('angleDeg', '方向角°', 0, { min: -360, max: 360, step: 1 }),
    ],
  },
  geoSegment: {
    type: 'geoSegment',
    label: '线段',
    group: 'derived',
    description: '由点引用、长度和角度动态确定的有限线段。',
    params: [
      num('length', '长度', 1, { min: 0.001, max: 1000, step: 0.01 }),
      num('angleDeg', '方向角°', 0, { min: -360, max: 360, step: 1 }),
    ],
  },
  geoCircle: {
    type: 'geoCircle',
    label: '圆',
    group: 'derived',
    description: '由点引用、线段或半径动态确定的圆（三点圆/圆心过点/直径/半径等）。',
    params: [
      num('radius', '半径', 1, { min: 0.001, max: 1000, step: 0.01 }),
    ],
  },
  geoEllipse: {
    type: 'geoEllipse',
    label: '椭圆',
    group: 'derived',
    description: '由点引用、半轴或焦点动态确定的椭圆。',
    params: [
      num('rx', '半轴 X', 2, { min: 0.001, max: 1000, step: 0.01 }),
      num('ry', '半轴 Y', 1, { min: 0.001, max: 1000, step: 0.01 }),
      num('angleDeg', '旋转角°', 0, { min: -360, max: 360, step: 1 }),
    ],
  },
  geoRectangle: {
    type: 'geoRectangle',
    label: '矩形',
    group: 'derived',
    description: '由点引用、对角线或边长动态确定的矩形。',
    params: [
      num('width', '宽', 2, { min: 0.001, max: 1000, step: 0.01 }),
      num('height', '高', 1, { min: 0.001, max: 1000, step: 0.01 }),
      num('angleDeg', '旋转角°', 0, { min: -360, max: 360, step: 1 }),
    ],
  },
  geoMidpoint: {
    type: 'geoMidpoint',
    label: '中点',
    group: 'derived',
    description: '两个点或一条线段的中点，随源对象变化。',
    params: [],
  },
  geoPolygon: {
    type: 'geoPolygon',
    label: '多边形',
    group: 'derived',
    description: '按选中点顺序连接的多边形，各顶点引用点对象。',
    params: [],
  },
  geoMirror: {
    type: 'geoMirror',
    label: '镜像',
    group: 'derived',
    description: '源对象关于轴线的动态镜像。',
    params: [],
  },
  geoMirrorPoint: {
    type: 'geoMirrorPoint',
    label: '对称点',
    group: 'derived',
    description: '源点关于轴线的动态对称点。',
    params: [
      num('markerRadius', '标记半径', 0.02, { min: 0.005, max: 0.2, step: 0.005, slider: true }),
    ],
  },
  geoCentralMirror: {
    type: 'geoCentralMirror',
    label: '中心对称',
    group: 'derived',
    description: '源对象关于中心点的动态中心对称。',
    params: [],
  },
  geoCentralMirrorPoint: {
    type: 'geoCentralMirrorPoint',
    label: '中心对称点',
    group: 'derived',
    description: '源点关于中心点的动态中心对称点。',
    params: [
      num('markerRadius', '标记半径', 0.02, { min: 0.005, max: 0.2, step: 0.005, slider: true }),
    ],
  },
  geoRotate: {
    type: 'geoRotate',
    label: '旋转',
    group: 'derived',
    description: '源对象绕中心点旋转给定角度后的动态副本。',
    params: [
      num('angleDeg', '旋转角°', 90, { min: -360, max: 360, step: 1 }),
    ],
  },
  geoRotatePoint: {
    type: 'geoRotatePoint',
    label: '旋转点',
    group: 'derived',
    description: '源点绕中心点旋转给定角度后的动态点。',
    params: [
      num('angleDeg', '旋转角°', 90, { min: -360, max: 360, step: 1 }),
      num('markerRadius', '标记半径', 0.02, { min: 0.005, max: 0.2, step: 0.005, slider: true }),
    ],
  },
  geoRotationalSymmetry: {
    type: 'geoRotationalSymmetry',
    label: '旋转对称',
    group: 'derived',
    description: '整圈旋转对称中的一个旋转副本。',
    params: [],
  },
  geoRotationalSymmetryPoint: {
    type: 'geoRotationalSymmetryPoint',
    label: '旋转对称点',
    group: 'derived',
    description: '整圈旋转对称中的一个点副本。',
    params: [
      num('markerRadius', '标记半径', 0.02, { min: 0.005, max: 0.2, step: 0.005, slider: true }),
    ],
  },
  planeIntersection: {
    type: 'planeIntersection',
    label: '交线',
    group: 'derived',
    description:
      '两个相交平面的自动交线；随平面移动/旋转动态更新，默认红色，可单独选中、着色或切换为辅助线。',
    // planeA / planeB are hidden plane-id references stored in object.params,
    // not user-editable numeric parameters.
    params: [],
  },
};

export function getObjectSchema(type: ObjectType): ObjectSchema {
  return OBJECT_SCHEMAS[type];
}

/**
 * Parameters that make sense for a specific construction instance. Hidden
 * references/modes live in object.params but should not be shown as generic
 * numeric inputs.
 */
export function visibleParamDefinitions(object: EditorObject): ParamDefinition[] {
  const schema = OBJECT_SCHEMAS[object.type];
  const kind = typeof object.params.kind === 'string' ? object.params.kind : '';
  const mode = typeof object.params.mode === 'string' ? object.params.mode : '';
  if (object.type === 'geoLine' || object.type === 'geoRay') {
    return kind === 'angle'
      ? schema.params.filter((definition) => definition.key === 'angleDeg')
      : [];
  }
  if (object.type === 'geoSegment') {
    return kind === 'polar'
      ? schema.params.filter(
          (definition) => definition.key === 'length' || definition.key === 'angleDeg',
        )
      : [];
  }
  if (object.type === 'geoCircle') {
    return mode === 'centerRadius' || mode === 'through2Radius'
      ? schema.params.filter((definition) => definition.key === 'radius')
      : [];
  }
  if (object.type === 'geoEllipse') {
    if (mode === 'centerRadii') return schema.params;
    if (mode === 'axisEndpoints' || mode === 'majorMinor') {
      return schema.params
        .filter((definition) => definition.key === 'ry')
        .map((definition) => ({ ...definition, label: '另一半轴' }));
    }
    return [];
  }
  if (object.type === 'geoRectangle') {
    if (mode === 'centerSize') return schema.params;
    if (mode === 'sideHeight') {
      return schema.params
        .filter((definition) => definition.key === 'height')
        .map((definition) => ({ ...definition, label: '另一边长' }));
    }
    return [];
  }
  if (
    object.type === 'geoMidpoint' ||
    object.type === 'geoPolygon' ||
    object.type === 'geoMirror' ||
    object.type === 'geoCentralMirror'
  ) {
    return [];
  }
  if (object.type === 'circle' || object.type === 'arc' || object.type === 'ellipse') {
    return schema.params.filter((definition) => definition.key !== 'segments');
  }
  return schema.params;
}

export function createDefaultParams(type: ObjectType): Record<string, number | string> {
  const params: Record<string, number | string> = {};
  for (const definition of OBJECT_SCHEMAS[type].params) {
    params[definition.key] = definition.default;
  }
  return params;
}

export function createObjectStyle(): StrokeStyle {
  return { ...DEFAULT_STROKE_STYLE };
}

export function createObjectStyleForType(type: ObjectType): StrokeStyle {
  if (type === 'guide') {
    return {
      color: '#7f9fbd',
      width: 0.58,
      glow: 0,
      opacity: 0.62,
      guide: true,
    };
  }
  if (type === 'planeIntersection') {
    return {
      color: '#ff4d4f',
      width: 0.9,
      glow: 0.25,
      opacity: 0.95,
      guide: false,
    };
  }
  return createObjectStyle();
}

export function getObjectDisplayLabel(object: EditorObject): string {
  return getObjectSchema(object.type).label;
}

export const PALETTE_GROUPS: Array<{ group: 'basic' | 'curves'; label: string; types: ObjectType[] }> = [
  {
    group: 'basic',
    label: '基础几何',
    types: ['line', 'guide', 'circle', 'ellipse', 'arc', 'rectangle', 'polygon', 'star', 'point'],
  },
  {
    group: 'curves',
    label: '曲线',
    types: ['rose', 'spiral', 'lissajous', 'heart', 'wave', 'parametric', 'polar'],
  },
];
