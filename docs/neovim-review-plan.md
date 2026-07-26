# Plan: Neovim support for terminal review

Add Neovim as a terminal review surface, driven by a **Lua plugin**. When
Neovim is the user's configured editor of choice, the default terminal review
(`/annotate-review`, no `--web`) opens in Neovim instead of the built-in TUI
diff annotator. The same structured feedback is sent to the agent as today.

## Goal & scope

- **Default routing:** with no surface flag, if the editor of choice resolves to
  Neovim, run the review in nvim; otherwise fall back to the existing built-in
  `ReviewComponent` TUI. `--web` still forces the browser; `--tui` forces the
  built-in component; `--nvim` explicitly forces the nvim surface.
- **In scope:** git diff review (local, GitHub PR, GitLab MR) — the same sources
  the built-in TUI supports today.
- **Out of scope:** HTML / markdown / folder annotation (browser-only
  rendered-DOM surfaces with no diff to drive an nvim buffer). `--nvim` is a
  diff-review-only surface, exactly like the built-in TUI.

## Key discovery: in-place terminal handoff is supported

pi's own "open external editor" action already hands the terminal to `$VISUAL`/
`$EDITOR` from inside the running TUI, then resumes
(`dist/modes/interactive/interactive-mode.js`, `openExternalEditor`):

```js
const editorCmd = process.env.VISUAL || process.env.EDITOR;
this.ui.stop();                              // release the terminal
const [editor, ...args] = editorCmd.split(" ");
const status = await new Promise((resolve) => {
  const child = spawn(editor, [...args, tmpFile], {
    stdio: "inherit",                        // hand over the real TTY
    shell: process.platform === "win32",
  });
  child.on("error", () => resolve(null));
  child.on("close", (code) => resolve(code));
});
// …read tmpFile back…
this.ui.start();                             // reclaim the terminal
this.ui.requestRender(true);                 // full redraw (editor used alt-screen)
```

The `TUI` instance handed to `ctx.ui.custom((tui, theme, keybindings, done) =>
…)` exposes public `start()`, `stop()`, and `requestRender(force?)`. So an
extension can reproduce this exact handoff. **We do not need a server, a browser,
or a separate tmux pane** — nvim runs in-place in pi's own terminal, and the
completion signal is simply nvim's process `close`.

This supersedes the earlier server-backed design; the filesystem is the
transport and the process lifecycle is the sync point.

## Architecture

```
pi command handler (diff already fetched → ReviewSource + ParsedDiff)
  │  write review spec  → <tmp>/annotate-review-<id>/spec.json   (diff + metadata)
  │  ctx.ui.custom(tui => …)      ── obtain the TUI instance
  │    tui.stop()
  │    spawn(nvim, ["-c", "lua require(<plugin>).start(spec, out)"], stdio:"inherit")
  │    …reviewer annotates in Neovim…                (plugin renders diff, collects comments)
  │    plugin writes → <tmp>/…/result.json  and `:qa`
  │    child "close"
  │    tui.start(); tui.requestRender(true)
  │  read result.json → ReviewResult
  │  formatFeedback(source, result) → pi.sendUserMessage
```

### Transport: two temp files

- **`spec.json`** (pi → nvim): everything the plugin needs to render — source
  title/url/kind, and the parsed diff (files → hunks → lines with old/new line
  numbers and kinds). Essentially a JSON dump of `ParsedDiff` plus a small header
  from `ReviewSource`. No secrets; lives in a per-review temp dir removed in a
  `finally`.
- **`result.json`** (nvim → pi): the plugin's output, shaped to deserialize
  straight into `ReviewResult` (`{summary, comments[], approved, viewed}`). If
  the file is missing/empty on exit (user `:q!` without submitting), treat it as
  a cancel (`null`), mirroring the built-in TUI's "esc = cancel".

Using files (not stdin/HTTP) keeps the Lua side trivial: `vim.json.decode` on
read, `vim.json.encode` + `writefile` on submit. No curl, no sockets.

## Detecting the editor of choice

New `src/nvim/detect.ts`:

- Read `process.env.VISUAL || process.env.EDITOR` (same precedence pi uses).
- Parse the command word (split on whitespace, take argv[0], basename it) and
  classify as Neovim when it is `nvim` (optionally also a `*vim` wrapper the user
  opts into). Keep the matcher narrow and explicit — default only triggers for
  real Neovim.
- Expose `resolveNvimEditor(env): { cmd: string; args: string[] } | null` so the
  launcher and the "is nvim the default?" check share one parse.
