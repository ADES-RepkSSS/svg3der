import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppInfo } from '../shared/ipc';
import { runCapacitySweep } from './benchmark/runCapacitySweep';
import { runInteractionSuite } from './benchmark/runInteractionSuite';
import { runBenchmark } from './benchmark/runBenchmark';
import type { BenchmarkReport } from './benchmark/runBenchmark';
import { runSceneSamples } from './benchmark/runSceneSamples';
import { computeCameraPose, createDefaultCameraView, getCameraFraming } from './core/camera';
import type { CameraViewState, ViewMode } from './core/camera';
import { GeometryBuffer } from './core/geometry';
import {
  SCENE_OPTIONS,
  buildPreviewScene,
  isSceneChoice,
  sceneFraming,
} from './core/scenes';
import type { SceneChoice } from './core/scenes';
import { MagicRenderer } from './gpu/MagicRenderer';
import type { GpuEnvironment } from './gpu/MagicRenderer';

interface LiveStats {
  fps: number;
  cpuMs: number;
  lineSegments: number;
  fillTriangles: number;
  resolution: string;
}

const EMPTY_LIVE: LiveStats = {
  fps: 0,
  cpuMs: 0,
  lineSegments: 0,
  fillTriangles: 0,
  resolution: '—',
};

function describeGpu(gpu: GpuEnvironment | null): string {
  if (!gpu) return '正在协商 WebGPU 适配器…';
  const description = gpu.description !== 'unknown' ? gpu.description : '';
  const device = gpu.device !== 'unknown' ? gpu.device : '';
  return description || device || `${gpu.vendor} · ${gpu.architecture}`;
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat('en-US').format(Math.round(value));
}

