# Editor 05 — solution chooser, rectangle/ellipse commands, line+point planes, symmetry and Delete

Date: 2026-12-16 (Asia/Shanghai)

This round addresses the follow-up review: ambiguous constructions must ask the user instead of silently picking a side; plane creation needs a line+point workflow with a dihedral angle defaulting to perpendicular; mirroring must work with guides and points and expose individual segments; center symmetry is added; rectangle/ellipse get command support; and Delete/Backspace remove the selected objects.

> Historical note: the chooser wording in this round used “left/right” for the two sides of A→B. Since [docs/editor-06.md](editor-06.md), the displayed labels follow the actual orientation of A→B (上方/下方, 左侧/右侧, or diagonal quadrants); `left`/`right` remain available as script keys relative to A→B. Rotational symmetry and the R repeat shortcut are also covered in editor-06. Since [docs/editor-07.md](editor-07.md), guides are purple, the hinge guide copies described in this round are replaced by automatic plane-intersection lines, and the in-app file/edit buttons moved to the native menu.

## 1. Ambiguous constructions now ask the user

### Circle through two points with a radius

Selecting two points and entering a radius (or selecting a segment whose length is the radius) has two solutions:

- `circle 1.2` with two points, or `circle` / `circle radius` with two points + one segment.
- The command no longer creates a circle on the first Enter. It keeps the quick-command panel open and shows a choice block:
  - **圆心在 A→B 左侧**
  - **圆心在 A→B 右侧**
- The user picks by clicking a choice, or by pressing `1` / `2` (the same works for more than two choices when applicable). `Enter` while choices are pending asks the user to choose instead of silently accepting a default; `Esc` closes the panel.
- The choice buttons include a short detail line; the hint above them explains that `circle 2 left` / `circle 2 right` can also be typed directly for scripts or keyboard users.
- `left` is the left side of the directed vector from the first selected point A to the second B; `right` is the other side. Reversing the selection order swaps the labels geometrically.
- A radius exactly equal to half the point distance has one solution and is created directly; a radius smaller than half the distance is rejected with an error.

### Rectangle from two points + height

`rectangle 1` with two points (or `rectangle` with two points + one selected segment) has two solutions:

- **矩形在 A→B 左侧**
- **矩形在 A→B 右侧**

The same chooser / `left` / `right` syntax is used. The first two points define the side, and the numeric height / segment length is the other side.

### Mirror axis and center-symmetry center

The same choice mechanism resolves role ambiguity:

- `mirror` with more than one line-like selected object asks **which line is the symmetry axis** (`以 X 为轴`). The remaining selected objects are the sources.
  - With exactly one line-like object selected, that line is the axis (no choice needed).
  - Explicit form: `mirror <轴名>` (also `reflect`/`symmetry`) chooses the axis by name; it does not have to be selected, and if it is selected it is removed from the sources.
  - The chooser can also be reached from the left-panel **线对称（镜像）** button; it opens the same quick-command choice panel.
- `central` with more than one point-like selected object asks **which point is the symmetry center** (`以 X 为中心`).
  - With exactly one point-like object selected, that point is the center.
  - Explicit form: `central <中心点名>` (also `centersym`/`centralsym`/`pointmirror`); the center may be selected or just named.
  - The left-panel **中心对称** button opens the same choice panel.

The left-panel symmetry section lists the current selection order and indicates whether the axis/center is already unique or will be chosen after execution.

### Constructions that remain unique

- 2 points + no radius for `circle` → diameter circle.
- 3 points → circumcircle; 1 point + radius → point-centre circle; 1 segment → diameter circle.
- **Ellipse**:
  - 2 points + other semi-axis / segment: the two points are one axis' endpoints; the perpendicular semi-axis defines the unique ellipse. (Mirroring the minor-axis direction produces the same ellipse, so there is no left/right choice.)
  - 3 points → first two are foci, third is on the ellipse; unique.
  - 1 point + two semi-axes (+ optional rotation) → unique.
