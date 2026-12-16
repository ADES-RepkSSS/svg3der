# Editor 06 — direction-aware solution labels, rotational symmetry, R repeat and open-source release

Date: 2026-12-16

> Historical note: following [docs/editor-07.md](editor-07.md), construction guides render purple instead of the blue described below, the auto-created hinge guide copies were replaced by automatic plane-intersection lines, and the in-app Open/Save/Undo/Redo buttons moved to the native application menu. The rest of this round's behaviour is unchanged.

This round addresses four requests:

1. The solution chooser no longer describes choices as “left/right” when that wording does not fit the geometry. Labels now follow the actual orientation of A→B (above/below, left/right, or a diagonal position).
2. A rotational-symmetry workflow is added, with both a **single rotated copy** and a **full-orbit rotational symmetry** mode.
3. **R** repeats the last operation using the current selection while carrying over the previous command, numbers and resolved solution/role choices.
4. Project documentation is finished, the repository is published publicly on GitHub under `ADES-RepkSSS`, and the project is released under the MIT license.

The repository is [ADES-RepkSSS/svg3der](https://github.com/ADES-RepkSSS/svg3der). See [LICENSE](../LICENSE).

---

## 1. Direction-aware multi-solution labels

### The problem

For a circle through two points with a given radius, or a rectangle built from two points and a height, there are two solutions. Previously the chooser always said:

- `圆心在 A→B 左侧`
- `圆心在 A→B 右侧`

If A and B lie on the same horizontal line, the two solutions are above and below that line, so calling them “left” and “right” was misleading. The same issue appears for rectangles. The wording now follows the actual orientation of the directed segment A→B.

### Label rule

The two sides are still the two sides of the directed line A→B (the left normal and its opposite). The **displayed name** is derived from the direction of the actual solution relative to the midpoint:

- The line is mostly **horizontal** → `上方` / `下方`
- The line is mostly **vertical** → `左侧` / `右侧`
- The two components are near-equal (diagonal) → a quadrant name such as `左上方` / `右下方`

The choice text now reads, for example:

- `圆心在 chA→chB 的上方`
- `矩形在 A→B 的左上方`
- `圆心在 A→B 的左侧`

The detail line is also orientation-aware, e.g. `以 A→B 为基准，该解位于 上方。`

The helper is `sideDirectionLabel` / `sideChoices` in `src/renderer/editor/geometryCommands.ts`. The direction vector for each solution is the left normal of A→B multiplied by the side sign; the label is chosen from the dominant component(s). Reversing A and B swaps the two labels.

| Directed segment A→B | First solution (side +1) | Second solution (side −1) |
| --- | --- | --- |
| horizontal, left-to-right | 上方 | 下方 |
| horizontal, right-to-left | 下方 | 上方 |
| vertical, upward | 左侧 | 右侧 |
| vertical, downward | 右侧 | 左侧 |
| diagonal up-right (45°) | 左上方 | 右下方 |
| diagonal down-right (45°) | 右上方 | 左下方 |

The same rule is used for both the **circle** and **rectangle** ambiguous branches.

### UI, hints and scripts

- Choice labels and details adapt automatically. The chooser still works by click or with `1`/`2`.
- Quick-command hints now say the panel labels follow the actual orientation of A→B instead of promising “left/right”.
- The `help` text no longer tells users that the two circle/rectangle solutions are chosen with `left/right`; it tells them to choose in the panel.
- For scripts, the old explicit keys remain valid as **relative sides of A→B**: `left` means the left normal of A→B and `right` its opposite, regardless of how the labels are displayed. This is documented in [docs/editor-05.md](editor-05.md) and in the chooser message shown to script users. For example, with `chA=(0,0)`, `chB=(1,0)`, `circle 2 left` produces the circle whose centre is above the line, matching the chooser label `上方`.
- Mirror-axis and centre-symmetry choices are unaffected (they already name the selected object, e.g. `以 A 为轴` / `以 B 为中心`).

### Tests and QA

- Smoke tests assert the labels for horizontal, vertical and 45° diagonal A→B pairs, including rectangle labels.
- The UI QA scenario for the circle chooser now expects `上方` / `下方` for horizontal points.
- Regressions cover explicit `left`/`right` resolution and the resulting analytic circles.

The existing chooser screenshot is refreshed as `artifacts/editor-v5-circle-choice.png` (now with `上方`/`下方` labels for the horizontal test points).

---

## 2. Rotational symmetry

Both requested modes are implemented:

- **Single rotation** — one rotated copy per source object, using the given angle.
- **Full-orbit rotational symmetry** — generate the complete orbit of copies so that source + copies form an n-fold rotational arrangement.

### Commands

```text
rotate [中心点名] [角度°]
rotatesym [中心点名] [角度°]
```

- `rotate` creates one rotated copy per source.
- `rotatesym` creates the full orbit (n−1 copies per source).
- The angle defaults to **90°** when omitted.
- One token may be the angle and one may be an explicit centre object name, in either order. Examples: `rotate 90`, `rotate rotCenter 90`, `rotate 90 rotCenter`, `rotate rotCenter` (default 90°), `rotatesym 60`, `rotatesym rotCenter 60`.
- The existing alias-free command style is retained: no `x=`/`y=` syntax is required for these selection-driven commands.

`rotate` and `rotatesym` are listed in `help` and in the Space quick-command suggestions/hints.

### Selection rules and centre chooser

- One or more selected objects are the **sources**.
- A chosen centre must be a point-like object (free point, midpoint, intersection point, curve/vertex point, mirrored/central/rotated point, etc.).
- If exactly one point-like object is selected, it is automatically the centre; all other selected objects are the sources.
- If multiple point-like objects are selected, the command returns a **centre chooser** with `以 X 为中心` choices. Click a choice, press `1`/`2`, or use an explicit centre name to avoid the chooser.
- If the same object is both the centre and a source, it is excluded from the sources (the centre itself is not rotated as a source).
- At least one source object besides the centre is required.
- The explicit form accepts a centre name that is not selected; selected objects are then all used as sources.
- As with mirror/central symmetry, a single `name=` may be specified only when exactly one copy will be created; multi-copy actions reject it.

Example with a unique centre:

```text
# selected: rotCenter (point), rotSource (guide/segment/circle/...)
rotate 90
# -> one copy, selection becomes the rotated copy
```

Example with two selected points (chooser):

```text
# selected: rotCenter, rotSourcePoint
rotate 90
# -> chooser: 以 rotCenter 为中心 / 以 rotSourcePoint 为中心
```

### Angle rules

**Single rotation (`rotate`)**

- Positive angles rotate counter-clockwise in the plane's local coordinates; negative angles rotate clockwise.
- Angle is required to be finite and must not be 0° or an integer multiple of 360° (those would produce a duplicate of the source).
- The entered angle is stored and displayed as entered (e.g. `270` is not rewritten to `-90`).
- `360`, `0`, `720`, ... are rejected with an error.

**Full-orbit rotational symmetry (`rotatesym`)**

- The absolute angle must divide 360° evenly (tolerance 1e-6): examples are `30°`, `45°`, `60°`, `72°`, `90°`, `120°`, `180°`.
- The order is `n = 360 / |angle|`; the source remains at 0° and the command creates `n − 1` copies per source at positive multiples of `|angle|`.
  - `90°` → 4-fold, 3 copies per source.
  - `60°` → 6-fold, 5 copies per source.
  - `180°` → 2-fold, 1 copy per source (equivalent to centre symmetry).
- The sign of the angle does not change the resulting set of orbit copies; the copies are generated at positive multiples of `|angle|`. The command text (and R's recipe) keeps the angle as typed.
- The angle must be non-zero and divide 360° with an order of at least 2; in practice `|angle|` is at most 180°. An angle such as `100°` is rejected with an error explaining that the angle must divide 360°.
- To keep the object list manageable, a single full-orbit action is capped at **72 generated copies in total**; `90°` on up to 24 sources is within the cap, while `5°` on two sources would be rejected.

### UI

The **对称** section now contains:

- `线对称（镜像）` and `中心对称` buttons (unchanged)
- A `旋转角°` numeric field, default **90**
- `旋转一次` → `rotate <angle>`
- `旋转对称（整圈）` → `rotatesym <angle>`

Both rotation buttons are enabled only when the selection can yield a centre + sources (at least two selected objects with at least one point-like object). If the selection has multiple point-like candidates, clicking a rotation button opens the centre chooser. Clicking `旋转对称（整圈）` with an angle that does not divide 360° opens the quick-command panel pre-filled with the attempted command and its error so the angle can be adjusted. The same error-panel mechanism is used for other symmetry-button command errors.

The selection-order hint now names the automatic centre for both centre symmetry and rotation (`中心对称/旋转中心：...`).

Screenshots:

![Rotate once and R repeat](../artifacts/editor-v6-rotate-once-repeat.png)

![Full rotational symmetry](../artifacts/editor-v6-rotational-symmetry.png)

### Object types and dynamics

Four new dependent object types are registered in the model, schemas, evaluator, equations and type lists:

| Type | Label | Visible parameters | Meaning |
| --- | --- | --- | --- |
| `geoRotate` | `旋转` | `旋转角°` (`angleDeg`) | Single rotated copy of a non-point source |
| `geoRotatePoint` | `旋转点` | `旋转角°`, `标记半径` | Single rotated copy of a point source |
| `geoRotationalSymmetry` | `旋转对称` | — | One copy from a full orbit (non-point source) |
| `geoRotationalSymmetryPoint` | `旋转对称点` | `标记半径` | One copy from a full orbit (point source) |

Stored parameters for all four: `source`, `center`, `angleDeg`; full-orbit types additionally store hidden `stepAngleDeg`, `stepIndex` and `stepCount`. Full-orbit copies are separate objects (the source is not replaced), each referencing the original source and centre, so moving/dragging the source or centre updates all copies. Single-copy types expose an editable `旋转角°` field; full-orbit copies deliberately keep their step fields hidden so one copy cannot silently break the symmetry.

Geometry implementation:

- Rotation is applied in the active plane's local coordinates:
  `P' = C + R(angle) · (P − C)`.
- Lines, guides, segments, rays and circles use the exact analytic transform path (`transformAnalytic`), so analytic intersections remain exact after rotation.
- Other source geometry is rotated at stroke level; ellipse/arc/free-curve sampling is inherited from the source.
- The rotated objects inherit the source's default style, including guide and marker radius; per-segment style overrides are not copied (same policy as mirror/centre symmetry).
- Rotated objects split at rotated images of all point coordinates, like mirrored objects, so individual rotated segments can be selected and styled.
- Equations:
  - Single: `rotSource 绕 rotCenter 旋转 90°`
  - Full orbit: `source 绕 center 的整圈旋转对称（步长 90°，第 1/3 份）`
- Full-orbit point copies are marker points, counted in the **点** folder and available as centres/sources for later commands.
- Guides and points can be sources; guides/intersection points participate in the usual guide/visibility and snapping rules.

Example workflow:

1. `add point name=rotCenter x=0 y=0`
2. `add guide name=rotSource x1=1 y1=0 x2=2 y2=0`
3. Select `rotSource`, Ctrl-click `rotCenter`.
4. Click `旋转一次` (or run `rotate 90` / `rotate rotCenter 90`).
5. Select a different source, then press **R** to repeat with the remembered centre and angle.

### Tests and QA

Smoke tests cover:

- Single rotation of a point and of a segment, exact analytic line rotation and point coordinates.
- Full orbit of a point (90° → 3 copies) and of a non-point source.
- Centre chooser for two selected points and resolution through `center:<id>`.
- Rejection of a non-divisor full-orbit angle.
- Dynamic updates after moving the source and after editing a single-copy angle.
- `repeatChoice` metadata used by R for auto/explicit centres.

UI QA covers:

- Default angle 90.
- `旋转一次` button and equation.
- R repeat with a changed source selection and remembered centre/angle.
- `旋转对称（整圈）` creating 3 copies at 90° and the console message `4 等分，共 3 个副本`.

---

## 3. R — repeat the last operation

### Behaviour

Pressing **R** (not while typing in an input/textarea/console or while the quick-command panel is open) repeats the last successful operation **immediately**, using:

- the **current selection** for the object inputs, and
- the **command text and numeric arguments** from the last operation, including a resolved direction/axis/centre role.

The viewport hint lists `R 重复`; the console logs `已重复上一次操作：<command>` and the command's normal result messages. Created objects are selected, just like a normal command run.

### What is remembered

The recipe is stored after a successful:

- quick command execution (single-line Space command),
- single-line script/console command (`运行` or Ctrl+Enter with exactly one executable line), or
- symmetry/rotation button action (`mirror`, `central`, `rotate`, `rotatesym`).

The recipe contains the **command text** and, when applicable, the resolved choice:

- `left` / `right` for circle and rectangle two-solution constructions;
- `axis:<objectId>` for mirror-axis choices and automatic unique axes;
- `center:<objectId>` for centre-symmetry/rotation choices and automatic unique centres.

Automatic unique axes/centres are remembered too, so R can still reuse them when the new selection contains only sources. If the last command had an explicit centre/axis name in the command text (e.g. `rotate rotCenter 90`), that text is kept and the explicit role is reused on repeat.

Not remembered / not updating the recipe:

- failed commands and cancelled choosers;
- multi-line scripts (the previous recipe is kept; a multi-line script cannot be described by one command + one role);
- palette buttons, group/ungroup and plane-creation buttons;
- selecting objects, undo/redo, saving/loading dialogs, style edits made from the inspector.

The recipe is cleared when a project is opened; it is in-memory and naturally resets on reload. Undo/redo does not clear it.

### How choices are reused

- **Circle/rectangle side choices** (`left`/`right`) are always carried over as the relative side of the new A→B. This is deterministic, but note that the displayed direction name depends on the new A/B order: reversing new A and B swaps the actual above/below (or left/right) result. If the last command text already contained an explicit `left`/`right`, that text is replayed and the same relative side is used.
- **Mirror axis / central-symmetry centre / rotation centre**:
  1. If the remembered role object is still selected, R reuses it.
  2. If it is not selected, and the current selection **mixes** role candidates with other objects (for a mirror axis: at least one line-like mixed with non-line objects; for a centre: at least one point-like mixed with non-point objects), R lets the current selection decide the new role: the single candidate becomes the role, and multiple candidates open the usual chooser.
  3. Otherwise (the selection contains only role candidates, or no candidates at all), R reuses the stored role object if it still exists, and treats every selected object as a source. This is what makes “select only new source objects, press R” work even when the new sources are themselves points or lines:
     - selecting only new point sources for a rotation/centre-symmetry repeat keeps the remembered centre;
     - selecting only new line sources for a mirror repeat keeps the remembered axis;
     - selecting only non-point sources for rotation or non-line sources for mirror also keeps the remembered role.
  - To make R adopt a new centre/axis, include the new candidate together with a non-candidate source (for a centre: e.g. a new point plus a circle; for a mirror axis: e.g. a new line plus a circle or point), or run the command explicitly. A selection consisting solely of points (or solely of lines) is treated as sources, not as a new role choice.
- If the repeated command needs a decision, the normal choice panel opens.
- If the stored axis/centre object has been deleted and cannot be recovered, the command errors; the quick-command panel opens with the recalled command and the error.

Examples:

```text
# Circle with radius + chosen side
select chA, chB
circle 1.2
choose 上方                 # remembered: circle 1.2 + left
select newA, newB
R                           # circle 1.2 on the same relative side of newA→newB

# Single rotation + remembered centre
select rotCenter, rotSource
click 旋转一次              # rotate 90, remembered centre
select another source only   # even if that source is a point
R                           # rotate 90 around the remembered rotCentre

# Explicit centre
select source
rotate rotCenter 60         # recipe text already contains rotCenter
select another source
R                           # rotate rotCenter 60
```

### Errors and no-history feedback

- With no recipe, R opens the quick-command panel with `还没有可重复的操作：请先执行一条命令。`
- If repeating fails (for example, the current selection is not sufficient), the panel opens pre-filled with the last command and the error, so the command can be edited; **Esc** closes it and the selection can be changed before trying R again.
- R is ignored while the quick-command panel is open and while focus is in an input, textarea (including the script editor), select or contenteditable element. This protects typing `r` in commands and scripts.
- R is handled before the Ctrl/⌘ shortcut block; it has no Ctrl/Alt/Meta modifier requirement and Shift+R works as well.

### Scope and limitations

- R repeats **commands**, not arbitrary UI actions: palette shape insertion, plane buttons, group operations and inspector edits are not recorded.
- A single `name=` in the last command is replayed verbatim. If it would collide with an existing object, the command errors in the panel; remove or change the name there. (Commands that create multiple copies already reject a single `name=`.)
- A multi-line script does not update the recipe; run a single-line command or a button action to set it.
- The recipe is not persisted across app restarts or project opens.
- There is one recipe, not a history stack; pressing R twice repeats the same recipe (updated with any newly resolved role from the previous repeat). Undo does not remove it.

### Tests and QA

- Smoke tests assert `repeatChoice` for side choices and auto/explicit symmetry roles.
- UI QA verifies:
  - after choosing a circle solution, adding two new points, selecting them and pressing R, a second circle is created with the same radius and relative side;
  - after `旋转一次`, selecting a different source only and pressing R, a second rotated copy is created around the remembered centre with angle 90°;
  - after `旋转一次` of a guide, selecting only a new **point** source and pressing R, the new point is rotated around the remembered centre (the point is treated as a source, not as a new centre);
  - the repeat message is present in the log and the equation reflects the new source.

---

## 4. Open-source release

- GitHub account: `ADES-RepkSSS`
- Public repository: [https://github.com/ADES-RepkSSS/svg3der](https://github.com/ADES-RepkSSS/svg3der)
- License: **MIT** — see [LICENSE](../LICENSE)
- Repository description: SVG3DER — a local, offline procedural dynamic 2D/3D magic-circle geometry editor built with Electron, React, TypeScript and WebGPU.

The repository contains the editor/renderer source, scripts, docs, README, LICENSE, benchmark results and the screenshot/media assets used by the docs. Build outputs and dependencies are intentionally untracked (`node_modules/`, `dist/`, `dist-electron/`, logs and the generated `artifacts/editor-save-test.json`).

The upload uses the existing local GitHub credentials for `ADES-RepkSSS`; no credentials are stored in the repository. The initial branch is `main`.

Quick start from a fresh clone remains:

```powershell
pnpm install
pnpm build
pnpm start
```

The project is still a development prototype (no packaged installer, no video/SVG export, etc.); see [README](../README.md) and [docs/editor-05.md](editor-05.md) for the broader limitation list.

---

## 5. Verification for this round

All commands were run from the workspace root with the local Node/pnpm toolchain:

- `pnpm typecheck` — passed.
- `pnpm test:editor` — passed:
  `Editor smoke OK: 1530 lines, 1518 pick segments, 2 planes, 1 group.`
- `pnpm build` — passed (Vite still prints its advisory that the renderer chunk is slightly over 500 kB; it is not an error).
- `node scripts/editor-ui-check.mjs 9335` — passed all previous steps plus:
  - `circle two-solution chooser OK` (now asserting `上方` / `下方`)
  - `R repeat (new selection, same values/choice) OK`
  - `rotation once + R repeat + full rotational symmetry OK`
  - `Delete/Backspace selection deletion OK`
  - `save bridge OK`

New artifacts from QA:

- `artifacts/editor-v6-rotate-once-repeat.png`
- `artifacts/editor-v6-rotational-symmetry.png`
- refreshed `artifacts/editor-v5-circle-choice.png`

---

## 6. Notes for future rounds

- Rotational symmetry copies are separate objects, not one compound orbit object. Editing a full-orbit copy's centre/source affects only that copy; changing the step/order globally would require creating a new orbit (or a future compound-orbit type).
- Full orbit currently requires an exact divisor of 360° and caps total generated copies at 72. A future version could offer explicit “copies” counts independent of the angle, or a compound orbit object with editable order/step.
- The direction naming for diagonal segments uses quadrant names; when the two normal components are nearly equal the dominant-component threshold decides between cardinal and quadrant wording. The script-level `left`/`right` keys are always relative to A→B and are unaffected by the display wording.
- R's role reuse is heuristic by design (still-selected role → new selection → stored role). If a future round adds more ambiguous roles (e.g. multiple mirror axes with explicit priorities), the same `repeatChoice` mechanism can be extended.
- The quick-command panel is reused for R errors; a dedicated inline repeat-error toast could replace it if the panel-based workflow becomes noisy.
- The Vite chunk-size warning can be addressed with code splitting once the renderer is split further; it does not affect runtime correctness.