export default function App() {
  const query = useMemo(() => new URLSearchParams(window.location.search), []);
  const autoBenchmark = query.get('benchmark') === '1';
  const capacityMode = query.get('capacity') === '1';
  const samplesMode = query.get('samples') === '1';
  const interactionMode = query.get('interaction') === '1';
  const still = query.get('still') === '1';
  const frameLimitDisabled = query.get('uncapped') === '1';

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<MagicRenderer | null>(null);
  const builderRef = useRef<GeometryBuffer | null>(null);
  if (!builderRef.current) builderRef.current = new GeometryBuffer();
  const benchmarkModeRef = useRef(false);
  const geometryDirtyRef = useRef(true);
  const reuploadRef = useRef(true);
  const autoStartedRef = useRef(false);
  const viewRef = useRef<CameraViewState>(createDefaultCameraView());

  const [engineReady, setEngineReady] = useState(false);
  const [fatalError, setFatalError] = useState<string | null>(null);
  const [gpu, setGpu] = useState<GpuEnvironment | null>(null);
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [live, setLive] = useState<LiveStats>(EMPTY_LIVE);

  const [mode, setMode] = useState<ViewMode>('3d');
  const [bloom, setBloom] = useState(true);
  const [topology, setTopology] = useState(false);
  const [scene, setScene] = useState<SceneChoice>(() => {
    const requested = query.get('scene');
    return isSceneChoice(requested) ? requested : 'standard';
  });
  const settingsRef = useRef({ mode, bloom, topology, scene });

  const [benchmarking, setBenchmarking] = useState(false);
  const [benchProgress, setBenchProgress] = useState('');
  const [report, setReport] = useState<BenchmarkReport | null>(null);
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const [benchmarkError, setBenchmarkError] = useState<string | null>(null);

  useEffect(() => {
    settingsRef.current = { mode, bloom, topology, scene };
  }, [mode, bloom, topology, scene]);

  const runBenchmarkFlow = useCallback(async (auto: boolean): Promise<void> => {
    const renderer = rendererRef.current;
    if (!renderer || benchmarkModeRef.current) return;
    benchmarkModeRef.current = true;
    setBenchmarking(true);
    setBenchmarkError(null);
    setBenchProgress('准备 WebGPU 离屏渲染…');
    // Let the overlay paint before the synchronous benchmark chunks start.
    await new Promise<void>((resolve) => window.setTimeout(resolve, 90));
    const canvas = canvasRef.current;
    if (canvas) {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.max(1, Math.floor((canvas.clientWidth || window.innerWidth) * dpr));
      const height = Math.max(1, Math.floor((canvas.clientHeight || window.innerHeight) * dpr));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
    }

    try {
      const nextReport = await runBenchmark(renderer, {
        width: 2560,
        height: 1600,
        frameLimitDisabled,
        onProgress: (progress) => {
          if (progress.index < progress.total) {
            setBenchProgress(`${progress.index + 1}/${progress.total} · ${progress.label}`);
          } else {
            setBenchProgress(`${progress.total}/${progress.total} 完成 · ${progress.label}`);
          }
        },
      });
      setReport(nextReport);
      if (window.svg3der) {
        const saved = await window.svg3der.saveBenchmark(JSON.stringify(nextReport));
        setSavedPath(saved.path);
      } else {
        console.log(JSON.stringify(nextReport, null, 2));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('BENCHMARK_FAILED', message);
      setBenchmarkError(message);
    } finally {
      if (auto && window.svg3der) {
        // Keep the live loop paused; the process is about to exit.
        window.setTimeout(() => window.svg3der?.quit(), 240);
      } else {
        benchmarkModeRef.current = false;
        geometryDirtyRef.current = true;
        reuploadRef.current = true;
        setBenchmarking(false);
        setBenchProgress('');
      }
    }
  }, [frameLimitDisabled]);

  const runCapacityFlow = useCallback(async (auto: boolean): Promise<void> => {
    const renderer = rendererRef.current;
    if (!renderer || benchmarkModeRef.current) return;
    benchmarkModeRef.current = true;
    setBenchmarking(true);
    setBenchmarkError(null);
    setBenchProgress('准备容量扫描 · 动态高密度图案…');
    await new Promise<void>((resolve) => window.setTimeout(resolve, 90));
    const canvas = canvasRef.current;
    if (canvas) {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.max(1, Math.floor((canvas.clientWidth || window.innerWidth) * dpr));
      const height = Math.max(1, Math.floor((canvas.clientHeight || window.innerHeight) * dpr));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
    }

    try {
      const capacityReport = await runCapacitySweep(renderer, {
        width: 2560,
        height: 1600,
        frameLimitDisabled,
        onProgress: (progress) => {
          setBenchProgress(
            `容量 ${progress.index + 1}/${progress.total} · ${formatNumber(progress.targetLines)} 线段`,
          );
        },
      });
      if (window.svg3der) {
        const saved = await window.svg3der.saveBenchmark(JSON.stringify(capacityReport));
        console.log(`CAPACITY_SAVED ${saved.path}`);
      } else {
        console.log(JSON.stringify(capacityReport, null, 2));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('CAPACITY_FAILED', message);
      setBenchmarkError(message);
    } finally {
      if (auto && window.svg3der) {
        // Keep the live loop paused; the process is about to exit.
        window.setTimeout(() => window.svg3der?.quit(), 240);
      } else {
        benchmarkModeRef.current = false;
        geometryDirtyRef.current = true;
        reuploadRef.current = true;
        setBenchmarking(false);
        setBenchProgress('');
      }
    }
  }, [frameLimitDisabled]);

  const runSamplesFlow = useCallback(async (auto: boolean): Promise<void> => {
    const renderer = rendererRef.current;
    if (!renderer || benchmarkModeRef.current) return;
    benchmarkModeRef.current = true;
    setBenchmarking(true);
    setBenchmarkError(null);
    setBenchProgress('准备新增样例测试 · 极坐标/弧片段/曲面联动…');
    await new Promise<void>((resolve) => window.setTimeout(resolve, 90));

    try {
      const samplesReport = await runSceneSamples(renderer, {
        width: 2560,
        height: 1600,
        frameLimitDisabled,
        onProgress: (progress) => {
          setBenchProgress(`样例 ${progress.index + 1}/${progress.total} · ${progress.label}`);
        },
      });
      if (window.svg3der) {
        const saved = await window.svg3der.saveBenchmark(JSON.stringify(samplesReport));
        console.log(`SAMPLES_SAVED ${saved.path}`);
      } else {
        console.log(JSON.stringify(samplesReport, null, 2));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('SAMPLES_FAILED', message);
      setBenchmarkError(message);
    } finally {
      if (auto && window.svg3der) {
        window.setTimeout(() => window.svg3der?.quit(), 240);
      } else {
        benchmarkModeRef.current = false;
        geometryDirtyRef.current = true;
        reuploadRef.current = true;
        setBenchmarking(false);
        setBenchProgress('');
      }
    }
  }, [frameLimitDisabled]);

  const runInteractionFlow = useCallback(async (auto: boolean): Promise<void> => {
    const renderer = rendererRef.current;
    if (!renderer || benchmarkModeRef.current) return;
    benchmarkModeRef.current = true;
    setBenchmarking(true);
    setBenchmarkError(null);
    setBenchProgress('准备快速拖动/缩放测试 · 全动态重建…');
    await new Promise<void>((resolve) => window.setTimeout(resolve, 90));

    try {
      const interactionReport = await runInteractionSuite(renderer, {
        width: 2560,
        height: 1600,
        frameLimitDisabled,
        onProgress: (progress) => {
          setBenchProgress(`交互 ${progress.index + 1}/${progress.total} · ${progress.label}`);
        },
      });
      if (window.svg3der) {
        const saved = await window.svg3der.saveBenchmark(JSON.stringify(interactionReport));
        console.log(`INTERACTION_SAVED ${saved.path}`);
      } else {
        console.log(JSON.stringify(interactionReport, null, 2));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('INTERACTION_FAILED', message);
      setBenchmarkError(message);
    } finally {
      if (auto && window.svg3der) {
        window.setTimeout(() => window.svg3der?.quit(), 240);
      } else {
        benchmarkModeRef.current = false;
        geometryDirtyRef.current = true;
        reuploadRef.current = true;
        setBenchmarking(false);
        setBenchProgress('');
      }
    }
  }, [frameLimitDisabled]);

  useEffect(() => {
    let cancelled = false;
    let rafId = 0;
    const canvas = canvasRef.current;
    const builder = builderRef.current;
    if (!canvas || !builder) return;

    const boot = async (): Promise<void> => {
      try {
        const renderer = await MagicRenderer.create(canvas);
        if (cancelled) {
          renderer.device.destroy();
          return;
        }
        rendererRef.current = renderer;
        setGpu(renderer.environment);
        console.log(
          `WebGPU adapter: ${renderer.environment.description} | ${renderer.environment.vendor} | ${renderer.environment.architecture}`,
        );
        if (window.svg3der) {
          window.svg3der
            .getAppInfo()
            .then((info) => {
              if (!cancelled) setAppInfo(info);
            })
            .catch(() => undefined);
        }

        let startTime = performance.now();
        let windowStart = startTime;
        let framesInWindow = 0;
        let cpuAccum = 0;
        let topologyWasActive = false;
        let lastStaticScene: SceneChoice | null = null;
        let lastViewScene: SceneChoice | null = null;
        let lastViewMode: ViewMode | null = null;

        const loop = (now: number): void => {
          rafId = requestAnimationFrame(loop);
          if (cancelled || benchmarkModeRef.current) return;

          const settings = settingsRef.current;
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          const cssWidth = canvas.clientWidth || window.innerWidth;
          const cssHeight = canvas.clientHeight || window.innerHeight;
          const wantedWidth = Math.max(1, Math.floor(cssWidth * dpr));
          const wantedHeight = Math.max(1, Math.floor(cssHeight * dpr));
          if (canvas.width !== wantedWidth || canvas.height !== wantedHeight) {
            canvas.width = wantedWidth;
            canvas.height = wantedHeight;
            windowStart = now;
            framesInWindow = 0;
            cpuAccum = 0;
          }

          const time = still ? 0.88 : (now - startTime) / 1000;
          const frameStart = performance.now();
          let built = false;

          if (settings.topology) {
            const phase = (((time * 0.17) % 1) + 1) % 1;
            buildPreviewScene(settings.scene, builder, phase);
            built = true;
            topologyWasActive = true;
          } else if (
            topologyWasActive ||
            geometryDirtyRef.current ||
            lastStaticScene !== settings.scene
          ) {
            buildPreviewScene(settings.scene, builder, 0.16);
            built = true;
            topologyWasActive = false;
            lastStaticScene = settings.scene;
            geometryDirtyRef.current = false;
          }

          if (built || reuploadRef.current) {
            renderer.setGeometry(builder);
            reuploadRef.current = false;
          }

          if (lastViewScene !== settings.scene || lastViewMode !== settings.mode) {
            viewRef.current = createDefaultCameraView();
            lastViewScene = settings.scene;
            lastViewMode = settings.mode;
          }

          const pose = computeCameraPose(
            settings.mode,
            canvas.width,
            canvas.height,
            time,
            sceneFraming(settings.scene),
            viewRef.current,
          );
          renderer.renderToCanvas(pose.viewProj, {
            time,
            bloom: settings.bloom,
          });
          const frameMs = performance.now() - frameStart;

          framesInWindow += 1;
          cpuAccum += frameMs;
          if (now - windowStart > 1500) {
            // We just resumed after a benchmark or a background pause.
            windowStart = now;
            framesInWindow = 0;
            cpuAccum = 0;
          } else if (now - windowStart >= 500) {
            const elapsed = now - windowStart;
            setLive({
              fps: (framesInWindow * 1000) / elapsed,
              cpuMs: framesInWindow > 0 ? cpuAccum / framesInWindow : 0,
              lineSegments: builder.lineSegmentCount,
              fillTriangles: builder.fillTriangleCount,
              resolution: `${canvas.width}×${canvas.height}`,
            });
            windowStart = now;
            framesInWindow = 0;
            cpuAccum = 0;
          }
        };

        if (!autoBenchmark) {
          rafId = requestAnimationFrame(loop);
          startTime = performance.now();
        }
        // Auto-benchmark runs keep the live loop off so they measure the
        // renderer without a competing, possibly uncapped rAF loop.
        setEngineReady(true);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error('WEBGPU_INIT_FAILED', message);
        if (!cancelled) setFatalError(message);
        if (autoBenchmark) {
          window.setTimeout(() => window.svg3der?.quit(), 1000);
        }
      }
    };

    void boot();
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      rendererRef.current?.device.destroy();
      rendererRef.current = null;
    };
  }, [autoBenchmark, still]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let dragMode: 'none' | 'pan' | 'orbit' = 'none';
    let pointerId = -1;
    let lastX = 0;
    let lastY = 0;

    const clampedZoom = (value: number): number => Math.min(24, Math.max(0.12, value));

    const onPointerDown = (event: PointerEvent): void => {
      if (event.button > 2) return;
      const settings = settingsRef.current;
      const wantsPan =
        settings.mode === '2d' ||
        event.button === 1 ||
        event.button === 2 ||
        event.shiftKey;
      dragMode = wantsPan ? 'pan' : 'orbit';
      pointerId = event.pointerId;
      lastX = event.clientX;
      lastY = event.clientY;
      canvas.setPointerCapture(event.pointerId);
      // Keep left-button compatibility events intact so double-click can
      // still reset the view. Non-primary buttons are prevented from
      // triggering middle-click autoscroll / native drag behavior.
      if (event.button !== 0) event.preventDefault();
    };

    const onPointerMove = (event: PointerEvent): void => {
      if (dragMode === 'none' || event.pointerId !== pointerId) return;
      const dx = event.clientX - lastX;
      const dy = event.clientY - lastY;
      lastX = event.clientX;
      lastY = event.clientY;
      const settings = settingsRef.current;
      const view = viewRef.current;
      const config = getCameraFraming(sceneFraming(settings.scene));
      const cssHeight = Math.max(1, canvas.clientHeight || window.innerHeight);

      if (settings.mode === '2d') {
        const worldPerPixel =
          (2 * config.halfHeight2D) / Math.max(0.05, view.zoom) / cssHeight;
        view.panX -= dx * worldPerPixel;
        view.panY += dy * worldPerPixel;
      } else if (dragMode === 'pan') {
        const distance = config.distance / Math.max(0.05, view.zoom);
        const worldPerPixel =
          (2 * distance * Math.tan(config.fovRadians / 2)) / cssHeight;
        view.panX -= dx * worldPerPixel;
        view.panY += dy * worldPerPixel;
      } else {
        view.yawOffset -= dx * 0.006;
        view.elevationOffset = Math.max(
          -1.1,
          Math.min(1.1, view.elevationOffset + dy * 0.004),
        );
      }
    };

    const onPointerEnd = (event: PointerEvent): void => {
      if (event.pointerId !== pointerId) return;
      dragMode = 'none';
      pointerId = -1;
      if (canvas.hasPointerCapture(event.pointerId)) {
        canvas.releasePointerCapture(event.pointerId);
      }
    };

    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const settings = settingsRef.current;
      const view = viewRef.current;
      const config = getCameraFraming(sceneFraming(settings.scene));
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : 1);
      const factor = Math.exp(-delta * 0.0015);

      if (settings.mode === '2d') {
        const rect = canvas.getBoundingClientRect();
        const width = Math.max(1, rect.width);
        const height = Math.max(1, rect.height);
        const aspect = width / height;
        const ndcX = ((event.clientX - rect.left) / width) * 2 - 1;
        const ndcY = 1 - ((event.clientY - rect.top) / height) * 2;
        const oldHalfHeight = config.halfHeight2D / Math.max(0.05, view.zoom);
        const oldHalfWidth = oldHalfHeight * aspect;
        const worldX = view.panX + ndcX * oldHalfWidth;
        const worldY = view.panY + ndcY * oldHalfHeight;
        const newZoom = clampedZoom(view.zoom * factor);
        const newHalfHeight = config.halfHeight2D / newZoom;
        const newHalfWidth = newHalfHeight * aspect;
        view.zoom = newZoom;
        view.panX = worldX - ndcX * newHalfWidth;
        view.panY = worldY - ndcY * newHalfHeight;
      } else {
        view.zoom = clampedZoom(view.zoom * factor);
      }
    };

    const onDoubleClick = (): void => {
      viewRef.current = createDefaultCameraView();
    };

    const onContextMenu = (event: MouseEvent): void => {
      event.preventDefault();
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerEnd);
    canvas.addEventListener('pointercancel', onPointerEnd);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('dblclick', onDoubleClick);
    canvas.addEventListener('contextmenu', onContextMenu);
    return () => {
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerEnd);
      canvas.removeEventListener('pointercancel', onPointerEnd);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('dblclick', onDoubleClick);
      canvas.removeEventListener('contextmenu', onContextMenu);
    };
  }, []);

  useEffect(() => {
    if (!engineReady || !autoBenchmark || autoStartedRef.current) return;
    autoStartedRef.current = true;
    const timer = window.setTimeout(() => {
      if (interactionMode) {
        void runInteractionFlow(true);
      } else if (samplesMode) {
        void runSamplesFlow(true);
      } else if (capacityMode) {
        void runCapacityFlow(true);
      } else {
        void runBenchmarkFlow(true);
      }
    }, 550);
    return () => window.clearTimeout(timer);
  }, [
    engineReady,
    autoBenchmark,
    interactionMode,
    samplesMode,
    capacityMode,
    runBenchmarkFlow,
    runCapacityFlow,
    runSamplesFlow,
    runInteractionFlow,
  ]);

  const selectMode = (next: ViewMode): void => {
    setMode(next);
    setBloom(next === '3d');
  };

  const gpuName = appInfo?.activeGpu ?? describeGpu(gpu);
  const gpuTitle = appInfo?.gpuDevices.length
    ? appInfo.gpuDevices.map((device) => `${device.name}${device.active ? ' (active)' : ''}`).join(' · ')
    : gpuName;
  const displayInfo = appInfo
    ? `${Math.round(appInfo.primaryDisplay.width * appInfo.primaryDisplay.scaleFactor)}×${Math.round(
        appInfo.primaryDisplay.height * appInfo.primaryDisplay.scaleFactor,
      )} @ ${appInfo.primaryDisplay.scaleFactor}x · ${Math.round(appInfo.primaryDisplay.refreshRate)}Hz`
    : null;

  return (
    <div className="app">
      <canvas ref={canvasRef} className="viewport" aria-label="3D magic circle preview" />

      <header className="brand">
        <svg className="brand-mark" viewBox="0 0 64 64" aria-hidden="true">
          <circle cx="32" cy="32" r="26.5" />
          <circle cx="32" cy="32" r="19" />
          <path d="M32 7.5 52.4 42.8H11.6Z" />
          <path d="M32 56.5 11.6 21.2h40.8Z" />
        </svg>
        <div>
          <div className="eyebrow">SVG3DER / RENDER CORE 0.1</div>
          <h1>Magic Circle Lab</h1>
          <p>Pure-web procedural sigil engine · WebGPU</p>
        </div>
      </header>

      <div className="hud" aria-live="off">
        <span className={`hud-dot ${engineReady ? 'ready' : ''}`} />
        <div className="hud-label">
          <span>{engineReady ? (frameLimitDisabled ? '无帧率限制' : '实时预览') : '初始化'}</span>
          <small>{live.resolution}</small>
        </div>
        <div className="hud-fps">
          {live.fps > 0 ? Math.round(live.fps) : '—'}
          <small>FPS</small>
        </div>
      </div>

      <aside className="panel">
        <section className="panel-section">
          <div className="section-head">
            <span className="kicker">RUNTIME</span>
            <span className="tag">{gpu?.fallbackAdapter ? 'SOFTWARE' : 'GPU'}</span>
          </div>
          <div className="gpu-name" title={gpuTitle}>
            {gpuName}
          </div>
          <div className="micro-row">
            <span>{gpu ? gpu.canvasFormat : 'webgpu'}</span>
            {displayInfo && <span>屏幕 {displayInfo}</span>}
          </div>
          <div className="stat-grid">
            <div>
              <span>CPU 帧准备</span>
              <strong>{live.cpuMs.toFixed(2)}<small>ms</small></strong>
            </div>
            <div>
              <span>线段实例</span>
              <strong>{formatNumber(live.lineSegments)}</strong>
            </div>
            <div>
              <span>填充三角形</span>
              <strong>{formatNumber(live.fillTriangles)}</strong>
            </div>
            <div>
              <span>视口分辨率</span>
              <strong className="small-value">{live.resolution}</strong>
            </div>
          </div>
        </section>

        <section className="panel-section">
          <div className="section-head">
            <span className="kicker">VIEW</span>
            <span className="tag ghost">LIVE</span>
          </div>
          <div className="segmented" role="group" aria-label="视图模式">
            <button
              type="button"
              className={mode === '3d' ? 'active' : ''}
              onClick={() => selectMode('3d')}
              aria-pressed={mode === '3d'}
            >
              3D 透视
            </button>
            <button
              type="button"
              className={mode === '2d' ? 'active' : ''}
              onClick={() => selectMode('2d')}
              aria-pressed={mode === '2d'}
            >
              2D 平面
            </button>
          </div>
          <div className="toggle-row">
            <button
              type="button"
              className={`toggle ${bloom ? 'on' : ''}`}
              onClick={() => setBloom((value) => !value)}
              aria-pressed={bloom}
            >
              <span className="toggle-led" />
              辉光
            </button>
            <button
              type="button"
              className={`toggle ${topology ? 'on' : ''}`}
              onClick={() => setTopology((value) => !value)}
              aria-pressed={topology}
            >
              <span className="toggle-led" />
              拓扑动画
            </button>
          </div>
          <label className="field">
            <span>场景样例</span>
            <select
              value={scene}
              onChange={(event) => setScene(event.target.value as SceneChoice)}
            >
              {SCENE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <div className="micro-note interaction-hint">
            2D 拖动平移 · 3D 拖动旋转 · Shift/右键拖动平移 · 滚轮缩放（2D 缩放至光标） · 双击复位
          </div>
        </section>

        <section className="panel-section">
          <div className="section-head">
            <span className="kicker">BENCHMARK</span>
            <span className="tag ghost">OFFSCREEN</span>
          </div>
          <button
            type="button"
            className="primary"
            disabled={!engineReady || benchmarking}
            onClick={() => void runBenchmarkFlow(false)}
          >
            {benchmarking ? '基准测试中…' : '运行基准测试'}
          </button>
          <div className="micro-note">6 个离屏吞吐 + 3 个画布路径用例 · 2560 × 1600</div>
          {benchmarkError && <div className="error-strip">{benchmarkError}</div>}
          {report && (
            <div className="report">
              {report.cases.map((item) => (
                <div className="report-row" key={item.id}>
                  <div className="report-name">{item.label}</div>
                  <div className="report-metric">
                    <strong>{item.throughputFps.toFixed(1)}</strong>
                    <small>fps</small>
                    <span>{item.wallMsPerFrame.toFixed(2)} ms</span>
                  </div>
                  <div className="report-detail">
                    几何 {formatNumber(item.geometry.lineSegments)} 段
                    {item.cpuBuild ? ` · 重建 ${item.cpuBuild.avgMs.toFixed(2)} ms` : ''}
                  </div>
                </div>
              ))}
              {report.presented.cases.length > 0 && (
                <>
                  <div className="report-subhead">画布路径 · 含最终 GPU 排空</div>
                  {report.presented.cases.map((item) => (
                    <div className="report-row" key={item.id}>
                      <div className="report-name">{item.label}</div>
                      <div className="report-metric">
                        <strong>{item.drainInclusiveFps.toFixed(1)}</strong>
                        <small>fps</small>
                        <span>rAF {item.averageFps.toFixed(1)}</span>
                      </div>
                      <div className="report-detail">
                        画布 {item.canvasWidth}×{item.canvasHeight} · p99 {item.p99FrameMs.toFixed(2)} ms
                      </div>
                    </div>
                  ))}
                  <div className="report-detail report-baseline">
                    无场景渲染 rAF 回调 {report.presented.rafBaseline.averageFps.toFixed(1)} fps · p50{' '}
                    {report.presented.rafBaseline.p50FrameMs.toFixed(2)} ms
                  </div>
                </>
              )}
              {savedPath && <div className="saved-path" title={savedPath}>已保存 · {savedPath.split(/[\\/]/).pop()}</div>}
            </div>
          )}
        </section>
      </aside>

      <footer className="foot">
        <span>2560 × 1600 TARGET</span>
        <i />
        <span>PROCEDURAL · ADDITIVE · HDR</span>
        <i />
        <span>PURE WEB / NO NATIVE MODULE</span>
      </footer>

      {!engineReady && !fatalError && (
        <div className="center-veil">
          <div className="loading-card">
            <div className="loading-ring" />
            <div>
              <strong>正在初始化 WebGPU 渲染器</strong>
              <span>请求高性能适配器 · 编译着色器管线</span>
            </div>
          </div>
        </div>
      )}

      {fatalError && (
        <div className="center-veil">
          <div className="error-card">
            <div className="kicker">WEBGPU INITIALIZATION FAILED</div>
            <h2>渲染器没有启动</h2>
            <p>{fatalError}</p>
            <p className="error-help">
              请确认使用 Windows 11、独立显卡驱动可用，并通过 Electron 启动本应用。
            </p>
          </div>
        </div>
      )}

      {benchmarking && (
        <div className="center-veil benchmark-veil">
          <div className="bench-card">
            <div className="kicker">
              {interactionMode
                ? 'DRAG / ZOOM STRESS'
                : samplesMode
                  ? 'SCENE SAMPLES'
                  : capacityMode
                    ? 'CAPACITY SWEEP'
                    : 'OFFSCREEN BENCHMARK'}
            </div>
            <h2>
              {interactionMode
                ? '快速拖动 · 任意区域缩放 · 全动态重建'
                : samplesMode
                  ? '心形曲线 · 弧片段 · 144 面曲面联动'
                  : capacityMode
                    ? '动态高密度图案 · 容量上限'
                    : '测量 2560 × 1600 帧预算'}
            </h2>
            <div className="progress-track">
              <div className="progress-shine" />
            </div>
            <p>{benchProgress || '正在准备…'}</p>
            <small>无上屏帧率限制的渲染吞吐测试 · 结果写入 benchmark-results/</small>
          </div>
        </div>
      )}
    </div>
  );
}
