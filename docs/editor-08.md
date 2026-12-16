# Editor 08 — timeline mini-program, fx parameter expressions and fullscreen fly camera

Date: 2026-12-16

This round implements:

1. **3D fullscreen preview is now navigable**: mouse drag turns the view and WASD (plus Q/E, Shift and wheel) flies the camera; a small toolbar keeps play/pause, time, camera reset and exit reachable.
2. **A timeline**: a document-level, multi-line mini-program computes named numeric variables from `time` every frame; those variables (and `time`) can be used directly in object parameters, so geometry changes in real time while the timeline plays or is scrubbed.
3. **fx parameter expressions**: every visible numeric/integer object parameter can be switched from a literal number to a formula; existing expression-curve parameters can also use timeline variables and `time`.

User-approved choices from this round:

- Fullscreen camera: **drag to turn + WASD fly**, enabled only in fullscreen preview (normal 3D view keeps its orbit controls). No pointer lock.
- Timeline program form: **multi-line mini script** with variable assignments and `if / else if / else`, not a keyframe or single-expression table.
- Program scope: **assignments + if/else, deterministic per-frame recomputation**; no loops, user functions, arrays or persistent cross-frame state.
- Program application: **Apply button / Ctrl+Enter**; invalid drafts do not replace the running program.
- Parameter integration: **fx toggle on numeric/integer params**; existing curve expressions also get timeline variables and `time` (`t` stays the local curve parameter).
- Timeline time variable: **`time`** in seconds. `t` is reserved (curve-local).
- Timeline end: **user-set duration**, default **10 s**, **loop off by default**, and when a non-looping timeline reaches its end during fullscreen preview, **fullscreen exits automatically**. The user can pause at any time and move the camera.
- Timeline UI: **bottom panel, collapsed by default**, opened from the topbar **时间轴** button or 视图 → 时间轴.

