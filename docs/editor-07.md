# Editor 07 — copy/paste, plane intersection lines, native menu, fullscreen preview and a command-driven editor

Date: 2026-12-16

> Historical note: following [docs/editor-08.md](editor-08.md), the fullscreen preview is no longer a static click-to-exit view — it has a drag/WASD fly camera, Space playback, a toolbar, and a non-looping timeline reaching its end auto-exits fullscreen. The 视图 menu also gained a 时间轴 item, and a timeline/fx-expression system was added. The copy/paste, intersection, menu, New File and journal behaviour in this document remains current.

This round implements the next requested feature set:

1. **Copy/paste** for selected objects (same plane and cross-plane), whole-plane content merge, and copying a whole plane as a new plane.
2. **Automatic plane-intersection lines** for every intersecting plane pair, shown red by default, individually switchable to a purple construction guide, with non-guide lines keeping their user-set colour in preview.
3. **Native application menu** (File/Edit/Plane/View/Help), **New File**, and a **fullscreen 3D preview**; Open/Save/Undo/Redo and the other file/edit buttons are removed from the in-app top bar.
4. **Command-driven editing**: every document-editing operation emits a command, successful commands are visible in a journal, and copy/paste + whole-plane transfer are implemented through self-contained replayable commands. Object names are now unique per plane (duplicates are allowed across planes).

