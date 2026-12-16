# Editor 04 — selection-driven ruler-and-compass geometry, exact intersections and point dragging

Date: 2026-12-16 (Asia/Shanghai)

This round turns the Space quick command into a selection-driven geometry console and adds a small dynamic construction graph. It also fixes the symmetric-circle chord accuracy problem, makes precision automatic for circles/arcs/ellipses, allows free points to be dragged, and moves recentering to double-tap Space.

## Selection-driven Space commands

- Pressing **Space** opens the command panel. It no longer uses a double-clicked point as a special command centre.
- Every selected object on the active plane is shown in order as a chip in the panel (for example `已选 3 个对象 1.uiA 2.uiB 3.uiC`). Geometry commands consume that selection in order. A selection created by Ctrl-clicking object/point rows is preserved; after a construction the newly created object(s) are selected, so they can be used as the next command's input.
- Commands use positional arguments. The hint panel never advertises `x=`, `y=` or `radius=` declarations for geometry constructions. Examples:

| Command | Selection | Result |
| --- | --- | --- |
| `point 0 0` | none or any | Free point at local (0, 0) |
| `line` | 2 points | Infinite line through both points |
| `line 30` | 1 point | Infinite line through the point at 30° |
| `ray` / `ray -45` | 2 points / 1 point + angle | Ray; first point is the start |
| `segment` / `segment 2 30` | 2 points / 1 point + length + angle | Dynamic segment |
| `midpoint` | 2 points or 1 segment | Dynamic midpoint |
| `circle` | 3 points | Circumcircle |
| `circle` | 2 points | Circle with the two points as diameter endpoints |
| `circle 2` | 2 points | Circle through both points with radius 2 |
| `circle 2` | 1 point | Circle centred on the point with radius 2 |
| `circle` | 1 point + 1 segment | Same point as centre; segment length as radius |
| `circle` | 1 segment | Segment as diameter |
| `circle radius` | 1 segment | Segment length as radius; segment start as centre |
| `circle` / `circle radius` | 2 points + 1 segment | Circle through both points; segment length as radius |
| `polygon` | ≥3 points | Dynamic polygon in selection order |
| `parallel` / `perpendicular` (`perp`) | 1 point + 1 line-like object | Dynamic parallel/perpendicular line through the point |
| `bisector` (`perpbisector`) | 2 points | Perpendicular bisector |
| `mirror` / `reflect` / `symmetry` | 1 line-like object + source object(s) | Dynamic mirror(s); the first selected line is the axis when several lines are selected |
| `intersect` / `intersection` | 2 non-point curves/lines | Creates all intersection points as `intersectionPoint` objects |

Circle role and mode keywords:

- With **one point + radius**, the point is the centre. A single point + radius cannot also uniquely define a circle with the point on its circumference; the hint explains this. Selecting the centre point and an on-circle point uses `circle center` (first = centre, second = on-circle) or `circle through` (first = on-circle, second = centre).
- With **two points**, the default is diameter; `circle <radius>` creates one of the two radius-solutions. The default solution puts the centre on the left of the first→second vector; reverse the selection order for the other side.
- Explicit modes: `center`, `through`, `diameter`, `radius`, `circum`.
- When two points and a segment are selected, the segment length drives the radius dynamically.

Commands that create multiple objects (`mirror`, `intersect`) select every created object. They reject a single `name=` when multiple results would be created; remove it and the command auto-names them.

The old free-primitive syntax (`add circle radius=1.4 name=c1`, etc.) still works when no objects are selected, and is still used internally by the free-shape commands. It is not advertised by the new hints. `add` remains available in the multi-line script console.

### Hint and help updates

- Hints are selection-aware: for example, with 3 selected points `circle` shows `circle（3 个已选点 → 三点外接圆）`; with one selected point it explains that the point is the centre; with two points it explains the diameter default, `circle center`/`circle through`, and the radius-solution side rule.
- The hint panel lists the new geometry commands, free shape names and legacy utility commands. Empty input starts with the selection summary and a short positional-syntax reminder.
- `help` in the quick command opens the multi-line console and prints the updated command reference, including the selection-driven geometry syntax.

## Dynamic constructions

New object types:

