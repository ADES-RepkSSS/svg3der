import type { AppInfo } from '../../shared/ipc';
import { computeCameraPose } from '../core/camera';
import type { ViewMode } from '../core/camera';
import { FILL_FLOAT_STRIDE, GeometryBuffer } from '../core/geometry';
import { buildMagicScene } from '../core/magicScene';
import type { ScenePreset } from '../core/magicScene';
import type { GpuEnvironment } from '../gpu/MagicRenderer';
import { MagicRenderer } from '../gpu/MagicRenderer';

export interface BenchmarkProgress {
  index: number;
  total: number;
  label: string;
  stage: 'offscreen' | 'presented';
}

export interface BenchmarkOptions {
  width: number;
  height: number;
  frameLimitDisabled?: boolean;
  onProgress?: (progress: BenchmarkProgress) => void;
}

export interface TimingSummary {
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
}

export interface BenchmarkCaseReport {
  id: string;
  label: string;
  preset: ScenePreset;
  mode: ViewMode;
  bloom: boolean;
  topologyRebuild: boolean;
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
  geometry: {
    lineSegments: number;
    fillTriangles: number;
    fillVertices: number;
  };
  drawCalls: number;
  headroomAt60Ms: number;
}

export interface PresentedCaseReport {
  id: string;
  label: string;
  preset: ScenePreset;
  mode: ViewMode;
  bloom: boolean;
  topologyRebuild: boolean;
  canvasWidth: number;
  canvasHeight: number;
  windowCssWidth: number;
  windowCssHeight: number;
  frames: number;
  durationMs: number;
  averageFps: number;
  drainInclusiveFps: number;
  p50FrameMs: number;
  p95FrameMs: number;
  p99FrameMs: number;
  low1PercentFps: number;
  geometry: {
    lineSegments: number;
    fillTriangles: number;
  };
}

export interface BenchmarkReport {
  schemaVersion: 1;
  kind: 'svg3der-render-benchmark';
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
  target: {
    width: number;
    height: number;
    refreshTargetHz: 60;
    frameBudgetMs: number;
  };
  measurement: {
    mode: string;
    presentation: string;
    warmupNote: string;
    totalWallNote: string;
    source: string;
    frameLimitFlags: string;
  };
  cases: BenchmarkCaseReport[];
  presented: {
    note: string;
    canvas: { width: number; height: number };
    rafBaseline: {
      note: string;
      frames: number;
      durationMs: number;
      averageFps: number;
      p50FrameMs: number;
      p95FrameMs: number;
      p99FrameMs: number;
    };
    cases: PresentedCaseReport[];
  };
}

interface CaseDefinition {
  id: string;
  label: string;
  preset: ScenePreset;
  mode: ViewMode;
  bloom: boolean;
  topologyRebuild: boolean;
  frames: number;
  warmupFrames: number;
}

interface PresentedCaseDefinition {
  id: string;
  label: string;
  preset: ScenePreset;
  mode: ViewMode;
  bloom: boolean;
  topologyRebuild: boolean;
  durationMs: number;
  warmupFrames: number;
}

const CASES: CaseDefinition[] = [
  {
    id: '3d-orbit-bloom',
    label: '3D 环绕 · 辉光',
    preset: 'standard',
    mode: '3d',
    bloom: true,
    topologyRebuild: false,
    frames: 180,
    warmupFrames: 24,
  },
  {
    id: '3d-orbit-no-bloom',
    label: '3D 环绕 · 关闭辉光',
    preset: 'standard',
    mode: '3d',
    bloom: false,
    topologyRebuild: false,
    frames: 180,
    warmupFrames: 24,
  },
  {
    id: '3d-topology-bloom',
    label: '3D 拓扑重构 · 辉光',
    preset: 'standard',
    mode: '3d',
    bloom: true,
    topologyRebuild: true,
    frames: 120,
    warmupFrames: 24,
  },
  {
    id: '2d-plan-no-bloom',
    label: '2D 平面 · 关闭辉光',
    preset: 'standard',
    mode: '2d',
    bloom: false,
    topologyRebuild: false,
    frames: 180,
    warmupFrames: 24,
  },
  {
    id: 'stress-3d-orbit-bloom',
    label: '压力场景 · 3D 环绕 · 辉光',
    preset: 'stress',
    mode: '3d',
    bloom: true,
    topologyRebuild: false,
    frames: 120,
    warmupFrames: 24,
  },
  {
    id: 'stress-3d-topology-bloom',
    label: '压力场景 · 拓扑重构 · 辉光',
    preset: 'stress',
    mode: '3d',
    bloom: true,
    topologyRebuild: true,
    frames: 90,
    warmupFrames: 16,
  },
];