- Overrides: honor `$ANNOTATE_REVIEW_NVIM` (explicit nvim command, wins over
  `$EDITOR`) and a `--nvim-cmd <cmd>` flag for one-off use.

Default-routing rule (in `index.ts`, diff branch only):

```
surface =
  flags.web            ? "web"
  : flags.nvim         ? "nvim"
  : flags.tui          ? "tui"
  : resolveNvimEditor(env) ? "nvim"   // editor-of-choice default
  : "tui";
```

If the nvim surface is selected but nvim can't be launched (not found, non-TTY
mode), fall back to the built-in `ReviewComponent` with a one-line notice rather
than failing the review.

## The Neovim client plugin

New `src/nvim/plugin.lua` (a real `.lua` file, embedded/loaded as a string like
`src/web/page.ts` serves HTML). Written to the per-review temp dir at launch and
loaded via `nvim -c 'lua ...'` (or `--cmd`), with `-n` (no swap) and a clean,
config-light startup so it does not depend on the user's own plugins.

Plugin responsibilities:

- **Load** `spec.json` (`vim.json.decode`).
- **Render** the diff into a scratch buffer with `filetype=diff` for native
  syntax colors. Maintain a Lua line-map (buffer line → `{file, side, line}`) so
  a comment anchors back to the diff model exactly as the built-in TUI's
  `lineMeta`/`anchor.ts` do. Use `nvim_buf_set_extmark` / signs to mark commented
  lines and show comment bodies as virtual text inline.
- **Interactions** — buffer-local mappings mirroring the built-in TUI keymap so
  muscle memory transfers (README "Keyboard shortcuts" table):
  - `c` — comment current line; visual-mode `c` — comment the selected range.
  - `l` — cycle conventional label (`praise`/`nitpick`/`suggestion`/`issue`/
    `question`/`todo`).
  - `s` — attach a code suggestion to the comment under the cursor.
  - `e` / `x` — edit / delete comment under cursor.
  - `m` — edit the overall summary.
  - `a` — approve; `<C-s>` — submit; `q` — cancel.
  Text entry uses a prompt buffer or `vim.ui.input`.
- **Submit/Cancel:** on submit, `vim.json.encode` the `ReviewResult` to
  `result.json`, then `:qa`. On cancel/quit-without-submit, leave `result.json`
  absent so pi reads it as `null`.

Line-anchoring rules must match the other surfaces (range → new-side range,
old-side for pure deletions; `line = 0` = file-level) so `feedback.ts` output is
byte-identical regardless of surface. Treat `src/anchor.ts` as the spec the Lua
side follows.

## Concrete changes

### 1. Arg parsing & routing — `index.ts`
- `ParsedArgs`: add `nvim: boolean` and `nvimCmd?: string`.
- `parseArgs`: accept `--nvim` / `-n` and `--nvim-cmd <cmd>`; reject
  `--web --nvim` together with a clear error.
- Introduce a `ReviewSurface = "tui" | "web" | "nvim"` decision computed by the
  rule above (editor-of-choice default). Route the diff branch to a new
  `runNvimReview(ctx, source, parsed, opts)` for the nvim surface; keep
  `runWebReview` and `runTuiReview` as-is.
- On nvim-launch failure, notify and fall back to `runTuiReview`.

### 2. Detection — `src/nvim/detect.ts` (new)
- `resolveNvimEditor(env, override?)` and the narrow nvim matcher, pure and unit-
  testable (no spawning).

### 3. Launcher / handoff — `src/nvim/launch.ts` (new)
- `runNvimReview(ctx, source, parsed, opts)`:
  1. Build spec, write `spec.json` to a temp dir.
  2. `ctx.ui.custom((tui, theme, _kb, done) => { … })`: render a small
     "Reviewing in Neovim…" placeholder, then in an async IIFE do `tui.stop()`,
     `spawn(nvim, argv, { stdio: "inherit" })`, await `close`, `tui.start()`,
     `tui.requestRender(true)`, read `result.json`, `done(result | null)`.
  3. `finally`: remove the temp dir.
- Keep the spawn/handoff isolated here so the risky TTY dance lives in one place.
- Guard for `ctx.mode === "tui"` / TTY availability; return a sentinel so the
  caller can fall back to the built-in TUI.

### 4. Spec/result codec — `src/nvim/spec.ts` (new)
- `buildReviewSpec(source, parsed): ReviewSpec` and
  `parseReviewResult(json): ReviewResult | null`, with validation mirroring the
  web server's `/api/submit` normalization (label whitelist, numeric coercion,
  clamping). Reuse types from `src/types.ts`; no new shared types beyond the
  local `ReviewSpec`.