| Type | Label | Stored construction |
| --- | --- | --- |
| `geoLine` | 直线 | two points, point + angle, parallel, perpendicular, or perpendicular bisector |
| `geoRay` | 射线 | two points (first = start) or point + angle |
| `geoSegment` | 线段 | two points or point + length + angle |
| `geoCircle` | 圆 | circumcircle, centre+through, centre+radius, diameter, through-two+radius, centre+segment-radius, segment-diameter, segment-radius, through-two+segment-radius |
| `geoMidpoint` | 中点 | two points or a segment |
| `geoPolygon` | 多边形 | ordered list of point references |
| `geoMirror` | 镜像 | source object + axis |
| `geoMirrorPoint` | 对称点 | source point + axis |

- These objects store **object references and numeric parameters**, not baked coordinates. The evaluator resolves references every time the document changes.
- Reference-parameter fields are hidden from the normal right-panel parameter editor; the equation panel explains the construction (for example `过 uiA、uiB、uiC 的外接圆`, `连接 A、B 的线段`, `以 A 为圆心、半径 0.8 的圆`). Only truly free numeric parameters (for example a centre-radius circle's radius, or a polar segment's length/angle) are editable there.
- The old free primitives are now labelled **自由线段** and **自由圆** so they are distinguishable from constructed lines/circles. The palette labels changed to match.
- Double-click point flow now creates a dynamic `geoSegment`, not a coordinate-baked `line`:
  - an existing point endpoint is referenced directly;
  - an uncreated intersection endpoint is auto-objectified as an `intersectionPoint` and then referenced;
  - a free endpoint is auto-objectified as a free `point` and referenced;
  - the new segment is selected. Dragging the source point or moving the source objects moves the segment.
- Direct-click/hover intersections now use the same analytic intersection path as construction objects.
- A dependent point (intersection, midpoint, mirror, vertex, curve point, chain point) is evaluated, not stored as a free coordinate.

## Precision and fitting

