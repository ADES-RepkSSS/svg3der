# Editor 01 — First editor foundation

> Historical milestone note: the editor has since moved to an empty single-plane start, added groups/save/undo/helper geometry and direct intersection picking. See [editor-02.md](editor-02.md) for the current behavior.

Date: 2026-12-16 (Asia/Shanghai)

The render core did not need a wholesale refactor. The 3D/2D camera, WebGPU line renderer, HDR/bloom pipeline and geometry batching remain in place. The work in this round adds an editor layer on top and extends the line pipeline additively:

- per-line opacity is now honored in `lines.wgsl`;
- a second additive halo pipeline (`halo.wgsl` + `GeometryBuffer.addGlowLine`) gives every stroke its own glow;
- the composite background lift was removed and `html/body/#root`, the viewport and the Electron window now use pure black.

The old showcase/benchmark application is still available through `--benchmark`, `--capacity`, `--samples`, `--interaction`, `--scene`, `--still` and `--uncapped` flags. A normal launch now opens the editor.

## First editor foundation

### Navigation

- **Wheel**: zooms at the pointer.
  - 2D: exact cursor-anchored zoom in the active plane's local coordinates.
  - 3D: target-plane cursor-anchored dolly approximation using the same view state.
- **Pan**: middle mouse drag, Space + left drag, or three touch pointers.
- **Rotate**: right mouse drag in 3D (yaw + elevation).
- **Recenter**: double-click empty canvas. Resets pan and orbit but keeps the current zoom. The `归中` button does the same. `重置视图` also resets zoom.
- **Select segment/object**: left click. Shift + left click multi-selects strokes. Clicking empty canvas clears the selection.
- Switching 2D/3D mode resets the camera; switching planes in 2D also resets; changing the active plane in 3D while clicking a segment does not move the camera.

### Planes and scene model

- Multiple planes exist in the document; the left panel selects the active plane.
- In **2D** the camera is an orthographic camera aligned to the active plane's own right/up/normal basis. Editing therefore stays in plane-local coordinates even if the plane is tilted/rotated.
- In **3D** all planes are shown together and a segment click selects the stroke on its own plane and switches the active plane to it.
- The active plane has editable origin X/Y/Z and Yaw/Tilt/Roll fields; new planes can be added.
- The current plane transform is rigid (origin + rotation). Surface deformation onto sphere/ellipsoid/paraboloid from the earlier sample round is not yet wired into the editor document.

### Pre-made functions

The palette adds the following constructors to the active plane (each with live parameter controls):

- Basic: line, circle, arc, regular polygon, star, star-polygon, point.
- Curves: rose, spiral, Lissajous, heart, sine wave, parametric expression curve, polar expression curve.
- Derived: curve intersections, point-set connect pattern.

Expression curves use the local expression compiler in `editor/expression.ts`. It supports `+ - * / ^`, parentheses, constants `pi`, `e`, `tau`, variables `t` and numeric object parameters, plus:

`sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2`, `sinh`, `cosh`, `tanh`, `abs`, `sqrt`, `exp`, `ln`, `log`, `pow`, `min`, `max`, `hypot`, `floor`, `ceil`, `round`, `sign`, `fract`, `mod`, `clamp`, `rad`, `deg`.

Parametric curves evaluate `xExpr` and `yExpr` for `t` in `[t0, t1]`; polar curves evaluate `rExpr` for `t`. For example, a finite Fourier-style harmonic sum can be entered directly as a parametric curve:

```text
xExpr = "cos(t) + 0.22*cos(5*t) + 0.12*sin(9*t)"
yExpr = "sin(t) + 0.22*sin(5*t) + 0.12*cos(9*t)"
```

There is not yet a dedicated timeline or Fourier-animation constructor; this lays the expression/curve foundation for it.

### Dynamic parameters

- Numeric parameters have number inputs and (where appropriate) sliders; select parameters use selects; expression parameters are text inputs with monospace styling.
- Any parameter/plane/style change triggers re-evaluation and upload on the next animation frame.
- Geometry is only re-evaluated when the document, active plane, view mode or selected strokes change; camera motion alone does not rebuild geometry.
- No timeline/keyframes or parameter tweening yet. The expression compiler, per-stroke opacity and per-stroke glow are the intended building blocks for future dynamic drawing/fade work.

### Curves → points → new patterns

Two ways are implemented:

1. **UI**: Shift/Ctrl-select exactly two objects in the current plane, click `求所选两对象交点`, then select the new `曲线交点` object and click `交点集 → 新图案` to create a `点集连图` object.
2. **Commands**:

```text
intersect outerCircle demoRose name=demoHits
connect demoHits mode=star step=3 name=demoStar
```

`intersections` computes sampled polyline/polyline intersections between two objects and marks each point; `connect` supports `polygon` (ordered closed), `star` (step), `fan` (from first point) and `web` (all pairs, capped). The intersection routine works for arbitrary primitive strokes, not just circles/lines.

### Commands and program input

The bottom console accepts a multi-line script and runs it against the current document/plane. Commands are listed below; `help` or the `帮助` button prints the full help.

```text
add <type> [name=xxx] [param=value ...]
set <object> param=value ...
style <object> [color=#rrggbb] [width=0.8] [glow=0] [opacity=1]
segstyle <object> <strokeId> color=#rrggbb glow=1 width=1.2
del <object>
intersect <curveA> <curveB> [name=xxx] [markerRadius=0.04]
connect <pointSet> [mode=polygon|star|fan|web] [step=2] [name=xxx]
plane add [name=xxx] [x=0] [y=0] [z=0] [yaw=0] [tilt=0] [roll=0]
plane select <plane>
plane set [name=xxx] [x=0] [y=0] [z=0] [yaw=0] [tilt=0] [roll=0]
help
```

