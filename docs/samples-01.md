# Sample Scenes 01 — Polar curves, arc fragments, linked planes and curved hosts

Date: 2026-12-16 (Asia/Shanghai)  
Raw sample-suite result: `benchmark-results/benchmark-2026-12-16T03-39-03-005Z.json`

This round adds new test scenes and evaluates their cost. The scenes are deterministic generators used for rendering and performance testing; the general-purpose construction graph and editing UI for these relations are still future work.

## What was added

### 1. Polar heart with live holes

`src/renderer/core/heartScene.ts`

- Heart curve sampled in polar coordinates:
  `r(θ) = 2 − 2 sin θ + sinθ·√|cosθ| / (sinθ + 1.4)`
  scaled and offset into the working area.
- 512 samples around the curve, with a live beat modulation
  `r × (1 + 0.025 sin(2θ + 2π·phase))`.
- 7 pre-validated hole positions inside the heart; **5 holes are active in the static snapshot, a 6th is inserted at phase > 0.36 and a 7th at phase > 0.62**.
- Each active hole automatically receives one tangent magic-circle subplane:
  - child radius = 0.58 × hole radius;
  - child center offset = hole radius − child radius;
  - outer ring touches the hole boundary; the tangency point rolls with phase.
- The heart volume is filled with an additive fan from its polar origin, and outline segments vary between core/bright widths.
- Counted planes: 1 heart plane + one subplane per active hole (6–8 during the dynamic test).

### 2. Exact circle arcs clipped by other circles

`src/renderer/core/curves.ts`

- `circleArcIntervals()` collects all intersection angles of the source circle with every constraint circle, tests each interval midpoint, and returns exact angular intervals satisfying inside/outside constraints.
- The heart scene uses one source circle and two cutting circles; only the surviving intervals are emitted, plus thin cutter outlines for visual reference.
- Multiple constraints are supported by the same interval routine.

### 3. Circular arcs clipped by the heart region minus holes

- Circle points are sampled with a predicate: `insideHeart(x,y,phase) && !insideAnyHole(x,y)`.
- 384 samples per circle and contiguous segments are drawn only when inside the region.
- Several source circles are included, so fragments start/stop at the heart outline and at hole boundaries.

### 4. 144 linked magic-circle planes on curved hosts

`src/renderer/core/constellationScene.ts`

- 48 planes on a sphere (radius 1.14).
- 48 planes on a tri-axial ellipsoid (semi-axes 1.05 × 1.32 × 1.45) — covers the ellipsoid-of-revolution requirement and is more general.
- 48 planes on a paraboloid of revolution (`z = 0.42(x² + y²)`, domain radius 1.12).
- Plane centers follow the host surfaces; 144 planes carry a compact multi-ring magic-circle pattern each (17,901 lines including wireframes and connector links).
- **Surface mapping is nonlinear per vertex**:
  - sphere/ellipsoid: map the tangent-plane offset into the unit sphere, project radially, then rescale by the current semi-axes;
  - paraboloid: intersect the ray from the tangent plane along the surface normal with the quadric equation.
- Hosts pulse and deform (semi-axis/curvature changes); plane centers move with phase; plane patterns rotate and pulse from linked neighbor terms.
- Linked topology: the 10-point star step changes for all planes together at phase 0.5; pulse strength depends on each plane's neighbor angle.
- Faint host wireframes (latitude/longitude rings and meridians, or paraboloid rings/spokes) make the surface shapes readable.
- Faint chords connect consecutive plane centers within each host as visual inter-plane links.

### 5. UI and test harness

- Scene selector now offers: standard magic circle, stress magic circle, polar heart · arc fragments, and 144-plane constellation · quadric hosts.
- New `pnpm benchmark:samples` mode runs the four sample cases below and saves JSON.
- `--scene=heart|constellation` can be combined with `--still`, `--fullscreen`, and `--screenshot` for reproducible previews.

## Method

- Offscreen 2560×1600, 3D perspective, additive lines, bloom enabled.
- Cached cases: build and upload the scene once, then render 60–120 frames while only the camera moves.
- Dynamic cases: rebuild the **entire** scene from a new phase every frame, upload it, render; phases advance 1/96 cycle per frame.
- Warm-up frames are drained before timing; `totalWallMs` includes command submission and final `queue.onSubmittedWorkDone()`.
- Frame limits and vsync are disabled for benchmark/capacity/sample runs (offscreen loops are unthrottled in any case).

## Results

Target machine as before: RTX 5060 Laptop, Core Ultra 7 251HX, 16 GB, Windows 11 26H2, not forced into maximum power mode.