Repository: [ADES-RepkSSS/svg3der](https://github.com/ADES-RepkSSS/svg3der) · MIT · version 0.3.0.

中文版本（AI 生成）：[editor-08.zh-CN.md](editor-08.zh-CN.md)。

---

## 1. Timeline UI and playback

Open **时间轴** from the topbar (or 视图 → 时间轴). The panel sits between the viewport and the bottom script console and is closed by default.

Controls:

- **播放 / 暂停** (also Space in fullscreen), **回到开头**, current time / duration, a scrub slider.
- **时长** in seconds (0.1–3600, default 10), **循环** (off by default), **速度** (0.25x, 0.5x, 1x, 2x, 4x; default 1x).
- **时间程序** textarea with **应用** (or Ctrl+Enter), draft validation status, and error lines.
- **变量当前值**: the variables assigned by the applied program, with their current numeric values.
- The end note: with loop off, a timeline reaching its end stops in the editor and exits fullscreen when playing in fullscreen preview.

Playback semantics:

- Time is stored as session state (not in the document/undo stack/project file); duration, loop, speed and program are part of the document and are saved/undone normally. Current time starts at 0 in a new/opened project.
- While playing, the WebGPU render loop advances time, re-evaluates the program and all expression-drive geometry at display refresh rate. The React time/variable display is throttled to about 20 Hz (50 ms) to keep the editor responsive; rendered geometry updates every frame.
- Non-looping playback stops at duration. If it reaches the end in fullscreen preview, `exitFullscreenPreview` runs automatically. Pressing play at the end (loop off) restarts from 0.
- Loop on wraps at duration and does not auto-exit fullscreen. The loop checkbox is off by default per the requested behaviour.
- Shortening duration below the current playhead clamps the time; if playing, the end rule applies. Scrubbing while playing continues from the new time.
- New File closes the timeline panel and resets time to 0/stopped; Open resets time to 0/stopped and closes the panel, loading the project's stored timeline settings/program.
- The timeline playhead/play/pause/seek are session controls and are not command-journal entries (they are analogous to view controls). Program, duration, loop, speed and fx parameter edits are document edits, logged as commands (see §4).

Default timeline values: `duration = 10`, `loop = false`, `speed = 1`, `program = ''`. Projects saved before this round load with those defaults.

---

## 2. Timeline mini-program

The program runs once per evaluation/time point. **Every run starts from scratch**: all variables assigned anywhere in the program are initialized to 0, then statements execute, and the final variable values are exposed to parameter expressions. This makes scrubbing, looping and replay deterministic — there is no cross-frame state and no accumulation.

Example:

```text
# animate a radius, then hold at 1.3 after 3 seconds
amp = 0.7 + 0.4 * sin(time)
if time > 3 {
  amp = 1.3
}
```

### Language summary

- Built-in input: **`time`** (seconds, current playhead; clamped to 0..duration).
- Statements (newline or `;` separated):
  - assignment: `name = expression` (reassignment allowed; later writes win);
  - conditional: `if <expression> { ... }`, optional `else if <expression> { ... }`, `else { ... }`; nested blocks allowed;
  - bare `{ ... }` blocks are accepted.
- Expressions:
  - numbers (decimals/exponents), identifiers, parentheses, unary `+ - !` / `not`, binary `+ - * / ^ %`, comparisons `< <= > >= == !=`, logical `&& ||` and keyword forms `and or not`.
  - `^` is right-associative (`2^3^2 = 512`); `%` is floored modulo (matching `mod()`, e.g. `-1 % 3 = 2`).
  - Conditions use numeric truthiness: 0 and NaN are false; nonzero/Infinity true. Comparisons/logicals return exactly 1/0. `&&`/`||`/`ifelse` evaluate their operands eagerly (the language has no side effects).
- Functions (shared with the expression engine): `abs, acos, asin, atan, atan2, ceil, clamp, cos, cosh, deg, exp, floor, fract, hypot, ln, log, max, min, mod, pow, rad, round, sign, sin, sinh, sqrt, tan, tanh`, plus animation helpers `mix(a,b,t)`, `lerp` (alias), `smoothstep(edge0,edge1,x)`, `step(edge,x)`, `ifelse(condition,whenTrue,whenFalse)`.
- Constants: `pi`, `e`, `tau`.
- Comments: `# ...` and `// ...` to end of line.
- Supported keywords: `if`, `else`, `and`, `or`, `not`. Loops (`for`, `while`), user functions, arrays, strings, `true`/`false`, `**`, `/* */` and lone `&`/`|` are rejected with targeted errors.
- Reserved names (assignment or read rules): `time` is readable; `t`, constants, function names and keywords cannot be assigned; `t` is reserved and not readable (the error points to `time`). Identifiers/functions are case-sensitive in the program (e.g. `SIN(0)` is rejected).
- All assigned variables are global to the program (including assignments inside branches); variables not assigned on a branch default to 0. Variables can be read before assignment (0).
- Validation: unknown variables/unknown functions/arity are compile errors; final NaN/±Infinity values are runtime issues (`ok:false`, finite variables still returned, bad ones shown as `—` in the variable list). Non-finite intermediate values that are overwritten are fine.
- Limits: source 100k chars, 5000 statements, block/expression nesting 64, AST depth 256; limits produce clear issues instead of hangs.
- Errors show source line/column, e.g. `第 2 行第 5 列：未知变量 "foo"。`, in the draft area and in the evaluator error panel (the applied program can also report runtime issues in the timeline panel).

The textarea keeps a draft. Editing does not change the running program until **应用** (button or Ctrl+Enter). A syntactically invalid draft shows line/column issues, keeps the previous applied program, and disables Apply. Applying a valid program runs a `timeline program` command, logs it in the command journal, and updates variables immediately at the current time.

An empty program still permits direct use of `time` in fx/curve expressions; it simply defines no named variables.

---

## 3. fx parameter expressions

Every **visible numeric/integer parameter** of an object gets an **fx** button to the right of its number input (sliders remain for literal values):

- Numeric mode: number input (and slider if the parameter defines one) + fx button.
- Expression mode: text input + active fx button + evaluated hint. The input accepts variables from the applied program and `time`, plus the shared math functions/constants, e.g. `amp`, `amp * 2`, `sin(time)`, `clamp(0.5 + 0.2*sin(time), 0.2, 1)`.
- The evaluated hint shows the value at the current timeline time, e.g. `= 1.0546`; errors show `错误：…` and the fx-off button is disabled until the expression is valid. Expressions with unknown variables are still stored (so a variable can be defined afterwards) and display the evaluation error until it resolves.
- Toggling fx on starts from the current literal value, wrapped as an expression literal like `(0.8)`. If a typed expression is itself a plain number (e.g. `1.2`), it is stored as `(1.2)` so it stays in expression mode through the command parser, copy/paste and project save/load instead of silently collapsing to a numeric literal.
- Toggling fx off evaluates the expression at the current time, applies the parameter's integer rounding and min/max clamp, and stores that number.
- Numeric parameter expressions only see timeline variables, `time`, constants and math functions; they do not implicitly see other object parameters. Parameters are clamped/rounded according to their schema when evaluated (for example `sides` stays an integer, `radius` respects its min).
- **Curve expression parameters** (parametric `x(t)`/`y(t)`, polar `r(t)`) also receive timeline variables and `time`, in addition to their existing numeric-parameter environment. Their local curve parameter `t` still overrides the global name (and `t` is reserved in the program), so existing curves keep working. Timeline variables take precedence over same-named numeric object fields in these curve expressions.
- Which parameters: all visible numeric/integer parameters (positions, radii, sizes, angles, counts, curve/hidden geometry controls that are exposed, plus derived geometry parameters such as radius/width/angle). Hidden internal parameters, style fields (colour/width/glow/opacity), plane transforms and group transforms are not expression-capable in this round.
- Point dragging: dragging a free point writes numeric `x`/`y` literals; if those parameters were expressions, the drag replaces them with literals at the drop position. Use timeline variables in `x`/`y` for animated points instead of dragging them.
- Evaluation: numeric params are resolved per object per evaluation; the evaluator/constructor paths see resolved numbers and curve expressions receive the timeline environment. Invalid expressions produce an object construction error in the right panel and omit that object's geometry while the rest of the document continues.
- Persistence/copy: expression strings are stored in `object.params` and survive project save/load and copy/paste command scripts. `object add`/`set` accept expressions for numeric params; `set` validates syntax, while unknown variables and non-finite results are reported by evaluation. Copying an object does not copy the timeline program itself (timeline definitions are document-global; see limitations).
- Command journal: fx edits are `set` commands (e.g. `set tlCircle radius=amp`), so they are replayable and visible in the journal. Expression literal wrapping appears in the command as `(0.8)`.

The right-panel hint below the parameters explains the fx button and the topbar timeline entry.

---

## 4. Commands, journal and persistence

New timeline commands (also listed by `help` and in the quick-command reference):

```text
timeline set [duration=10] [loop=false] [speed=1]
timeline program "escaped program text"
```

- `timeline set` updates duration/loop/speed on the document timeline, validates values (`loop` accepts true/false/1/0/on/off/yes/no; duration/speed must be positive and are clamped to their ranges), and returns a summary. It works without requiring a plane.
- `timeline program` is recognized **before** normal line tokenization so program text may contain comments and arbitrary punctuation. The UI emits a JSON string, e.g.:

  ```text
  timeline program "# animated radius\namp = 0.7 + 0.4 * sin(time)\nif time > 3 {\n  amp = 1.3\n}"
  ```

  Leading `\n`/`\r`/tabs/quotes are escaped by `JSON.stringify`; the command layer decodes the quoted JSON argument (so quoting, comments with quotes, etc. are safe). A rest-of-line string without quotes is accepted as a one-line program. Invalid programs are rejected with compile issues and do not replace the stored program.
- UI actions use `runUiCommand`, so successful actions are journaled and undoable:
  - Apply program → `timeline program ...` (summary “应用时间程序”, coalesced by merge key);
  - duration/loop/speed edits → `timeline set ...` (summary per control, coalesced);
  - fx parameter edits → `set <object> <key>=...` (expression/string values are quoted as needed; numeric literals remain numbers).
- Play/pause/seek and fullscreen camera movement are session controls, not journal entries (like view/selection). Program/time replay for a document is done by the `timeline program` and `timeline set` entries plus parameter/copy commands; the self-contained **复制本面命令** script covers objects/groups, not the global timeline program.
- Timeline commands appear in the journal with the current plane badge. 复制本面历史 includes them if they were recorded on that plane; program commands with embedded `\n` remain single-line encoded commands and replay correctly.
- Copy/paste of objects with expression params works because numeric params accept expression strings; the copied object uses the same document-global variables/time. Object copy does **not** include the timeline program, and whole-plane-as-new creates a new plane in the same document, so it shares the same timeline. A self-contained replay script copied into a different project would need the timeline program applied there first.
- R repeat is unchanged: it still only repeats the last quick/console/symmetry recipe. Timeline program/settings and fx edits are journaled but are not R recipes.
- Project files include `document.timeline`; older projects without it receive the defaults. Current playhead/play state are not saved. The project format version remains 1 with the new optional field.

Undo/redo restores timeline program/settings and fx params through the document history; current playhead time is not undone, but a duration change is clamped by an effect if the playhead would exceed it.

---

## 5. Fullscreen preview camera

The fullscreen preview is no longer a static, click-to-exit view; it is a view-only 3D scene with a free-fly camera. **Camera controls are enabled only in fullscreen preview** (normal 3D view keeps its existing orbit/pan/zoom controls).

When entering fullscreen:

- The camera starts from the current 3D view if the editor is in 3D mode, or from the 3D preview inset camera if the editor is in 2D mode. The initial pose matches the orbit camera (`createFreeCameraFromView` mirrors `computeCameraPose`'s editor 3D framing).
- All editor chrome (topbar, panels, tools, timeline, console, 3D inset, hints) is hidden; the WebGPU canvas fills the window and the native window enters fullscreen. Guides are hidden; non-guide plane-intersection lines keep their user colour; selection outlines are not rendered.
- The overlay owns pointer/keyboard input for the camera and playback; editing shortcuts do not leak through.

Controls:

| Input | Action |
| --- | --- |
| Left (or right) mouse drag | Turn the view (FPS-style: drag right looks right, drag up looks up; no pointer lock). Yaw is free; pitch is clamped to ±1.45 rad. |
| W / S (or ↑ / ↓) | Fly forward / backward along the view direction (includes pitch). |
| A / D (or ← / →) | Strafe left / right. |
| Q / E | Move down / up in world space. |
| Shift (hold) | 2.5× movement speed. |
| Mouse wheel | Move forward / backward along the view. |
| R | Reset the camera to the pose captured when fullscreen was entered. |
| Space | Play / pause the timeline. |
| Esc / F11 | Leave fullscreen preview. |
| 退出全屏 button | Leave fullscreen preview. |

Movement speed is 3.2 world units/second (2.5× with Shift); frame delta is clamped to 0.1 s so returning from a paused/background tab does not teleport the camera. Pressing R restores the initial pose; re-entering fullscreen reinitializes from the current editor 3D/preview view.

The bottom overlay contains the control hint and a compact toolbar: 播放/暂停, current time / duration, 重置镜头, 退出全屏. Clicking the overlay background no longer exits fullscreen (the background is the drag surface); use Esc, F11, or 退出全屏. The overlay sets `data-camera` (position; yaw; pitch) for automated UI tests.

Timeline/fullscreen interaction:

- If the timeline is playing when fullscreen is entered, it keeps playing. If it is paused, it stays paused; Space or the toolbar starts it.
- Space pauses/resumes while staying in fullscreen; the camera (drag, WASD, wheel, R) works while playing or paused, so the user can pause at any moment and move the camera.
- With loop off, reaching the timeline end while in fullscreen automatically exits fullscreen preview. With loop on, playback wraps and fullscreen remains.
- If the user pauses and the playhead is at the end (loop off), fullscreen stays open; pressing play restarts from 0 and will auto-exit at the end.
- Exiting fullscreen by Esc/F11/button/OS clears held camera keys and drag state; the editor's 2D/3D mode and view are preserved.

Camera implementation details:

- `FreeCameraState` is `{ position, yaw, pitch }` with forward = `[-sin(yaw)cos(pitch), sin(pitch), -cos(yaw)cos(pitch)]`, right = `[cos(yaw), 0, -sin(yaw)]`, world up = Y. `moveFreeCamera` normalizes direction when the combined input length exceeds 1, so diagonal movement is not faster; Q/E are world vertical.
- `rotateFreeCamera` adds yaw and clamps pitch to ±1.45. `computeFreeCameraPose` uses the editor's 38° FOV and near/far 0.1/120.
- Helper tests compare the initial fly camera against `computeCameraPose` for default and six non-default view states, check forward/target alignment and projected NDC, cover WASD/QE sign and diagonal speed, pitch clamps, immutability, and pose projection.

![Fullscreen preview with the camera at the entry pose](../artifacts/editor-v8-fullscreen-preview.png)

![Fullscreen preview after mouse drag + W flight](../artifacts/editor-v8-fullscreen-camera.png)

---

## 6. Verification

With the local Node/pnpm toolchain:

- `pnpm typecheck` — passed (renderer + Electron configs).
- `node scripts/test-timeline-program.mjs` — passed:
  `Timeline program tests OK: 1000 runs in 5.8 ms (0.006 ms/frame).`
  Covers assignments, time, if/else-if/else, comparisons/logicals (symbol and keyword), comments, helpers, stateless determinism, unknown variable/function/reserved errors, syntax errors with positions, unsupported constructs, limits, non-finite runtime issues and 1000-run performance.
- `node scripts/test-camera-fly.mjs` — passed:
  `Camera fly OK: default eye [3.7427, 2.5096, 10.5804], 7 orbit->fly views, 26 WASD/EQ combos, pitch clamp +/-1.45, max viewProj delta 4.05e-6, max NDC delta 3.98e-6.`
- `node scripts/test-editor.mjs` — passed:
  `Editor smoke OK: 1529 lines, 1517 pick segments, 2 planes, 1 group.`
  The new timeline section covers default timeline values, `timeline set`/`timeline program` (including JSON-encoded multi-line programs and rejection of invalid programs/drafts), `amp`/`phase` evaluation at multiple times and determinism, fx numeric params on a circle radius, direct `time` in point coordinates, timeline variables in a parametric curve expression, a missing-variable per-object error while unrelated objects still evaluate, copy/paste preserving expression params, and timeline settings/program/params surviving a project round trip.
- `pnpm build` — passed. Vite reports the renderer chunk at about 575 kB (advisory over 500 kB; not an error).
- `node scripts/editor-ui-check.mjs 9335` — passed all historical steps plus:
  - timeline panel opens from the topbar; default time/duration/loop checks;
  - invalid program draft shows errors and disables Apply; valid program applies via button and via **Ctrl+Enter**;
  - variable table shows `amp` and its value; fx button on circle radius turns it into an expression; the evaluated hint follows `0.7` at t=0 and `1.3` at t=4;
  - play/pause, time advance, pause stability, duration edit, default non-loop; command journal contains `timeline program`, `timeline set duration=6`, and `set tlCircle radius=amp`;
  - fullscreen F11 hides all chrome/timeline, starts from the expected camera; mouse drag rotates the camera without exiting; holding W moves it; R restores the initial camera; Space starts/pauses/resumes timeline playback while fullscreen; Esc exits;
  - non-looping playback ending in fullscreen automatically exits fullscreen and stops at 1.20 s; editor chrome returns;
  - Delete/Backspace and save-bridge checks remain green.

Round-8 artifacts:

- `artifacts/editor-v8-timeline.png`
- `artifacts/editor-v8-fullscreen-preview.png`
- `artifacts/editor-v8-fullscreen-camera.png`

![Timeline panel with program, variables and fx radius](../artifacts/editor-v8-timeline.png)

---

## 7. Notes and limitations

- **Program model**: assignments + if/else only; no loops, user functions, arrays, strings, persistent state, keyframes, easing curves or timeline keyframe lanes. Every run starts all variables at 0 and recomputes from `time`, which is what makes scrubbing/loop/replay deterministic. For accumulation-like effects use formulas of `time` (e.g. `floor`, `fract`, `mod`, `sin`) or add bounded loops in a future round.
- **Time naming**: `time` is the timeline time. `t` is reserved and is the local parameter inside existing parametric/polar curve expressions. Parameter/curve expressions still accept `time`; only `t` is local to curves.
- **Program is global**: one program per document; all planes share its variables. Playhead time is not saved; program/duration/loop/speed are saved. New/Open reset the playhead to 0 and close the timeline panel.
- **Timeline commands and replay**: program/settings are journaled and saved; playback and camera are session controls. Self-contained plane copy scripts do not include the global program. Raw history with `timeline program` entries is replayable (encoded as a JSON string), but when moving a scene to another project apply/copy the timeline program separately.
- **fx scope**: visible numeric/integer object params and expression-curve params are expression-capable; style fields, plane/group transforms, hidden internal params and drawing-tool numeric arguments are not. Numeric fx expressions do not reference other object params, only timeline variables, `time`, constants and math functions. Curve expressions retain their numeric-parameter environment (variables take precedence for same-named fields; local `t` wins).
- **Literal wrapping**: an fx expression that is a plain number is stored as `(1.2)` to keep expression mode; this may appear in commands, copy scripts and the field after editing. It evaluates identically to `1.2`.
- **Free point drag** overwrites expression-valued `x`/`y` with numeric literals; use fx expressions/timeline for animated positions. Group pivot computation for newly grouped expression-driven positions uses the raw object-parameter approximation and does **not** evaluate timeline expressions, so expression-valued coordinates/sizes may fall back to defaults (e.g. 0) in the pivot estimate; group static objects or adjust the pivot after grouping. Group transforms themselves are not expression-capable.
- **Expression resolution and clamping**: numeric fx expressions are evaluated per object per frame and clamped/rounded per schema; integer params round. Non-finite results and unknown variables are evaluation errors for that object; the rest of the scene still renders. The program itself may report runtime non-finite variables in the timeline panel; those variables show `—`.
- **Time state**: while playing, geometry updates every frame; the sidebar/time readout updates about every 50 ms. Time is not in undo history; changing duration clamps the playhead. Pausing syncs the displayed time to the exact playhead.
- **Fullscreen camera**: only in fullscreen preview, not normal 3D/2D editing; it is a free-fly camera (rotate in place + translate), not an orbit-around-target camera like the 3D view/inset. There is no pointer lock. Click on the background no longer exits (use Esc/F11/退出全屏); dragging can point away from the model and R resets the initial pose. Re-entering fullscreen reinitializes from the current editor view, so a moved fly camera is not preserved across exits. There is no collision, ground constraint, roll control, or camera path/keyframe animation.
- **Fullscreen playback end**: non-loop → exits fullscreen on end; loop on → wraps and stays in fullscreen. In the editor, non-loop playback stops at the end. Auto-exit happens when the render loop observes the end; pausing before the end prevents it.
- **Performance**: playback relies on full document re-evaluation each frame; program compile is cached and a 1000-run program takes a few ms total, but very heavy scenes still benefit from the existing geometry scale limits. The Vite chunk is now ~575 kB (unminified advisory).
- **Old docs**: [docs/editor-07.md](editor-07.md) describes the previous fullscreen preview (click-to-exit, static) and no timeline; this document supersedes that behaviour. Its copy/paste, intersection, menu and journal features remain current.
