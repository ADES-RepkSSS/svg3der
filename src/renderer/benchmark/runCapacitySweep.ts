import type { AppInfo } from '../../shared/ipc';
import { computeCameraPose } from '../core/camera';
import { buildCapacityScene } from '../core/capacityScene';
import { GeometryBuffer } from '../core/geometry';
import type { GpuEnvironment } from '../gpu/MagicRenderer';
import { MagicRenderer } from '../gpu/MagicRenderer';
import { round, summarize } from './runBenchmark';
import type { TimingSummary } from './runBenchmark';

export interface CapacitySweepOptions {
  width: number;
  height: number;
  targets?: number[];
  frames?: number;
  warmupFrames?: number;
  frameLimitDisabled?: boolean;
  onProgress?: (progress: { index: number; total: number; targetLines: number }) => void;
}

export interface CapacityCaseReport {
  id: string;
  targetLines: number;
  actualLineInstances: number;
  fillTriangles: number;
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
}

export interface CapacitySweepReport {
  schemaVersion: 1;
  kind: 'svg3der-capacity-sweep';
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
    dynamicRebuild: true;
    phaseCycleFrames: number;
    frameBudgetTargetHz: number;
    frameBudgetMs: number;
    frameLimitFlags: string;
    targets: number[];
  };
  notes: string[];
  cases: CapacityCaseReport[];
}

const DEFAULT_TARGETS = [
  25_000,
  50_000,
  100_000,
  200_000,
  250_000,
  300_000,
  400_000,
  800_000,
];
const DEFAULT_FRAMES = 40;
const DEFAULT_WARMUP_FRAMES = 6;
const PHASE_CYCLE_FRAMES = 120;

export async function runCapacitySweep(
  renderer: MagicRenderer,
  options: CapacitySweepOptions,
): Promise<CapacitySweepReport> {
  const targets = options.targets ?? DEFAULT_TARGETS;
  const frames = options.frames ?? DEFAULT_FRAMES;
  const warmupFrames = options.warmupFrames ?? DEFAULT_WARMUP_FRAMES;
  const { width, height } = options;
  const builder = new GeometryBuffer();
  const cases: CapacityCaseReport[] = [];
  const appInfo = window.svg3der ? await window.svg3der.getAppInfo().catch(() => null) : null;
  const memory = (
    performance as Performance & {
      memory?: { usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number };
    }
  ).memory;

  for (let index = 0; index < targets.length; index++) {
    const targetLines = targets[index];
    options.onProgress?.({ index, total: targets.length, targetLines });

    const buildSamples: number[] = [];
    const uploadSamples: number[] = [];
    const encodeSamples: number[] = [];
    const frameSamples: number[] = [];

    const renderFrame = (absoluteFrame: number, measure: boolean): void => {
      const phase = ((absoluteFrame / PHASE_CYCLE_FRAMES) % 1 + 1) % 1;
      let t = performance.now();
      buildCapacityScene(builder, { targetLines, phase });
      const buildMs = performance.now() - t;

      t = performance.now();
      renderer.setGeometry(builder);
      const uploadMs = performance.now() - t;

      const encodeStart = performance.now();
      const time = absoluteFrame / 60;
      const pose = computeCameraPose('3d', width, height, time);
      renderer.renderOffscreen(pose.viewProj, {
        width,
        height,
        time,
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

    for (let i = 0; i < warmupFrames; i++) {
      renderFrame(i, false);
    }
    await renderer.waitForGpu();

    const measuredStart = performance.now();
    for (let i = 0; i < frames; i++) {
      renderFrame(warmupFrames + i, true);
    }
    await renderer.waitForGpu();
    const totalWallMs = performance.now() - measuredStart;
    const wallMsPerFrame = totalWallMs / frames;
    const throughputFps = 1000 / wallMsPerFrame;
    const frameBudgetMs = 1000 / 60;

    cases.push({
      id: `capacity-${targetLines}`,
      targetLines,
      actualLineInstances: builder.lineSegmentCount,
      fillTriangles: builder.fillTriangleCount,
      width,
      height,
      frames,
      warmupFrames,
      totalWallMs: round(totalWallMs),
      wallMsPerFrame: round(wallMsPerFrame),
      throughputFps: round(throughputFps, 1),
      cpuFrame: summarize(frameSamples),
      cpuBuild: summarize(buildSamples),
      cpuUpload: summarize(uploadSamples),
      cpuEncode: summarize(encodeSamples),
      headroomAt60Ms: round(frameBudgetMs - wallMsPerFrame),
      within60Budget: wallMsPerFrame <= frameBudgetMs,
    });
  }

  return {
    schemaVersion: 1,
    kind: 'svg3der-capacity-sweep',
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
      dynamicRebuild: true,
      phaseCycleFrames: PHASE_CYCLE_FRAMES,
      frameBudgetTargetHz: 60,
      frameBudgetMs: round(1000 / 60, 3),
      frameLimitFlags: options.frameLimitDisabled
        ? 'Electron frame-rate and vsync switches were applied at startup; offscreen loops are unthrottled regardless.'
        : 'Electron frame-rate switch was not applied; offscreen loops are still unthrottled.',
      targets,
    },
    notes: [
      'Offscreen render at 2560x1600 with bloom enabled; no presentation and no vsync/refresh cap.',
      'Every frame rebuilds the complete capacity sigil on the CPU and uploads it before rendering.',
      'The 3D camera also moves slowly; geometry regeneration is the dominant animation.',
      'Every ring, chord and spiral endpoint is phase-dependent; the phase advances by 1/120 of a full cycle per frame.',
      'totalWallMs includes CPU work, command submission and a final GPU queue drain. CPU fields measure JS-side work only.',
      'These are upper-bound throughput numbers, not a promise of on-screen presentation above the display refresh rate.',
    ],
    cases,
  };
}
