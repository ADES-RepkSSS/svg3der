import { findObjectEverywhere } from './document';
import type { EditorDocument, EditorObject } from './model';

function format(value: number, digits = 3): string {
  const rounded = Number(value.toFixed(digits));
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

function numberParam(object: EditorObject, key: string, fallback: number): number {
  const value = object.params[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function stringParam(object: EditorObject, key: string, fallback: string): string {
  const value = object.params[key];
  return typeof value === 'string' ? value : fallback;
}

function referenceName(
  document: EditorDocument | undefined,
  value: unknown,
  fallback = '?',
): string {
  const reference = typeof value === 'string' ? value : '';
  if (!reference) return fallback;
  return document
    ? findObjectEverywhere(document, reference)?.object.name ?? reference
    : reference;
}

/** Resolves a hidden plane-id reference (object params, not object names). */
function planeReferenceName(
  document: EditorDocument | undefined,
  value: unknown,
  fallback = '?',
): string {
  const reference = typeof value === 'string' ? value.trim() : '';
  if (!reference) return fallback;
  const plane = document?.planes.find((candidate) => candidate.id === reference);
  return plane?.name ?? reference;
}

/** A compact, human-readable equation/closed-form description for any object. */
export function objectEquation(
  object: EditorObject,
  document?: EditorDocument,
): string {
  const p = object.params;
  const cx = numberParam(object, 'cx', 0);
  const cy = numberParam(object, 'cy', 0);
  const rotation = numberParam(object, 'rotationDeg', 0);
  switch (object.type) {
    case 'line':
    case 'guide': {
      const x1 = numberParam(object, 'x1', -1.8);
      const y1 = numberParam(object, 'y1', 0);
      const x2 = numberParam(object, 'x2', 1.8);
      const y2 = numberParam(object, 'y2', 0);
      return `(x, y) = (${format(x1)}, ${format(y1)}) + t·(${format(x2 - x1)}, ${format(y2 - y1)}),  0 ≤ t ≤ 1`;
    }
    case 'circle': {
      const r = numberParam(object, 'radius', 1.35);
      return `(x − ${format(cx)})² + (y − ${format(cy)})² = ${format(r)}²`;
    }
    case 'ellipse': {
      const rx = numberParam(object, 'rx', 1.35);
      const ry = numberParam(object, 'ry', 0.82);
      return `R(${format(rotation)}°)·((x − ${format(cx)}) / ${format(rx)}, (y − ${format(cy)}) / ${format(ry)}) = (cos t, sin t)`;
    }
    case 'arc': {
      const r = numberParam(object, 'radius', 1.2);
      const start = numberParam(object, 'startDeg', 20);
      const end = numberParam(object, 'endDeg', 200);
      return `(x − ${format(cx)})² + (y − ${format(cy)})² = ${format(r)}²,  θ ∈ [${format(start)}°, ${format(end)}°]`;
    }
    case 'rectangle': {
      const w = numberParam(object, 'width', 2);
      const h = numberParam(object, 'height', 1.2);
      return `C + R(${format(rotation)}°)·{(±${format(w / 2)}, ±${format(h / 2)})}`;
    }
    case 'polygon': {
      const r = numberParam(object, 'radius', 1.15);
      const n = numberParam(object, 'sides', 6);
      return `P_k = C + R(${format(rotation)}°)·${format(r)}·(cos(2πk/${format(n, 0)}), sin(2πk/${format(n, 0)})), k=0..${format(n - 1, 0)}`;
    }
    case 'star': {
      const outer = numberParam(object, 'outerRadius', 1.35);
      const inner = numberParam(object, 'innerRadius', 0.56);
      const n = numberParam(object, 'points', 6);
      return `P_${'{2k}'} = C + R(${format(rotation)}°)·${format(outer)}·(cos(2πk/${format(n, 0)}), sin(2πk/${format(n, 0)})); inner = ${format(inner)}`;
    }
    case 'starPolygon': {
      const r = numberParam(object, 'radius', 1.3);
      const n = numberParam(object, 'points', 12);
      const step = numberParam(object, 'step', 5);
      return `P_k = C + R(${format(rotation)}°)·${format(r)}·(cos(2πk/${format(n, 0)}), sin(2πk/${format(n, 0)})), edges k→k+${format(step, 0)}`;
    }
    case 'point':
      return `P = (${format(numberParam(object, 'x', 0.5))}, ${format(numberParam(object, 'y', 0.5))})`;
    case 'rose': {
      const r = numberParam(object, 'radius', 1.3);
      const petals = numberParam(object, 'petals', 5);
      return `r(θ) = ${format(r)}·cos(${format(petals, 0)}·θ),  C = (${format(cx)}, ${format(cy)}), 旋转 ${format(rotation)}°`;
    }
    case 'spiral': {
      const r0 = numberParam(object, 'r0', 0.08);
      const r1 = numberParam(object, 'r1', 1.45);
      const turns = numberParam(object, 'turns', 4.5);
      return `r(θ) = ${format(r0)} + (${format(r1)} − ${format(r0)})·θ / (2π·${format(turns)}),  θ ∈ [0, ${format(turns * 2 * Math.PI)}]`;
    }
    case 'lissajous': {
      const ax = numberParam(object, 'ax', 1.25);
      const ay = numberParam(object, 'ay', 1);
      const a = numberParam(object, 'a', 3);
      const b = numberParam(object, 'b', 2);
      const delta = numberParam(object, 'deltaDeg', 90);
      return `x = ${format(cx)} + ${format(ax)}·sin(${format(a)}t + ${format(delta)}°),  y = ${format(cy)} + ${format(ay)}·sin(${format(b)}t)`;
    }
    case 'heart': {
      const scale = numberParam(object, 'scale', 0.44);
      const formula = `ρ(θ) = ${format(scale)}·(2 − 2 sinθ + sinθ·√|cosθ| / (sinθ + 1.4))`;
      return `${formula},  C = (${format(cx)}, ${format(cy)}), 旋转 ${format(rotation)}°`;
    }
    case 'wave': {
      const width = numberParam(object, 'width', 3.2);
      const amplitude = numberParam(object, 'amplitude', 0.42);
      const frequency = numberParam(object, 'frequency', 2.2);
      const phase = numberParam(object, 'phaseDeg', 0);
      return `y = ${format(cy)} + ${format(amplitude)}·sin(${format(frequency)}·x + ${format(phase)}°),  x ∈ [${format(cx - width / 2)}, ${format(cx + width / 2)}]`;
    }
    case 'parametric': {
      const scale = numberParam(object, 'scale', 1);
      const t0 = numberParam(object, 't0', 0);
      const t1 = numberParam(object, 't1', Math.PI * 2);
      return `x = ${format(cx)} + ${format(scale)}·(${stringParam(object, 'xExpr', 'cos(t)')}),  y = ${format(cy)} + ${format(scale)}·(${stringParam(object, 'yExpr', 'sin(t)')}),  t ∈ [${format(t0)}, ${format(t1)}]`;
    }
    case 'polar': {
      const scale = numberParam(object, 'scale', 1);
      const t0 = numberParam(object, 't0', 0);
      const t1 = numberParam(object, 't1', Math.PI * 2);
      return `r(θ) = ${format(scale)}·(${stringParam(object, 'rExpr', '0.8 + 0.22*cos(7*t)')}),  θ ∈ [${format(t0)}, ${format(t1)}]`;
    }
    case 'vertexPoint': {
      const source = referenceName(document, p.source);
      const index = numberParam(object, 'index', 0);
      return `${source} 的第 ${format(index + 1, 0)} 个拐角点`;
    }
    case 'curvePoint': {
      const source = referenceName(document, p.source);
      return `${source} 上 t = ${format(numberParam(object, 't', 0.5))} 的线上点`;
    }
    case 'intersectionPoint': {
      const a = referenceName(document, p.a);
      const b = referenceName(document, p.b);
      return `${a} ∩ ${b}`;
    }
    case 'intersections': {
      const a = referenceName(document, p.a);
      const b = referenceName(document, p.b);
      return `${a} ∩ ${b}（交点集）`;
    }
    case 'pointChain': {
      const references = stringParam(object, 'points', '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
      const names = references.map((reference) => referenceName(document, reference));
      const mode = stringParam(object, 'mode', 'polygon');
      return `${mode}(${names.join(', ') || '无点'})`;
    }
    case 'connect': {
      const source = referenceName(document, p.source);
      return `${stringParam(object, 'mode', 'polygon')}(${source}, step=${format(numberParam(object, 'step', 2), 0)})`;
    }
    case 'planeIntersection': {
      const a = planeReferenceName(document, p.planeA);
      const b = planeReferenceName(document, p.planeB);
      return `平面 ${a} ∩ 平面 ${b}`;
    }
    case 'geoLine': {
      const kind = stringParam(object, 'kind', '');
      const a = referenceName(document, p.a);
      const b = referenceName(document, p.b);
      if (kind === 'angle') {
        return `过 ${a}、方向角 ${format(numberParam(object, 'angleDeg', 0))}° 的直线`;
      }
      if (kind === 'parallel' || kind === 'perpendicular') {
        const dir = referenceName(document, p.dir);
        return `过 ${a} 且与 ${dir} ${kind === 'parallel' ? '平行' : '垂直'}的直线`;
      }
      if (kind === 'bisector') {
        return `${a}、${b} 的垂直平分线`;
      }
      return `过 ${a}、${b} 的直线`;
    }
    case 'geoRay': {
      const kind = stringParam(object, 'kind', '');
      const a = referenceName(document, p.a);
      if (kind === 'angle') {
        return `从 ${a} 出发、方向角 ${format(numberParam(object, 'angleDeg', 0))}° 的射线`;
      }
      const b = referenceName(document, p.b);
      return `从 ${a} 经过 ${b} 的射线`;
    }
    case 'geoSegment': {
      const kind = stringParam(object, 'kind', 'twoPoints');
      const a = referenceName(document, p.a);
      if (kind === 'polar') {
        return `从 ${a} 出发、长度 ${format(numberParam(object, 'length', 1))}、方向角 ${format(numberParam(object, 'angleDeg', 0))}° 的线段`;
      }
      const b = referenceName(document, p.b);
      return `连接 ${a}、${b} 的线段`;
    }
    case 'geoCircle': {
      const mode = stringParam(object, 'mode', '');
      const a = referenceName(document, p.a);
      const b = referenceName(document, p.b);
      const c = referenceName(document, p.c);
      const segment = referenceName(document, p.segment);
      if (mode === 'circum') return `过 ${a}、${b}、${c} 的外接圆`;
      if (mode === 'centerThrough') return `以 ${a} 为圆心、过 ${b} 的圆 (x − A)² = |B − A|²`;
      if (mode === 'centerRadius') {
        return `以 ${a} 为圆心、半径 ${format(numberParam(object, 'radius', 1))} 的圆 (x − A)² = ${format(numberParam(object, 'radius', 1))}²`;
      }
      if (mode === 'diameter') return `以 ${a}、${b} 为直径端点的圆`;
      if (mode === 'through2Radius') {
        return `过 ${a}、${b}、半径 ${format(numberParam(object, 'radius', 1))} 的圆`;
      }
      if (mode === 'through2SegmentRadius') {
        return `过 ${a}、${b}、半径等于 ${segment} 长度的圆`;
      }
      if (mode === 'centerRadiusSegment') {
        return `以 ${a} 为圆心、${segment} 的长度为半径的圆`;
      }
      if (mode === 'diameterSegment') return `以 ${segment} 为直径的圆`;
      if (mode === 'segmentRadius') return `以 ${segment} 为半径（起点为圆心）的圆`;
      return '圆（未知构造）';
    }
    case 'geoMidpoint': {
      if (typeof p.segment === 'string') {
        return `${referenceName(document, p.segment)} 的中点`;
      }
      return `${referenceName(document, p.a)} 与 ${referenceName(document, p.b)} 的中点`;
    }
    case 'geoPolygon': {
      const names = stringParam(object, 'points', '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
        .map((reference) => referenceName(document, reference));
      return `多边形 (${names.join(', ')})`;
    }
    case 'geoMirror': {
      return `${referenceName(document, p.source)} 关于 ${referenceName(document, p.axis)} 的镜像`;
    }
    case 'geoMirrorPoint': {
      return `${referenceName(document, p.source)} 关于 ${referenceName(document, p.axis)} 的对称点`;
    }
    case 'geoCentralMirror': {
      return `${referenceName(document, p.source)} 关于中心 ${referenceName(document, p.center)} 的中心对称`;
    }
    case 'geoCentralMirrorPoint': {
      return `${referenceName(document, p.source)} 关于中心 ${referenceName(document, p.center)} 的中心对称点`;
    }
    case 'geoRotate': {
      return `${referenceName(document, p.source)} 绕 ${referenceName(document, p.center)} 旋转 ${format(numberParam(object, 'angleDeg', 90))}°`;
    }
    case 'geoRotatePoint': {
      return `${referenceName(document, p.source)} 绕 ${referenceName(document, p.center)} 旋转 ${format(numberParam(object, 'angleDeg', 90))}° 的旋转点`;
    }
    case 'geoRotationalSymmetry': {
      return `${referenceName(document, p.source)} 绕 ${referenceName(document, p.center)} 的整圈旋转对称（步长 ${format(numberParam(object, 'stepAngleDeg', 90))}°，第 ${format(numberParam(object, 'stepIndex', 1))}/${format(numberParam(object, 'stepCount', 1))} 份）`;
    }
    case 'geoRotationalSymmetryPoint': {
      return `${referenceName(document, p.source)} 绕 ${referenceName(document, p.center)} 的整圈旋转对称点（步长 ${format(numberParam(object, 'stepAngleDeg', 90))}°，第 ${format(numberParam(object, 'stepIndex', 1))}/${format(numberParam(object, 'stepCount', 1))} 份）`;
    }
    case 'geoEllipse': {
      const mode = stringParam(object, 'mode', '');
      const a = referenceName(document, p.a);
      const b = referenceName(document, p.b);
      const c = referenceName(document, p.c);
      if (mode === 'centerRadii') {
        return `以 ${a} 为中心、半轴 ${format(numberParam(object, 'rx', 2))} × ${format(numberParam(object, 'ry', 1))}、旋转 ${format(numberParam(object, 'angleDeg', 0))}° 的椭圆`;
      }
      if (mode === 'axisEndpoints') {
        return `以 ${a}、${b} 为一轴端点、另一半轴 ${format(numberParam(object, 'ry', 1))} 的椭圆`;
      }
      if (mode === 'axisEndpointsSegment') {
        return `以 ${a}、${b} 为一轴端点、另一半轴等于 ${referenceName(document, p.segment)} 长度的椭圆`;
      }
      if (mode === 'fociPoint') {
        return `以 ${a}、${b} 为焦点且过 ${c} 的椭圆`;
      }
      return '椭圆（未知构造）';
    }
    case 'geoRectangle': {
      const mode = stringParam(object, 'mode', '');
      const a = referenceName(document, p.a);
      const b = referenceName(document, p.b);
      const c = referenceName(document, p.c);
      if (mode === 'diagonal') {
        return `以 ${a}、${b} 为对角点的轴向矩形`;
      }
      if (mode === 'centerSize') {
        return `以 ${a} 为中心、宽 ${format(numberParam(object, 'width', 2))} 高 ${format(numberParam(object, 'height', 1))}、旋转 ${format(numberParam(object, 'angleDeg', 0))}° 的矩形`;
      }
      if (mode === 'sideHeight') {
        const side = numberParam(object, 'side', 1) < 0 ? '右' : '左';
        return `以 ${a}→${b} 为一边、向${side}侧展开、另一边长 ${format(numberParam(object, 'height', 1))} 的矩形`;
      }
      if (mode === 'sidePoint') {
        return `以 ${a}、${b} 为一边、由 ${c} 决定另一边的矩形`;
      }
      return '矩形（未知构造）';
    }
    default:
      return object.type;
  }
}
