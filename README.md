# annotate-review

A small, self-contained [pi](https://github.com/earendil-works/pi) extension for
**code review**, **HTML artifact annotation**, **markdown annotation**, and
**folder browsing**. Pull up a diff, annotate specific lines, and send your
feedback straight to the agent. Review in the terminal (the built-in TUI or
**Neovim**), or in a browser (`--web`). Or render a local HTML file, a markdown
document, or a URL and
annotate the rendered elements directly — or point it at a directory to browse
and annotate every markdown/HTML file one by one.

Inspired by [plannotator](https://github.com/backnotprop/plannotator)'s code
review, HTML/markdown annotation, and folder browsing flows.

## Commands

```
/annotate-review                    # Review uncommitted changes (terminal UI)
/annotate-review <github-pr-url>    # Review a GitHub pull request
/annotate-review <gitlab-mr-url>    # Review a GitLab merge request

/annotate-review --web             # Review in the browser instead of the TUI
/annotate-review --web <pr-url>    # ...works with PR/MR URLs too

/annotate-review --nvim            # Review in Neovim (default when $EDITOR is nvim)
/annotate-review --tui             # Force the built-in TUI annotator

/annotate-review --diff staged     # Choose what local diff to review (see below)
/annotate-review --branch          # Compare your branch against its base branch
/annotate-review --base develop    # ...or against a specific branch/commit

/annotate-review --render-html report.html          # Render & annotate a local HTML artifact
/annotate-review --render-html https://example.com  # Fetch & annotate any web page

/annotate-review notes.md                           # Render & annotate a markdown document
/annotate-review docs/guide.mdx                      # ...`.mdx` works too
/annotate-review --markdown docs/guide.html          # Convert HTML → markdown, then annotate
/annotate-review --markdown https://example.com/page # Fetch a URL, convert to markdown, annotate

/annotate-review ./docs/                             # Browse a folder & annotate files one by one
```

Examples:

```
/annotate-review
/annotate-review --diff last-commit
/annotate-review --base origin/main
/annotate-review https://github.com/owner/repo/pull/42
/annotate-review --web https://gitlab.com/group/project/-/merge_requests/7
/annotate-review --render-html docs/preview.html
/annotate-review CHANGELOG.md
/annotate-review --markdown docs/api.html
/annotate-review ./docs/
```

Flags: `--web` / `-w` open the browser review surface; `--nvim` / `-n` review in
Neovim; `--tui` forces the built-in terminal annotator; `--render-html <file|url>` switches to HTML artifact
annotation (always in the browser); `--markdown <file|url>` forces an `.html` /
URL input to be converted to markdown before annotation (always in the browser).
A `.md` / `.mdx` target is recognized automatically — no flag needed. A
**directory** target opens the folder browser (always in the browser).

## Choosing what to review (local diffs)

For local (git) reviews, pick what the diff compares with `--diff <type>` (or the
matching shorthand flag):

| `--diff` value | Shorthand | What it shows |
|----------------|-----------|----------------|
| `uncommitted` (default) | | Working tree vs `HEAD`, plus untracked files |
| `staged` | `--staged` / `--cached` | Only what's staged (what `git commit` would include) |
| `unstaged` | `--unstaged` | Working-tree changes not yet staged, plus untracked files |
| `last-commit` | `--last-commit` | The diff introduced by the most recent commit |
| `branch` | `--branch` | Your branch's commits vs its base branch (a PR-style self-review) |

For `branch`, the base defaults to the repo's default branch (`origin/HEAD`, else
`main`/`master`). Pass `--base <branch|commit>` to compare against any ref — for
example `--base develop` or `--base HEAD~5`. Supplying `--base` implies
`--diff branch`.

## Conventional labels, suggestions, and approval

Inline comments support extra **code-review** structure:

- **Conventional labels** — tag a comment as `praise`, `nitpick`, `suggestion`,
  `issue`, `question`, or `todo`. The label is included in the feedback the
  agent receives.
- **Code suggestions** — attach a suggested replacement to a comment. It's sent
  to the agent inside a ```` ```suggestion ```` block alongside your note.
- **Approve** — submit the review as an approval (no blocking changes
  requested) instead of "send feedback". Any optional notes still go along.

In the browser UI each comment editor has a label dropdown and a suggestion
field, and the header has an **Approve** button. In the terminal UI use `l` to
cycle a comment's label, `Ctrl+G` to switch between the comment body and its
suggestion while editing, `Ctrl+L` to set the label while editing, and `a` to
approve.

## Image diffing

In the browser UI (`--web`), changed **image files** (`.png`, `.jpg`/`.jpeg`,
`.gif`, `.webp`, `.bmp`, `.ico`, `.tiff`, `.avif`) render a visual diff instead
of the plain "binary file" placeholder. Each image file offers three view modes:

- **Side by side** — the old and new images next to each other.
- **Slider** — the two images stacked, with a draggable divider you sweep left/
  right to reveal old vs new (a before/after wipe).
- **Overlay** — the new image laid over the old with an opacity slider (onion
  skinning), for spotting pixel-level shifts.

Added images show only the new version; deleted images show only the old. A
checkerboard backdrop makes transparency visible. Image diffing is available for
**local git** reviews (the old/new bytes are read straight from the working tree
and git, served over the same token-guarded localhost endpoint); PR/MR sources
fall back to the plain binary placeholder.

## Annotate HTML artifacts

`/annotate-review --render-html <file-or-url>` renders an HTML artifact in your
browser and lets you annotate the **rendered output** element by element:

- Pass a local `.html` file (must live inside the current working directory) or
  an `http(s)` URL. The page is fetched once and served locally.
- The artifact renders in a same-origin, **script-disabled sandbox** (the
  `script-src 'none'` CSP plus a `sandbox` iframe), so the artifact's own
  JavaScript never runs and can't reach the local server.
- **Hover** any element to highlight it, **click** to attach a comment. Each
  comment is anchored by a stable CSS selector plus the text the element held.
- A sidebar lists every comment (click to scroll back to the element) and holds
  an overall-notes field. Like the diff review, the server is bound to
  `127.0.0.1` on a random port behind a one-time token, and the tab closes when
  you submit or cancel.
- On submit, the agent receives a markdown message with the overall notes and
  one entry per element comment (`<tag>`, selector, captured text, and your
  comment), so it can locate and act on each annotation.

This surface is browser-only — there is no terminal equivalent for rendered
HTML.

## Annotate markdown documents

`/annotate-review <file.md>` renders a markdown document to HTML in your browser
and lets you annotate the **rendered output** element by element — the same
selector-anchored surface used for HTML artifacts:

- A `.md` or `.mdx` target (local file or `http(s)` URL) is recognized
  automatically and routed to the markdown flow. Local files must live inside
  the current working directory.
- The markdown is rendered with [`marked`](https://marked.js.org) (GFM on, so
  tables, task lists, and fenced code blocks all work) into a dark-themed
  document that matches the HTML surface. The rendered HTML is sanitized
  (raw `<script>`/`<style>`/event handlers stripped) and served behind the same
  `script-src 'none'` CSP + sandboxed iframe, so nothing in the document runs.
- `--markdown <file|url>` forces an `.html`/`.htm` file or a URL to be converted
  to clean markdown first (via Turndown) and then annotated — useful when you
  want reader content instead of the raw page. A `.md`/`.mdx` URL that actually
  serves rendered HTML (e.g. a hosted viewer) is detected and converted too.
- A **source badge** in the header shows the filename (for files) or hostname
  (for URLs); hover for the full origin.
- **Hover** any element to highlight it, **click** to attach a comment, and use
  the sidebar's overall-notes field, exactly as in HTML annotation. The submit
  button reads **Send annotations**.
- On submit, the agent receives a markdown message with your overall notes and
  one entry per element comment (`<tag>`, selector, captured text, and your
  comment).

Like HTML annotation, this surface is browser-only and bound to `127.0.0.1` on a
random port behind a one-time token; the tab closes when you submit or cancel.

## Browse and annotate a folder

`/annotate-review ./docs/` points the command at a **directory** and opens a
browser file-browser: a collapsible, folder-grouped index of every annotatable
file, so you can click through and annotate them one at a time.

- Annotatable files are `.md`, `.mdx`, `.html`, and `.htm`. The directory is
  walked recursively and the files are **grouped by their parent folder** (root
  files first, then alphabetically), each with a file-count and a `md`/`html`
  kind pill.
- Noise / build directories are skipped: `node_modules`, `.git`, `_site`,
  `public`, `.docusaurus`, `dist`, `build`, `.next`, `out`, plus any dotfile
  directory. The folder must live inside the current working directory, and
  every file is re-validated inside it before being served.
- Click a file to render it (markdown → HTML, or raw HTML) and swap to the
  annotation view on the **same** server and one-time token — no new tab or
  port. Submit your annotations, then return to the browser to pick another
  file; annotations accumulate across the session.
- `--markdown` applies here too: `.html`/`.htm` files open as converted reader
  markdown instead of the raw page.
- The agent receives one message per annotated file, each prefixed with the
  file's relative path so every comment is attributable to its source.
- If the directory contains no annotatable files, the command says so and exits
  without opening a browser.

This surface is browser-only and shares the same security posture as the other
annotation modes (`127.0.0.1` bind, random port, one-time token,
`script-src 'none'` CSP + sandboxed iframe).

## What it does

1. **Fetches the diff** for the requested target:
   - *local (git)* — choose the comparison with `--diff`: uncommitted (default),
     staged, unstaged, last commit, or your branch vs its base (`--branch` /
     `--base <ref>`). See [Choosing what to review](#choosing-what-to-review-local-diffs).
   - *GitHub PR* — via the `gh` CLI (`gh pr diff` / `gh pr view`).
   - *GitLab MR* — via the GitLab REST API.
2. **Opens an interactive diff annotator**:
   - *terminal* (default) — navigate the diff in the built-in TUI, attach
     comments to single lines, multi-line sections (`v` to select), or whole
     files, and write an overall summary.
   - *Neovim* (`--nvim`, or automatically when your editor of choice is nvim) —
     the same review inside Neovim, driven by a small Lua plugin (see
     [Review in Neovim](#review-in-neovim)).
   - *browser* (`--web`) — a local-only review surface (bound to `127.0.0.1` on
     a random port, guarded by a one-time token) opens in your browser with a
     file sidebar, line numbers, click-to-comment, drag/shift-click to comment
     on a section, file notes, [image diffing](#image-diffing) for changed
     images, and an overall summary. The terminal shows a waiting indicator (press `esc` to cancel)
     until you submit in the browser. No external services, no bundled web
     assets — the page is served straight from the extension. The browser tab
     closes automatically when the review is submitted or cancelled (from the
     browser or the terminal).
3. **Sends structured feedback to the agent** as a markdown message describing
   every inline comment (with file + line anchors, the relevant code, any
   conventional label, and any code suggestion) and your overall notes, so the
   agent can act on the review. You can instead **approve** the change, which
   sends an approval message (with any optional notes) rather than a change
   request.

Comments can target a **single line, a whole file, or a multi-line section**,
and each can carry a conventional label (`praise`, `nitpick`, `suggestion`,
`issue`, `question`, `todo`) and a suggested code replacement.

## Keyboard shortcuts (terminal review UI)

| Key | Action |
|-----|--------|
| `↑`/`↓` or `k`/`j` | Move cursor (extends the selection while selecting) |
| `PgUp`/`PgDn` or `Ctrl+U`/`Ctrl+D` | Half-page scroll |
| `g` / `G` | Jump to top / bottom |
| `n` / `p` | Next / previous file |
| `v` | Start/clear a visual selection — move to extend it across a section |
| `c` or `Enter` | Comment on the current line, the selected section, or the file header |
| `e` | Edit existing comment(s) on the current row |
| `x` | Delete comment(s) on the current row |
| `l` | Cycle the conventional label on the comment under the cursor |
| `m` | Edit the overall review summary |
| `a` | Approve (submit as an approval, with any optional notes) |
| `Ctrl+S` or `S` | Submit the review (sends feedback) |
| `q` | Cancel (sends nothing) |

While editing a comment: `Ctrl+G` toggles between the comment body and a code
suggestion, and `Ctrl+L` cycles the conventional label.
| `Esc` | Clear the active selection, or cancel if none |

While typing a comment: `Enter` saves, `Esc` cancels, `Ctrl+U` clears the line.

## Review in Neovim

When Neovim is your **editor of choice**, the default terminal review opens in
Neovim instead of the built-in TUI. Detection follows pi's own precedence:
`$VISUAL`, then `$EDITOR` — if either resolves to `nvim` (by basename, so a full
path and baked-in args like `nvim -u NONE` both work), the review runs in nvim.
Otherwise the built-in TUI is used.

Surface selection (diff review only):

- `--web` forces the browser; `--tui` forces the built-in annotator; `--nvim` /
  `-n` forces Neovim. `--web` and `--nvim` together is an error.
- With no surface flag, Neovim is chosen when it is the editor of choice, else
  the built-in TUI.
- `--nvim-cmd <cmd>` overrides the launch command for a single run (e.g.
  `--nvim-cmd "nvim -u NONE"`); it implies `--nvim`.
- `$ANNOTATE_REVIEW_NVIM` sets an explicit nvim command that wins over
  `$EDITOR`/`$VISUAL` — useful to opt a vim-compatible setup into this surface.

pi hands its terminal to Neovim in place (no server, no extra pane): the diff is
written to a temp `spec.json`, nvim renders it, and on submit the plugin writes
`result.json` and quits. Quitting without submitting is a cancel. If nvim can't
be launched, the review falls back to the built-in TUI with a notice.

### Inside Rex: a persistent review tab

When pi runs inside [Rex](https://rex.superlogical.com) (`$REX_SESSION` or
`$REX_BLOCK` is set; a block is mapped to its session), the review opens in a **persistent nvim in a Rex tab** named `Review`
instead of taking over pi's terminal. The first review opens the tab with
`nvim --listen <socket>` (one per Rex session); later reviews reuse it and
focus the tab. Each review gets its own nvim tabpage; on submit/cancel the
plugin tears it down (keymaps, comment marks, scratch buffers) and nvim keeps
running, so your other buffers survive. Focus returns to pi afterwards.

- pi stays live behind a loader; **esc** cancels the review in nvim too.
- Closing the review's tabpage (or quitting nvim) is a cancel.
- Starting a new review while one is open cancels the old one.
- Edits you chose not to write stay as modified buffers in the nvim.
- `ANNOTATE_REVIEW_REX=0` opts out and keeps the in-place handoff. If the tab
  can't be set up, pi falls back to the in-place handoff with a warning.

### Two review modes

The surface renders in one of two modes, chosen by the source:

- **Edit mode** (local git changes) opens each changed file as nvim's **native
  diff** over the **real working-tree file**. The right pane *is* the file on
  disk (modifiable, swap/undo, `:w` all work), diffed against a read-only
  scratch of the old side on the left. You can fix issues while reviewing and
  write them straight to disk; built-in diff features (`]c`/`[c`, `do`/`dp`,
  live re-diff, folds) all work. Because the buffer is the real file, you can
  also comment on unchanged lines.
- **Unified mode** (GitHub PRs / GitLab MRs) keeps a read-only unified-diff
  scratch buffer per file (no local checkout is assumed).

Both modes navigate with the **quickfix list** instead of a file tree: run
`:copen` for the list — one entry per hunk, each landing on the first *changed*
line. A file's first hunk carries the file header (status, path, `+adds -dels`,
and a `✓` once viewed), so a single-hunk file is a single self-describing entry
with no redundant whole-file row; any extra hunks are indented sub-entries. Use
`:cnext` / `:cprev` to jump between changes, `]c` / `[c` to move between hunks
within a file (diff mode), and `]f` / `[f` to open the next / previous file.

### Keys

Review actions live behind a buffer-local **prefix** (default `<leader>r`, set
`$ANNOTATE_REVIEW_PREFIX` to override) so normal editing keys stay free in the
editable buffer:

| Key | Action |
|-----|--------|
| `<leader>rc` (normal / visual) | Comment the current line / selected range |
| `<leader>rC` | File-level comment on the current file |
| `<leader>re` | Edit the comment under the cursor (empty deletes it) |
| `<leader>rx` | Delete the comment under the cursor |
| `<leader>rl` | Cycle the conventional label |
| `<leader>rs` | Attach a code suggestion |
| `<leader>rv` | Toggle *viewed* on the current file |
| `<leader>rm` | Edit the overall summary |
| `<leader>ra` | Approve and submit |
| `<leader>rq` | Cancel (prompts if buffers are modified) |
| `Ctrl+S` | Submit the review |
| `g?` | Toggle a floating help window |

### Writing comments

Text entry (comments, code suggestions, the overall summary) happens in a
**floating scratch buffer**, not a single-line prompt — so it is a real buffer you
type and edit in with all your normal motions, plugins, and undo, and comments can
span as many lines as you like. A new comment opens in insert mode; editing an
existing one opens in normal mode with the current text.

| Key | Action |
|-----|--------|
| `Enter` (normal mode) | Submit the text |
| `Ctrl+S` (normal / insert) | Submit the text |
| `q` / `Ctrl+C` (normal mode) | Cancel without saving |

Closing the float any other way (`:q`, `<C-w>c`) also cancels. Submitting an empty
buffer from `<leader>re` deletes the comment; an empty new comment is simply
dropped.

Navigation is native vim and deliberately unmapped (`:copen`, `:cnext`/`:cprev`,
`]c`/`[c`, `<C-w>` motions). In edit mode, comment on the new side from the right
pane and on the old side from the left pane; a new-side comment anchors to the
buffer row where you make it (captured at creation, so later edits above it don't
move the anchor).

### Submitting with unsaved edits

In edit mode, submitting (or cancelling) while review buffers have unsaved
changes prompts **Write N modified buffer(s)? [Yes] [No] [Cancel]** so your
direct edits are never silently lost. Files you mark viewed are sent to the agent
under a **Files marked reviewed** heading.

Changed lines use nvim's native diff highlighting, softened **only in the review
windows** (via `winhighlight`, so your global diff colors are untouched): each
theme's diff tint is kept as a background but the foreground is left to syntax
highlighting, and the harsh intra-line `DiffText` block is replaced with an
underline — so changed code stays readable.

Comments are shown inline as virtual text with a sign in the gutter, tracked with
extmarks so they move as you edit. Unified-mode diffs are highlighted with the
tree-sitter `diff` parser when installed, falling back to the regex `diff`
syntax. Requirements: Neovim ≥ 0.7 (extmarks/virtual text + `vim.json` + native
diff). This surface is diff-review-only, exactly like the built-in TUI —
HTML/markdown/folder annotation stay browser-only.

> **Caveat (staged / last-commit diffs):** edit mode always opens the *working
> tree* file on the new side, even when the reviewed diff's new side is the index
> or `HEAD`. Editing the worktree file is the natural "fix it while reviewing"
> action, but the right pane may then show changes outside the reviewed diff.

### Selecting a section

- **Terminal:** press `v` on a line to start a selection, move up/down to extend it
  across the section, then `c` to comment on the whole range.
- **Browser:** click a single line to comment on it, or **drag across lines**
  (or click a line, then **shift-click** another) to comment on a section.

A range comment is anchored to the new-side line range (or the old-side range for
a pure deletion) and includes the full selected snippet in the feedback.

## Install

From a local clone:

```bash
pi install /path/to/annotate-review
```

Try without installing:

```bash
pi -e /path/to/annotate-review/index.ts
```

## Requirements

- pi `>= 0.74.0`
- `git` for local review
- [`gh`](https://cli.github.com) (authenticated) for GitHub PRs
- A GitLab token in `GITLAB_TOKEN` (api scope) for GitLab MRs

## Development

```bash
npm install      # install dev/peer deps for tests + typecheck
npm test         # run the unit + UI interaction tests
npm run typecheck
```

The extension is plain TypeScript loaded directly by pi (via jiti); there is no
build step. Tests run under `node --test` with Node's native type stripping, so
the code avoids TypeScript features that require codegen (enums, parameter
properties, etc.).

## Layout

| File | Purpose |
|------|---------|
| `index.ts` | Registers `/annotate-review`, orchestrates fetch → review → feedback |
| `src/sources.ts` | Classifies the argument and fetches diffs (git / `gh` / GitLab API) |
| `src/diff.ts` | Unified-diff parser + GitLab-changes-to-unified-diff converter |
| `src/review-ui.ts` | Interactive TUI diff annotator (with visual range selection) |
| `src/anchor.ts` | Resolves a selection of diff lines into a comment anchor (side + line range) |
| `src/feedback.ts` | Formats annotations into a markdown message for the agent |
| `src/web/server.ts` | Local HTTP server (token-guarded) that serves the review and collects feedback |
| `src/web/page.ts` | The single-page browser review UI (vanilla HTML/CSS/JS) |
| `src/web/browser.ts` | Cross-platform "open URL in browser" helper |
| `src/nvim/detect.ts` | Resolves whether Neovim is the editor of choice (`$VISUAL`/`$EDITOR`/`$ANNOTATE_REVIEW_NVIM`) |
| `src/nvim/spec.ts` | Builds the `spec.json` for the plugin (mode, cwd, per-file old content) and normalizes its `result.json` into a `ReviewResult` |
| `src/nvim/launch.ts` | Hands pi's terminal to Neovim in place (`ui.stop()`/`ui.start()`), or drives the Rex tab, then reads back the review |
| `src/nvim/rex.ts` | Rex integration: opens/reuses the persistent `nvim --listen` tab, starts reviews over `--server` RPC, waits for the result |
| `src/nvim/plugin.lua` | The Neovim client plugin: native editable diff (local) or read-only unified diff (PR/MR) over a quickfix list, collects inline comments (written in a floating scratch buffer), summary, and viewed files, writes the result |
| `src/html/*.ts` | HTML artifact annotation: source fetch, render, server, page, feedback |
| `src/markdown/source.ts` | Classifies a markdown target, reads files / fetches URLs (inside-`cwd`, SSRF-guarded) |
| `src/markdown/render.ts` | Renders markdown → sanitized, styled HTML and bridges it to the HTML annotation surface |
| `src/markdown/sanitize.ts` | String-based sanitizer (strips script/style/handlers) for rendered markdown |
| `src/markdown/html-to-markdown.ts` | HTML → markdown conversion (Turndown + GFM) for `--markdown` inputs |
| `src/markdown/server.ts` | Thin wrapper that renders markdown then delegates to the HTML review server |
| `src/markdown/feedback.ts` | Formats markdown annotations into the agent message |
| `src/folder/source.ts` | Walks a directory (inside-`cwd`), filters annotatable files, groups by folder |
| `src/folder/page.ts` | Browser file-browser UI (collapsible folder groups, counts, kind pills) |
| `src/folder/server.ts` | One token-guarded server hosting the file browser + per-file annotation view |
| `src/folder/feedback.ts` | Formats per-file folder annotations (path-prefixed) into the agent message |
| `src/annotate/http.ts` | Shared server bootstrap: one-time token, loopback random-port bind, body read |
| `src/annotate/theme.ts` | Shared dark `:root` palette reused by the html/folder pages and markdown render |
| `src/types.ts` | Shared types |

## License

MIT