- **Rectangle**:
  - 3 points → first two define a side, third determines the other side's direction and length; unique.
  - 1 point + width/height (+ optional angle) → unique.
  - 2 points with no height → axis-aligned rectangle with the two points as opposite corners. This is a deliberate convention ("轴向对角矩形"), not a hidden left/right solution; use 3 points or 1 point + angle for a rotated rectangle.
- Plane-from-line-point uses a signed dihedral angle; see §3 for its convention.

### Choice UI details

- The choice block is generic and is driven by `CommandOutcome.choices`; the command layer returns `{ key, label, detail }` choices and does not mutate the document when asking.
- The quick-command panel displays `请选择（N 项）` and one button per choice; `executeQuickChoice` reruns the same command with the selected key in the command context.
- Circle/rectangle chooser keys are `left` / `right`; mirror keys are `axis:<objectId>`; center-symmetry keys are `center:<objectId>`.
- Explicit `left`/`right` tokens remain supported for circle/rectangle in scripts; explicit axis/center names are supported for mirror/central.
- `1`/`2` keyboard selection is handled in the quick-command input; for more than 9 choices only click selection applies.
- Multiple-choice results are also reported to the script console as instructions (for scripts, use the explicit `left`/`right` or axis/center name).

## 2. Rectangle and ellipse commands

Both names are selection-driven when objects are selected. When **nothing** is selected, `rectangle` and `ellipse` keep their old meaning and create the default free primitive, so existing direct commands/scripts remain compatible. Use the palette or `add` for arbitrary free parameters.

### `rectangle`

| Selection / arguments | Result |
| --- | --- |
| `rectangle` with 2 points | Axis-aligned rectangle; the points are opposite corners |
| `rectangle <height>` with 2 points | Side = A→B, other side = height; two solutions → left/right chooser |
| `rectangle` with 2 points + 1 selected segment | Side = A→B, other side = segment length; two solutions → chooser |
| `rectangle <width> <height> [angle]` with 1 point | Rectangle centred on the point; rotation defaults to 0° |
| `rectangle` with 3 points | First two are a side; third point's perpendicular offset defines the other side and its side |

Examples:

```text
# 1 selected point
rectangle 4 2
rectangle 4 2 30

# 2 selected points: diagonal or side+height
rectangle
rectangle 1.5

# 3 selected points
rectangle
```

### `ellipse`

| Selection / arguments | Result |
| --- | --- |
| `ellipse <rx> <ry> [angle]` with 1 point | Ellipse centred on the point; rotation defaults to 0° |
| `ellipse <other半轴>` with 2 points | The points are one axis' endpoints; the number is the other semi-axis |
| `ellipse` with 2 points + 1 selected segment | Segment length is the other semi-axis |
| `ellipse` with 3 points | First two are foci; third is a point on the ellipse |

Examples:

```text
# 1 selected point
ellipse 2 1
ellipse 2 1 30

# 2 selected points
ellipse 0.5

# 3 selected points (foci + on-curve point)
ellipse
```

An ellipse needs more information than a circle: two arbitrary points alone cannot determine one, so `ellipse` with only 2 selected points and no radius/segment reports a usage error.

### Dynamic object types and fitting

- New types: `geoRectangle` (`矩形`) and `geoEllipse` (`椭圆`), created with hidden construction modes and references; they update when defining points/segments move.
- `geoRectangle` renders four line strokes. Its sides are exposed as analytic line segments, so intersections with lines/circles stay exact; the rectangle can also be split at point objects and selected per segment.
- `geoEllipse` renders one sampled closed curve. Its sample count is chosen automatically from the larger semi-axis using the same chord-error budget as circles (minimum 32, capped by the common auto-fit cap). Ellipse intersections still use the sampled-polyline fallback because the analytic kernel currently covers lines and circles only.
- Editable fields:
  - `geoRectangle` center+size: 宽、高、旋转角°; side+height: 另一边长; diagonal and three-point modes: no free numeric fields.
  - `geoEllipse` center+radii: 半轴 X、半轴 Y、旋转角°; axis endpoints: 另一半轴; segment/foci modes: no free numeric fields.
