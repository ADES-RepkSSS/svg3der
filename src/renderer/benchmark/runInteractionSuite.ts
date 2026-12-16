import type { AppInfo } from '../../shared/ipc';
import { computeCameraPose } from '../core/camera';
import type { CameraFraming, CameraViewState, ViewMode } from '../core/camera';
import { buildCapacityScene } from '../core/capacityScene';
import { buildConstellationScene } from '../core/constellationScene';
import { GeometryBuffer } from '../core/geometry';
import { buildHeartScene } from '../core/heartScene';
import { buildMagicScene } from '../core/magicScene';
import type { GpuEnvironment } from '../gpu/MagicRenderer';
import { MagicRenderer } from '../gpu/MagicRenderer';
import { round, summarize } from './runBenchmark';
import type { TimingSummary } from './runBenchmark';

export interface InteractionSuiteOptions {
  width: number;
  height: number;
  frameLimitDisabled?: boolean;
  onProgress?: (progress: { index: number; total: number; label: string }) => void;
}

export interface InteractionCaseReport {
  id: string;
  label: string;
  scene: 'standard' | 'heart' | 'constellation' | 'capacity';
  mode: ViewMode;
  framing: CameraFraming;
  dynamicRebuild: true;
  width: number;
  height: number;
  frames: number;
  warmupFrames: number;
  totalWallMs: number;
  wallMsPerFrame: number;
  throughputFps: number;
  cpuFrame: TimingSummary;
  cpuBuild: TimingSummary;
  cpuUpload: TimingSummary;
  cpuEncode: TimingSummary;
  headroomAt60Ms: number;
  within60Budget: boolean;
  geometry: {
    lineSegments: number;
    fillTriangles: number;
    planeCountMin?: number;
    planeCountMax?: number;
    holeCountMin?: number;
    holeCountMax?: number;
  };
  viewMotion: {
    zoomMin: number;
    zoomMax: number;
    panAmplitudeX: number;
    panAmplitudeY: number;
    yawOffsetAmplitude: number;
    elevationOffsetAmplitude: number;
    description: string;
  };
}

export interface InteractionSuiteReport {
  schemaVersion: 1;
  kind: 'svg3der-interaction-suite';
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
    mode: 'dynamic-scripted-interaction';
    bloom: true;
    geometryCaching: false;
    phaseCycleFrames: number;
    frameBudgetTargetHz: number;
    frameBudgetMs: number;
    frameLimitFlags: string;
  };
  notes: string[];
  cases: InteractionCaseReport[];
}

interface ViewMotionSpec {
  zoomCenter: number;
  zoomAmplitude: number;
  zoomFrequency: number;
  zoomPhase: number;
  panAmplitudeX: number;
  panAmplitudeY: number;
  panFrequencyX: number;
  panFrequencyY: number;
  panPhaseY: number;
  yawAmplitude: number;
  yawFrequency: number;
  elevationAmplitude: number;
  elevationFrequency: number;
  elevationPhase: number;
}

interface InteractionCaseDefinition {
  id: string;
  label: string;
  scene: 'standard' | 'heart' | 'constellation' | 'capacity';
  mode: ViewMode;
  framing: CameraFraming;
  frames: number;
  warmupFrames: number;
  capacityLines?: number;
  motion: ViewMotionSpec;
}

const TAU = Math.PI * 2;
const PHASE_CYCLE_FRAMES = 96;

