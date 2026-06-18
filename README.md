# annotate-review

A small, self-contained [pi](https://github.com/earendil-works/pi) extension for
**code review**. Pull up a diff, annotate specific lines, and send your feedback
straight to the agent. Review in the terminal (default) or in a browser
(`--web`).

Inspired by [plannotator](https://github.com/backnotprop/plannotator)'s code
review flow, reduced to just the review command.

## Commands

```
/annotate-review                    # Review uncommitted changes (terminal UI)
/annotate-review <github-pr-url>    # Review a GitHub pull request
/annotate-review <gitlab-mr-url>    # Review a GitLab merge request

/annotate-review --web             # Review in the browser instead of the TUI
/annotate-review --web <pr-url>    # ...works with PR/MR URLs too
```

Examples:

```
/annotate-review
/annotate-review https://github.com/owner/repo/pull/42
/annotate-review --web https://gitlab.com/group/project/-/merge_requests/7
```

Flags: `--web` / `-w` open the browser review surface; `--tui` forces the
terminal UI (the default).

## What it does

1. **Fetches the diff** for the requested target:
   - *uncommitted* — working-tree changes vs `HEAD` plus untracked files (`git`).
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
   every inline comment (with file + line anchors and the relevant code) and your
   overall notes, so the agent can act on the review.

Comments can target a **single line, a whole file, or a multi-line section**.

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
| `m` | Edit the overall review summary |
| `Ctrl+S` or `S` | Submit the review (sends feedback) |
| `q` | Cancel (sends nothing) |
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