- Equations are provided for all modes (e.g. `以 q1、q2 为一边、由 q3 决定另一边的矩形`, `以 f1、f2 为焦点且过 eOn 的椭圆`).
- Hint text for both commands adapts to the current selection and explains the chooser when a construction has two solutions.

## 3. Plane from a line and a point

### UI

- The left plane section now has:
  - **二面角°** input, default **90** (perpendicular);
  - **由辅助线建平面** (old hinge workflow, kept);
  - **由交线与点建平面** (new workflow; enabled when exactly one line-like object and one point-like object are selected on the active plane).
- Select one of: 直线 / 射线 / 线段 / 辅助线, plus one of: 点 / 交点 / 中点 / 对称点 / 中心对称点. Selection order is irrelevant; the plane is created on click.
- Only the dihedral angle is supplied; origin and orientation are computed automatically. Leaving the field at its default uses **90°** (two-plane perpendicular). Negative angles are accepted for the other tilt direction.
- The new plane becomes the active plane, its guide copy is shown, and the selection is cleared.

### Command

```text
plane from                 # selection-driven; default angle 90°
plane from 45              # selection-driven; angle 45°
plane from <线> <点>       # explicit names; default angle 90°
plane from <线> <点> 30    # explicit names; angle 30°
plane from angle=45        # angle= form is also accepted
```

The explicit-name form does not require selecting the objects first. The selected line and point must belong to the active plane.

### Geometry

- The selected line's **supporting line** is the intersection line of the base plane and the new plane. A finite selected segment is treated as its supporting line for the intersection; its direction sets the new plane's local X axis.
- The new plane origin is the **foot of the perpendicular from the selected point to the intersection line**:
  - if the point lies on the intersection line, the origin is exactly that point;
  - if the point is off the line, the origin is its projected foot (the console message says so).
- The dihedral angle rotates the base plane's normal around the directed intersection line:
  - `0°` → same orientation as the base plane;
  - `90°` → perpendicular to the base plane;
  - positive angles follow the line object's direction (first→second for two-point lines/segments); negative angles tilt to the other side. The input accepts any finite number.
- A construction guide is added to the new plane from local `(-2.2, 0)` to `(2.2, 0)`, marking the intersection line through the origin (the new local X axis).
- The old `plane hinge` command/button still exists; its default angle was changed to 90° as well to match the same "default perpendicular" convention.

## 4. Mirror compatibility and center symmetry

### Per-segment selection and guides on mirrored objects

- Root cause fixed: `geoMirror` had been listed in `UNSPLITTABLE_TYPES`, so mirrored geometry was never split into selectable render segments. It has been removed from that set.
- In addition, the render-splitting pass for `geoMirror` and `geoCentralMirror` includes the reflected images of all point coordinates. This means that if a source line/guide is split by a point, the mirrored copy is split at the reflected position even when the point object itself was not explicitly mirrored. The mirrored object can therefore be clicked segment-by-segment.
- QA verifies: a line with a point, mirrored across an axis, can be clicked as one segment; the right panel shows `1 段已选`; toggling the segment-level guide turns only that segment into a thin blue guide.
- Default object style is inherited from the mirror source (including `guide`), and mirrored points copy `markerRadius`. Per-segment style overrides are not copied automatically; re-select segments on the mirrored object to apply segment-specific styles.

### Mirror with guides and points

