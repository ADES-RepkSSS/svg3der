import type { AppInfo } from '../../shared/ipc';
import { computeCameraPose } from '../core/camera';
import type { CameraFraming } from '../core/camera';
import { buildConstellationScene } from '../core/constellationScene';
import { GeometryBuffer } from '../core/geometry';
import { buildHeartScene } from '../core/heartScene';
import type { GpuEnvironment } from '../gpu/MagicRenderer';
import { MagicRenderer } from '../gpu/MagicRenderer';
import { round, summarize } from './runBenchmark';
import type { TimingSummary } from './runBenchmark';

export interface SceneSamplesOptions {
  width: number;
  height: number;
  frameLimitDisabled?: boolean;
  onProgress?: (progress: { index: number; total: number; label: string }) => void;
}

export interface SceneSampleCaseReport {
  id: string;
  label: string;
  scene: 'heart' | 'constellation';
  framing: CameraFraming;
  dynamicRebuild: boolean;
  width: number;
  height: number;
  frames: number;
  warmupFrames: number;
  totalWallMs: number;
  wallMsPerFrame: number;
  throughputFps: number;
  cpuFrame: TimingSummary;
  cpuBuild: TimingSummary | null;
  cpuUpload: TimingSummary | null;
  cpuEncode: TimingSummary;
  headroomAt60Ms: number;
  within60Budget: boolean;
  geometry: {
    lineSegments: number;
    fillTriangles: number;
    planeCountMin: number;
    planeCountMax: number;
    holeCountMin: number;
    holeCountMax: number;
  };
}

export interface SceneSamplesReport {
  schemaVersion: 1;
  kind: 'svg3der-scene-samples';
  createdAt: string;
  runtime: {
    app: AppInfo | null;
    gpu: GpuEnvironment;
    userAgent: string;
    hardwareConcurrency: number;
    display: {
      cssWidth: number;
      cssHeight: number;
      devicePixelRatio: number;
    };
    jsHeap: {
      usedMb: number;
      totalMb: number;
      limitMb: number;
    } | null;
  };
  settings: {
    width: number;
    height: number;
    mode: '3d';
    bloom: true;
    phaseCycleFrames: number;
    frameBudgetTargetHz: number;
    frameBudgetMs: number;
    frameLimitFlags: string;
  };
  notes: string[];
  cases: SceneSampleCaseReport[];
}

interface SampleCaseDefinition {
  id: string;
  label: string;
  scene: 'heart' | 'constellation';
  framing: CameraFraming;
  dynamicRebuild: boolean;
  frames: number;
  warmupFrames: number;
}

const PHASE_CYCLE_FRAMES = 96;

const SAMPLE_CASES: SampleCaseDefinition[] = [
  {
    id: 'heart-cached',
    label: '极坐标心形·弧片段 + 洞位子平面（几何缓存）',
    scene: 'heart',
    framing: 'heart',
    dynamicRebuild: false,
    frames: 120,
    warmupFrames: 24,
  },
  {
    id: 'heart-dynamic',
    label: '极坐标心形·弧片段 + 动态洞位子平面（逐帧重建）',
    scene: 'heart',
    framing: 'heart',
    dynamicRebuild: true,
    frames: 120,
    warmupFrames: 24,
  },
  {
    id: 'constellation-cached',
    label: '144 面星座 · 二次曲面贴合（几何缓存）',
    scene: 'constellation',
    framing: 'constellation',
    dynamicRebuild: false,
    frames: 60,
    warmupFrames: 16,
  },
  {
    id: 'constellation-dynamic',
    label: '144 面星座 · 二次曲面贴合（逐帧重建）',
    scene: 'constellation',
    framing: 'constellation',
    dynamicRebuild: true,
    frames: 60,
    warmupFrames: 16,
  },
];

function buildSample(
  scene: 'heart' | 'constellation',
  builder: GeometryBuffer,
  phase: number,
): {
  lineSegments: number;
  fillTriangles: number;
  planeCount: number;
  holeCount: number;
} {
  if (scene === 'heart') {
    const stats = buildHeartScene(builder, { phase });
    return {
      lineSegments: stats.lineSegments,
      fillTriangles: stats.fillTriangles,
      planeCount: stats.planeCount,
      holeCount: stats.holeCount,
    };
  }
  const stats = buildConstellationScene(builder, { phase });
  return {
    lineSegments: stats.lineSegments,
    fillTriangles: stats.fillTriangles,
    planeCount: stats.planeCount,
    holeCount: 0,
  };
}

