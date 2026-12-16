# Benchmark 01 — Render Core 0.1

Date: 2026-12-16 (Asia/Shanghai)  
Raw result: `benchmark-results/benchmark-2026-12-16T03-02-34-470Z.json`

> **Addendum (same day, after Benchmark 02):** This run was performed before Electron's frame-rate-limit and GPU-vsync switches were applied. It is correct that the default windowed path in this session presented at ~56 fps even with no scene work, but that idle rAF cadence is not the renderer's ceiling. With the switches active, continuous canvas-path rendering reached roughly 1,300–3,350 rendered fps at 2560×1600, and uncapped offscreen throughput is higher still. Treat the 56 fps numbers below as a vsynced/default-path observation, not as proof that the environment limits rendering capacity. See `benchmark-02.md` for the corrected frame-rate and capacity results.

## Purpose

Answer one question with data before investing in more editor features or native code:

> At the target resolution (2560×1600) on the target machine, is the bottleneck GPU fill/overdraw, CPU procedural geometry rebuild, or something else?

This is a single-run first pass. Repeat runs and capacity sweeps are still needed.

## Environment

| Item | Value |
|---|---|
| CPU | Intel Core Ultra 7 251HX, 18 logical processors |
| RAM | 16 GB |
| GPU selected for the app | NVIDIA GeForce RTX 5060 Laptop GPU |
| Other GPU | Intel Graphics (display only in the benchmark setup) |
| Display | 2560×1600 physical, 1280×800 CSS @ 2×, Electron reports 60 Hz |
| OS | Windows 11 26H2 (test machine) |
| Electron / Chromium | 38.8.6 / 140.0.7339.249 |
| App process | `force_high_performance_gpu`, WebGPU adapter reports `nvidia` / `blackwell` |

The app's Electron process reports the RTX 5060 as active. The test machine's Windows display adapter is the Intel Graphics device, which drives the laptop panel; the application renders on the RTX 5060.

## Method

**Offscreen throughput cases**

- Render target: 2560×1600
- No presentation, no vsync and no refresh-rate cap
- 24–30 warmup frames, GPU drained, then 90–180 measured frames
- `totalWallMs` includes the measured loop, command submission, and final `queue.onSubmittedWorkDone()`
- CPU fields measure JS-side work (geometry generation, upload, command encoding); GPU work is included in the wall time
- Static cases build and upload geometry once; topology cases rebuild and upload the entire procedural scene every frame

**Presented cases**

- 2560×1600 canvas backing store, full-screen window
- `requestAnimationFrame` loop renders the real canvas seen by the user
- Includes the Chromium compositor and Windows presentation path
- Therefore capped by refresh rate and compositor cadence
- A no-render rAF cadence baseline is included in the same run

**Scenes**

| Preset | Line instances | Fill triangles |
|---|---:|---:|
| standard | 4,958 | 512 |
| stress | 10,062 | 1,200 |

The standard scene is roughly the visual density of the first reference-inspired composition. The stress scene increases circle tessellation, adds four satellites, more medallions, tick density, chord web layers and extra large additive fill layers.

## Results — offscreen throughput, 2560×1600

| Case | Wall ms/frame | Equivalent fps | CPU build avg | CPU build p95 | CPU encode avg | Headroom vs 16.67 ms |
|---|---:|---:|---:|---:|---:|---:|
| 3D orbit + bloom | 0.373 | 2,682.6 | — | — | 0.058 | 16.294 ms |
| 3D orbit, no bloom | 0.232 | 4,316.5 | — | — | 0.018 | 16.435 ms |
| 3D topology rebuild + bloom | 0.414 | 2,414.5 | 0.306 ms | 0.5 ms | 0.057 ms | 16.253 ms |
| 2D plan, no bloom | 0.256 | 3,904.6 | — | — | 0.019 ms | 16.411 ms |
| Stress 3D orbit + bloom | 0.643 | 1,554.4 | — | — | 0.052 ms | 16.023 ms |
| Stress 3D topology rebuild + bloom | 0.830 | 1,204.8 | 0.652 ms | 0.8 ms | 0.057 ms | 15.837 ms |

All offscreen cases are orders of magnitude inside the 16.67 ms budget at these scene sizes. Bloom on/off and stress/standard differences are measurable and directionally consistent with a GPU+CPU rendering cost, but the absolute cost is far below the target frame budget.

