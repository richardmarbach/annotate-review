# Plan: A Diffview-style file tree for the Neovim review surface

Extend the Neovim review plugin (`src/nvim/plugin.lua`) so the review opens as a
**two-pane, single-tabpage layout** modelled on
[`diffview.nvim`](https://github.com/sindrets/diffview.nvim): a narrow **file
panel** on the left listing every changed file as a collapsible directory tree
(with status + add/del stats), and the **diff** for the selected file on the
right. Selecting a file in the panel loads its diff; all annotation flows
(comment/label/suggestion/summary/approve/submit) keep working exactly as today,
and the same byte-identical feedback is sent to the agent.

## Goal & scope

- **In scope:** a left file-panel window + a right diff window, file-tree
  rendering (directory grouping, folds), per-file diff display, file navigation,
  and marking files *viewed* (wiring up the currently-unused
  `ReviewResult.viewed`).
- **Unchanged behaviour:** comment/label/suggestion/summary/approve/submit
  semantics, line anchoring (`src/anchor.ts` rules), and the `result.json`
  contract. Feedback output stays identical across TUI / web / nvim.
- **Out of scope:** side-by-side (2-way) buffer diffing, git-blame, file history,
  devicons as a hard dependency (used only if present), and any non-diff surface
  (HTML/markdown/folder stay browser-only).

## Reference: what Diffview's file panel gives us

Confirmed from the upstream docs — the pieces we imitate:

- A single tabpage: a **file panel** (left vertical split, ~30–40 cols) plus the
  **diff view** (right).
- The panel lists changed files grouped into a **directory tree**, each entry
  showing a **status letter** (A/M/D/R) and **+adds / -dels** counts, with a
  header summarising the whole change set.
- Navigation: `j`/`k` to move, `<CR>`/`o` to open a file (or toggle a directory
  fold), `<Tab>`/`<S-Tab>` to cycle to the next/prev file entry, fold controls
  on directories.
- Optional `nvim-web-devicons` for file-type glyphs; degrades to plain text.

## Current state (what we're changing)

`plugin.lua` today renders **all files concatenated** into one read-only scratch
buffer (`render_diff`), with `meta[bufline] → {file, old, new, content}` and a
global `comments` list keyed by absolute buffer `row`. Everything (navigation,
extmarks, anchoring) is one-buffer. The plan moves to **one diff buffer per
file** plus a panel buffer, so `row` becomes file-relative and the panel drives
which file is shown.

Verified facts the design depends on:

- `ReviewSpec.files` is `ParsedDiff["files"]` passed verbatim, so `status`,
  `oldPath`/`newPath`/`path`, `binary`, and `hunks` all survive the JSON
  round-trip — everything the tree and stats need. **No spec/TS change.**
- `parseReviewResult` (`src/nvim/spec.ts`) already sanitizes `viewed`, and
  `formatFeedback` (`src/feedback.ts:44`) already renders it as
  `## Files marked reviewed`. Populating it from nvim is a **plugin-only**
  change.
- Anchors are computed from `meta` (`resolve_anchor`), never from absolute
  buffer rows, so the row→file-relative migration cannot change feedback
  output.

## Target architecture

```
tabpage
├─ window L (file panel)         buffer: panel scratch (one, rebuilt on change)
│   header:  <title>   N files  +A  -D      (+ summary text when set)
│   tree:    ▾ src/
│               M nvim/plugin.lua        +42 -7   ✓
│               A nvim/tree.lua          +88 -0
│             M README.md                +12 -3
└─ window R (diff view)          buffer: per-file diff scratch (eager-created)
    diff --git / --- / +++ / @@ hunks + inline comment virt_text + signs
```

### Data model (Lua, data-oriented)

Build once from `spec.json`, then systems mutate it:

- `state.files[i] = { path, oldPath, newPath, status, binary, adds, dels,
  bufnr, lines, meta }` — one **entry per file**, each owning its own scratch
  buffer pre-rendered by the existing `render_diff` logic *scoped to a single
  file*. `adds`/`dels` are counted from the file's hunks. The old
  `file_of_line` map is **dropped** — with buffer == file, the owning file is
  always `state.files[state.current].path`; header rows (nil `meta`) simply
  anchor a file-level comment (`line = 0`) on the current file.
- `state.tree` — a directory tree over `state.files` split on `/`: directory
  nodes (`{ kind = "dir", name, children, collapsed }`) and file leaves
  (`{ kind = "file", file_index }`). Root files sort first, then directories
  alphabetically, matching the folder browser's ordering convention.
- `state.panel_rows[panel_bufline] = node` — panel line → tree node, so a
  keypress in the panel resolves to a dir (toggle fold) or a file (open it).
- `state.comments[i] = { file, side, line, endLine, lineContent, body, label,
  suggestion, row }` — unchanged shape, but `row` is now **relative to that
  file's own buffer**. `find_comment_at`/`refresh` filter by
  `c.file == current file` before matching `row`.
- `state.current` — index (1-based) of the file shown in the diff window.
- `state.viewed[path] = true` — files the reviewer marked reviewed.
- `state.panel_win` / `state.diff_win` — window handles, revalidated before
  use (see robustness below).

### Per-file buffer settings (corrections to today's options)

Two settings from the current single-buffer implementation are **wrong** for
the multi-buffer model and must change:

1. **`bufhidden = "wipe"` → `"hide"`.** Today's buffer is wiped when hidden
   (`plugin.lua:384`). With per-file buffers, swapping the diff window from
   file A to file B hides A's buffer — `wipe` would destroy its lines,
   extmarks, and every comment's `row` context. All diff buffers use
   `bufhidden = "hide"`; they are cleaned up by `:qa!` at exit.
2. **Unique buffer names.** Today the single buffer is named
   `annotate-review://<title>`. Per-file buffers must be named uniquely —
   `annotate-review://<path>` — or the second `nvim_buf_set_name` fails with
   E95. The panel buffer gets `annotate-review://files`.

Window-local options (`number`, `signcolumn`, `wrap`) are set once per window:
the diff window keeps today's settings (they persist across buffer swaps); the
panel window sets `nonumber`, `signcolumn=no`, `nowrap`, `winfixwidth`, and
`cursorline`.

## Concrete changes

### 1. Plugin rewrite — `src/nvim/plugin.lua` (the bulk of the work)

Split the current monolith into cohesive systems (kept in one file to preserve
the single-file/`dofile` load path):

- **`build_files(spec)`** — for each `spec.files[i]`, render its diff lines +
  `meta` (reuse today's `render_diff` body, scoped to one file), count
  `adds`/`dels`, and create its scratch buffer (settings above). Returns
  `state.files`.
- **`build_tree(files)`** — group by directory into `state.tree`.
- **`render_panel(state)`** — walk the tree honoring `collapsed`, emit the
  header (`title`, file count, total `+A -D`, and the summary text when set —
  **plain buffer lines**, not extmarks, since the panel is rebuilt with
  `nvim_buf_set_lines` on every change) and one line per visible node:
  indentation, fold marker (`▾`/`▸`) for dirs, status letter, name, per-file
  `+adds -dels`, a `✓` when viewed, and (if `pcall(require,
  "nvim-web-devicons")` succeeds) a glyph. Populate `state.panel_rows`.
  Highlight the current file's row (dedicated highlight namespace).
- **`open_file(state, i)`** — set `state.current = i`, revalidate/recreate the
  diff window, `nvim_win_set_buf(diff_win, entry.bufnr)`, move the cursor to
  the **first real diff line** (first `+`/`-`/context row, not the
  `diff --git` header) so `c` works immediately, re-render the panel highlight.
- **`toggle_fold(node)`** / **`set_all_folds(state, collapsed)`** — flip
  `collapsed`, re-render panel.
- **`mark_viewed(state, i)`** — toggle `state.viewed[path]`, re-render panel.
- **`refresh_file(state, i)`** — today's `refresh` scoped to **one file's
  buffer**: clear that buffer's namespace, repaint signs + comment virt_text
  for comments whose `file` matches. Called only for the mutated file;
  comments on other files persist untouched in their own buffers. The summary
  banner moves out of the diff buffer into the panel header (see
  `render_panel`).
- **Layout bootstrap** in `M.start`: create all diff buffers + the panel
  buffer, `vsplit`, size the panel (~40 cols, `winfixwidth`), open the **first
  file** in the right window, focus the panel.
- **Window robustness:** the user can still `:q` / `<C-w>c` / `<C-w>o` a
  window despite `q` being mapped to cancel. Every entry point that touches a
  window (`open_file`, panel re-render, keymaps) revalidates
  `nvim_win_is_valid` and re-creates the missing split before proceeding. If
  the *last* review window would close, nvim exits — which is the existing
  cancel path, so no special handling.

Line anchoring stays governed by `resolve_anchor` (identical to
`src/anchor.ts`); the only change is that `row`/`meta` are per-file, which does
not affect the resulting `{side, line, endLine}`.

### 2. Keymaps

**Panel window (buffer-local):**

| Key | Action |
|-----|--------|
| `j`/`k` | Move between panel rows (plain motions, `cursorline` shows position) |
| `<CR>` / `o` | Open file under cursor, or toggle a directory fold |
| `<Tab>` / `<S-Tab>` | Open next / previous **file** entry (skip dirs) |
| `za` / `zo` / `zc` | Toggle / open / close the directory fold under cursor |
| `<Space>` or `v` | Toggle *viewed* on the file under cursor (`v` mirrors the web UI) |
| `<C-w>l` | Focus the diff window (standard window motion; no remap needed) |
| `m` / `a` / `<C-s>` / `q` | Summary / approve / submit / cancel |

**Diff window (buffer-local, per diff buffer):** `c`, visual `c`, `e`, `x`,
`l`, `s`, `m`, `a`, `<C-s>`, `q` — same as today — plus:

| Key | Action |
|-----|--------|
| `]f` / `[f` | Next / previous file (bracket motions; **not** `n`/`p` — `n` must stay vim's search-repeat, which matters in a large diff buffer) |
| `<C-w>h` | Focus the file panel (standard window motion) |

Design notes:

- `<Tab>`/`<S-Tab>` in the panel mean **file cycling only** (the Diffview
  convention). Window focus uses the standard `<C-w>h`/`<C-w>l` motions —
  no dedicated focus keymap, no overloading.
- The global controls (`m`/`a`/`<C-s>`/`q`) are mapped in the panel buffer
  **and every diff buffer**, so submit/approve/cancel never depend on which
  window has focus.

### 3. Viewed files → `result.viewed`

`submit()` adds `viewed = sorted(keys(state.viewed))` to the result it writes.
`parseReviewResult` and `formatFeedback` already handle the field end-to-end,
so this is a pure plugin change that lights it up for the nvim surface.

### 4. Spec/codec — `src/nvim/spec.ts`

**No change.** `adds`/`dels` are counted in Lua from the hunks to avoid a
schema change.

### 5. `launch.ts`

No functional change — nvim manages its own splits in the inherited TTY.
Sanity-check that abort (`ctx.signal`) still kills the child cleanly.

### 6. Docs — `README.md`

Update the **Review in Neovim** section: describe the file-panel + diff layout,
add the panel keymap table, replace the flat keymap table's implicit
single-buffer assumptions (`]f`/`[f`, `<Space>`/`v` viewed), and note the
optional `nvim-web-devicons` integration. Refresh the Layout table description
of `src/nvim/plugin.lua`.

## Tests

Follow the no-mock, real-`nvim` convention already in `plugin.test.ts` (skips
cleanly when `nvim` is absent). Keep fixtures small (2–4 files) so eager
buffer creation stays trivially inside the existing 20 s headless timeout.

- **Rework the existing headless test:** the buffer layout is now per-file, so
  the test seam `M.test_add_comment` takes a **file selector** (path or index)
  plus a **file-relative row range**: it calls `open_file` first, then anchors
  within that file's buffer. Re-assert the same
  `{file = "foo.ts", side = "new", line = 2, endLine = 3, …}` result to prove
  anchoring is unchanged.
- **New headless tests:**
  - Multi-file spec → panel buffer contains the expected tree lines (dir
    headers, status letters, `+adds -dels`); assert `state.panel_rows` maps a
    known panel line to the right file node.
  - `open_file` on the second file swaps the diff window's buffer and comments
    added there anchor to that file; then switch **back** to the first file and
    assert its earlier comment extmark/state survived (guards the
    `bufhidden = "hide"` requirement).
  - Mark two files viewed → `result.viewed` equals their sorted paths; feed the
    whole `result.json` through `parseReviewResult` + `formatFeedback` and
    assert the output matches a fixture (cross-surface parity).
  - Fold toggle hides a directory's children from the panel buffer; a second
    toggle restores them.
- `spec.test.ts` unchanged (no schema change).
- `feedback.test.ts` unchanged — output must stay byte-identical.

## Phasing

1. **Per-file buffers (no visible tree yet):** refactor `render_diff` to build
   one buffer per file (`bufhidden = "hide"`, unique names), drop
   `file_of_line`, switch `refresh`/comment logic to file-relative rows, keep a
   single visible window showing the **first file**. Update `test_add_comment`
   + the headless test, including the switch-away-and-back extmark-survival
   assertion. This de-risks the model change before adding any UI.
2. **Panel + tree render:** add the panel buffer, `vsplit`, `build_tree`,
   `render_panel`, `open_file` (with window revalidation); wire
   `<CR>`/`o`/`<Tab>`/`<S-Tab>`. Read-only navigation only.
3. **Folds + stats + current-file highlight:** directory folding, `+adds
   -dels`, header summary line, active-row highlight, optional devicons.
4. **Viewed + parity:** `<Space>`/`v` viewed toggle → `result.viewed`,
   `]f`/`[f` file nav in the diff window, global submit/approve/cancel mapped
   in every buffer.
5. **Docs + full headless test suite.**

## Risks / open questions

- **Model migration (row → file-relative):** the single riskiest step; phase 1
  isolates it and the existing anchoring test guards it. Downstream
  (`resolve_anchor`, `feedback.ts`) is unaffected because anchors are computed
  from `meta`, not absolute rows.
- **Hidden-buffer lifetime:** covered by the `bufhidden = "hide"` correction
  and the switch-away-and-back test; without it, phase 1 fails immediately.
- **Focus & global keymaps across windows:** `m`/`a`/`<C-s>`/`q` mapped in
  every review buffer; tested from both windows.
- **Window destruction:** `:q`/`<C-w>c` can remove a split; all window access
  revalidates and re-creates. Closing the last window is the normal cancel
  path.
- **Panel width / small terminals:** fixed ~40 cols with `winfixwidth`; on very
  narrow terminals a hide-panel toggle could be added later. Deferred unless it
  bites.
- **Devicons optional:** guarded `pcall(require, "nvim-web-devicons")`; never a
  hard dependency. nvim ≥ 0.7 floor is unchanged (extmarks + `vim.json`).
- **Buffer count:** one scratch buffer per file is fine for typical reviews;
  huge diffs (hundreds of files) could switch to lazy buffer creation in
  `open_file`. Start eager (test fixtures stay small), optimise only if
  necessary.
