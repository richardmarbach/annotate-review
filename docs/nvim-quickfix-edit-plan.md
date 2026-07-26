# Plan: Editable native diff mode + quickfix navigation for the Neovim surface

Replace the Neovim review surface's read-only rendered-diff buffers and the
Diffview-style file-tree panel with **nvim's native diff mode over real,
editable file buffers**, navigated via the **quickfix list** instead of a file
tree. The reviewer sees each changed file as a two-way vim diff (old side vs.
the actual working-tree file), can make normal edits and `:w` them straight to
disk, and jumps between changes with `:copen` / `:cnext` / `:cprev`. All
annotation flows (comment/label/suggestion/summary/approve/submit) keep working
and the same feedback contract is sent to the agent.

## Goal & scope

- **In scope:**
  - Open each changed file as a **normal buffer** (real path, `modifiable`,
    swap/undo/`:w` all work) in a normal editor window — no scratch rendering
    for the new side.
  - Show the old side in a read-only scratch buffer and put both windows in
    native diff mode (`:diffthis`), so built-in diff features (`]c`/`[c`,
    `do`/`dp`, live re-diff on edit, folds) come for free.
  - Populate the **quickfix list** with one entry per hunk (plus a per-file
    header entry) and drop the file panel/tree entirely.
  - Keep annotations working on the new buffer model; move annotation keymaps
    behind a prefix so normal editing keys (`c`, `x`, `s`, `a`, `e`, …) are
    untouched.
- **Unchanged behaviour:** the `result.json` contract
  (`{summary, comments[], approved, viewed}`), `parseReviewResult`
  sanitization, `formatFeedback` output, and the launch/handoff flow
  (`launch.ts` TTY dance).
- **Out of scope:** three-way diffs, staging from nvim, re-diffing after edits
  (comment anchors reference the reviewed diff as-of-launch), and any non-diff
  surface (HTML/markdown/folder stay browser-only).

## Why this is a real design change (not a re-skin)

Today (`src/nvim/plugin.lua`) every file is a **read-only `nofile` scratch
buffer** holding a rendered unified diff, `meta[row]` maps buffer rows to
diff lines, and single-key maps (`c`, `e`, `x`, `l`, `s`, `m`, `a`, `q`)
are safe *because* the buffer is not editable. Making the window a normal
editor changes three assumptions at once:

1. **Buffer identity:** the buffer *is* the working-tree file
   (`:edit <path>`), not a rendering. Buffer row `N` **is** new-side line `N`
   (at launch), so the `meta` line-map disappears for the new side.
2. **Keymaps:** plain `c`/`x`/`s`/`a`/`e`/`m` would clobber core normal-mode
   editing. Every review action moves behind a prefix (see Keymaps).
3. **Line drift:** the user can insert/delete lines while reviewing.
   Comment anchors are captured **at creation time** (buffer row → diff line
   number) and display-tracked with extmarks; feedback always references the
   diff that was reviewed.

## Why quickfix and not the location list (or arglist / buffer list)

nvim has several list mechanisms; the choice matters:

- **Location list** — per-*window*: the list dies or detaches when its owning
  window closes, so every window-recreation path would have to re-set it, and
  all navigation commands need "which window" context. Its one advantage —
  not clobbering the user's global quickfix — is moot here because the review
  runs in a **dedicated nvim instance** spawned by `launch.ts`; there is no
  pre-existing session state to protect.
- **Quickfix list** — global per session: same entry model (`bufnr`, `lnum`,
  `text`, `type`), survives any window churn, `:cnext`/`:copen` need no
  ownership, and it is the conventional home for "a set of places to visit"
  (`git jump diff` populates quickfix with hunks; so do `:grep`/`:make`).
  Quickfix-enhancing plugins users already run (trouble.nvim, nvim-bqf) work
  for free, and `setqflist(..., {title})` puts the review title in the list
  window's statusline.
- **Arglist** (`:next`) — per-file only, no line granularity, no visible list
  buffer. Too coarse.
- **Buffer list** (`:bnext`) — the changed files are buffers anyway, but no
  hunk entries, no stats text, no list window.

**Decision: quickfix.** It removes the window-lifetime coupling outright (the
list is a session-global view rebuilt from Lua state only when `viewed` marks
change).

## Two modes, decided per source

Native editable diff needs the old-side file content and a working-tree file —
only local git sources can supply both (`readFileContent` in `src/sources.ts`
already reads either side for every `LocalDiffType`). PR/MR reviews have no
guaranteed checkout and no content fetcher.