const PRESENTED_CASES: PresentedCaseDefinition[] = [
  {
    id: 'presented-3d-orbit-bloom',
    label: '画布路径 3D 环绕 · 辉光',
    preset: 'standard',
    mode: '3d',
    bloom: true,
    topologyRebuild: false,
    durationMs: 2600,
    warmupFrames: 30,
  },
  {
    id: 'presented-3d-topology-bloom',
    label: '画布路径 3D 拓扑重构 · 辉光',
    preset: 'standard',
    mode: '3d',
    bloom: true,
    topologyRebuild: true,
    durationMs: 2200,
    warmupFrames: 24,
  },
  {
    id: 'presented-2d-plan-no-bloom',
    label: '画布路径 2D 平面 · 关闭辉光',
    preset: 'standard',
    mode: '2d',
    bloom: false,
    topologyRebuild: false,
    durationMs: 2200,
    warmupFrames: 24,
  },
];

export function round(value: number, digits = 3): number {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

export function summarize(values: number[]): TimingSummary {
  if (values.length === 0) {
    return { avgMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const at = (fraction: number): number => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))];
  const avg = values.reduce((sum, value) => sum + value, 0) / values.length;
  return {
    avgMs: round(avg),
    p50Ms: round(at(0.5)),
    p95Ms: round(at(0.95)),
    p99Ms: round(at(0.99)),
    maxMs: round(sorted[sorted.length - 1]),
  };
}

async function runCase(
  renderer: MagicRenderer,
  builder: GeometryBuffer,
  definition: CaseDefinition,
  options: BenchmarkOptions,
): Promise<BenchmarkCaseReport> {
  const { width, height } = options;
  const { preset, mode, bloom, topologyRebuild } = definition;
  let staticGeometryReady = false;

  if (!topologyRebuild) {
    buildMagicScene(builder, { preset, phase: 0.16 });
    renderer.setGeometry(builder);
    staticGeometryReady = true;
  }

  const renderWarmupFrame = (absoluteFrame: number): void => {
    if (topologyRebuild) {
      const phase = ((absoluteFrame % 431) / 431) % 1;
      buildMagicScene(builder, { preset, phase });
      renderer.setGeometry(builder);
    }
    const time = absoluteFrame / 60;
    const pose = computeCameraPose(mode, width, height, time);
    renderer.renderOffscreen(pose.viewProj, {
      width,
      height,
      time,
      bloom,
    });
  };

  for (let i = 0; i < definition.warmupFrames; i++) {
    renderWarmupFrame(i);
  }
  await renderer.waitForGpu();

  const buildSamples: number[] = [];
  const uploadSamples: number[] = [];
  const encodeSamples: number[] = [];
  const frameSamples: number[] = [];
  const totalFrames = definition.frames;
  const start = performance.now();

  for (let i = 0; i < totalFrames; i++) {
    const absoluteFrame = definition.warmupFrames + i;
    let geometryMs = 0;
    let uploadMs = 0;

    if (topologyRebuild) {
      const phase = ((absoluteFrame % 431) / 431) % 1;
      let t = performance.now();
      buildMagicScene(builder, { preset, phase });
      geometryMs = performance.now() - t;

      t = performance.now();
      renderer.setGeometry(builder);
      uploadMs = performance.now() - t;
    } else if (!staticGeometryReady) {
      let t = performance.now();
      buildMagicScene(builder, { preset, phase: 0.16 });
      geometryMs = performance.now() - t;
      t = performance.now();
      renderer.setGeometry(builder);
      uploadMs = performance.now() - t;
      staticGeometryReady = true;
    }

    const encodeStart = performance.now();
    const time = absoluteFrame / 60;
    const pose = computeCameraPose(mode, width, height, time);
    renderer.renderOffscreen(pose.viewProj, {
      width,
      height,
      time,
      bloom,
    });
    const encodeMs = performance.now() - encodeStart;

    if (topologyRebuild) {
      buildSamples.push(geometryMs);
      uploadSamples.push(uploadMs);
    }
    encodeSamples.push(encodeMs);
    frameSamples.push(geometryMs + uploadMs + encodeMs);
  }

  await renderer.waitForGpu();
  const totalWallMs = performance.now() - start;
  const wallMsPerFrame = totalWallMs / totalFrames;
  const throughputFps = 1000 / wallMsPerFrame;
  const approxDrawCalls = bloom ? 12 : 3;

  return {
    id: definition.id,
    label: definition.label,
    preset,
    mode,
    bloom,
    topologyRebuild,
    width,
    height,
    frames: totalFrames,
    warmupFrames: definition.warmupFrames,
    totalWallMs: round(totalWallMs),
    wallMsPerFrame: round(wallMsPerFrame),
    throughputFps: round(throughputFps, 1),
    cpuFrame: summarize(frameSamples),
    cpuBuild: topologyRebuild ? summarize(buildSamples) : null,
    cpuUpload: topologyRebuild ? summarize(uploadSamples) : null,
    cpuEncode: summarize(encodeSamples),
    geometry: {
      lineSegments: builder.lineSegmentCount,
      fillTriangles: builder.fillTriangleCount,
      fillVertices: builder.fillFloatCount / FILL_FLOAT_STRIDE,
    },
    drawCalls: approxDrawCalls,
    headroomAt60Ms: round(1000 / 60 - wallMsPerFrame),
  };
}

