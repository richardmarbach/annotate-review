# annotate-review

A small, self-contained [pi](https://github.com/earendil-works/pi) extension for
**code review inside the terminal**. Pull up a diff, annotate specific lines, and
send your feedback straight to the agent — no browser, no local server, no
bundled web assets.

Inspired by [plannotator](https://github.com/backnotprop/plannotator)'s code
review flow, reduced to just the review command.

## Commands

```
/annotate-review                    # Review uncommitted changes
/annotate-review <github-pr-url>    # Review a GitHub pull request
/annotate-review <gitlab-mr-url>    # Review a GitLab merge request
```

Examples:

```
/annotate-review
/annotate-review https://github.com/owner/repo/pull/42
/annotate-review https://gitlab.com/group/project/-/merge_requests/7
```

## What it does

1. **Fetches the diff** for the requested target:
   - *uncommitted* — working-tree changes vs `HEAD` plus untracked files (`git`).
   - *GitHub PR* — via the `gh` CLI (`gh pr diff` / `gh pr view`).
   - *GitLab MR* — via the GitLab REST API.
2. **Opens an interactive diff annotator** in the TUI. Navigate the diff, attach
   comments to individual lines or whole files, and write an overall summary.
3. **Sends structured feedback to the agent** as a markdown message describing
   every inline comment (with file + line anchors and the relevant code) and your
   overall notes, so the agent can act on the review.

## Keyboard shortcuts (review UI)

| Key | Action |
|-----|--------|
| `↑`/`↓` or `k`/`j` | Move cursor |
| `PgUp`/`PgDn` or `Ctrl+U`/`Ctrl+D` | Half-page scroll |
| `g` / `G` | Jump to top / bottom |
| `n` / `p` | Next / previous file |
| `c` or `Enter` | Add a comment on the current line/file |
| `e` | Edit existing comment(s) on the current row |
| `x` | Delete comment(s) on the current row |
| `m` | Edit the overall review summary |
| `Ctrl+S` or `S` | Submit the review (sends feedback) |
| `q` or `Esc` | Cancel (sends nothing) |

While typing a comment: `Enter` saves, `Esc` cancels, `Ctrl+U` clears the line.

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
| `src/review-ui.ts` | Interactive TUI diff annotator |
| `src/feedback.ts` | Formats annotations into a markdown message for the agent |
| `src/types.ts` | Shared types |

## License

MIT