### 5. Plugin asset — `src/nvim/plugin.lua` (new) + loader in `launch.ts`
- Real `.lua` for editor tooling; embedded at load and written to the temp dir.

### 6. Packaging — `package.json`
- Add `src/nvim/plugin.lua` to the published `files` (the `src/` glob already
  covers it, but confirm `.lua` is not filtered).

### 7. Docs — `README.md`
- New "Review in Neovim" section: the editor-of-choice default behavior
  (`$VISUAL`/`$EDITOR` → nvim), the `--nvim` / `--tui` / `--nvim-cmd` /
  `$ANNOTATE_REVIEW_NVIM` overrides, the in-nvim keymap table (mirroring the
  existing shortcut table), and requirements (nvim ≥ 0.7 for extmarks/`vim.json`).
- Update the flags paragraph, the "What it does" surface list, and the Layout
  table (`src/nvim/*`).

## Tests

Following the no-mock, real-implementation convention:

- `src/nvim/detect.test.ts`: `resolveNvimEditor` for `EDITOR=nvim`,
  `VISUAL=nvim` (precedence), `EDITOR="nvim -u NONE"` (args), non-nvim editors,
  unset env, and `$ANNOTATE_REVIEW_NVIM` / `--nvim-cmd` overrides. Pure.
- `parseArgs` tests: `--nvim`/`-n`, `--nvim-cmd`, and `--web --nvim` rejected.
- `src/nvim/spec.test.ts`: `buildReviewSpec` produces the expected JSON for a
  known `ParsedDiff`; `parseReviewResult` round-trips a `ReviewResult` and
  rejects/normalizes bad input (labels, line numbers). Feed the result through
  the existing `formatFeedback` and assert identical output to the TUI path.
- **Headless integration (opt-in / skip when `nvim` absent):** run
  `nvim --headless -n -c 'lua require(plugin).start(spec, out)'` against a real
  temp git diff, drive it via `--cmd`/`-c` to add a comment and submit, then
  assert `result.json` deserializes to the expected `ReviewResult`. Skip cleanly
  when `nvim` is not on `PATH` (like the gh/GitLab-dependent paths today).
- No changes to `feedback.test.ts` — cross-surface output must stay identical.

## Phasing

1. **Detection + routing + fallback:** `detect.ts`, `parseArgs` flags, the
   `ReviewSurface` decision, and a `runNvimReview` stub that (for now) falls back
   to the built-in TUI. Fully unit-tested, no nvim yet.
2. **Handoff spike:** minimal `launch.ts` that stops the TUI, spawns
   `nvim <spec.json as plain buffer>` inherited, resumes, and redraws cleanly.
   Validates the `tui.stop()/start()` dance end-to-end before building the plugin.
3. **Plugin MVP:** render diff, single-line comments, summary, submit/cancel →
   `result.json`. Keymap basics (`c`, `m`, `<C-s>`, `q`).
4. **Parity:** visual-range comments, labels (`l`), suggestions (`s`),
   edit/delete (`e`/`x`), approve (`a`), extmark/sign comment markers.
5. **Docs + headless integration test.**

## Open questions / risks

- **`tui.stop()/start()` from inside `ctx.ui.custom`:** this is the one unproven
  interaction. pi's own external-editor flow uses `ui.stop()/ui.start()`
  directly on the interactive-mode TUI; doing it from within a custom-overlay
  component must be spiked (phase 2) to confirm pi cleanly reclaims the screen
  and input. If the custom-component wrapper is problematic, we may need pi to
  expose a first-class "run external process" helper — worth a quick check with
  the pi maintainers, but the public `start()/stop()` on `TUI` strongly implies
  it is intended.
- **Editor-of-choice matching:** should a bare `vim` (not `nvim`) opt in? Plan
  says nvim-only by default (this is a *Neovim* plugin); document how to force it
  via `--nvim` / `$ANNOTATE_REVIEW_NVIM` for vim-compatible setups.
- **Non-TTY / RPC / print modes:** nvim surface requires an interactive TTY;
  outside `ctx.mode === "tui"` fall back to the built-in TUI or `--web`.
- **nvim version floor:** extmarks/virtual-text + `vim.json` need nvim ≥ 0.7;
  state it and degrade gracefully (signs-only) if feasible.
- **Windows:** pi passes `shell: true` on win32 for the editor spawn; mirror that
  and treat Windows nvim support as best-effort.
- **Cleanup on abort:** ensure the temp dir is always removed and a spawned nvim
  is not orphaned if pi is torn down mid-review (handle `ctx.signal`).
```