- **`edit` mode — `kind: "local"`:** the full design below. The new side is
  always the **working-tree file** (even for `staged`/`last-commit`, where the
  diff's new side is technically the index/HEAD — editing the worktree file is
  the natural "fix it while reviewing" action; noted as a caveat in docs).
- **`unified` mode — `kind: "github" | "gitlab"`:** keep today's per-file
  read-only unified-diff scratch buffers (single-key maps stay valid there),
  but **drop the tree panel here too** and navigate with the same quickfix
  list (entries point at scratch bufnr + rendered hunk-header rows). One
  navigation model everywhere.

## Target architecture (edit mode)

```
tabpage
├─ window L (old side)   read-only scratch: annotate-review://old/<path>
│                        full old-side content from spec, :diffthis
├─ window R (new side)   the real file: :edit <cwd>/<path>, modifiable,
│                        :diffthis — normal editing, :w writes to disk
└─ quickfix window       :copen — one header entry per file + one entry
                         per hunk (lnum = hunk newStart), session-global
```

### Data model (Lua)

- `state.files[i] = { path, oldPath, newPath, status, binary, oldContent,
  hunks, old_bufnr, new_bufnr }` — `old_bufnr` is created lazily on first
  visit; `new_bufnr` is whatever `:edit` produced (`bufadd` + `bufload` up
  front so quickfix entries can carry bufnrs).
- `state.comments[i] = { file, side, line, endLine, lineContent, body, label,
  suggestion, bufnr, extmark_id }` — `line`/`endLine`/`lineContent` are
  **captured at creation** from the diff coordinate space; `extmark_id` only
  tracks where the virtual-text marker is displayed as the user edits.
- `state.viewed[path] = true` — toggled from the edit window; re-renders the
  quickfix text (`✓` suffix) via `setqflist({}, 'r', { items = ... })`.
- `state.edit_win` / `state.old_win` — revalidated before use, recreated on
  demand (same robustness rules as today).
- No `state.tree`, no `state.panel_rows`, no panel buffer.

### Quickfix construction

Built once at startup from the spec (not from live buffers, so it is stable
under edits):

- Per file: a header entry `{ bufnr, lnum = 1, text = "M src/foo.ts  +12 -3" }`
  (status letter + add/del counts, `✓` when viewed).
- Per hunk: `{ bufnr = new_bufnr, lnum = hunk.newStart, text = hunk.header ..
  first changed line }`. Deleted files anchor at the old scratch buffer
  (`bufnr = old_bufnr`, `lnum = oldStart`); binary files get a single
  `"(binary)"` entry.
- Set with `vim.fn.setqflist({}, ' ', { items = entries, title = spec
  title })`, then `:copen 10`.
- Jumping (`<CR>` in the quickfix window, `:cnext`, …) lands in the edit
  window (`switchbuf` respected); a `BufWinEnter` autocmd detects "shown
  buffer belongs to file *i*" and calls `sync_diff(i)`.

### `sync_diff(i)` — keeping the old pane in step

The one new system that replaces `open_file` + `render_panel`:

1. Ensure windows exist (recreate splits if the user `:q`'d one).
2. Lazily create/populate `old_bufnr` for file *i* from `spec.files[i]
   .oldContent` (empty for `added`, full old file otherwise); read-only,
   `buftype=nofile`, `bufhidden=hide`, named `annotate-review://old/<path>`.
3. `nvim_win_set_buf(old_win, old_bufnr)`, then `diffthis` in both windows
   (`diffoff!` first to clear stale state). Deleted files show the old pane
   only (new window shows an empty scratch placeholder, not a worktree file).
4. Re-attach the (idempotent, buffer-local) review keymaps to `new_bufnr` —
   `:edit` can produce a fresh buffer after `:bwipeout`.

Guard against recursion: `sync_diff` sets a `state.syncing` flag so its own
`nvim_win_set_buf` calls don't re-trigger the autocmd.

### Comments & anchoring

`resolve_anchor` (the `src/anchor.ts` mirror) stays, but its inputs change:

- **New-side comment** (cursor/visual range in the edit window): at creation,
  `line = buffer row` (rows *are* new-side line numbers at launch; if the user
  already edited above, the anchor drifts with the buffer — documented
  behaviour, same trade-off every "comment on working copy" tool makes).
  `lineContent` is read from the buffer at creation. Rows that fall outside
  any hunk are still valid — commenting on unchanged code now works, a small
  upgrade over the rendered-diff model.
- **Old-side comment** (cursor in the old pane): the old scratch holds the
  complete old file, so `line = buffer row` on side `"old"` — exact.
- **File-level comment:** explicit keymap (`<prefix>C`) → `line = 0`.
- Display: same extmark virt_lines/sign rendering as today, placed in
  whichever buffer the comment was made in; extmarks move with edits
  automatically, so no manual repaint on `TextChanged`.

### Submitting with dirty buffers

`submit()` first checks `getbufinfo({bufmodified = 1})` for review files and
prompts: `Write N modified buffer(s) before submitting? [y]es / [n]o /
[c]ancel`. `y` runs `:wall` restricted to review buffers. Then writes
`result.json` exactly as today (`summary`, `comments`, `approved`, sorted
`viewed`) and `:qa!`. Cancelling (`<prefix>q` / quitting the last window)
still prompts if buffers are modified — the user's direct edits must never be
silently lost (`:qa!` would discard them), so cancel routes through the same
write-or-discard prompt before `qa!`.

## Keymaps

All review actions live behind a buffer-local prefix, default `<leader>r`
(fallback `\r` when no leader is set), so normal editing is untouched in the
edit window. The old pane and the unified-mode scratch buffers use the same
prefix for consistency (muscle memory should not depend on which window has
focus).

| Key | Action |
|-----|--------|
| `<leader>rc` (n + visual) | Comment current line / selected range |
| `<leader>rC` | File-level comment on the current file |
| `<leader>re` | Edit the comment under cursor (empty deletes) |
| `<leader>rx` | Delete the comment under cursor |
| `<leader>rl` | Cycle the conventional label |
| `<leader>rs` | Attach a code suggestion |
| `<leader>rv` | Toggle *viewed* on the current file |
| `<leader>rm` | Edit the overall summary |
| `<leader>ra` | Approve and submit |
| `<leader>rq` | Cancel (prompts if buffers are modified) |
| `<C-s>` | Submit the review |
| `g?` | Toggle the floating help |

Navigation is **native vim**, deliberately unmapped: `:copen`, `:cnext` /
`:cprev` (change-to-change via quickfix), `]c` / `[c` (hunk within a file,
courtesy of diff mode), `<C-w>` motions. Optional convenience: `]f` / `[f` →
`:cnext` / `:cprev` wrapped with `sync_diff`, kept from today.

The floating `g?` help (`HELP_SECTIONS`) is rewritten for the new tables.

## Concrete changes

### 1. Spec — `src/nvim/spec.ts`

- `ReviewSpec` gains:
  - `mode: "edit" | "unified"`;
  - `cwd: string` (repo root, so the plugin can `:edit` real paths);
  - per-file `oldContent: string | null` (edit mode only; `null` = binary or
    unreadable → that file degrades to a quickfix entry with no diff pane).
- `buildReviewSpec(source, parsed, opts)` grows an options bag:
  `{ mode, cwd, oldContent: (path) => Promise<string | null> }`. `index.ts`
  passes `readFileContent(exec, ctx.cwd, localOpts, path, "old")` for local
  sources; PR/MR pass `mode: "unified"` and no content fetcher.
- `parseReviewResult` unchanged (the result contract does not move).
- Spec size note: old-side contents inflate `spec.json` by roughly the size of
  the changed files — fine for temp-file transport; skip `oldContent` for
  binary files.

### 2. `index.ts`

- The nvim branch builds the spec with the new options (it already has `exec`,
  `ctx.cwd`, and the local diff options in scope). No flag changes.

### 3. Plugin rewrite — `src/nvim/plugin.lua`

- **Delete:** `build_tree`, `render_panel`, `panel_*` functions, panel buffer/
  window state, devicons integration, `render_file_diff`'s role as the primary
  surface (kept only for unified mode).
- **Add:** `build_qflist(state)`, `sync_diff(state, i)`, the `BufWinEnter`
  sync autocmd, prefix keymap attachment, the dirty-buffer submit/cancel
  prompt, `comment_at_cursor` variants for real-buffer and old-pane anchoring.
- **Keep:** `resolve_anchor`, the extmark comment rendering (now per real
  buffer), `submit` result shape, `show_help`, the `vim.ui.input` prompts, the
  test seams (reworked signatures).
- **Unified mode:** on `spec.mode == "unified"`, reuse today's
  `render_file_diff` + `make_diff_buffer` per file, single-key maps, but
  navigation is the quickfix list (entries → scratch bufnr + hunk-header row)
  instead of the panel.

### 4. `launch.ts`

- Drop `-n` / `set noswapfile` **in edit mode** — the user is editing real
  files and deserves swap/undo protection. Keep them for unified mode.
- Everything else (handoff, temp dir, abort) unchanged.

### 5. Docs — `README.md`

- Rewrite the "Review in Neovim" section: two-pane native diff over real
  files, quickfix navigation (`:copen`, `:cnext`, `]c`/`[c`), the
  `<leader>r` prefix table, the dirty-buffer submit prompt, the
  edit-mode-vs-unified-mode split (local vs PR/MR), and the
  worktree-vs-staged caveat.

## Tests

Same no-mock convention as `plugin.test.ts`: real `nvim --headless`, real temp
git repos, skip when `nvim` is absent.

- **Quickfix:** launch against a 3-file fixture; assert
  `getqflist()` has the expected header + hunk entries (bufnr paths,
  `lnum`s, text) and title, and that `test_open_file`/`:cnext` lands in the
  right buffer with diff mode active in both windows (`&diff` set).
- **Editable buffer:** modify a line in the edit window headlessly, `:w`,
  assert the file on disk changed (the core "normal editor window" promise).
- **Anchoring parity:** `test_add_comment` reworked to take (path, buffer row
  range, side); assert the resulting comment matches the fixture
  `{file, side, line, endLine, lineContent}` for new-side, old-side, and
  file-level cases; run the full `result.json` through `parseReviewResult` +
  `formatFeedback` and compare to the TUI-path fixture (byte-identical).
- **Line drift:** insert a line above an existing comment, assert the
  submitted anchor still carries the creation-time line number while the
  extmark moved.
- **Dirty submit:** modified buffer + submit with "yes" → file written and
  result present; with "cancel" → nvim still open (assert via a state dump).
- **Deleted/added/binary files:** quickfix entries exist; deleted file shows
  the old pane; binary file has no diff pane and no crash.
- **Unified fallback:** a `mode: "unified"` spec renders scratch diffs and a
  working quickfix list.
- `spec.test.ts`: new fields (`mode`, `cwd`, `oldContent`) round-trip;
  `feedback.test.ts` untouched.

## Phasing

1. **Spec plumbing:** `mode`/`cwd`/`oldContent` in `spec.ts` + `index.ts`
   wiring + tests. No plugin change yet (plugin ignores unknown fields).
2. **Editable diff core:** real-file buffers, old-pane scratch, `sync_diff`,
   `diffthis`, the `BufWinEnter` autocmd, quickfix build + `:copen`. No
   annotations yet — validates the riskiest part (buffer lifecycle + diff-mode
   churn) in isolation.
3. **Annotations re-keyed:** prefix keymaps, creation-time anchoring for
   new/old/file-level comments, extmark display, dirty-buffer submit/cancel
   prompts. Parity tests land here.
4. **Unified fallback:** PR/MR path on the quickfix model; delete the panel
   code.
5. **Docs + full headless suite.**

## Risks / open questions

- **Diff-mode churn while editing:** nvim re-diffs live on every edit; for
  very large files this can lag. Mitigation: `set diffopt+=algorithm:histogram`
  in our windows only, and note that the old pane can be closed (`:q`) without
  breaking review — `sync_diff` recreates it on the next jump.
- **Anchor drift after edits:** accepted by design (creation-time capture).
  If it proves confusing, a later phase could re-diff on submit and translate
  anchors — explicitly out of scope now.
- **`staged`/`last-commit` new side ≠ worktree:** the edit window shows the
  worktree file, so the right pane may contain changes outside the reviewed
  diff. Documented caveat; the alternative (read-only snapshot) would defeat
  the purpose of this change.
- **User autocmds/plugins on real files:** `:edit` fires the user's ftplugins,
  LSP, format-on-save, etc. That is the point of "a normal editor window",
  but it means our buffer-local maps must be attached after `FileType` runs
  (attach in `sync_diff`, idempotently).
- **Prefix choice:** `<leader>r` may collide with user maps; buffer-local maps
  win silently, which is acceptable, but consider `$ANNOTATE_REVIEW_PREFIX`
  if it bites.
- **User config touching quickfix:** a user's init.lua may restyle or remap
  the quickfix window (bqf, trouble). That is enhancement, not breakage — our
  entries are plain `{bufnr, lnum, text}` and jumping is standard; `:copen`
  can always be re-run and `build_qflist` can re-set the list from Lua state
  (the quickfix list is only a view).
- **Comments on unchanged lines:** now possible (real buffer). `feedback.ts`
  already handles arbitrary line numbers; verify the rendered feedback reads
  sensibly for out-of-hunk anchors.