## Results — on-screen presentation, 2560×1600

| Case | Avg fps | p50 frame | p95 frame | p99 frame | Canvas |
|---|---:|---:|---:|---:|---|
| 3D orbit + bloom | 55.6 | 17.7 ms | 18.4 ms | 23.5 ms | 2560×1600 |
| 3D topology rebuild + bloom | 56.8 | 17.4 ms | 18.4 ms | 18.9 ms | 2560×1600 |
| 2D plan, no bloom | 56.3 | 17.8 ms | 18.3 ms | 18.5 ms | 2560×1600 |
| **rAF baseline, no scene rendering** | **56.0** | **17.7 ms** | **18.5 ms** | **21.5 ms** | 2560×1600 |

Presentation numbers are effectively identical across a trivial 2D case and the heaviest 3D case. The no-render baseline is also ~56 fps. The app's 3D and 2D views both hit the same ceiling.

An independent minimal Electron probe (blank page, no WebGPU, no app code) measured ~54.8 fps average / p50 ~17.8 ms on this same test-rig session. That strongly indicates the **display/browser composition cadence of this environment**, not the renderer, is capping the on-screen figure below the display's reported 60 Hz.

## Interpretation

1. **At the tested scene sizes, neither GPU fill/overdraw nor CPU topology rebuild is a bottleneck.** The 60 fps frame budget is 16.67 ms; the worst offscreen case is 0.83 ms per frame including a full procedural rebuild. That is roughly 20× headroom.
2. **The main limiting factor observed in this session is rAF/presentation cadence (~56 fps).** A rendering optimization cannot fix a baseline that is already ~56 fps without rendering. This must be re-checked on a normal unlocked desktop/higher-refresh display and with a newer Electron build.
3. **The dynamic topology cost is real but small at these counts.** Rebuilding 4,958 lines costs ~0.31 ms/frame; rebuilding 10,062 lines costs ~0.65 ms/frame. This is linear-looking and leaves room for roughly low-hundreds-of-thousands of lines before the 60 fps budget is threatened on this CPU, assuming no expensive evaluation above raw generation.
4. **The original worry about GPU glows was not confirmed at the current scale.** Turning bloom off changes offscreen time from ~0.37 to ~0.23 ms. Full-screen additive fill and bloom are present, but the RTX 5060 has enough headroom. This should be re-tested with much denser translucent layers, larger textures and higher overdraw.
5. **The naive "large nested geometry" claim needs numbers.** The benchmark currently shows 5k–10k line scenes. A capacity sweep is required before declaring a supported scene limit; "magic circle" density alone is not enough.

## Caveats

- One run; no variance study, no repeated cold/warm starts, no thermal soak.
- No GPU timestamp-query feature in this Electron/Chromium configuration (`features: core-features-and-limits`). Offscreen wall time and ablations are the attribution tools here.
- The offscreen path has no presentation cost; it is a throughput/headroom measure, not a promise of on-screen fps.
- The test environment's display cadence is lower than its reported refresh rate. This may be specific to this virtualized/remote desktop session or Windows 11 26H2 + Electron 38 combination.
- Electron 38.8.6 is the working version on this test machine after Electron 45.7.0 crashed at startup in the workspace (the Low-integrity workspace label issue); the launcher's staged-runtime path has not yet been validated against Electron 45.7.0.
- The scene is synthetic. Expression evaluation, spatial queries, snap solving, SVG parsing, text shaping and editor UI work are not included in these costs.

## Next benchmark round

1. **Capacity sweep** of line instances / unique geometry: 50k, 100k, 200k and beyond. Measure:
   - CPU build time with all nodes changing
   - GPU offscreen time with fixed geometry
   - full-screen additive overdraw layers scaled up
   - 2D vs 3D at each size
2. **Presentation investigation** with a minimal Electron shell and a native/Edge baseline, at 2560×1600 and lower resolutions, with and without a WebGPU canvas. This separates display cadence from canvas-compositing cost.
3. **Re-test** after upgrading Electron and confirm dGPU selection and presentation.
4. **Offscreen verification**: read back a sample of the final target to prove the composite produced non-background pixels, and explore timestamp queries if the runtime exposes them.
5. Only after those results decide whether a Rust/WASM geometry path or a native renderer is justified.
