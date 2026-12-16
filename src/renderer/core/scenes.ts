import type { CameraFraming } from './camera';
import { buildConstellationScene } from './constellationScene';
import { GeometryBuffer } from './geometry';
import { buildHeartScene } from './heartScene';
import { buildMagicScene, ScenePreset } from './magicScene';

export type SceneChoice = 'standard' | 'stress' | 'heart' | 'constellation';

export interface SceneBuildSummary {
  lineSegments: number;
  fillTriangles: number;
  planeCount?: number;
  holeCount?: number;
}

export const SCENE_OPTIONS: Array<{ value: SceneChoice; label: string }> = [
  { value: 'standard', label: '标准魔法阵' },
  { value: 'stress', label: '压力魔法阵' },
  { value: 'heart', label: '极坐标心形 · 弧片段' },
  { value: 'constellation', label: '144 面星座 · 二次曲面' },
];

export function isSceneChoice(value: string | null): value is SceneChoice {
  return value === 'standard' || value === 'stress' || value === 'heart' || value === 'constellation';
}

export function sceneFraming(scene: SceneChoice): CameraFraming {
  if (scene === 'heart') return 'heart';
  if (scene === 'constellation') return 'constellation';
  return 'magic';
}

export function buildPreviewScene(
  scene: SceneChoice,
  out: GeometryBuffer,
  phase: number,
): SceneBuildSummary {
  if (scene === 'standard' || scene === 'stress') {
    return buildMagicScene(out, { preset: scene as ScenePreset, phase });
  }
  if (scene === 'heart') {
    return buildHeartScene(out, { phase });
  }
  return buildConstellationScene(out, { phase });
}
