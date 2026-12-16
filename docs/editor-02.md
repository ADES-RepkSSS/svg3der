# Editor 02 — Groups, direct intersections, helper geometry, save/undo and 3D preview

> Historical milestone note: this round has since been extended by [editor-03.md](editor-03.md) (Space quick commands, grouped points, guides, point-flow lines and render-stroke splitting). See editor-03 for current behavior.

Date: 2026-12-16 (Asia/Shanghai)

This round resolves the reported usability issues and extends the editor toward a geometry-software/CAD-style workflow. The render core still did not need a refactor; the 2D/3D cameras, WebGPU line/fill/halo pipelines and geometry buffers are reused.

## Default start and initial pattern

- A new document now contains **one empty plane** (`main`) and no objects.
- The initial magic-circle artwork was removed.
- Each plane draws a thin, dark reference rectangle and a small origin cross so an empty plane remains visible and orientable in both 2D and 3D. This is viewport reference chrome, not decorative artwork.
- The "new plane" button creates a parallel plane offset from the active plane along its normal so it is immediately visible in 3D.

## Issues investigated

### Heart parameters

The heart constructor's parameters (`中心 X/Y`, `缩放`, `旋转°`, `采样段数`) were already present in the editor and update live. I reproduced the path through the UI (add heart, edit scale, re-evaluate): the scale value attains its new value and geometry evaluation succeeds. The earlier complaint likely came from the old initial pattern making a click land on overlapping objects, or from having several objects selected (parameter editing intentionally requires one object).

Changes that make this clear in practice:

- the scene now starts empty instead of overlapping demo objects;
- the object list is the reliable way to choose exactly one object;
- multi-object selection explicitly says that parameter editing needs a single object;
- a UI QA check now edits the heart scale and verifies the result.

### Adding planes in 3D

Planes were technically being added before, but an empty plane at the same origin had no geometry and was invisible. That made the add action look broken. Now:

- every plane draws a reference frame, including empty planes;
- "+ 新建" offsets the new plane along the active plane's normal;
- new planes can be derived from a helper line via the hinge tool below.

## Groups