export async function runSceneSamples(
  renderer: MagicRenderer,
  options: SceneSamplesOptions,
): Promise<SceneSamplesReport> {
  const { width, height } = options;
  const builder = new GeometryBuffer();
  const cases: SceneSampleCaseReport[] = [];
  const appInfo = window.svg3der ? await window.svg3der.getAppInfo().catch(() => null) : null;
  const memory = (
    performance as Performance & {
      memory?: { usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number };
    }
  ).memory;

  for (let index = 0; index < SAMPLE_CASES.length; index++) {
    const definition = SAMPLE_CASES[index];
    options.onProgress?.({
      index,
      total: SAMPLE_CASES.length,
      label: definition.label,
    });

    const buildSamples: number[] = [];
    const uploadSamples: number[] = [];
    const encodeSamples: number[] = [];
    const frameSamples: number[] = [];
    let minPlaneCount = Number.POSITIVE_INFINITY;
    let maxPlaneCount = 0;
    let minHoleCount = Number.POSITIVE_INFINITY;
    let maxHoleCount = 0;
    let lastGeometry = { lineSegments: 0, fillTriangles: 0, planeCount: 0, holeCount: 0 };

    const noteGeometry = (stats: typeof lastGeometry): void => {
      lastGeometry = stats;
      minPlaneCount = Math.min(minPlaneCount, stats.planeCount);
      maxPlaneCount = Math.max(maxPlaneCount, stats.planeCount);
      minHoleCount = Math.min(minHoleCount, stats.holeCount);
      maxHoleCount = Math.max(maxHoleCount, stats.holeCount);
    };

    const renderFrame = (absoluteFrame: number, measure: boolean): void => {
      let geometryMs = 0;
      let uploadMs = 0;
      if (definition.dynamicRebuild) {
        const phase = ((absoluteFrame / PHASE_CYCLE_FRAMES) % 1 + 1) % 1;
        let t = performance.now();
        const stats = buildSample(definition.scene, builder, phase);
        geometryMs = performance.now() - t;
        noteGeometry(stats);
        t = performance.now();
        renderer.setGeometry(builder);
        uploadMs = performance.now() - t;
      } else if (absoluteFrame === 0) {
        const stats = buildSample(definition.scene, builder, 0.16);
        noteGeometry(stats);
        renderer.setGeometry(builder);
      }

      const encodeStart = performance.now();
      const time = absoluteFrame / 60;
      const pose = computeCameraPose('3d', width, height, time, definition.framing);
      renderer.renderOffscreen(pose.viewProj, {
        width,
        height,
        time,
        bloom: true,
      });
      const encodeMs = performance.now() - encodeStart;

      if (measure) {
        if (definition.dynamicRebuild) {
          buildSamples.push(geometryMs);
          uploadSamples.push(uploadMs);
        }
        encodeSamples.push(encodeMs);
        frameSamples.push(geometryMs + uploadMs + encodeMs);
      }
    };

    for (let i = 0; i < definition.warmupFrames; i++) {
      renderFrame(i, false);
    }
    await renderer.waitForGpu();

    const start = performance.now();
    for (let i = 0; i < definition.frames; i++) {
      renderFrame(definition.warmupFrames + i, true);
    }
    await renderer.waitForGpu();
    const totalWallMs = performance.now() - start;
    const wallMsPerFrame = totalWallMs / definition.frames;
    const throughputFps = 1000 / wallMsPerFrame;
    const frameBudgetMs = 1000 / 60;

    cases.push({
      id: definition.id,
      label: definition.label,
      scene: definition.scene,
      framing: definition.framing,
      dynamicRebuild: definition.dynamicRebuild,
      width,
      height,
      frames: definition.frames,
      warmupFrames: definition.warmupFrames,
      totalWallMs: round(totalWallMs),
      wallMsPerFrame: round(wallMsPerFrame),
      throughputFps: round(throughputFps, 1),
      cpuFrame: summarize(frameSamples),
      cpuBuild: definition.dynamicRebuild ? summarize(buildSamples) : null,
      cpuUpload: definition.dynamicRebuild ? summarize(uploadSamples) : null,
      cpuEncode: summarize(encodeSamples),
      headroomAt60Ms: round(frameBudgetMs - wallMsPerFrame),
      within60Budget: wallMsPerFrame <= frameBudgetMs,
      geometry: {
        lineSegments: lastGeometry.lineSegments,
        fillTriangles: lastGeometry.fillTriangles,
        planeCountMin: minPlaneCount === Number.POSITIVE_INFINITY ? 0 : minPlaneCount,
        planeCountMax: maxPlaneCount,
        holeCountMin: minHoleCount === Number.POSITIVE_INFINITY ? 0 : minHoleCount,
        holeCountMax: maxHoleCount,
      },
    });
  }

  return {
    schemaVersion: 1,
    kind: 'svg3der-scene-samples',
    createdAt: new Date().toISOString(),
    runtime: {
      app: appInfo,
      gpu: renderer.environment,
      userAgent: navigator.userAgent,
      hardwareConcurrency: navigator.hardwareConcurrency,
      display: {
        cssWidth: window.innerWidth,
        cssHeight: window.innerHeight,
        devicePixelRatio: window.devicePixelRatio,
      },
      jsHeap: memory
        ? {
            usedMb: round(memory.usedJSHeapSize / 1024 / 1024, 1),
            totalMb: round(memory.totalJSHeapSize / 1024 / 1024, 1),
            limitMb: round(memory.jsHeapSizeLimit / 1024 / 1024, 1),
          }
        : null,
    },
    settings: {
      width,
      height,
      mode: '3d',
      bloom: true,
      phaseCycleFrames: PHASE_CYCLE_FRAMES,
      frameBudgetTargetHz: 60,
      frameBudgetMs: round(1000 / 60, 3),
      frameLimitFlags: options.frameLimitDisabled
        ? 'Electron frame-rate and vsync switches were applied at startup; offscreen loops are unthrottled regardless.'
        : 'Electron frame-rate switch was not applied; offscreen loops are still unthrottled.',
    },
    notes: [
      'Offscreen render at 2560x1600 with bloom enabled; no presentation and no vsync/refresh cap.',
      'Cached cases build the scene once and move the camera; dynamic cases rebuild all curves/planes every frame.',
      'Heart scene: polar heart outline, dynamic holes (5 to 7), tangent magic-circle subplanes, circle arcs clipped by other circles, and circular arcs clipped inside/outside the heart-and-hole region.',
      'Constellation scene: 144 magic-circle planes (48 each) fitted to a sphere, an ellipsoid of revolution and a paraboloid of revolution with nonlinear per-vertex surface mapping, linked phase/topology and moving plane centers.',
      'totalWallMs includes CPU work, command submission and a final GPU queue drain. CPU fields measure JS-side work only.',
    ],
    cases,
  };
}