const INTERACTION_CASES: InteractionCaseDefinition[] = [
  {
    id: 'heart-2d-dragzoom',
    label: '极坐标心形·弧片段：2D 快速拖动/缩放',
    scene: 'heart',
    mode: '2d',
    framing: 'heart',
    frames: 90,
    warmupFrames: 24,
    motion: {
      zoomCenter: 2.45,
      zoomAmplitude: 1.35,
      zoomFrequency: 1.35,
      zoomPhase: 0.2,
      panAmplitudeX: 0.45,
      panAmplitudeY: 0.32,
      panFrequencyX: 1.8,
      panFrequencyY: 2.2,
      panPhaseY: 0.9,
      yawAmplitude: 0,
      yawFrequency: 1,
      elevationAmplitude: 0,
      elevationFrequency: 1,
      elevationPhase: 0,
    },
  },
  {
    id: 'standard-3d-dragzoom',
    label: '标准魔法阵：3D 快速环绕/拖动/缩放',
    scene: 'standard',
    mode: '3d',
    framing: 'magic',
    frames: 90,
    warmupFrames: 24,
    motion: {
      zoomCenter: 1.45,
      zoomAmplitude: 0.85,
      zoomFrequency: 1.25,
      zoomPhase: 0.3,
      panAmplitudeX: 0.8,
      panAmplitudeY: 0.5,
      panFrequencyX: 2.0,
      panFrequencyY: 2.5,
      panPhaseY: 0.7,
      yawAmplitude: 0.6,
      yawFrequency: 1.3,
      elevationAmplitude: 0.3,
      elevationFrequency: 1.6,
      elevationPhase: 0.4,
    },
  },
  {
    id: 'constellation-3d-dragzoom',
    label: '144 面星座：3D 快速环绕/拖动/缩放',
    scene: 'constellation',
    mode: '3d',
    framing: 'constellation',
    frames: 60,
    warmupFrames: 16,
    motion: {
      zoomCenter: 1.45,
      zoomAmplitude: 0.95,
      zoomFrequency: 1.15,
      zoomPhase: 0.2,
      panAmplitudeX: 1.15,
      panAmplitudeY: 0.45,
      panFrequencyX: 1.55,
      panFrequencyY: 1.9,
      panPhaseY: 0.8,
      yawAmplitude: 0.65,
      yawFrequency: 1.2,
      elevationAmplitude: 0.3,
      elevationFrequency: 1.45,
      elevationPhase: 0.5,
    },
  },
  {
    id: 'capacity-100k-dragzoom',
    label: '10 万线段动态图案：3D 快速拖动/缩放',
    scene: 'capacity',
    mode: '3d',
    framing: 'magic',
    frames: 45,
    warmupFrames: 12,
    capacityLines: 100_000,
    motion: {
      zoomCenter: 1.5,
      zoomAmplitude: 0.95,
      zoomFrequency: 1.3,
      zoomPhase: 0.25,
      panAmplitudeX: 0.65,
      panAmplitudeY: 0.45,
      panFrequencyX: 1.9,
      panFrequencyY: 2.3,
      panPhaseY: 0.8,
      yawAmplitude: 0.55,
      yawFrequency: 1.2,
      elevationAmplitude: 0.25,
      elevationFrequency: 1.5,
      elevationPhase: 0.2,
    },
  },
  {
    id: 'capacity-250k-dragzoom',
    label: '25 万线段动态图案：3D 快速拖动/缩放',
    scene: 'capacity',
    mode: '3d',
    framing: 'magic',
    frames: 24,
    warmupFrames: 8,
    capacityLines: 250_000,
    motion: {
      zoomCenter: 1.5,
      zoomAmplitude: 0.95,
      zoomFrequency: 1.3,
      zoomPhase: 0.25,
      panAmplitudeX: 0.65,
      panAmplitudeY: 0.45,
      panFrequencyX: 1.9,
      panFrequencyY: 2.3,
      panPhaseY: 0.8,
      yawAmplitude: 0.55,
      yawFrequency: 1.2,
      elevationAmplitude: 0.25,
      elevationFrequency: 1.5,
      elevationPhase: 0.2,
    },
  },
];

function viewAtTime(motion: ViewMotionSpec, seconds: number): CameraViewState {
  return {
    zoom:
      motion.zoomCenter +
      motion.zoomAmplitude * Math.sin(TAU * motion.zoomFrequency * seconds + motion.zoomPhase),
    panX: motion.panAmplitudeX * Math.sin(TAU * motion.panFrequencyX * seconds),
    panY:
      motion.panAmplitudeY *
      Math.sin(TAU * motion.panFrequencyY * seconds + motion.panPhaseY),
    yawOffset: motion.yawAmplitude * Math.sin(TAU * motion.yawFrequency * seconds),
    elevationOffset:
      motion.elevationAmplitude *
      Math.sin(TAU * motion.elevationFrequency * seconds + motion.elevationPhase),
  };
}

interface BuiltGeometryStats {
  lineSegments: number;
  fillTriangles: number;
  planeCount?: number;
  holeCount?: number;
}

function buildInteractionGeometry(
  definition: InteractionCaseDefinition,
  builder: GeometryBuffer,
  phase: number,
): BuiltGeometryStats {
  if (definition.scene === 'standard') {
    return buildMagicScene(builder, { preset: 'standard', phase });
  }
  if (definition.scene === 'heart') {
    return buildHeartScene(builder, { phase });
  }
  if (definition.scene === 'constellation') {
    return buildConstellationScene(builder, { phase });
  }
  return buildCapacityScene(builder, {
    targetLines: definition.capacityLines ?? 100_000,
    phase,
  });
}