- `EditorPlane.groups` stores flat groups with `objectIds`, pivot, offset, rotation and scale.
- Select multiple objects (Ctrl+click in 3D viewport, Ctrl/Shift+click in the object list, or Shift for multi-stroke selection) and click **成组**.
- Clicking a group row selects all members. The right panel shows group name, pivot, offset, rotation, uniform scale, unified default style, ungroup and delete-group.
- Group transforms are applied in plane-local coordinates after each member's own geometry is evaluated: `p' = pivot + offset + rotate((p - pivot) * scale)`.
- Group transforms also affect derived objects because derived geometry consumes the transformed member geometry. For example, an intersection created from two grouped lines follows the transformed lines.
- Group operations also exist as commands (see below).

## Save / open / undo / redo

- New `project:save` and `project:open` IPC handlers use Electron native save/open dialogs. The renderer bridge is `window.svg3der.saveProject(payload, explicitPath?)` and `openProject()`.
- Project files are JSON with format/version metadata, document, active plane, view mode and camera view.
- `打开` / `保存` buttons and `Ctrl+O` / `Ctrl+S` / `Ctrl+Shift+S` shortcuts are available. Once a path is chosen, Save overwrites it; Ctrl+Shift+S opens Save As.
- Undo (`Ctrl+Z`, button) and redo (`Ctrl+Y` / `Ctrl+Shift+Z`, button) store document snapshots (up to 100 entries). Selection is cleared after history navigation; view/plane context is validated. Group/plane/helper/derived changes are all part of the document and therefore undoable.
- Loading a project clears the history stack.
- Dirty state is shown next to the project name. The project and view are not auto-saved yet.

## Direct intersections and point-based patterns

- The old UI workflow "select two objects → click 求交点 → select point set → add pattern" was removed.
- **Clicking near a crossing of two curve-like objects immediately creates and selects a dependent `交点` (`intersectionPoint`) object.** No precomputed point set or button is required.
- Intersection points are persistent objects referencing their two source curves and a local anchor; they recompute when source geometry changes. If multiple source intersections exist, the editor keeps the one closest to the stored anchor.
- Clicking an existing point/intersection marker selects that object directly (instead of creating another).
- Selected point-like objects (point, intersection point, curve point) can be connected into a polygon/star/fan/web with **由所选点连图**, or with `chain` in the console.
- The lower-level batch `intersect` / `connect` commands still exist for advanced/programmatic whole-set intersection work, but they are no longer needed for ordinary manual picking.
- The old intersections/connect objects remain supported in existing documents; they are labelled `交点集` and `交点集连图`.

## Multi-selection

- **Shift+click**: multi-select logical line strokes (segment-level color/glow/width/opacity).
- **Ctrl/Meta+click**: multi-select objects; the viewport and object list both support this. Ctrl+click near an existing marker toggles that point object.
- Multi-object selection provides a combined default-style editor and enables grouping and chain construction.
- Object-list Ctrl/Shift multi-selection remains available as a deterministic alternative when curves overlap on screen.

## Helper lines, dependent points and plane-from-line

- A new `辅助线` constructor (default muted blue-gray, thin, lower opacity) provides construction segments usable like guide lines.
- **取点 tool** (top-left viewport tool):
  - click empty space to create a free `点` object;
  - click close to any curve/helper line to snap and create a **dependent `线上点` (`curvePoint`)** object;
  - the curve point stores the source object, logical stroke id and normalized position `t`; it follows the source when parameters/groups change, and its `沿曲线位置` slider moves it along the curve.
  - This is the GeoGebra-like "point confirmed on an auxiliary line" behavior for the first pass; it does not yet support dragging control points directly.
- **由辅助线建平面**: select one `辅助线` or `线段`; set the rotation angle and click the button. A new plane is created by rotating the active plane about the reference line through its first endpoint, so the hinge line lies on both planes. A copy of the reference line is added as a guide on the new plane. This is also available as `plane hinge <line> [angle=30]`.
- The plane construction math decomposes the rotated basis back into the editor's Yaw/Tilt/Roll representation, so the new plane remains editable through the normal fields.

## 2D editing with a 3D preview inset

- The topbar now has a `3D 预览` toggle enabled in 2D mode.
- A second small WebGPU canvas/renderer shows all planes from a 3/4 perspective while the main canvas stays in plane-local orthographic editing mode.
- The preview renderer is created after the main renderer so it does not delay main-view startup; geometry is uploaded only when the document changes.
- Preview geometry is evaluated with all planes; preview canvas size follows its CSS box and DPR.

## Cursor and viewport polish

- The mouse cursor over the viewport is now a custom **long, thin crosshair** (SVG data cursor with a center gap) instead of the browser's short crosshair.
- Tool overlay: `选择` / `取点`. The hint bar changes with the active tool.
- Navigation remains: wheel zooms at pointer, middle/Space+left/three-touch pointer pans, right-drag orbits in 3D, double-click empty recenters while keeping zoom.

## Dynamic effects — design for the next pass

Dynamic drawing/Fourier/fade effects are **not implemented in this round**. The current pass focuses on the editor foundations above. The planned implementation does not require another renderer rewrite:

1. **Timeline/time source**: add a playhead, play/pause, duration and clock to the editor document; evaluate at a given time. The geometry evaluator is already pure and callable with explicit inputs.
2. **Animated parameters**: allow each numeric/color/style parameter to be driven by keyframes or time expressions. SVG3DER's expression compiler can be extended with a `time` variable; tracks then feed the existing evaluator.
3. **Fourier drawing**: add a dedicated Fourier/epicycle curve constructor with terms, amplitudes, frequencies and phases; draw progress can trim the generated polyline at a normalized progress. The existing expression curve already supports finite harmonic sums, and direct/stroke-specific styling lets individual traced strokes differ.
4. **Fade effects**: per-stroke opacity and glow already exist as per-segment RGBA/halo data and are honored by the shaders. Add per-segment lifetime or reveal progress, then modulate alpha/glow over time. Expensive fade fields should be generated in the geometry phase and uploaded as part of the existing line/halo buffers.
5. **Timeline UI/export**: transport controls, track editing and animated export (PNG sequence/WebM/ProRes 4444 for alpha) come after the time model.

This keeps the render path (`MagicRenderer`, line/fill/halo buffers) unchanged; the work is an editor document/time-model addition.

## Commands added/changed

In addition to the previous commands:

```text
chain <point1> <point2> ... [mode=polygon|star|fan|web] [step=2] [name=xxx]
plane hinge <guide-or-line> [angle=30]
group add <object1> <object2> ... [name=xxx]
group set <group> [name=xxx] [pivotX=] [pivotY=] [offsetX=] [offsetY=] [rotationDeg=] [scale=]
group ungroup <group>
group delete <group>
```

The old `intersect` and `connect` commands remain for batch intersection points and point-set patterns. Command scripts can now build groups, create hinge planes and chain selected points.

## Verification performed

- `pnpm typecheck`
- `pnpm test:editor` via Vite SSR:
  - one empty plane and six guide lines at start;
  - heart parameter edit evaluation;
  - direct `intersectionPoint` creation and evaluation;
  - `curvePoint` dependence on a guide;
  - point-chain/`chain` command;
  - group create/transform/ungroup and group evaluation movement;
  - hinge-plane creation;
  - project serialization/parsing round trip.
- CDP live-Electron QA (`scripts/editor-ui-check.mjs`):
  - default one-plane/empty state;
  - adding a heart via the palette and changing its scale;
  - two lines → click the crossing → intersection object selected (no manual button);
  - plain click + Ctrl+click selecting two line objects → group creation → undo/redo;
  - group panel and offset edit;
  - point tool snapping to a helper line → dependent `线上点`;
  - plane-from-helper-line creation;
  - switching to 3D, adding a plane, finding three planes;
  - 2D preview inset visibility and non-zero rendered canvas size;
  - save bridge writing a project file.
  - Native file-dialog interactions (Open / first Save) and keyboard shortcuts are implemented but not driven by the automated CDP test.

Screenshots:

- `artifacts/editor.png` — current initial empty-plane editor
- `artifacts/editor-v2-heart.png` — heart parameter edit
- `artifacts/editor-v2-intersection.png` — direct intersection click
- `artifacts/editor-v2-group.png` — group selection and group panel
- `artifacts/editor-v2-point.png` — dependent curve point on a helper line
- `artifacts/editor-v2-3d.png` — three planes in 3D
- `artifacts/editor-v2-preview.png` — 2D editor with the 3D preview inset

## Remaining limitations

- No timeline/keyframe UI, Fourier animation constructor, draw-on trimming or animated fades yet; the design is above.
- Save files are JSON; there is no autosave, recent-files list, or unsaved-changes confirmation before Open.
- Native save/open dialogs are implemented but their UI flow is not included in the automated CDP test (save bridge is tested).
- Groups are flat, per-plane, and rotate/scale around a stored pivot. There is no nested grouping or arbitrary object-transform handles yet.
- Points are placed by click/snap; they are not directly draggable yet. `线上点` follows its source curve, and `交点` follows its two source curves, but a free point remains free unless chained/grouped.
- Surface deformation (sphere/ellipsoid/paraboloid) is still only in the Lab sample scenes, not wired into editor plane documents.
- Three-finger touchpad pan remains best-effort via pointer events; Windows Precision Touchpad may not expose raw contacts to Chromium. Middle-drag and Space+left-drag work regardless.
- The editor re-evaluates when document/evaluation inputs change; no dedicated editor performance benchmark yet.