- Axis candidates: 直线、射线、线段、辅助线. Sources: any object, including points and helper lines.
- Point sources create `geoMirrorPoint` objects; curve sources create `geoMirror` objects.
- `geoMirror`/`geoMirrorPoint` equations describe source and axis; points are usable in later constructions (circle, line, symmetry, etc.).
- When more than one line-like object is selected, the user chooses the axis through the choice panel; with a single line-like object, it is automatically the axis. `mirror <轴名>` is available for scripts/explicit axis selection.
- The left symmetry section shows current selection order and whether the axis is already unique or will be chosen after execution.

### Center symmetry

- New commands: `central`, `centersym`, `centralsym`, `pointmirror`.
- Selection:
  - exactly one point-like object selected → that point is the center;
  - multiple point-like objects → chooser lists each possible center; explicit `central <中心点名>` also works;
  - remaining selected objects are sources.
- New object types:
  - `geoCentralMirror` (`中心对称`) for non-point sources;
  - `geoCentralMirrorPoint` (`中心对称点`) for point sources.
- Transformation: every point maps to `2·C − P`; analytic lines/circles are reflected via the same point transform and rebuilt; sampled strokes are mapped point-by-point. The result is dynamic and follows the center/source points.
- Like line mirrors, mirrored objects inherit source default style and are split at both original point coordinates that fall on them and reflected point coordinates. Points are usable as centers/sources/snap targets in later commands.
- The left panel has a **中心对称** button; it opens the choice panel when the center is ambiguous.
- Moving a source updates both line-mirror and center-symmetry results; tests/QA cover points, guides and circles.

## 5. Delete / Backspace

- Pressing **Delete** or **Backspace** while not typing in an input/textarea/select/contentEditable removes the current selection:
  - all selected objects (on the active plane and any other plane containing the selected IDs);
  - if a group is selected in the group list, the group and its members are deleted.
- Selection, stroke selection and any active point-flow are cleared; one undo history entry is committed.
- Delete/Backspace are ignored while the quick-command input is open or while a text-entry field has focus, so text editing is unaffected.
- The view hint now includes `Delete 删除`; the command help documents the shortcut.
- Deleting a source object leaves dependent objects in place; if they reference the deleted object, the normal evaluator/construction error reporting applies (there is no cascade delete).

## Verification

Commands run:

```text
pnpm typecheck
node scripts/test-editor.mjs
pnpm build
node scripts/editor-ui-check.mjs 9335
```

`scripts/test-editor.mjs` additions cover:

- two-solution circle outcomes: choices/no-creation first, `choice: 'left'` and `'right'` produce centres on opposite sides, radius exact;
- rectangle modes: center+size, diagonal, side+height with left/right chooser, 3-point side construction; dynamic update after moving a diagonal point;
- ellipse modes: center+radii, axis endpoints + other semi-axis, 3-point foci+on-curve; incomplete 2-point ellipse error;
- mirror with guide as source/axis: choice outcome and explicit axis, guide-style inheritance, reflected split segments;
- guide as mirror axis with a point source; center symmetry for points, guides and circles; reflected split segments; dynamic updates after moving the source;
- `plane from`: selection-driven default 90°, off-line point foot, reversed selection, explicit names, angle 45°/30°; new origin, normal angle, local X along line, guide copy;
- previous tests for selection commands, circle modes, intersections (including symmetric circles), rectangle/ellipse legacy free primitives, groups, guides and persistence.

Live Electron/CDP QA passes all previous steps and adds:

- circle two-solution chooser: panel stays open, two choices shown, no circle exists before choosing, clicking a solution creates the circle;
- rectangle 3-point and ellipse 3-point commands typed into the quick command with selection-aware hints;
- plane-from-line+point: selection button enabled, default angle field is 90, new plane created, message confirms the point lies on the line and is the centre, guide copy present;
- mirror axis choice through the symmetry button chooser, a single mirrored segment selected, and its segment-level guide toggled;
- center-symmetry button with a center choice, creating a `中心对称点`;
- Delete and Backspace remove selected objects (and do not remove unrelated ones);
- the earlier heart/intersections/group/undo/point-snap/hinge/3D/preview/save, quick-command, guide, point folder, point-flow and double-tap-recenter steps.