async function measurePresentedCase(
  renderer: MagicRenderer,
  builder: GeometryBuffer,
  definition: PresentedCaseDefinition,
): Promise<PresentedCaseReport> {
  const canvasSize = renderer.getPresentedSize();
  if (!canvasSize) {
    throw new Error('Presented benchmark requires a canvas-backed renderer.');
  }
  const width = canvasSize.width;
  const height = canvasSize.height;
  if (width <= 0 || height <= 0) {
    throw new Error('The canvas has no drawable size for the presented benchmark.');
  }

  if (!definition.topologyRebuild) {
    buildMagicScene(builder, { preset: definition.preset, phase: 0.16 });
    renderer.setGeometry(builder);
  }

  const renderOne = (seconds: number): void => {
    if (definition.topologyRebuild) {
      const phase = (((seconds * 0.17) % 1) + 1) % 1;
      buildMagicScene(builder, { preset: definition.preset, phase });
      renderer.setGeometry(builder);
    }
    const pose = computeCameraPose(definition.mode, width, height, seconds);
    renderer.renderToCanvas(pose.viewProj, {
      time: seconds,
      bloom: definition.bloom,
    });
  };

  // Warm the presentation path: canvas target allocation, first-use pipelines,
  // and the browser compositor.
  await new Promise<void>((resolve) => {
    let count = 0;
    const step = (): void => {
      renderOne(count / 60);
      count += 1;
      if (count >= definition.warmupFrames) resolve();
      else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  await renderer.waitForGpu();

  const intervals: number[] = [];
  const measuredStart = performance.now();
  await new Promise<void>((resolve) => {
    let previousTimestamp = 0;
    const step = (timestamp: number): void => {
      if (previousTimestamp > 0) {
        intervals.push(timestamp - previousTimestamp);
      }
      previousTimestamp = timestamp;
      const elapsedSeconds = (performance.now() - measuredStart) / 1000;
      renderOne(elapsedSeconds);
      if (
        performance.now() - measuredStart >= definition.durationMs &&
        intervals.length >= 30
      ) {
        resolve();
      } else {
        requestAnimationFrame(step);
      }
    };
    requestAnimationFrame(step);
  });
  await renderer.waitForGpu();
  const drainedElapsedMs = performance.now() - measuredStart;

  const frameSummary = summarize(intervals);
  const durationMs = intervals.reduce((sum, value) => sum + value, 0);
  const averageFps = durationMs > 0 ? (intervals.length * 1000) / durationMs : 0;
  return {
    id: definition.id,
    label: definition.label,
    preset: definition.preset,
    mode: definition.mode,
    bloom: definition.bloom,
    topologyRebuild: definition.topologyRebuild,
    canvasWidth: width,
    canvasHeight: height,
    windowCssWidth: window.innerWidth,
    windowCssHeight: window.innerHeight,
    frames: intervals.length,
    durationMs: round(durationMs, 1),
    averageFps: round(averageFps, 1),
    drainInclusiveFps: round(
      drainedElapsedMs > 0 ? (intervals.length * 1000) / drainedElapsedMs : 0,
      1,
    ),
    p50FrameMs: frameSummary.p50Ms,
    p95FrameMs: frameSummary.p95Ms,
    p99FrameMs: frameSummary.p99Ms,
    low1PercentFps: frameSummary.p99Ms > 0 ? round(1000 / frameSummary.p99Ms, 1) : 0,
    geometry: {
      lineSegments: builder.lineSegmentCount,
      fillTriangles: builder.fillTriangleCount,
    },
  };
}

async function measureRafBaseline(durationMs = 1500): Promise<BenchmarkReport['presented']['rafBaseline']> {
  const intervals: number[] = [];
  const start = performance.now();
  await new Promise<void>((resolve) => {
    let previousTimestamp = 0;
    const step = (timestamp: number): void => {
      if (previousTimestamp > 0) intervals.push(timestamp - previousTimestamp);
      previousTimestamp = timestamp;
      if (performance.now() - start >= durationMs && intervals.length >= 30) {
        resolve();
      } else {
        requestAnimationFrame(step);
      }
    };
    requestAnimationFrame(step);
  });
  const summary = summarize(intervals);
  const totalMs = intervals.reduce((sum, value) => sum + value, 0);
  return {
    note: 'Idle requestAnimationFrame callback cadence with no scene rendering. Chromium may idle-throttle an idle callback loop even when frame-limit switches are active, so use this as a diagnostic only; loaded canvas-path and offscreen cases are the headroom figures.',
    frames: intervals.length,
    durationMs: round(totalMs, 1),
    averageFps: totalMs > 0 ? round((intervals.length * 1000) / totalMs, 1) : 0,
    p50FrameMs: summary.p50Ms,
    p95FrameMs: summary.p95Ms,
    p99FrameMs: summary.p99Ms,
  };
}

export async function runBenchmark(
  renderer: MagicRenderer,
  options: BenchmarkOptions,
): Promise<BenchmarkReport> {
  const builders: Record<ScenePreset, GeometryBuffer> = {
    standard: new GeometryBuffer(),
    stress: new GeometryBuffer(),
  };
  const cases: BenchmarkCaseReport[] = [];
  const presentedCases: PresentedCaseReport[] = [];
  const totalSteps = CASES.length + PRESENTED_CASES.length;
  const appInfo = window.svg3der ? await window.svg3der.getAppInfo().catch(() => null) : null;
  const memory = (
    performance as Performance & {
      memory?: { usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number };
    }
  ).memory;

  for (let index = 0; index < CASES.length; index++) {
    const definition = CASES[index];
    options.onProgress?.({
      index,
      total: totalSteps,
      label: definition.label,
      stage: 'offscreen',
    });
    const result = await runCase(renderer, builders[definition.preset], definition, options);
    cases.push(result);
  }

  for (let index = 0; index < PRESENTED_CASES.length; index++) {
    const definition = PRESENTED_CASES[index];
    options.onProgress?.({
      index: CASES.length + index,
      total: totalSteps,
      label: definition.label,
      stage: 'presented',
    });
    const result = await measurePresentedCase(
      renderer,
      builders[definition.preset],
      definition,
    );
    presentedCases.push(result);
  }

  const presentedSize = renderer.getPresentedSize() ?? { width: 0, height: 0 };
  const rafBaseline = await measureRafBaseline();

  return {
    schemaVersion: 1,
    kind: 'svg3der-render-benchmark',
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
    target: {
      width: options.width,
      height: options.height,
      refreshTargetHz: 60,
      frameBudgetMs: round(1000 / 60, 3),
    },
    measurement: {
      mode: 'offscreen-throughput',
      presentation: 'not presented; no vsync or refresh cap',
      warmupNote: 'Warm-up frames are drained before timing starts.',
      totalWallNote:
        'totalWallMs includes the measured loop, command submission, and a final GPU queue drain. CPU fields measure JS-side work; GPU execution is captured by totalWallMs.',
      source: 'geometry rebuilt on the CPU or cached before the loop as specified per case',
      frameLimitFlags: options.frameLimitDisabled
        ? 'Electron frame-rate and vsync switches were applied at startup; on-screen cases still depend on the host display/compositor cadence.'
        : 'Electron frame-rate switch was not applied; on-screen cases are subject to the normal vsync/display cadence.',
    },
    cases,
    presented: {
      note: 'Presentation cases use requestAnimationFrame and include canvas presentation; with the frame-limit switches active, averageFps reflects unconstrained rAF callback cadence and can run ahead of the GPU. drainInclusiveFps divides submitted frames by elapsed time including the final GPU queue drain and is the safer canvas-path throughput figure. Offscreen cases remain the primary unconstrained ceiling.',
      canvas: { width: presentedSize.width, height: presentedSize.height },
      rafBaseline,
      cases: presentedCases,
    },
  };
}