- Lines (including rays and finite segments) and circles have analytic representations. Intersections are exact formulas for:
  - line × line (including rays and segments, respecting each object's domain);
  - line × circle;
  - circle × circle.
- This replaces the polyline sampling fallback whenever both sides are analytic. It fixes the reported symmetric-circle failure: two equal-radius circles centred at (-1, 0) and (1, 0) intersect at `(0, ±√3)`, and a line through those intersection points lies exactly on `x = 0` (passing through the origin). The smoke test asserts the intersection coordinates to `1e-12` and the line's origin distance to `1e-12`.
- Other curve types (arcs, ellipses, heart, rose, spiral, Lissajous, wave, expressions, point chains, etc.) still fall back to the polyline intersection path; their precision is bounded by their sampling.
- Circle/arc/ellipse tessellation now chooses its own segment count from a chord-error budget (target `1e-4` local units, clamped to safe limits). The manually editable `segments` field is hidden for these three types and ignored by their renderers. New constructed circles use the same automatic sampling (`autoCircleSegments`).
- Sampled parametric curves (rose, spiral, Lissajous, heart, wave, parametric, polar) still expose their sample count because arbitrary expressions need manual control.
- New constructions and analytic primitives keep full double-precision parameters; no rounded display values are stored. Intersection points keep an anchor coordinate only to choose which intersection is intended when a pair has several; the evaluated position is recomputed from the analytic intersection.

## Dragging free points

- In Select mode, press and drag a free point (type `point`) to move it on the active plane. The drag preserves the pointer-to-point grab offset, respects 2D and 3D plane projection, and uses the inverse group transform for grouped points.
- Movement starts after a small drag threshold. During the drag the document is updated transiently; on release one undo snapshot is committed. Clicking without moving still behaves as a normal click (selection), and pointer cancellation restores the original document.
- The evaluated dependent graph updates live: constructed segments, union lines, circles, intersections, midpoints, mirror objects and polygons that reference the point follow it. The smoke/UI tests verify this with a 3-point circumcircle: dragging a defining point changes the dependent circle, and Undo restores it.
- Intersection points, midpoints, mirror points, vertex points, curve points and chain points are dependent outputs; they are not directly draggable free points.

## Recentering and navigation

- **Double-tap Space** while the command panel is open with empty text closes the panel and recenters the view (resets pan and 2D/3D yaw/elevation offsets; zoom is preserved).
- Double-clicking **empty canvas no longer recenters**. Double-clicking a point still starts point-flow line creation.
- A single Space opens the command panel. The view hint now reads `双击空格归中` and `空格命令（自动使用已选对象）`.
- Topbar 归中 / 重置视图 remain available.
- The old anchor-centre chip, anchor context and `.editor-command-anchor` styling were removed.

## Verification

Commands run:

```text
pnpm typecheck
node scripts/test-editor.mjs
pnpm build
node scripts/editor-ui-check.mjs 9335
```

`test-editor.mjs` additions cover:

- selection-driven `line`, `ray`, `segment`, angle/polar forms, domains and analytic directions;
- all new circle modes, including 3-point circumcircle, diameter, centre/through roles, centre+radius, through-two+radius, segment diameter/radius, centre+segment-radius and two-points+segment-radius;
- moving a free point changes dependent line/segment analytics;
- mirror points and mirrored circles follow a source point;
- selection-based `intersection`: two symmetric circles produce exactly `(0, ±√3)` and the line through them passes through the origin; the same check is run for old free circles;
- the existing free-primitive, guide, point-chain and persistence tests.

Live Electron/CDP QA passes the previous heart/intersection/group/undo/point-snap/hinge/3D/preview/save flow and adds:

- quick command with a point selected: `point` then `circle 0.8` uses the selected point as centre, with no `x=`/`radius=` hint text;
- selected-point circle equation uses the point reference;
- hover intersection creation and dynamic point-flow segment to an uncreated intersection (the intersection is auto-objectified; the segment is `geoSegment`);
- selected point + Space circle with the old centre chip absent;
- Ctrl-selecting 3 point rows, typing `circle` and seeing the circumcircle hint, then creating the circle;
- dragging a circumcircle defining point and observing the dependent circle re-tessellate; Undo restores the prior view/geometry;
- direct intersection on a point-chain line;
- 3D preview drag;
- double-tap Space recenter restores the pre-pan screenshot exactly, while double-clicking a verified empty canvas spot does not recenter;
- save bridge explicit-path write.

Screenshots:

- `artifacts/editor-v4-selection-command.png` — command panel with selected point chip and selection-aware circle hint.
- `artifacts/editor-v4-selection-circle.png` — circle created from the selected point.
- `artifacts/editor-v4-drag-dependency.png` — 3-point circumcircle after dragging its defining point; the point, dependent circle and 3D preview follow.
- Previous-round captures (`editor-v2-*`, `editor-v3-*`) remain available as historical references for the earlier flows.

## Implementation notes

- New: `src/renderer/editor/analytic.ts` (analytic lines/circles, exact intersections, reflection/group transforms, auto circle sampling) and `src/renderer/editor/geometryCommands.ts` (selection-driven geometry command handlers).
- Extended: `model.ts`, `schemas.ts` (new object types and hidden parameter fields), `document.ts` (constructed objects, intersection points), `evaluate.ts` (dynamic geometry evaluation and analytic maps), `commands.ts` (geometry dispatch, context selection, command help), `quickCommands.ts` (selection-aware hints without positional-declaration noise), `equations.ts` (equations for the new types), `constructors.ts` (automatic circle/arc/ellipse tessellation), `EditorApp.tsx` (selection chips, no anchor centre, dynamic point flow, free-point dragging, transient drag history, double-tap Space recenter).
- `scripts/test-editor.mjs` and `scripts/editor-ui-check.mjs` were extended as described above.

## Remaining limitations

- Analytic exactness covers lines and circles. Ellipses, arcs, point chains and general expression curves still intersect via sampled polylines, and their precision depends on sampling; only circle/arc/ellipse tessellation is automatic.
- Free point dragging is implemented for `point` objects, including grouped points. Dependent point types are not editable/draggable directly, and old free polygons' vertex points remain dependent.
- There is still no general constraint solver or user-defined constraint language. Dynamic behavior is provided by the constructions implemented in this round.
- Legacy utility commands (`style`, `segstyle`, `set`, `chain`, `group`, `plane`, `corners`, old named `intersect A B`) keep their named-argument forms; automatic selected-object injection currently applies to the geometric construction commands listed above.
- The old `intersect A B` creates an "intersection set" object; the selection-driven `intersect`/`intersection` creates independent `intersectionPoint` objects. Both paths remain.
- The free-primitive `segments` fields for parametric curves remain editable; the field is hidden only for circle, arc and ellipse.
- The current tests exercise free-point dragging and undo for ungrouped points; the grouped-point inverse transform is implemented but not yet covered by an automated drag test.
- No final-render/export UI, timeline or general plane-link solver was added in this round.
