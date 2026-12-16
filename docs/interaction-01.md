# Interaction 01 — Rapid drag / zoom stress with fully dynamic scenes

Date: 2026-12-16 (Asia/Shanghai)  
Raw result: `benchmark-results/benchmark-2026-12-16T03-45-43-320Z.json`

## What is tested

The request was to run rapid drag tests while zooming in/out on arbitrary regions, with **every test fully dynamic**. The new interaction suite therefore:

- rebuilds and re-uploads the complete geometry every frame in **all** cases (`geometryCaching: false`);
- keeps scene deformation/topology active (heart holes/planes change, host surfaces pulse, pattern phases advance);
- rapidly changes a full camera view state (2D pan/zoom, 3D orbit/pan/zoom) using 1.15–2.5 Hz oscillatory drag/zoom paths;
- renders offscreen at 2560×1600 with 3D/2D views and bloom, then drains the GPU queue.

The camera view motion is programmatic. The mouse controls themselves are implemented in the live app and described below, but this benchmark measures the cost of dynamic camera state + scene rebuild + rendering, not OS mouse-event dispatch.

## Camera controls added to the live app

`src/renderer/core/camera.ts`, `src/renderer/App.tsx`

The camera now takes an interaction view state: `zoom`, `panX`, `panY`, `yawOffset`, `elevationOffset`.

- **2D:** left-drag pans; wheel zooms around the cursor position; double-click resets the view.
- **3D:** left-drag orbits; Shift+left-drag, middle-drag or right-drag pans; wheel zooms (dolly around the current target); double-click resets.
- Changing the scene or switching 2D/3D resets the user view state.
- The sidebar shows the current gesture hint.

The simulated view trajectories use the same `computeCameraPose()` function and view state that the live controls mutate.

## Method

- Baseline: target machine RTX 5060 Laptop / Core Ultra 7 251HX / 16 GB / 2560×1600 / Windows 11 26H2, not forced into maximum power mode.
- Frame-rate and vsync switches active for benchmark runs; offscreen loops are unthrottled regardless.
- 2560×1600 offscreen, bloom on.
- Warm-up frames are drained; `totalWallMs` includes CPU work, submission, and final `queue.onSubmittedWorkDone()`.
- Phase advances 1/96 cycle per frame for every case.
- Five cases, all dynamic:

| Case | View | Mode | Zoom range | Pan amplitude (X/Y) | Orbit offset amplitude |
|---|---|---|---:|---:|---:|
| Heart + arcs + dynamic hole planes | 2D orthographic | rapid pan + zoom | 1.1–3.8× | 0.45 / 0.32 world | — |
| Standard magic circle | 3D perspective | orbit + pan + zoom | 0.6–2.3× | 0.8 / 0.5 | yaw 0.6, elev 0.3 rad |
| 144-plane constellation | 3D perspective | orbit + pan + zoom | 0.5–2.4× | 1.15 / 0.45 | yaw 0.65, elev 0.3 rad |
| 100k-line dynamic capacity scene | 3D perspective | orbit + pan + zoom | 0.55–2.45× | 0.65 / 0.45 | yaw 0.55, elev 0.25 rad |
| 250k-line dynamic capacity scene | 3D perspective | orbit + pan + zoom | 0.55–2.45× | 0.65 / 0.45 | yaw 0.55, elev 0.25 rad |

## Results

| Case | Lines | Planes | Wall ms/frame | Equivalent fps | CPU build avg | CPU build p95 | CPU build p99 | 60fps? |
|---|---:|---:|---:|---:|---:|---:|---:|:---:|
| Heart + arcs, 2D rapid pan/zoom | 3,710 | 6–8 | 0.582 | 1,718 | 0.486 ms | 0.7 ms | 0.9 ms | yes |
| Standard circle, 3D rapid orbit/pan/zoom | 4,958 | — | 0.558 | 1,793 | 0.328 ms | 0.5 ms | 0.7 ms | yes |
| 144-plane constellation, 3D rapid orbit/pan/zoom | 17,901 | 144 | 1.242 | 805 | 1.077 ms | 1.9 ms | 2.0 ms | yes |
| 100k-line dynamic scene, 3D rapid orbit/pan/zoom | 100,000 | — | 7.169 | 140 | 5.607 ms | 7.2 ms | 8.5 ms | yes |
| 250k-line dynamic scene, 3D rapid orbit/pan/zoom | 250,000 | — | 18.692 | 54 | 13.187 ms | 15.2 ms | 15.8 ms | **no** (54 fps) |

The frame-preparation p99 values (sum of CPU build + upload + encode) were: heart 1.0 ms, standard 1.7 ms, constellation 2.2 ms, 100k 9.1 ms, 250k 17.3 ms.

The 144-plane constellation is 805 fps in this run (previous sample-suite dynamic result was 1.500 ms / 667 fps), so run-to-run variance remains roughly ±15–20% on this laptop.

## Interpretation

- **Rapid pan/zoom/orbit itself is not a meaningful CPU cost centre.** Camera state is a handful of view-state values; geometry regeneration, upload and rendering dominate. The interaction suite's results track the capacity-sweep results closely.
- **Heart, standard, 144-plane constellation, and even a 100k-line fully dynamic scene remain well above 60 fps** under aggressive view changes. The 100k-line case still has 140 fps with full geometry rebuild every frame.
- **At 250k unique lines, dynamic rebuild + rapid zoom/orbit drops to ~54 fps.** The CPU build alone averages 13.2 ms (p95 15.2 ms; frame prep p99 17.3 ms), and camera/GPU work adds enough to exceed the 16.67 ms budget. The earlier capacity sweep measured 250k at 64.6 fps with a slower camera; this interaction run is slightly over budget. That is expected variance near the knee, and it reinforces that 250k is at the edge rather than comfortably inside 60 fps.
- **High zoom is not free on the GPU**, but it did not change the dominant bottleneck for these cases. At the lower line-count scenes the frame budget is dominated by CPU geometry; at 250k both CPU build and the zoomed/orbiting draw cost matter.
- **All tests were fully dynamic with zero geometry caching.** For an editor, caching static/unchanged geometry would materially increase headroom, but that is not used as the benchmark criterion here.

## Practical guidance

- For interactive editing with full per-frame regeneration of unique curves/planes, keep the target under roughly **100k lines per frame** for comfortable 60 fps+ under rapid navigation on this machine.
- **250k fully regenerated unique lines** is at/over the 60 fps knee once fast zoom and orbit are included. Use caching, instancing, or an offline preview downgrade for scenes that large.
- The user-facing controls use the same camera math as the benchmark; the effective performance limit is geometry regeneration and GPU workload, not mouse handling.

## Caveats

- Scripted camera trajectories, not automated OS mouse/wheel events. Live drag/wheel controls are implemented and type-checked, but UI input dispatch is not itself part of the timing loop.
- Offscreen results measure render/compute capacity, not visible panel frame rate.
- Only one clean run for this suite at each case; no full-power-mode/temperature-controlled repeated runs.
- The heart 2D case reports the geometry count of its final frame; line/plane counts vary during the run as holes appear/disappear.
- Cached-vs-dynamic sample comparisons from the previous round are historical context, not cases in this dynamic-only suite.
