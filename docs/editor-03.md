# Editor 03 — Space quick commands, grouped points, drag line flow and per-segment guides

Date: 2026-12-16 (Asia/Shanghai)

> Historical note: the guide colour described in this round (`#4f8fd6`, thin blue) was changed to purple (`#b26bff`) in [docs/editor-07.md](editor-07.md). All other guide behaviour (thin, no glow, hidden from preview) is unchanged.

This round addresses the interaction costs reported in the editor review: command entry, point clutter, large point markers, double-click point construction, polygon corners, guide styling, intersection picking on point-chain lines, native-looking equations, and 3D preview interaction.

## Space quick command

- Pressing **Space** outside a text input opens a single-line command panel over the viewport. It focuses immediately.
- The panel updates as the user types:
  - command/shape suggestions for a command prefix;
  - parameter hints (e.g. `radius=`, `segments=`, select options) for the current shape;
  - object/group/plane name suggestions for commands that take references;
  - style field suggestions, including `guide=true|false`;
  - live usage/detail text for the current command.
- **Enter** executes immediately. **Esc** closes. **Tab** accepts the first suggestion; suggestions are also clickable.
- Errors stay visible in the panel and are also written to the script/log area.
- The old multi-line console is now hidden by default and opens from the topbar **脚本** button. It remains available for programs, notes and logs. `help` in the quick panel opens the script/log panel.
- Space no longer pans. Pans are available with middle drag, three-finger touch, or right-drag in 2D; right-drag orbits in 3D.

### Direct drawing commands

All palette shape names can be used directly as commands, plus `add <type>` remains supported:

```text
circle radius=1.4 name=c1
ellipse rx=1.4 ry=0.8 name=e1
rectangle width=2 height=1.2 name=r1
line x1=-1 y1=-1 x2=1 y2=1 name=l1
polygon sides=6 radius=1.2 name=p1
triangle radius=1 name=t1
square width=2 name=s1
pentagon radius=1 name=p5
hexagon radius=1 name=p6
heart scale=0.5 name=h1
parametric xExpr="cos(t)" yExpr="sin(t)" name=curve1
```

New primitive types this round: **ellipse** and **rectangle**. Rectangle edges are separate logical strokes. The old `starPolygon` constructor is removed from the palette and new-object commands; old project files containing it still load/evaluate for compatibility.

### Point-centred commands

- Double-click a point/intersection/curve point/vertex point in Select mode to start the point context.
- Instead of moving/clicks to finish a line, press **Space** to open the quick command panel with that point as the centre context.
- New shapes with centre parameters (`cx`, `cy`) use the point's local coordinates as defaults unless `cx=`/`cy=` are explicitly given by the command.
- Example: double-click `anchorP` → Space → `circle radius=0.4 name=centerCircle` → Enter creates the circle centred at `anchorP`. The panel shows a `中心 anchorP` chip and the console message records the centre.
- This context currently applies to centre-based shape creation, not to arbitrary `set`/`style` operations.

## Points

- Point-like object types (`point`, `intersectionPoint`, `curvePoint`, `vertexPoint`) all share one **点（N）** folder in the object list. It is collapsed by default, expands on click, and shows the selected point count. This keeps long intersection/vertex point chains out of the main object list.
- Default point markers were reduced from roughly `0.04–0.045` to `0.02` local radius. Existing saved points with a larger stored markerRadius are preserved.
- Polygon and rectangle creation now automatically adds dependent **vertex point** objects for every corner. They follow the source shape and side-count changes; deleting the source removes its vertex points. Side-count changes synchronize the corner points.
- Old polygons/rectangles without corners can be repaired with the object-panel **补齐拐角点** button or `corners <object>`.
- Vertex points are proper point-like references: they can be selected, chained, used as line-flow endpoints, and commands can reference them.

## Point interactions

### Hover intersections

- As the pointer moves near a crossing of two curve-like objects, a small cyan intersection ring is shown even if no intersection object exists yet.
- The marker uses the same geometric intersection logic as click creation, but is transient/visual only.
- Clicking at the crossing still creates/selects a persistent dependent intersection point.
- Hover-assist and direct intersection picking now treat **pointChain** and **connect** lines as valid curve sources again, in addition to ellipse/rectangle. This fixes point-chain lines not accepting intersections.

### Double-click line flow

- **Double-click a point** starts a rubber-band line from that point in Select mode.
- Moving the pointer snaps the endpoint to:
  1. the nearest existing point-like object;
  2. the nearest uncreated curve intersection;
  3. otherwise the cursor's position on the active plane.
- Clicking (or pressing and dragging to release with line flow active) finishes a normal `line` object. The endpoint is stored at the snapped local coordinates, and the new line is selected.
- During the flow, a temporary dashed cyan line, anchor ring and intersection hover ring are drawn in an SVG overlay; the line is committed to the document only when the destination is chosen.
- Esc cancels the flow; Space switches to point-centred command entry (see above).
- Uncreated intersections used as endpoints are not auto-objectified; the line's endpoint is a coordinate. Lines created this way are fixed-coordinate line objects, not endpoint-constrained links.

## Guides and segment splitting

### Guide flag

- `StrokeStyle` now has a `guide` flag. It can be toggled in the right-panel style editor or with `style <object> guide=true` / `segstyle <object> <strokeId> guide=true`.
- In the main editor view a guide stroke is always drawn as a fixed thin blue engine line (color `#4f8fd6`, width `0.58`) with no glow, regardless of other style values.
- Guide strokes and plane helper frames are omitted when evaluation is called with `includeGuides: false`. The 3D preview inset uses this path; the final render/export path is intended to use the same option.
- The main 2D/3D editor views keep guides visible so they remain editable. The 3D preview inset shows the clean artwork only.