| Case | Lines | Planes | Holes | Wall ms/frame | Equivalent fps | CPU build avg | CPU build p95 | Within 60 fps |
|---|---:|---:|---:|---:|---:|---:|---:|:---:|
| Heart + arcs + hole planes, cached | 3,712 | 6 | 5 | 0.256 | 3,909 | — | — | yes |
| Heart + arcs + hole planes, full rebuild | ~4,061 | 6–8 | 5–7 | 0.637 | 1,571 | 0.515 ms | 0.7 ms | yes |
| 144-plane constellation on 3 quadric hosts, cached | 17,901 | 144 | — | 0.233 | 4,286 | — | — | yes |
| 144-plane constellation, full rebuild | 17,901 | 144 | — | 1.500 | 667 | 1.322 ms | 1.9 ms | yes |

Additional percentiles for the dynamic cases:

- Heart dynamic: CPU build p99 1.1 ms, max 1.2 ms; CPU frame prep p99 1.4 ms, max 1.6 ms.
- Constellation dynamic: CPU build p99 2.0 ms, max 2.0 ms; CPU frame prep p99 2.1 ms, max 2.1 ms.

The previous sample run measured the constellation dynamic case at 1.828 ms/frame with a 1.645 ms build (547 fps). Run-to-run variation on this laptop is still visible and expected; the conclusion is unchanged.

## Interpretation

- **Dynamic polar curves, clipping, tangent hole planes, and surface-fitted linked planes are not a performance problem at these scales.**
  - Heart with all hole-plane and arc-fragment work rebuilt each frame: ~0.64 ms/frame (1,571 fps).
  - 144 curved-host planes fully rebuilt each frame: ~1.50 ms/frame (667 fps), with ~1.32 ms in CPU geometry generation/mapping.
- **Auto-inserting planes when holes appear is cheap and measured.** The heart dynamic run crosses both hole thresholds; plane count moves 6→8 and hole count 5→7 within the test, with all frames still far inside the 16.67 ms budget.
- **Caching matters, but even the uncached path has 10–25× headroom at these samples.** Cached heart is ~2.5× faster than full rebuild; cached constellation is ~6.4× faster. In a future editor, static geometry, unchanged planes, and unchanged clip results should be cached.
- **Curve clipping cost is included in the heart build time** (exact circle-by-circle intervals plus 384-sample predicate clipping for heart/hole fragments), and remains sub-millisecond at this scale.
- **Surface mapping overhead is included in the 1.32 ms constellation build** (sphere/ellipsoid radial projection and paraboloid quadratic ray intersection per mapped vertex). At 144 planes it is far below the frame budget, but it scales with mapped vertices; it belongs in the incremental/worker/WASM optimization path if projects grow toward hundreds of densely detailed planes.
- Combined with the earlier capacity sweep, the main CPU cost driver is still **how many unique geometry vertices must be regenerated per frame**, not the rendering backend or the fact that polygons lie on a curved surface.

## Caveats / not yet implemented

- These are generated test scenes, not yet objects in the user-editable construction graph. The tangency, clipping, linkage and surface attachment rules are currently hard-coded in scene builders; the UI does not let a user create arbitrary linked planes or edit those relations directly.
- Inter-plane linkage is demonstrated through shared phase/topology drivers, neighbor-dependent pulse, hole-to-subplane tangency, connectors, and hole-driven plane insertion. A general link editor / constraint solver is still future work.
- Surface mapping is a local tangent-patch projection with normal-ray intersection. It is valid for patches small relative to host curvature, but it is not a global UV unwrap, seam manager, or arbitrary freeform-surface attachment system.
- Heart/hole region clipping uses a sampled point predicate; endpoints can deviate by the sample step. Circle-by-circle clipping is exact within floating-point tolerance.
- Only one 144-plane configuration was tested; scaling beyond this and mixed geometry/clip loads are still worth measuring if a real project approaches that complexity.
- No textures, video textures, text deformation, timeline UI, video export, full 2D editor, or persistent project format yet.
- Still no GPU timestamp-query; cost attribution uses CPU timers and wall-time throughput.
- No maximum-power-mode run; results are conservative and vary with the laptop's power/thermal state.

## Suggested next steps

1. Turn these sample builders into reusable primitives for the construction graph: polar/parametric curves, arc clipping by circle/region predicates, tangent-plane attachment, host surface patch nodes, and cross-plane parameter links.
2. Add an editor-level cache plan: static/reusable geometry, dirty-only plane regeneration, and surface mapping in the GPU vertex stage where possible.
3. Only then consider Worker/WASM acceleration; current per-frame costs are far below budget for the tested samples.