Repository: [ADES-RepkSSS/svg3der](https://github.com/ADES-RepkSSS/svg3der) · MIT.

---

## 1. Copy / paste

### The three copy/paste scopes

| Scope | How to invoke | Behaviour |
| --- | --- | --- |
| Selected objects | Ctrl+C / Ctrl+V; 编辑 → 复制 / 粘贴; quick command `copy` / `paste` | Copies the selected objects **and their dependency closure**; pastes into the active plane (same plane or another plane). |
| Whole-plane content | Ctrl+Shift+C / Ctrl+Shift+V; 编辑 → 复制整面内容 / 粘贴整面内容到当前平面; `copyall` / `pasteall` | Copies all objects and groups of the active plane; pastes/merges into the active plane. The target plane's own transform is not changed. |
| Whole plane as a new plane | 平面 → 复制当前平面为新平面; 编辑 → 将整面复制为新平面; quick command `copyplane` | Creates a new plane with the source plane's position/rotation and reproduces its objects and groups; the new plane becomes active. |

All copy/paste operations use **plane-local coordinates**: a pattern copied to another plane keeps the same local geometry. Whole-plane-as-new also copies the plane transform. Copying to the same plane keeps the source intact and renames the copies with a `_copy` suffix (for example `A_copy`, `A_copy2`). Copying to another plane keeps names when they are free and only renames collisions; references are rewritten to the renamed copies.

For example:

```text
# On main, select a constructed circle that depends on points A and B
Ctrl+C                       # selection closure: A, B, the circle, any touched groups
# Switch to cpPlane (or create a new plane)
Ctrl+V                       # A_copy/B_copy only if that plane already has A/B
```

### What is copied

- The selected objects plus all objects they reference (points, guides, axis lines, centres, source curves, intersections, etc.).
- **Touched groups are kept intact**: if an included object belongs to a group, all group members are included too, and the group's pivot/offset/rotation/scale is recreated. This also applies when a dependency belongs to a group, so group transforms do not silently change copied geometry.
- Default object style, marker radius, and **per-segment stroke overrides** (`strokeStyles`), plus object/group names (with collision suffixing described above).
- Dependency order is computed before serialization, so referenced objects are created before their users.

### What is not copied

- Automatic plane-intersection line objects (`交线`) are managed by the plane-pair system and are excluded from copy bundles. The target plane keeps its own auto lines, and a newly created plane gets fresh auto lines for its intersections. Objects that depend on an auto line cannot be copied (the copy reports an error).
- Plane creation/selection/transform commands are not part of object copy scripts. Whole-plane-as-new explicitly reconstructs the plane transform; whole-plane content merge intentionally keeps the target plane as-is.
- Clipboard content is in memory + system clipboard text; it is not persisted across app restarts.

### System clipboard and commands

Copying (selection or whole plane) writes a **self-contained command script** to the system clipboard, using the source names. For example, a copied dependent circle script contains:

```text
object add type=point name=cpA ...
object add type=point name=cpB ...
object add type=geoCircle name=cpDep a=@cpA b=@cpB mode=through2Radius radius=1.2 side=1 ...
style cpA color=#ffffff ...
style cpB color=#ffffff ...
style cpDep color=#ffffff ...
```

Pasting generates a target-aware version of the same script (renaming conflicts and rewriting `@` references), executes it through the command layer, logs the successful commands, and selects the pasted objects.

The clipboard commands `copy`, `copyall`, `paste`, `pasteall` and `copyplane` can also be entered as single-line quick/console commands. Multi-line scripts containing clipboard commands are not specially handled.

### QA and tests

Automated smoke tests cover:

- Per-plane duplicate names and plane-local resolution.
- `select` / `object add` / `style` / `segstyle` / `clearseg` replay.
- Copy closure with dependencies, style overrides and remapped references.
- Copying a group member brings the whole group and its transform.
- Same-plane `_copy` renaming.
- Whole-plane-as-new script generation/execution.

UI QA covers same-plane paste, cross-plane paste, whole-plane content copy/paste, whole-plane copy as a new plane, and command replay in a newly created plane.

Screenshots:

![Cross-plane paste](../artifacts/editor-v7-cross-plane-paste.png)

![Replayed plane from copied commands](../artifacts/editor-v7-replayed-plane.png)

---

## 2. Plane intersection lines and purple guides

### Auto intersection objects

Every pair of planes is checked for an intersection line. For each pair that actually intersects, the app maintains one selectable **`交线`** (`planeIntersection`) object:

- Stored on the **later-created plane** of the pair (higher index in `document.planes`). The line is visible in the 3D scene, in the fullscreen/preview render, and in that plane's 2D view. It is not duplicated in the earlier plane's 2D view.
- Default style: red `#ff4d4f`, width `0.9`, glow `0.25`, opacity `0.95`, **not** a guide.
- Selectable in the object list/viewport like other objects; the right panel shows its equation (`平面 main ∩ 平面 plane`) and lets the user change colour/width/glow/opacity or toggle **辅助线**.
- Guide toggled on → renders as a purple guide (`#b26bff`, thin, no glow), hidden in preview/final-render paths. Guide toggled off → preview uses the user-set colour. This is verified by smoke tests and the fullscreen screenshot.
- Parallel/coincident pairs produce no line object. Pairs that stop intersecting have their line object removed; if they intersect again later, a new default-red line object is created (style/guide customisation is not preserved across that removal).
- Auto line objects are auto-named with a distinctive base, e.g. `交线 main × plane`, avoiding generic names such as `intersection` that user objects often use.
- They cannot be deleted from the object list or with `Delete`/`del`; the editor reports that auto lines are managed by the plane system. Toggle them to guides or restyle them instead.
- Copy/paste excludes them and lets the target plane generate its own.

The sync function is `syncPlaneIntersections` in `src/renderer/editor/planeIntersections.ts`. The app calls it on document commits (`setDocument`), on project open and New File, so plane creation, plane transform edits, undo/redo snapshots and loaded projects all show the correct auto lines. The evaluator precomputes their local segments before rendering and skips missing/parallel entries without errors.

### Hinge guides replaced

Previously, creating a plane from a helper line or from a line+point added a blue `guide` copy of the hinge on the new plane. That guide copy has been removed; the automatic red intersection line now marks the hinge, and the user can turn it into a purple guide if desired. The plane geometry (origin, local X axis along the intersection, dihedral angle) is unchanged.

### Guides are now purple

All construction guides—not only intersection lines—render purple in the editor (`#b26bff`, width `0.58`, no glow), are hidden with `includeGuides:false`, and are labelled **紫色辅助线 · 预览/渲染隐藏** in the style editor. `guide=true` in commands has the same meaning. Older docs (`editor-03`, `editor-05`, `editor-06`) describe the previous blue-guide look; this document supersedes them for the current guide colour.

### Tests and QA

- Smoke tests check three intersecting planes → three red, non-guide intersection objects; guide toggling hides exactly one line from preview while two remain; parallel and coincident pairs produce none; default red style and equation text.
- UI QA creates a plane from line+point, confirms the auto line is listed and red (`#ff4d4f`), toggles it to a purple guide, and toggles it back to red.
- Fullscreen preview QA confirms guides are hidden while the non-guide red intersection line remains visible.

![Intersection line switched to a purple guide](../artifacts/editor-v7-intersection-guide.png)

---

## 3. Native menu, New File and fullscreen preview

### Native application menu

A native Electron menu bar is installed for the app:

| Menu | Items |
| --- | --- |
| 文件 | 新建 (Ctrl+N), 打开… (Ctrl+O), 保存 (Ctrl+S), 另存为… (Ctrl+Shift+S), 退出 |
| 编辑 | 撤销 (Ctrl+Z), 重做 (Ctrl+Y), 复制 (Ctrl+C), 粘贴 (Ctrl+V), 删除 (Delete), 复制整面内容 (Ctrl+Shift+C), 粘贴整面内容到当前平面 (Ctrl+Shift+V), 将整面复制为新平面 |
| 平面 | 复制当前平面为新平面, 新建平行平面, 由辅助线建平面, 由交线与点建平面 |
| 视图 | 2D 平面, 3D 场景, 3D 预览, 脚本/日志, 命令记录, 全屏预览 (F11), 归中, 重置视图 |
| 帮助 | 命令帮助, 关于 |

- The old in-app **打开 / 保存 / 撤销 / 重做** buttons and project-state label were removed from the top bar; the project file name/dirty state now appears in the brand subtitle and the window title. 2D/3D, 3D 预览, 脚本, 归中 and 重置视图 remain in the top bar.
- Menu accelerators are **display-only** (`registerAccelerator: false`); the renderer handles the actual keyboard shortcuts, so they work even while no native menu is open and can be driven by automated UI tests. This is a Windows-targeted choice; macOS may double-handle accelerators.
- Menu actions are delivered from the main process via the `menu:action` IPC event and handled by `EditorApp` via `handleMenuAction`. The About dialog is shown natively in the main process.
- Ctrl+N / 打开 / 保存 / 另存为 work through the existing project bridge. New File asks for confirmation when the document is dirty; Open currently does not add a new unsaved-changes prompt (the historical limitation remains).

### New File

`文件 → 新建` (Ctrl+N) resets the document to a single empty `main` plane:

- clears undo/redo history, selection, console/command history, repeat-last recipe and active point flow;
- closes the console, returns to 2D, shows the 3D preview, resets the view and project path;
- shows a confirmation if the document is dirty.

### Fullscreen 3D preview

`视图 → 全屏预览` or **F11** enters a fullscreen 3D preview:

- The entire editor chrome (top bar, panels, tools, console, 3D inset, hints) is hidden; the WebGPU canvas fills the window and the native window enters fullscreen.
- Guides are hidden; non-guide plane-intersection lines keep their user-set colour; selection outlines are not rendered.
- The camera uses the current 3D view if the editor was in 3D, otherwise the 3D preview inset's camera. The editor's 2D/3D mode and view state are preserved for returning.
- Exit with **Esc**, **F11**, clicking the overlay, or the window's native fullscreen exit. The overlay displays `全屏预览 · 点击或按 Esc / F11 退出`.
- It is a view-only preview: the transparent overlay captures pointer events so no editing occurs while previewing.
- If the OS exits native fullscreen directly, the `window:fullscreen-changed` event clears preview mode.

![Fullscreen 3D preview with red intersection line and hidden guides](../artifacts/editor-v7-fullscreen-preview.png)

---

## 4. Command-driven editing and command journal

### Per-plane names

Object names are now unique **within a plane** and may repeat in different planes (for example, every plane can have its own `A`, `B`, `point`). Group names follow the same rule. IDs remain globally unique. Commands resolve names in the active plane; copy/paste rename only conflicts in the target plane.

This is what lets the same replay script be executed in another plane without rewriting every object name.

### New replay primitives

| Command | Purpose |
| --- | --- |
| `select <对象...>` | Set the selection used by following selection-driven commands in the same script. `select` with no arguments clears it; `select all` selects every object in the current plane. |
| `object add type=<类型> name=<名称> [参数=值]` | Explicitly create any object type for replay/export. References use `@name` (or `@a,@b` for list params); numbers and strings are inferred by param type. `planeIntersection` is rejected because plane lines are auto-managed. |
| `clearseg <对象> <strokeId>` | Remove a per-segment style override (used by the inspector's “清除覆盖” button). |
| `copy` / `copyall` / `paste` / `pasteall` / `copyplane` | Single-line clipboard commands; they generate or execute replay scripts and record them. |

`object add` deliberately bypasses constructor side effects (for example it does not auto-create corner points); the canonical copy scripts include every copied object explicitly, including corner points, so replay is exact.

### Command journal

The **脚本** console now has two tabs:

- **脚本 / 日志** — the existing script editor and execution log.
- **命令记录（N）** — a list of successful commands with a ✓, the plane badge, a summary (e.g. 快速命令 / 脚本 / 修改对象样式 / 拖动自由点 / 粘贴对象 / 复制整面内容), and a time. Every entry has a 复制 button.

The command tab's toolbar:

- **复制本面命令** — builds a self-contained replay script from the current objects/groups of the active plane and writes it to the system clipboard. This is the recommended way to copy a plane's content into another plane or project.
- **复制选中命令** — same for the current selection and its dependencies/group.
- **复制本面历史** — copies the raw successful journal entries for the active plane (with selection context where relevant). This is useful for inspection; the self-contained buttons are more robust for replay.
- **清空** — clears the journal without changing the document.

Journal semantics:

- Entries are session-only and cleared by New File, Open and app reload. Undo/redo do not remove existing journal entries (the journal is an execution audit, not a history stack); use **复制本面命令** to obtain a script matching the current state.
- Only **successful** operations are recorded. Errors are reported in the script log; cancelled choosers and failed commands add no entry.
- Consecutive edits to the same style/param/plane/group field are coalesced into the latest command (e.g. typing a new colour several times leaves one final `style ...` entry). Group renames and object drags are logged as their own entries.
- Commands that create objects record the high-level command when one exists (`add`, `circle`, `mirror`, `rotate`, `chain`, `plane from`, ...); operations without a high-level single command (curve points, intersection points, point-flow segment creation, copy/paste) are recorded as canonical `object add` / style scripts.
- Raw quick/console commands record the command text plus a `select ...` prefix when the command depends on the current selection (unless the source already contains its own `select` lines). Resolved chooser solutions are written explicitly: `left`/`right` is appended for circle/rectangle solutions and the chosen axis/centre name is appended for mirror/central/rotation commands. `object add` scripts for replay never rely on selection.
- Copy operations record the generated source-named script in the journal; paste operations record and execute the target-aware script. Copy-plane-as-new records the full `plane add` + object/group script.
- The journal is **not** a replacement for the undo stack. Undo/redo remain available through the Edit menu and keyboard.

### Operations → commands

| User action | Command(s) emitted |
| --- | --- |
| Palette add | `add <type> name=<actualName>` |
| Quick command / script | The command text (resolved solution choices; `select` prefix where needed) |
| Symmetry / rotation buttons | `mirror`, `central`, `rotate`, `rotatesym` (with explicit axis/centre and selection) |
| R repeat | The resolved previous command again with current selection |
| Parameter edit | `set <object> key=value ...` |
| Object style change | `style <object> color=... width=... glow=... opacity=... guide=...` |
| Segment style change | `segstyle <object> <strokeId> ...` or `clearseg` |
| Dragging a free point | `set <point> x=... y=...` |
| Plane add (parallel) | `plane add name=... x=... y=... z=... yaw=... tilt=... roll=...` |
| Plane from line+point / hinge | `plane from <线> <点> <角度>` / `plane hinge <线> angle=<角度>` |
| Plane name/origin/rotation edit | `plane set name=... x=... y=... z=... yaw=... tilt=... roll=...` |
| Group create / transform / rename / ungroup / delete | `group add`, `group set`, `group ungroup`, `group delete` |
| Chain button / corners button | `chain ...` / `corners ...` |
| Delete selection | `del <name>` per object, or `group delete <group>` for a selected group |
| Point tool / curve point / intersection click / point-flow segment | Canonical `object add` + `style`/`segstyle` commands |
| Copy selection / copy whole plane | Self-contained script from `collectCopyBundle` + `serializeCopyBundle` (recorded as a copy entry) |
| Paste selection / paste whole-plane content | Target-aware canonical script, executed via `executeProgram` and recorded |
| Copy plane as new plane | `plane add ...` + canonical objects/groups script, executed and recorded |
| Auto plane intersections | Created/removed by `syncPlaneIntersections` as a deterministic consequence of plane changes; not separate journal entries |

Selection changes, view changes, file operations, undo/redo, and menu actions are not document-editing commands and are not added to the journal (they are covered by the native menu/shortcuts). Auto-created plane-intersection objects are likewise not logged individually; the plane command that caused them is logged, and replaying a plane creation script in the app also re-syncs the lines.

### Replay workflow

1. Build objects on `main`.
2. Open **脚本 → 命令记录**, select `main`.
3. Click **复制本面命令** (or select objects and click **复制选中命令**).
4. Create/select another plane.
5. Paste the copied script into the script panel and click **运行** (or paste it in the quick command for a single line). The script recreates the objects, styles, segment overrides and groups in the target plane.
6. The new commands also appear in the journal, so further replay/copy is possible.

The UI QA executes exactly this workflow: it copies `main` as a replay script, creates `replayPlane`, runs the script, and verifies that the copied points, circle, dependent circle and `_copy` objects appear without errors.

![Command journal](../artifacts/editor-v7-command-journal.png)

---

## 5. Verification

Run with the local Node/pnpm toolchain:

- `pnpm typecheck` — passed (renderer + Electron configs).
- `pnpm test:editor` — passed:
  `Editor smoke OK: 1529 lines, 1517 pick segments, 2 planes, 1 group.`
  (Line count is one lower than before because hinge guide copies were replaced by auto intersection lines; the smoke test now includes copy/paste, group copy, intersection and replay coverage.)
- `pnpm build` — passed. Vite reports the renderer chunk is now about 531 kB (over the 500 kB advisory); it is not an error.
- `node scripts/editor-ui-check.mjs 9335` — passed all historical steps plus:
  - `same-plane copy/paste + dependency closure OK`
  - `cross-plane copy/paste OK`
  - `whole-plane content copy/paste OK`
  - `whole-plane copy as new plane OK`
  - `command journal OK`
  - `command replay in another plane OK`
  - `New File OK`
  - `fullscreen preview OK`
  - plane rename/origin edits and point-drag command logging checks
  - `Delete/Backspace selection deletion OK`
  - `save bridge OK`

Round-7 artifacts:

- `artifacts/editor-v7-intersection-guide.png`
- `artifacts/editor-v7-cross-plane-paste.png`
- `artifacts/editor-v7-command-journal.png`
- `artifacts/editor-v7-replayed-plane.png`
- `artifacts/editor-v7-fullscreen-preview.png`

---

## 6. Notes and limitations

- **Intersection line ownership**: each auto line lives on the later-created plane. It is visible in 3D/fullscreen preview and in that plane's 2D view; the earlier plane's 2D view does not duplicate it. All intersecting pairs are covered, and auto lines are re-synced from the plane set.
- Auto lines cannot be deleted; toggling them to guides or restyling is the supported way to hide/recolour them. Removing/re-adding a pair resets guide/style customisation.
- Auto intersection lines are excluded from copy bundles. Objects that depend on an auto line are not copyable; copy selection with a dependency on one reports an error. Target planes generate their own lines.
- **Whole-plane content merge** does not copy the source plane's transform; objects land in the target plane's local coordinate system. **Whole-plane as new plane** copies the plane transform and all objects/groups, but not auto-line customisations (the new plane gets fresh lines; pairs coincident with the source plane produce none).
- **Same-plane paste** renames all copied objects (`_copy` / `_copy2`); cross-plane paste only renames collisions. Copying from plane A and pasting into the same plane always creates new objects, never overwrites/deletes existing ones.
- **Clipboard** is in-memory plus a system-clipboard script; it does not survive an app restart. The `copy`/`paste` commands are handled only as single-line quick/console commands, not inside multi-line scripts. Pasting script text from the system clipboard into the app is done through the script panel, not Ctrl+V (Ctrl+V pastes the internal object/plane clipboard).
- **Journal** is session-only and not saved in project files. Undo/redo do not edit the journal; copy entries are generated scripts and are not themselves executed. Coalescing may merge multiple consecutive style/param/group/plane field changes into one final command; raw history for loaded/pre-existing projects is unavailable, so use the self-contained copy buttons for current state.
- **Raw history replay** is best-effort for scripts that create auto-named objects; the self-contained **复制本面命令** / **复制选中命令** buttons are the supported replay path.
- **Point drag**: logged as a final `set` command on release (merge-coalesced with a preceding drag of the same point). Intermediate drag frames are not individually journaled.
- **Auto-created corners** (`vertexPoint`) are included in copy scripts explicitly; `object add` does not auto-generate them.
- **Names across planes**: duplicate names are allowed across planes; commands resolve names in the active plane. ID-based references remain unique. Existing projects with globally unique names remain valid.
- **Native menu accelerators** are display-only on Windows; renderer shortcuts handle the keys. On macOS the menu accelerators may also register natively and double-fire; this is a Windows-targeted build.
- **New File** prompts for unsaved changes; **Open** still does not add a dirty prompt (historical limitation). Fullscreen preview is a 3D scene preview; there is no separate full-screen 2D mode or presentation timeline.
- **Intersection guide/line style changes** are commands (`style`/`segstyle`), so they are journaled and replayable on existing objects; auto target lines are not copied.
- **Menu `关于`** is native; **命令帮助** opens the script log with the command reference. Help text includes the clipboard commands and purple-guide semantics.
- Older blue-guide and hinge-guide-copy behaviour is documented in [editor-03.md](editor-03.md), [editor-05.md](editor-05.md) and [editor-06.md](editor-06.md) and is superseded by this round.
