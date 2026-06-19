# annotate-review

A small, self-contained [pi](https://github.com/earendil-works/pi) extension for
**code review** and **HTML artifact annotation**. Pull up a diff, annotate
specific lines, and send your feedback straight to the agent. Review in the
terminal (default) or in a browser (`--web`). Or render a local HTML file or URL
and annotate the rendered elements directly.

Inspired by [plannotator](https://github.com/backnotprop/plannotator)'s code
review and HTML annotation flows.

## Commands

```
/annotate-review                    # Review uncommitted changes (terminal UI)
/annotate-review <github-pr-url>    # Review a GitHub pull request
/annotate-review <gitlab-mr-url>    # Review a GitLab merge request

/annotate-review --web             # Review in the browser instead of the TUI
/annotate-review --web <pr-url>    # ...works with PR/MR URLs too

/annotate-review --diff staged     # Choose what local diff to review (see below)
/annotate-review --branch          # Compare your branch against its base branch
/annotate-review --base develop    # ...or against a specific branch/commit

/annotate-review --render-html report.html          # Render & annotate a local HTML artifact
/annotate-review --render-html https://example.com  # Fetch & annotate any web page
```

Examples:

```
/annotate-review
/annotate-review --diff last-commit
/annotate-review --base origin/main
/annotate-review https://github.com/owner/repo/pull/42
/annotate-review --web https://gitlab.com/group/project/-/merge_requests/7
/annotate-review --render-html docs/preview.html
```

Flags: `--web` / `-w` open the browser review surface; `--tui` forces the
terminal UI (the default); `--render-html <file|url>` switches to HTML artifact
annotation (always in the browser).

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

## What it does

1. **Fetches the diff** for the requested target:
   - *local (git)* — choose the comparison with `--diff`: uncommitted (default),
     staged, unstaged, last commit, or your branch vs its base (`--branch` /
     `--base <ref>`). See [Choosing what to review](#choosing-what-to-review-local-diffs).
   - *GitHub PR* — via the `gh` CLI (`gh pr diff` / `gh pr view`).
   - *GitLab MR* — via the GitLab REST API.
2. **Opens an interactive diff annotator**:
   - *terminal* (default) — navigate the diff in the TUI, attach comments to
     single lines, multi-line sections (`v` to select), or whole files, and
     write an overall summary.
   - *browser* (`--web`) — a local-only review surface (bound to `127.0.0.1` on
     a random port, guarded by a one-time token) opens in your browser with a
     file sidebar, line numbers, click-to-comment, drag/shift-click to comment
     on a section, file notes, and an overall summary. The terminal shows a waiting indicator (press `esc` to cancel)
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
| `src/types.ts` | Shared types |

## License

MIT