Screenshots:

- `artifacts/editor-v5-circle-choice.png` — two-solution circle chooser in the command panel.
- `artifacts/editor-v5-rectangle-ellipse.png` — dynamic rectangle/ellipse commands via selection.
- `artifacts/editor-v5-plane-selection.png` — line+point selection, default 90° dihedral control and enabled plane button.
- `artifacts/editor-v5-plane-from-line-point.png` — new plane created from the intersection line and point.
- `artifacts/editor-v5-mirror-segment-guide.png` — one mirrored segment selected and made a guide.
- `artifacts/editor-v5-central-symmetry.png` — central symmetry point created from the symmetry button.
- Earlier `editor-v2-*`, `editor-v3-*`, `editor-v4-*` captures remain historical references.

## Implementation notes

- `commands.ts`: `CommandContext.choice`, `CommandChoice`, `CommandOutcome.choices`; program execution propagates choices; plane `from`; help updates; default hinge angle 90.
- `geometryCommands.ts`: side/choice parsing, circle/rectangle two-solution handling, rectangle/ellipse constructors, mirror/central explicit axis/center and chooser outcomes, source default-style inheritance.
- `evaluate.ts`: new `geoEllipse`, `geoRectangle`, `geoCentralMirror`, `geoCentralMirrorPoint` evaluation; rectangle analytic edges; ellipse auto sampling; reflected split coordinates; mirrored objects removed from the unsplittable set.
- `analytic.ts` / `constructors.ts` / `schemas.ts` / `equations.ts` / `model.ts`: new types, visibility, equations, auto circle/ellipse sampling.
- `planeOps.ts`: `addPlaneFromLineAndPoint` (foot origin, line-aligned X axis, dihedral rotation, guide copy).
- `EditorApp.tsx`: generic choice UI and state, keyboard 1/2 selection, plane-from-line+point button, symmetry buttons, Delete/Backspace handler, selection-order/axis display.
- `quickCommands.ts`: selection-aware hints for rectangle/ellipse, chooser guidance, mirror/central role hints, plane from mention.
- `scripts/test-editor.mjs` and `scripts/editor-ui-check.mjs`: coverage described above.

## Remaining limitations

- Two-point `rectangle` without a height is **axis-aligned by convention** (opposite corners). It does not ask among the infinitely many rotated rectangles with that diagonal; use 1 point + width/height + angle or 3 points for a rotated rectangle.
- Ellipse rendering/intersection is sampled; it is not yet part of the analytic line/circle intersection kernel. Rectangle edges are analytic line segments.
- Automatic tessellation remains limited to circles, arcs and ellipses (and new ellipse/rectangle construction sampling); arc/star/heart/rose/spiral/expression curves still use sampled-polyline intersections.
- Arc, star, rose, etc. do not have selection-driven ruler-and-compass commands; they remain palette/free-primitive commands (ellipse/rectangle are the new geometry commands this round).
- `plane from` uses the supporting line of the selected line-like object and the selected point on the active plane only. The plane tilt sign follows the reference line's direction; negative angles tilt the other way. For an off-line selected point, the plane origin is its foot, not the point itself.
- Mirror/center symmetry inherit the source object's **default** style; per-segment style overrides are not copied to the mirror. Re-select mirrored segments to apply overrides.
- Mirror/center symmetry preserve object references; deleting a source leaves dependents in place, so construction errors may appear until they are fixed/deleted.
- Delete/Backspace delete whole selected objects (or the selected group and its members), not individual segment styles; there is no cascade delete and no confirmation prompt.
- Role choices (mirror axis, central center) are only requested when multiple candidates are selected; with exactly one candidate it is automatic. The explicit `mirror <轴名>` / `central <中心点名>` forms are available for scripts.
- General constraint solving, plane-link graphs, grouped-point drag automation, timeline/keyframes and final-render/export remain future work.