### Automatic splitting at points

- Point-like objects lying on a curve now split that curve into separate **render logical strokes** at the point coordinates. Examples:
  - place a snapped online point (`curvePoint`) on a line → that line becomes two selectable pieces;
  - create an intersection point at a crossing → both source curves are split at that crossing;
  - place curve/intersection points on polygon/pointChain edges → those edges split further.
- Each piece has its own style key (color, width, glow, opacity, guide) and can be styled without changing the whole object.
- Canonical geometry (`strokesByObject`) remains unsplit, so dependent point references, intersections, vertex points and point tools keep stable coordinates. Rendering and picking use a separate `renderStrokesByObject` map.
- Closed strokes need at least two interior points to split (one point on a circle is not enough to create separately styleable arcs); open strokes split with one or more interior points.
- Split-point tolerance is `0.003` local units. Closed-curve point coordinates are excluded near 0/1 so endpoints do not create zero-length pieces.

## Equation panel

- The right object editor now shows an equation/closed-form description above the parameter controls for every object type, for example:
  - circle: `(x − 0.6)² + (y − 0.4)² = 0.4²`;
  - line/guide: `(x, y) = A + t·(B−A)`;
  - parametric/polar: the current `xExpr`/`yExpr`/`rExpr` and parameter range;
  - intersection points: `A ∩ B`;
  - vertex points: source shape and corner index.
- All defined numeric, select and expression parameters remain editable below the equation. Structural reference fields (source object, indices, intersection pair) are shown in the reference/equation text rather than as free-form inputs.

## 3D preview

- The 3D preview inset is now interactive: drag to orbit and use the wheel to zoom.
- It evaluates with `includeGuides: false`, so guide lines and plane helper frames do not appear in the preview.
- Guides remain visible in the main editor views for construction.

## Cursor and navigation

- The custom viewport cursor was extended from 64×64 to 128×128 px while keeping the center gap and thin crosshair.
- Space pan was removed to make Space the command shortcut. Navigation now uses:
  - zoom: wheel;
  - pan: middle-drag, three-finger touch, or right-drag in 2D;
  - 3D orbit: right-drag in 3D (and left-drag on the 3D preview inset).

## Implementation notes

- New/changed modules:
  - `src/renderer/editor/quickCommands.ts`: command/shape/parameter hint generation.
  - `src/renderer/editor/pointer.ts`: 2D/3D local↔screen projection and ray-plane conversion.
  - `src/renderer/editor/equations.ts`: human-readable equations.
  - `src/renderer/editor/evaluate.ts`: guide filtering, render-stroke splitting, canonical/render split.
  - `src/renderer/editor/constructors.ts`: ellipse/rectangle geometry and point-based stroke splitting.
  - `src/renderer/editor/document.ts`: vertex points, polygon corner sync and split helpers.
  - `src/renderer/editor/project.ts`: guide and new-style persistence.
  - `src/renderer/editor/commands.ts`: direct shape commands, aliases, guide fields, point-centre context, `corners`.
- The old `starPolygon` type remains in the schema/evaluator only for loading legacy projects; new UI/commands do not offer it.

## Verification

Commands run:

```text
pnpm typecheck
pnpm test:editor
pnpm build
```

The smoke test now also covers:

- direct drawing commands for circle/ellipse/rectangle/triangle/polygon;
- automatic polygon corner points and side-count synchronization;
- point-anchored shape commands;
- canonical vs render stroke counts after point-based splitting;
- per-segment guide flag removing exactly one split segment from `includeGuides:false` evaluation;
- guide visibility filtering;
- point-chain intersection creation via the batch command.

Live Electron/CDP UI QA passes:

- the previous heart/direct-intersection/group/undo/point-snap/hinge/3D-plane/preview/save flow;
- Space quick command with live hints and Enter execution;
- equation panel for a created circle;
- guide toggle in the style panel;
- grouped/collapsed point list and 0.02 point marker radius;
- polygon corners automatically exposed as vertex points, with the polygon (not a vertex) selected after creation;
- hover intersection marker and double-click point line flow to an uncreated intersection;
- double-click point → Space → point-centred circle creation;
- direct intersection on a point-chain line;
- 3D preview drag state and release;
- save bridge explicit-path write.

Screenshots:

- `artifacts/editor.png` — current default empty start
- `artifacts/editor-v3-command.png` — Space quick command/hints
- `artifacts/editor-v3-guide.png` — thin blue guide line hidden from 3D preview
- `artifacts/editor-v3-hover.png` — hover intersection marker
- `artifacts/editor-v3-line-flow.png` — double-click point line flow result
- `artifacts/editor-v3-anchored-command.png` — point-centred command result
- `artifacts/editor-v3-chain-intersection.png` — point-chain line intersection
- `artifacts/editor-v3-preview-drag.png` — draggable 3D preview

## Remaining limitations

- No dedicated final-render/export UI yet; `includeGuides:false` is wired into the preview and is the path to use for future final output.
- Line-flow lines are not endpoint-constrained; uncreated intersections used as endpoints are stored by coordinates and are not automatically turned into point objects.
- Automatic split style keys shift when split point sets change; re-apply segment overrides if a point is inserted/removed.
- Points remain click/snap placed, not draggable. Double-click flow is available; point dragging is still future work.
- Grouping a source object together with its dependent points/intersections applies group transforms in source order plus the dependent object's own group; avoid grouping dependent points with their source unless that double transform is intended.
- Narrow screens and very large point folders may still need scrolling. The lower script/log panel is hidden by default and opens behind **脚本**.
- Native save/open dialogs remain implemented but not driven by the automated CDP test (the save bridge is tested).
- The previous timeline/keyframe, Fourier playback and fade-animation work remains unimplemented; the earlier dynamic-effects design note still stands.