`#` comments are supported; hex colors such as `color=#ffaa00` can be unquoted. Expressions with spaces must be quoted: `xExpr="cos(t) + 0.2*cos(5*t)"`. Commands operate on the active plane; `plane add` makes the new plane active.

### Per-stroke color and glow

- Every object has a default style (white, width 0.82, glow 0, opacity 1).
- Every logical stroke can have its own override. For polygons, stars, star-polygons and connect patterns each edge is a separate stroke; arcs, full circles, closed curves and expression curves are one logical stroke each.
- Left click picks a rendered logical stroke in screen space; Shift+left click adds/removes strokes. The right panel edits color, width, glow and opacity on all selected strokes.
- Glow uses a dedicated additive halo stream (soft falloff, expanded width) rather than changing a global effect; opacity is multiplied in both the core line and halo shaders.
- `清除覆盖，回退到对象默认` removes overrides for selected strokes.
- The editor still uses bloom as a global post effect, so bright white lines have a small natural bloom even with per-stroke glow = 0. The `辉光` slider controls the extra per-stroke halo.

### Picking and display

- Segment picking projects the already-evaluated line segments through the current view-projection matrix and chooses the nearest stroke within 8 CSS pixels. It is CPU picking of logical strokes, not GPU color-ID picking.
- Selected strokes get a cyan additive overlay for feedback.
- The default editor document has three planes: main (outer circle, 12-point star web, hexagon, core ring), left/right wings (ring, star, arc), all on pure black and all white thin lines.

## Verification performed

### Static / pure geometry

```text
pnpm typecheck
pnpm test:editor
```

`scripts/test-editor.mjs` runs the expression parser, line intersection math, the command program, 2D/3D document evaluation, per-stroke glow emission and derived point/connect geometry through Vite's SSR loader. Last result:

```text
Editor smoke OK: 2793 lines, 720 halo lines, 4 planes.
```

### Live Electron UI (CDP-driven)

A running Electron editor was driven with Chrome DevTools Protocol using `scripts/editor-ui-check.mjs`. Verified:

- the multi-line example command script creates the rose, intersection set, derived star and parametric curve;
- UI multi-select + `求所选两对象交点` + `交点集 → 新图案` creates the expected objects;
- left-click segment picking selects the outer circle stroke (right panel reports `1 段已选`);
- `segstyle` turns the outer circle cyan with glow enabled (halo pipeline visible);
- wheel zoom at pointer changes the 2D view;
- right-drag orbit changes the 3D view;
- middle-drag pan changes the 2D view;
- double-click empty canvas recenters (with no accidental segment selection).

Screenshots from that run:

- `artifacts/editor.png` — initial editor (2D, main plane, default document)
- `artifacts/editor-3d.png` — 3D with derived geometry
- `artifacts/editor-3d-orbit.png` — after right-drag orbit
- `artifacts/editor-glow.png` — cyan per-stroke glow on the outer circle
- `artifacts/editor-zoom.png` — after pointer-anchored wheel zoom
- `artifacts/editor-pan.png` — after middle-button pan
- `artifacts/editor-recenter.png` — after recentering

To rerun the UI driver, launch the built app with `--remote-debugging-port=9333` and run `node scripts/editor-ui-check.mjs 9333`.

## Current limitations / deliberately deferred

- **No save/load, autosave or undo/redo yet.** The document lives in React state for the current session.
- **No timeline/keyframes or playback yet.** "Dynamic parameters" currently means live parameter/style editing; future Fourier drawing/fades still need a time/timeline layer. Per-stroke opacity and the expression compiler are ready for that layer.
- **No drag handles or direct manipulation of control points.** Planes adjust via numeric fields; object parameters via inspector/commands. Pick selection exists, but not move/rotate/scale gizmos.
- **No surface deformation in the editor document yet.** The prior sample scenes have sphere/ellipsoid/paraboloid mapping, but editor planes are rigid.
- **No arbitrary curve splitting into selectable sub-arcs yet.** Curve objects are single logical strokes; edges of polygons/stars/connects are individually selectable.
- **No implicit multiplication in expressions**; use `2*pi` rather than `2pi`. Angles in formulas are radians; object rotation fields remain degrees.
- **No persistence of command history/script files.** Scripts can be pasted into the console.
- **Three-finger touchpad pan is best effort.** It is implemented via pointer events with three simultaneous touch contacts. Windows Precision Touchpads often do not expose raw three-finger contacts to Chromium/Electron; middle-button drag and Space + left drag are guaranteed fallbacks. Mapping three-finger click to middle click in Windows settings also makes middle pan available.
- **No editor performance benchmark yet.** The editor re-evaluates only on dirty state and does not rebuild geometry every frame; a future benchmark should cover large documents once more objects/timeline are in place.
- **Per-stroke glow adds overdraw** only for glowing strokes (a second halo instance stream). Not yet benchmarked in the editor context.
- Color handling is emission-like (hex values feed the HDR scene and ACES composite) rather than a full color-managed pipeline.
- The picking overlay uses no depth buffer; in 3D all lines are additive/transparent, so picking chooses the nearest projected stroke regardless of depth.

## Suggested next steps

1. Add serialization/undo and a clean document history layer around the existing `EditorDocument`.
2. Add direct manipulation (plane/object drag, control points) and curve split operations.
3. Add a time/timeline model for parameter animation and line fades; wire the existing per-stroke opacity/glow and expression curves into it (Fourier drawing).
4. Link editor planes to the earlier surface-mapping sample code so planes can be deformed onto sphere/ellipsoid/paraboloid hosts.
5. Add a scene-level cache/rebuild strategy (dirty objects only) and benchmark editor interaction with Fourier/fade workloads.