export async function runInteractionSuite(
  renderer: MagicRenderer,
  options: InteractionSuiteOptions,
): Promise<InteractionSuiteReport> {
  const { width, height } = options;
  const builder = new GeometryBuffer();
  const cases: InteractionCaseReport[] = [];
  const appInfo = window.svg3der ? await window.svg3der.getAppInfo().catch(() => null) : null;
  const memory = (
    performance as Performance & {
      memory?: { usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number };
    }
  ).memory;

  for (let index = 0; index < INTERACTION_CASES.length; index++) {
    const definition = INTERACTION_CASES[index];
    options.onProgress?.({
      index,
      total: INTERACTION_CASES.length,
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
    let lastStats: BuiltGeometryStats = { lineSegments: 0, fillTriangles: 0 };

    const renderFrame = (absoluteFrame: number, measure: boolean): void => {
      const phase = ((absoluteFrame / PHASE_CYCLE_FRAMES) % 1 + 1) % 1;
      let t = performance.now();
      const stats = buildInteractionGeometry(definition, builder, phase);
      const buildMs = performance.now() - t;
      lastStats = stats;
      if (stats.planeCount !== undefined) {
        minPlaneCount = Math.min(minPlaneCount, stats.planeCount);
        maxPlaneCount = Math.max(maxPlaneCount, stats.planeCount);
      }
      if (stats.holeCount !== undefined) {
        minHoleCount = Math.min(minHoleCount, stats.holeCount);
        maxHoleCount = Math.max(maxHoleCount, stats.holeCount);
      }

      t = performance.now();
      renderer.setGeometry(builder);
      const uploadMs = performance.now() - t;

      const encodeStart = performance.now();
      const seconds = absoluteFrame / 60;
      const pose = computeCameraPose(
        definition.mode,
        width,
        height,
        seconds,
        definition.framing,
        viewAtTime(definition.motion, seconds),
      );
      renderer.renderOffscreen(pose.viewProj, {
        width,
        height,
        time: seconds,
        bloom: true,
      });
      const encodeMs = performance.now() - encodeStart;

      if (measure) {
        buildSamples.push(buildMs);
        uploadSamples.push(uploadMs);
        encodeSamples.push(encodeMs);
        frameSamples.push(buildMs + uploadMs + encodeMs);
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
    const motion = definition.motion;

    cases.push({
      id: definition.id,
      label: definition.label,
      scene: definition.scene,
      mode: definition.mode,
      framing: definition.framing,
      dynamicRebuild: true,
      width,
      height,
      frames: definition.frames,
      warmupFrames: definition.warmupFrames,
      totalWallMs: round(totalWallMs),
      wallMsPerFrame: round(wallMsPerFrame),
      throughputFps: round(throughputFps, 1),
      cpuFrame: summarize(frameSamples),
      cpuBuild: summarize(buildSamples),
      cpuUpload: summarize(uploadSamples),
      cpuEncode: summarize(encodeSamples),
      headroomAt60Ms: round(frameBudgetMs - wallMsPerFrame),
      within60Budget: wallMsPerFrame <= frameBudgetMs,
      geometry: {
        lineSegments: lastStats.lineSegments,
        fillTriangles: lastStats.fillTriangles,
        ...(lastStats.planeCount !== undefined
          ? {
              planeCountMin:
                minPlaneCount === Number.POSITIVE_INFINITY ? 0 : minPlaneCount,
              planeCountMax: maxPlaneCount,
              holeCountMin: minHoleCount === Number.POSITIVE_INFINITY ? 0 : minHoleCount,
              holeCountMax: maxHoleCount,
            }
          : {}),
      },
      viewMotion: {
        zoomMin: round(Math.max(0.12, motion.zoomCenter - motion.zoomAmplitude)),
        zoomMax: round(Math.min(24, motion.zoomCenter + motion.zoomAmplitude)),
        panAmplitudeX: motion.panAmplitudeX,
        panAmplitudeY: motion.panAmplitudeY,
        yawOffsetAmplitude: motion.yawAmplitude,
        elevationOffsetAmplitude: motion.elevationAmplitude,
        description:
          definition.mode === '2d'
            ? 'rapid sinusoidal pan and cursor-independent zoom sweep in 2D'
            : 'rapid sinusoidal orbit + camera-plane pan + zoom sweep in 3D',
      },
    });
  }

  return {
    schemaVersion: 1,
    kind: 'svg3der-interaction-suite',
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
      mode: 'dynamic-scripted-interaction',
      bloom: true,
      geometryCaching: false,
      phaseCycleFrames: PHASE_CYCLE_FRAMES,
      frameBudgetTargetHz: 60,
      frameBudgetMs: round(1000 / 60, 3),
      frameLimitFlags: options.frameLimitDisabled
        ? 'Electron frame-rate and vsync switches were applied at startup; offscreen loops are unthrottled regardless.'
        : 'Electron frame-rate switch was not applied; offscreen loops are still unthrottled.',
    },
    notes: [
      'Every frame rebuilds the complete scene from scratch and uploads it; no geometry caching is used in any case.',
      'Camera view changes are scripted at 1.15–2.5 Hz oscillatory pan/zoom/orbit rates to emulate rapid dragging and arbitrary-region zoom.',
      'Heart case uses 2D orthographic view and physically changes its hole/plane count; other cases use 3D perspective.',
      'Offscreen 2560x1600 rendering with bloom; no presentation or vsync cap.',
      'View changes affect the same geometry buffers that are rebuilt every frame; this measures dynamic geometry + interaction rendering cost, not mouse-event dispatch overhead.',
      'totalWallMs includes CPU work, command submission and a final GPU queue drain. CPU fields measure JS-side work only.',
    ],
    cases,
  };
}
