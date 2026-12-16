# SVG3DER — Magic Circle Editor 0.3

SVG3DER is a local, offline Windows desktop editor for procedurally generated, dynamic 3D magic circles. The normal launch now opens the **editor foundation**; the earlier render core, sample scenes and benchmark suites remain available behind explicit flags.

The selected product direction is an independent desktop application built with web technologies:

- Electron + Chromium for a fixed, local runtime
- TypeScript + React for the editor UI
- WebGPU + WGSL for rendering
- A deterministic, data-only procedural geometry core that can later move to Workers or WebAssembly without changing the renderer boundary

Public repository: [ADES-RepkSSS/svg3der](https://github.com/ADES-RepkSSS/svg3der) · License: [MIT](LICENSE)

中文功能文档（AI 生成）：[docs/editor-08.zh-CN.md](docs/editor-08.zh-CN.md)

![SVG3DER — Magic Circle Editor](artifacts/editor-v8-timeline.png)

No video export, SVG import, keyframe/easing editor, general constraint solver, surface-deforming editor planes or Blender bridge exists yet. Those are the next milestones.

## What is implemented

- **Procedural scene core** (`src/renderer/core/`)
  - Growable geometry buffers for line segments and additive fill triangles
  - Frame/plane construction helpers
  - Reference-inspired "Magic Circle Lab" composition: outer rings, star web, tick rings, medallions, tilted satellite medallions, polyhedral connectors
  - `standard` and `stress` scene presets
  - Phase-driven geometry changes used to exercise real CPU rebuild cost
  - Polar heart scene with a beating polar curve, dynamic circular holes, tangent magic-circle subplanes, exact circle-by-circle arc clipping, and heart-region arc clipping (`heartScene.ts`, `curves.ts`)
  - 144-plane constellation fitted to a sphere, an ellipsoid and a paraboloid with per-vertex surface mapping, linked phase/topology and moving plane centers (`constellationScene.ts`)
- **WebGPU renderer** (`src/renderer/gpu/`)
  - Instanced, screen-space, analytically anti-aliased thick lines
  - Per-line opacity plus a dedicated additive halo pipeline for per-stroke glow
  - Additive fill meshes
  - RGBA16F HDR scene target
  - Five-level bloom chain (threshold, downsample, additive upsample, composite)
  - ACES-style tone mapping and pure-black background
  - Canvas presentation and offscreen render targets
  - 3D perspective and 2D orthographic camera modes
- **Editor foundation** (`src/renderer/EditorApp.tsx`, `src/renderer/editor/`)
  - A new document starts with one empty plane and a visible plane-reference frame; the original demo artwork was removed
  - Multiple planes with a selectable active plane; 2D editing uses an orthographic camera aligned to the active plane's local basis, with an optional, draggable 3D preview inset (second WebGPU canvas)
  - Plane origin/rotation editing; new parallel planes; plane-from-helper-line (hinge) creation; and a line+point plane workflow where the line is the two-plane intersection, the new plane origin is the foot from the selected point to that line, and only the dihedral angle is provided (default **90° / perpendicular**, optional `plane from [angle]` or `plane from <线> <点> [angle]`). Hinge guide copies are replaced by automatic plane-intersection lines
  - Pre-made free constructors: free line, helper line, free circle, ellipse, arc, rectangle, polygon, star, point, rose, spiral, Lissajous, heart, wave, parametric expression curve and polar expression curve
  - Selection-driven ruler-and-compass commands: `point`, `midpoint`, `line`/`ray`/`segment`, `circle` modes (3-point circumcircle, diameter, centre/through, radius, segment-based), `rectangle` modes (diagonal, centre+size, side+height, three-point), `ellipse` modes (centre+radii, axis endpoints+other semi-axis, foci+on-curve point), `polygon`, `parallel`/`perpendicular`, `bisector`, `mirror`, `central` symmetry, `rotate`/`rotatesym` rotational symmetry, and `intersection`. Selected objects on the active plane are passed to the command in order; construction objects store references and update when source points/objects move. See [docs/editor-08.md](docs/editor-08.md), [docs/editor-07.md](docs/editor-07.md), [docs/editor-06.md](docs/editor-06.md) and [docs/editor-05.md](docs/editor-05.md)
  - **Copy / paste**: selected objects with their dependency closure (Ctrl+C / Ctrl+V), whole-plane content merge (Ctrl+Shift+C / Ctrl+Shift+V), and whole-plane-as-new-plane (菜单 or `copyplane`). Copies keep plane-local coordinates, styles, per-segment overrides and touched groups; same-plane copies use `_copy` names, and cross-plane collisions are renamed with references remapped. Copy/paste is implemented through self-contained replay commands
  - **Automatic plane-intersection lines**: every intersecting pair of planes produces one selectable `交线` object on the later-created plane, default red `#ff4d4f`; it can be restyled or toggled to a purple construction guide. Guides are hidden in preview, while non-guide intersection lines keep their user colour in preview and fullscreen 3D preview. Parallel/coincident pairs produce none. Auto lines are excluded from copy bundles and cannot be deleted
  - **Native menu bar, New File and fullscreen preview**: 文件/编辑/平面/视图/帮助 menus contain New (Ctrl+N), Open, Save, Save As, Undo/Redo, Copy/Paste/Delete, whole-plane copy items, 2D/3D, 3D preview, script/command-journal/timeline toggles, recenter/reset, fullscreen preview (F11) and Help/About. Open/Save/Undo/Redo buttons are removed from the in-app top bar. Fullscreen preview (F11/Esc) hides all chrome and guides and shows the 3D scene full-window. New File resets the document with an unsaved-changes confirmation
  - **Timeline and mini-program**: bottom timeline panel (closed by default; topbar **时间轴** or 视图 → 时间轴) with play/pause, scrub, back-to-start, editable duration (default 10 s), loop (off by default), speed (0.25x–4x) and a multi-line per-frame program editor. Programs support variable assignments, `if / else if / else`, arithmetic/comparisons/logic, shared math functions, comments and built-in `time` (seconds); every frame recomputes all variables from 0, so scrubbing and looping are deterministic. Apply with the button or Ctrl+Enter; invalid drafts never replace the running program. Current variable values are listed live, and the timeline stops at the end in the editor or **auto-exits fullscreen** when non-looping playback ends in fullscreen preview
  - **fx parameter expressions**: every visible numeric/integer object parameter has an fx toggle; expression mode accepts timeline variables, `time`, constants and math functions (e.g. `amp`, `amp*2`, `sin(time)`), shows the live evaluated value/errors, and still supports integer rounding/min-max clamps. Existing parametric/polar curve expressions also receive timeline variables and `time` while keeping local curve `t`. Expressions survive project save/load and copy/paste; fx edits are journaled as `set` commands
  - **Fullscreen fly camera**: in fullscreen 3D preview, left/right-drag turns the view (FPS-style, no pointer lock), W/S fly forward/back, A/D strafe, Q/E move down/up, Shift doubles speed (2.5×), wheel moves forward/back, and R resets the camera; a bottom toolbar offers play/pause, time, reset-camera and exit. Space toggles timeline playback while in fullscreen, and the camera works whether playing or paused. Clicking the background no longer exits; use Esc, F11 or 退出全屏. Controls are fullscreen-only; normal 3D keeps orbit/pan/zoom
  - **Command-driven editing and journal**: every document-editing action emits commands—palette adds, quick/console commands, parameter and style edits, point drags, plane operations, group edits, symmetry/rotation, deletion, point tool/intersections/point-flow and copy/paste. **脚本 → 命令记录** lists successful commands per plane and can copy self-contained replay commands for the current plane or selection. New replay primitives: `select`, `object add`, `clearseg`, `copy/copyall/paste/pasteall/copyplane`. Object/group names are unique per plane and may repeat across planes; commands resolve names in the active plane
  - Ambiguous constructs ask the user instead of picking a default: two-point circle + radius/segment and two-point rectangle + height/segment show a **two-solution chooser** whose labels follow the actual orientation of A→B (**上方/下方** for horizontal lines, **左侧/右侧** for vertical lines, quadrant names such as **左上方** for diagonals); multiple selected lines for mirror, multiple selected points for center symmetry and multiple selected points for rotation show an **axis/center chooser**. Choices can be clicked or selected with `1`/`2`; explicit `left`/`right` (relative sides of A→B), `mirror <轴名>`, `central <中心点名>` and `rotate <中心点名> <角度>` forms are available for scripts
  - Rotational symmetry: `rotate [角度°]` creates one rotated copy per source; `rotatesym [角度°]` creates the full orbit (angle must divide 360°, e.g. 90° → 4-fold with 3 copies; 180° → 1 copy). The **对称** section has a `旋转角°` field (default 90°) plus `旋转一次` and `旋转对称（整圈）` buttons. Multiple selected point candidates open a centre chooser. New dynamic object types `旋转`/`旋转点` and `旋转对称`/`旋转对称点`; lines/circles/rectangle edges use exact analytic transforms, guides and marker radii are inherited, and rotated objects split at rotated point coordinates. R repeats the last command with the current selection while carrying the command, numbers and resolved direction/role choices
  - Space opens a quick single-line command panel with selection-aware live hints and Enter-to-run. Geometry commands use positional syntax (`point 0 0`, `circle 2`, `line 30`), without `x=`/`y=` declarations. The old free-primitive `key=value` syntax remains available through `add`/scripts and the shape palette; multi-line scripts live behind the **脚本** button
  - Double-clicking a point starts a rubber-band dynamic segment to another point, an uncreated intersection (auto-objectified), or a free point. Space uses the current selection; double-tapping Space recenters the view, and double-clicking empty canvas no longer recenters
  - Local math-expression compiler (trig, powers, constants, variables `t`/`pi`, timeline variables and `time`, animation helpers `mix`/`lerp`/`smoothstep`/`step`/`ifelse`, etc.)
  - Live parameter sliders/number fields with fx expressions, object default style, per-stroke style overrides, and multi-object/group default style
  - Right-panel equation/closed-form panel for the selected object alongside all editable parameters
  - Per-stroke color/width/glow/opacity/guide editing; left-click selection, Shift multi-stroke, Ctrl multi-object; lines split automatically at point objects so each piece can be styled independently. Mirrored, center-symmetric and rotated objects split at transformed point coordinates as well, so individual transformed segments can be selected and made guides; target objects inherit the source's default style
  - Click a curve crossing, or hover near one, to reveal/create a dependent intersection point directly; point-chain/intersectable lines can be intersected again; point-chain patterns from selected points
  - Exact analytic intersections for lines/rays/segments and circles (including the reported symmetric-circle chord case); automatic chord-error tessellation for circles, arcs and ellipses; free points can be dragged, with undo and live updates of dependent constructions
  - Points (including intersections, curve points, midpoint/mirror/central-symmetry/rotation points and polygon corners) are grouped into one collapsible **点** folder and use small markers; polygon/rectangle corners are real dependent point objects
  - Groups (flat, per plane) with unified transform, style, ungroup and group delete; group commands
  - Save/open project files (native dialogs) and undo/redo via the native menu and shortcuts; New File via Ctrl+N/menu
  - Multi-line command/script + log console behind the **脚本** toggle (`add`, `set`, `style`, `segstyle`, `chain`, `group`, `plane`, `timeline`, ...); a second **命令记录** tab lists successful commands and exports replayable scripts; `help` includes the geometry, clipboard and timeline command reference
  - Helper-line point tool with snapping; plane creation by rotating the current plane around a helper line, or by selecting one line and one point for the new `plane from` workflow
  - Guide style flag: any object or individual segment can become a thin purple construction guide; guides are hidden from the 3D preview, fullscreen preview and the `includeGuides:false` render path
  - Custom long thin crosshair cursor (128 px) in the viewport
  - Editor navigation: pointer-anchored wheel zoom, middle/three-touch pan, right-drag pan in 2D / orbit in 3D, double-tap Space or 归中 to recenter, reset-view controls; **Delete/Backspace** removes all selected objects (or the selected group and its members) when not typing in a field; **R** repeats the last command/operation with the current selection and the previous command, numbers and resolved choices; **Ctrl+C/V** copy/paste objects, **Ctrl+Shift+C/V** whole-plane content, **F11** fullscreen preview; in fullscreen preview **Space** toggles timeline playback and **R** resets the fly camera
  - Default line style: white thin lines on a pure-black canvas
  - See [docs/editor-08.md](docs/editor-08.md) for the current timeline/mini-program, fx expressions, fullscreen fly camera and limitation list ([中文版，AI 生成](docs/editor-08.zh-CN.md)); [docs/editor-07.md](docs/editor-07.md) covers copy/paste, plane intersections, native menus, New File and the command journal; [docs/editor-06.md](docs/editor-06.md) covers direction-aware chooser, rotational symmetry, R repeat and the open-source release; [docs/editor-05.md](docs/editor-05.md) covers the previous chooser/rectangle/ellipse/plane/symmetry round
- **Lab/showcase UI** (`src/renderer/App.tsx`, `src/renderer/styles.css`)
  - Live scene at screen resolution
  - 3D/2D switch, bloom toggle, topology rebuild toggle, four scene samples
  - Live adapter, display, CPU frame-preparation, geometry-count and FPS readouts
  - Manual benchmark button and result summary
- **Benchmark harness** (`src/renderer/benchmark/runBenchmark.ts`)
  - 2560×1600 offscreen throughput cases: bloom on/off, topology rebuild, 2D plan, standard/stress presets
  - Canvas-path cases at the actual canvas resolution, with GPU-drain-inclusive and rAF-callback metrics
  - Idle rAF cadence baseline without scene rendering (diagnostic only)
  - JSON result file written under `benchmark-results/`
- **Dynamic capacity sweep** (`src/renderer/core/capacityScene.ts`, `src/renderer/benchmark/runCapacitySweep.ts`)
  - Exact 25k–800k line-count stress sigils, regenerated and deformed every frame
  - CPU rebuild/upload/encode timings, GPU+CPU wall time, 60 fps budget check
  - Separate benchmark JSON report
- **Scene sample suite** (`src/renderer/benchmark/runSceneSamples.ts`)
  - Cached and full-rebuild timings for the heart/arc scene and the 144-plane curved-host constellation
  - Reports plane-count and hole-count ranges during the animation
  - Separate benchmark JSON report
- **Dynamic interaction suite** (`src/renderer/benchmark/runInteractionSuite.ts`)
  - Rapid scripted pan/zoom/orbit trajectories over the heart, standard circle, 144-plane constellation, 100k-line and 250k-line dynamic scenes
  - Every case fully rebuilds and uploads geometry every frame (`geometryCaching: false`)
  - Reports camera view ranges, build/upload/encode times and 60 fps budget results
- **Desktop shell** (`src/main/main.ts`, `src/preload/preload.ts`)
  - Offline load, safety bridge, project save/open dialogs, benchmark save, screenshot mode, fullscreen benchmark mode
  - Normal launch opens the editor; lab/sample/benchmark modes are selected by flags/query keys
  - Forces the high-performance GPU via Chromium's `force_high_performance_gpu`
  - Benchmark/capacity runs and `--uncapped` launches disable Electron's frame-rate limit and GPU vsync
- **Lab view interaction controls** (`src/renderer/core/camera.ts`, `App.tsx`)
  - 2D: drag pan, wheel zoom anchored at the cursor, double-click reset
  - 3D: drag orbit, Shift/right/middle drag pan, wheel zoom/dolly, double-click reset
- **Launcher** (`scripts/launch-electron.mjs`)
  - Clears an inherited `ELECTRON_RUN_AS_NODE` when launched from some terminals
  - Stages the Electron runtime outside the workspace when Windows/DSH workspace labels would otherwise crash Chromium at startup

## Run

Prerequisites: Windows 10/11 x64, Node.js and pnpm.

```powershell
pnpm install
pnpm build
pnpm start        # opens the editor by default
```

The Electron npm package downloads its runtime in a postinstall step. If the binary is missing or GitHub download is unavailable, run the package's installer with a reachable mirror, for example:

```powershell
$env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
node node_modules/electron/install.js
```

Useful commands:

```powershell
pnpm typecheck
pnpm test:editor  # expression/intersection/command/evaluator smoke test
pnpm test:timeline  # timeline mini-program language/evaluator tests
pnpm test:camera  # free-fly camera helper tests
pnpm test  # all three suites
pnpm start
pnpm screenshot:editor   # build + editor still at artifacts/editor.png
pnpm benchmark     # build + auto-run benchmark, fullscreen, exits and saves JSON
pnpm benchmark:capacity  # build + dynamic capacity sweep, fullscreen, exits with JSON
pnpm benchmark:samples   # build + heart/arc/constellation sample suite
pnpm benchmark:interaction  # build + rapid drag/zoom/orbit dynamic stress suite
pnpm screenshot    # build + fullscreen still frame at artifacts/preview-final.png
```

The normal entry point is the editor. Passing `--benchmark`, `--capacity`, `--samples`, `--interaction`, `--scene=...`, `--still` or `--uncapped` selects the render-lab application used by the benchmark and sample tooling.

Direct launcher examples:

```powershell
node scripts/launch-electron.mjs --still --screenshot=artifacts/preview-final.png --screenshot-delay=4000
node scripts/launch-electron.mjs --benchmark --fullscreen
node scripts/launch-electron.mjs --capacity --fullscreen
node scripts/launch-electron.mjs --samples --fullscreen
node scripts/launch-electron.mjs --interaction --fullscreen
node scripts/launch-electron.mjs --scene=heart --still --fullscreen --screenshot=artifacts/heart.png --screenshot-delay=4000
node scripts/launch-electron.mjs --scene=constellation --still --fullscreen --screenshot=artifacts/constellation.png --screenshot-delay=4000
node scripts/launch-electron.mjs --uncapped --still --screenshot=artifacts/uncapped.png --screenshot-delay=4000
node scripts/launch-electron.mjs --still --fullscreen --screenshot=artifacts/fullscreen.png --screenshot-delay=4000
node scripts/launch-electron.mjs --screenshot=artifacts/editor.png --screenshot-delay=5000
```

### Development environment note

DeepSeek Harness can leave two things behind for child processes:

1. `ELECTRON_RUN_AS_NODE=1` can be inherited, making Electron start as plain Node. `scripts/launch-electron.mjs` removes it for the child process.
2. A workspace that was ever opened in a low-privilege mode can carry a Low Windows integrity label. Chromium/Electron executables under such a workspace can crash at V8 startup. The launcher copies the Electron **runtime** to `%LOCALAPPDATA%\svg3der-runtime\electron-<version>` and launches from there. Source and build output remain in the workspace. On a normal unrestricted terminal, set `SVG3DER_USE_LOCAL_ELECTRON=1` to skip staging.

These are environment workarounds, not application architecture.

## Current architecture

```text
Editor UI / lab UI / benchmark controls
        ↓ document commands, parameters, selection, view state
TypeScript editor model + procedural scene/geometry core
        ↓ typed Float32Array line/fill/halo batches
WebGPU renderer (lines, fills, halos, HDR bloom, composite, present/offscreen)
```

The geometry core is deliberately pure data and has no DOM/GPU dependencies. The editor now sits on top of it with its own document, construction objects, groups and command layer; the fixed procedural lab scenes remain useful for renderer stress testing.

The editor's 2D mode is an orthographic view aligned to the selected plane's local basis and shows only that plane; the 3D mode shows every plane. Both use the same document objects and renderer. Editing guides remain visible in the main 2D/3D editor views; the 3D preview inset and the `includeGuides:false` render path hide guide strokes and plane helper frames. The lab's older 2D view remains an orthographic view of the sample scene with bloom disabled.

## Latest benchmark results

Measured on the target machine (RTX 5060 Laptop, Core Ultra 7 251HX, 16 GB, 2560×1600 display, not forced into maximum power mode):

The benchmark numbers below were recorded before the editor foundation. The renderer path is shared, but the editor rounds added per-line opacity, the per-stroke halo stream, pure-black background compositing and automatic curve tessellation; rerun `pnpm benchmark`, `pnpm benchmark:capacity`, `pnpm benchmark:samples` and `pnpm benchmark:interaction` to refresh figures for a strict comparison.

- Standard scene: 4,958 line instances, 512 fill triangles
- Stress scene: 10,062 line instances, 1,200 fill triangles
- Unthrottled offscreen 2560×1600: 3D orbit + bloom **0.341 ms/frame (2,936 fps)**; 3D topology rebuild + bloom **0.364 ms/frame (2,746 fps)** with CPU rebuild **0.263 ms** average; stress topology rebuild **0.711 ms/frame (1,406 fps)**.
- With the frame-rate limit and GPU vsync disabled, continuous canvas-path throughput at 2560×1600 was **2,445 fps** (3D orbit + bloom), **1,404 fps** (full topology rebuild + bloom), and **3,342 fps** (2D plan, no bloom), measured including final GPU queue drain. Visible presentation is still limited by the physical panel; these are render/submission ceilings.
- Dynamic full-rebuild capacity sweep: 25k lines 638 fps; 50k 359 fps; 100k 172 fps; 200k 78.6 fps; 250k 64.6 fps; 300k 53.4 fps; 400k 20.9 fps; 800k 10.5 fps.
- **Current 60 fps knee for a fully regenerated and deformed pattern: roughly 250k–300k unique line segments per frame.** Up to that point the CPU geometry rebuild dominates; from ~400k the GPU/upload path starts to co-dominate.
- New sample scenes (offscreen, 2560×1600, full rebuild every frame): polar heart with dynamic holes/tangent planes/arc fragments **0.637 ms/frame (1,571 fps)**; 144 linked surface-fitted planes on sphere/ellipsoid/paraboloid **1.500 ms/frame (667 fps)**, of which CPU build/mapping is **1.322 ms**. Cached versions are 0.256 ms and 0.233 ms.
- Dynamic rapid drag/zoom/orbit stress (offscreen, 2560×1600, full rebuild every frame, no geometry cache): heart 2D **0.582 ms/frame (1,718 fps)**; standard 3D **0.558 ms (1,793 fps)**; 144-plane constellation 3D **1.242 ms (805 fps)**; 100k-line dynamic scene 3D **7.169 ms (140 fps)**; 250k-line dynamic scene 3D **18.692 ms (54 fps, over the 60 fps budget)**.

See [docs/editor-08.md](docs/editor-08.md) for the current timeline mini-program, fx parameter expressions, fullscreen fly camera and limitation list, [docs/editor-07.md](docs/editor-07.md) for copy/paste, plane intersections, native menus, New File and the command journal, [docs/editor-06.md](docs/editor-06.md) for direction-aware solution labels, rotational symmetry, R repeat and the open-source release, [docs/editor-05.md](docs/editor-05.md) for the solution chooser, rectangle/ellipse commands, line+point plane creation, symmetry compatibility and Delete/Backspace workflow, [docs/editor-04.md](docs/editor-04.md) for the previous selection-driven geometry, exact intersections, auto fitting and point-drag round, [docs/editor-03.md](docs/editor-03.md) for the quick-command/points/guide round, [docs/editor-02.md](docs/editor-02.md) and [docs/editor-01.md](docs/editor-01.md) for earlier editor rounds, [docs/benchmark-02.md](docs/benchmark-02.md) for the frame-limit and capacity results, [docs/benchmark-01.md](docs/benchmark-01.md) for the initial baseline (with a correction addendum), [docs/samples-01.md](docs/samples-01.md) for the curve/plane/surface sample results, and [docs/interaction-01.md](docs/interaction-01.md) for the rapid drag/zoom stress results. Raw JSON files are in `benchmark-results/`; screenshots are in `artifacts/` (`editor.png`, `editor-v8-timeline.png`, `editor-v8-fullscreen-preview.png`, `editor-v8-fullscreen-camera.png`, `editor-v7-intersection-guide.png`, `editor-v7-cross-plane-paste.png`, `editor-v7-command-journal.png`, `editor-v7-replayed-plane.png`, `editor-v7-fullscreen-preview.png`, `editor-v6-rotate-once-repeat.png`, `editor-v6-rotational-symmetry.png`, `editor-v5-circle-choice.png`, `editor-v5-rectangle-ellipse.png`, `editor-v5-plane-selection.png`, `editor-v5-plane-from-line-point.png`, `editor-v5-mirror-segment-guide.png`, `editor-v5-central-symmetry.png`, `editor-v4-selection-command.png`, `editor-v4-selection-circle.png`, `editor-v4-drag-dependency.png`, `editor-v3-guide.png`, `editor-v3-hover.png`, `editor-v3-line-flow.png`, `editor-v3-chain-intersection.png`, `editor-v3-preview-drag.png`, plus the earlier `editor-v2-*` and lab captures).

## Known limitations / next steps

- Save/open (native dialogs), New File, undo and redo exist, but there is no autosave, recent-files list, unsaved-changes confirmation on Open (New File does confirm) or full project-format migration tooling. There is still no general plane-link/constraint solver.
- **Timeline**: one document-global mini-program per document; assignments + `if/else` only (no loops, user functions, arrays, strings, keyframes, easing lanes or persistent cross-frame state). Every run initializes all variables to 0 and recomputes from `time`, so scrubbing/loop/replay are deterministic. `time` is the global clock and `t` is reserved for curve-local parameters. Duration/loop/speed/program are saved; the playhead and play state are session-only. New/Open reset the playhead to 0 and close the timeline panel. The self-contained plane copy scripts do not include the global timeline program. Non-finite program variables are reported as runtime issues and shown as `—`; finite variables and unrelated objects still evaluate.
- **fx parameter expressions**: available on visible numeric/integer object params and existing parametric/polar curve expressions; not on styles, plane/group transforms, hidden internal params or tool arguments. Numeric fx expressions see timeline variables, `time`, constants and math functions (not other object params). Numeric results are clamped/rounded per schema. Plain-number expressions are stored as `(1.2)` so expression mode survives parsing/copy/project save. Free-point dragging overwrites expression-valued `x`/`y` with literals. Group pivot computation for newly grouped animated objects uses the raw object-parameter approximation and does not evaluate timeline expressions, so expression-valued coordinates/sizes may fall back to defaults in the pivot estimate; group static objects or adjust the pivot after grouping.
- **Fullscreen fly camera**: fullscreen-only free-fly camera (turn in place + translate; not orbit-around-target), no pointer lock, no roll/collision/ground/path animation. Drag/pitch can point away from the model; R resets the entry pose and re-entering fullscreen reinitializes from the current editor 3D/preview view. Camera state is not persisted. Clicking the background no longer exits (Esc/F11/退出全屏). `R` is camera reset only in fullscreen; normal editor R still repeats the last recipe.
- Playback/seek and camera movement are session controls and not command-journal entries; `timeline set`, `timeline program`, fx `set` edits and copy/paste are journaled. Timeline commands are not R recipes.
- Editor planes are rigid local planes with origin/rotation controls. The sphere/ellipsoid/paraboloid deformation from the earlier sample scenes is not yet integrated into editor plane objects.
- Point objects automatically split curves/lines into independently selectable logical segments at points lying on them. Segment style overrides are keyed by render-stroke index, so adding/removing split points can shift those indices; re-select and re-apply if a segment style jumps to another piece.
- The editor's three-finger touchpad pan is best effort via three simultaneous pointer contacts. Windows Precision Touchpads often do not expose raw three-finger contacts to Chromium/Electron; middle-button drag and right-drag (2D) remain the reliable fallbacks.
- Groups are flat/per-plane and transform around a stored pivot; nested groups and direct on-canvas transform handles are not implemented. Free `point` objects can be dragged (including grouped points via the inverse group transform); intersection/midpoint/mirror/vertex/curve/chain points are dependent and not directly draggable.
- Double-click point flow now creates an endpoint-referenced dynamic segment and auto-objectifies an uncreated intersection endpoint. General constraint/link solving beyond the construction types implemented in this round is still future work.
- Analytic exactness covers lines and circles, plus rectangle edges (which are analytic line segments). Ellipses, arcs, general expression curves and old free polygons still use sampled-polyline intersection fallbacks. Automatic tessellation is applied to circles, arcs and ellipses; other parametric curves keep editable sample counts.
- Ambiguous constructions use a chooser (circle/rectangle two-solution cases; mirror axis, center-symmetry centre and rotation centre when multiple candidates exist). Circle/rectangle solution labels follow the actual orientation of A→B (`上方`/`下方`, `左侧`/`右侧`, or diagonal quadrant names); the script keys `left`/`right` remain relative sides of A→B. A two-point `rectangle` without a height is axis-aligned by convention; rotated rectangles use 3 points or center+width/height+angle. Ellipse 2-point + other-semi-axis constructions are uniquely determined.
- `plane from` uses the selected point's perpendicular foot to the selected line as the new origin; if the point is off the line the origin is its foot (not the point). The dihedral angle is signed around the line's direction and defaults to 90° perpendicular.
- Rotational symmetry creates separate dependent copies rather than one compound orbit object. `rotate` creates one copy per source; `rotatesym` requires an angle that divides 360° (so `|angle|` ≤ 180°) and caps total generated copies at 72 per action. Single-copy rotation exposes an editable angle; full-orbit step/order fields are hidden. Rotation is around a point in the active plane's local coordinates (no arbitrary 3D axis or rotate-about-line yet). Rotation copies inherit the source's default style but not per-segment overrides.
- **R** repeats only the last recorded command/operation (quick command, single-line console command or symmetry/rotation button). Multi-line scripts, palette buttons, plane buttons, group operations, timeline program/settings and inspector edits are not recorded as the R recipe (they are still recorded in the command journal). The recipe is a single in-memory slot, cleared when a project is opened; it stores the command and resolved direction/axis/centre choice, not selected object IDs. A replayed `name=` may collide and must be edited. For mirror axis/centre roles: the still-selected role is reused; if it is no longer selected, a selection that mixes role candidates with non-candidate objects lets the current selection choose a new role (single candidate automatic, multiple chooser); a selection consisting only of points (or only of lines) is treated as sources and reuses the stored role. Circle/rectangle side choices are reused relative to the new A→B (so the displayed direction can flip if the new A/B order is reversed).
- Mirror/center-symmetry/rotation results inherit the source's default style (e.g. guide); per-segment style overrides are not copied and must be re-applied on the transformed object. Arc/star/rose and the other free curves still rely on palette/`add` commands rather than selection-driven ruler-and-compass commands.
- Delete/Backspace remove whole selected objects (or the selected group and its members); they are not segment-level deletion and do not cascade-delete dependent objects. Text fields and the quick-command input are protected from these shortcuts.
- Legacy utility commands (`style`, `set`, `chain`, `group`, `plane`, old named `intersect A B`, etc.) keep named-argument forms; selected-object injection applies to the geometry construction commands listed in [docs/editor-05.md](docs/editor-05.md).
- There is no dedicated final-render/export UI yet. The evaluator's `includeGuides:false` path and the 3D preview inset hide guides; a future final render/export should use that path.
- Command scripts/history are not saved in project files (timeline program/settings are saved as document data); multi-line scripts live behind the **脚本** button and logs/journal are lost on reload. No editor performance benchmark yet; while the timeline plays the editor re-evaluates geometry every frame (the editor otherwise rebuilds only on dirty state).
- **Copy/paste** keeps plane-local coordinates, dependency closure, styles, per-segment overrides and touched groups. Same-plane paste renames all copied objects (`_copy`); cross-plane paste only renames conflicts. Auto `交线` objects are excluded from copy bundles, and objects that depend on an auto line cannot be copied. Whole-plane content merge does not copy the source plane transform; whole-plane-as-new does. Clipboard state is in-memory + system-clipboard command text and does not survive app restarts. The `copy`/`paste` commands are handled only as single-line quick/console commands, not inside multi-line scripts. Ctrl+V pastes the internal object clipboard; to run copied command text use the script panel.
- **Auto plane-intersection lines** are owned by the later-created plane: they are visible in the 3D scene, preview and that plane's 2D view, not duplicated in the earlier plane's 2D view. They cannot be deleted; guide/style toggles are the supported controls. If a pair becomes parallel/coincident the line is removed and a later re-intersection recreates it with default red/guide-off style. Auto lines are not listed as individual command entries; the plane change that caused them is logged.
- **Command journal**: successful commands are listed per plane and can be copied as self-contained replay scripts (`复制本面命令` / `复制选中命令`) or raw history (`复制本面历史`). The journal is session-only, cleared by New File/Open/reload, and is not updated by undo/redo; copy entries are generated scripts and are not executed. Consecutive style/param/plane/group field edits are coalesced. Raw quick/console history uses `select` context and is best-effort when auto-named objects are involved; use the self-contained copy buttons for reliable replay. Auto-created corner points are included explicitly in copy scripts.
- **Per-plane names**: object/group names are unique inside a plane and may repeat across planes; commands resolve names in the active plane. IDs remain globally unique. Earlier projects with globally unique names remain valid.
- **Native menu accelerators** are display-only on Windows; the renderer handles the shortcuts. On macOS the native accelerators may double-fire. Fullscreen preview is a view-only 3D scene preview (no 2D fullscreen mode, no editing); it now has the drag/WASD fly camera, Space playback and toolbar, and exits via Esc/F11/退出全屏/OS exit; a non-looping timeline reaching its end also exits fullscreen.
- The starburst-style `starPolygon` constructor was removed from the palette and from new-object creation; old project files containing it still evaluate for compatibility.
- The rapid drag/zoom suite uses scripted camera trajectories rather than automated OS mouse events. The live pointer/wheel controls exist, but event dispatch latency and input automation are not yet part of the benchmark.
- The heart/arc/surface lab scenes are generator-based samples, not yet user-editable linked plane objects; a general plane-link/constraint editor is still future work.
- Surface fitting currently uses local tangent-patch projection, not arbitrary editable mesh binding or global UV unwrap.
- No camera-shot editor, SVG/image import, custom glyph system, text deformation, texture/video-texture system or export path yet.
- The capacity knee is measured for a synthetic, fully unique dynamic scene (roughly 250k–300k lines/frame at 60 fps). Optimizing that path (instancing, caching, generated-buffer reuse, Workers/WASM) is deferred until the editor workload justifies it. Real artwork with repeated symbols should require far fewer unique lines.
- `timestamp-query` is not exposed by this Electron/Chromium configuration; GPU attribution currently uses offscreen throughput, CPU timers, scale trends and upload time (which can include GPU queue backpressure).
- Current Electron is pinned to 38.8.6 for a working prototype on this Windows 11 26H2 test environment. Electron 45.7.0 also crashed in-workspace at startup (the Low-integrity workspace issue); the staged-runtime launcher has not yet been validated with that version. Upgrade and packaging tests are still required.
- This is not yet a packaged installer; `pnpm start` is the development entry point.

## License

[MIT](LICENSE) © 2026 ADES-RepkSSS.

The public repository is [ADES-RepkSSS/svg3der](https://github.com/ADES-RepkSSS/svg3der). Issues and pull requests are welcome.
