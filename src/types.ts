export type DiffLineKind = "add" | "del" | "context";

export interface DiffLine {
  kind: DiffLineKind;
  content: string;
  oldLine?: number;
  newLine?: number;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: DiffLine[];
}

export type DiffFileStatus = "added" | "deleted" | "modified" | "renamed";

export interface DiffFile {
  oldPath: string;
  newPath: string;
  path: string;
  status: DiffFileStatus;
  binary: boolean;
  hunks: DiffHunk[];
}

export interface ParsedDiff {
  files: DiffFile[];
}

export type ReviewSourceKind = "local" | "github" | "gitlab";

/**
 * What a local (git) review compares. Mirrors the diff-type picker from
 * plannotator's code review.
 */
export type LocalDiffType =
  | "uncommitted"
  | "staged"
  | "unstaged"
  | "last-commit"
  | "branch";

export const LOCAL_DIFF_TYPES: LocalDiffType[] = [
  "uncommitted",
  "staged",
  "unstaged",
  "last-commit",
  "branch",
];

/**
 * Metadata describing what a local git diff compared. Present only for
 * `kind: "local"` sources; lets the UI render its diff-type / base controls and
 * is the basis for the `/api/review` `gitContext` blob.
 */
export interface LocalGitMeta {
  /** The diff type that produced this source. */
  diffType: LocalDiffType;
  /** Resolved base ref for `branch` diffs (branch name or commit sha). */
  base?: string;
  /** Current branch name (or "unknown"). */
  branchName: string;
  /** Repo default branch (origin/HEAD, else main/master); undefined if none. */
  defaultBranch?: string;
  /** Whether whitespace-only changes were ignored when producing this diff. */
  hideWhitespace?: boolean;
  /** Untracked files left out of the diff because there were too many. */
  omittedUntracked?: number;
}

/**
 * Metadata describing a PR/MR source's place in a (possibly stacked) branch
 * topology. Present only for `kind: "github" | "gitlab"`. A PR is *stacked*
 * when its base branch is not the repo's default branch (mirrors
 * plannotator's `getPRStackInfo`).
 */
export interface PrMeta {
  /** The branch the PR/MR merges into (GitHub `baseRefName` / GitLab `target_branch`). */
  baseRefName?: string;
  /** The PR/MR source branch (GitHub `headRefName` / GitLab `source_branch`). */
  headRefName?: string;
  /** The repository's default branch, if it could be resolved. */
  defaultBranch?: string;
  /** True when `baseRefName` is a non-default branch (a stacked PR/MR). */
  stacked: boolean;
}

/**
 * Which diff a stacked PR/MR shows. Mirrors plannotator's `PRDiffScope`:
 *   - "layer": the platform diff (changes relative to the PR's base branch).
 *     The default and only mode safe for posting inline comments.
 *   - "full-stack": default branch → head, computed from a local checkout.
 *     Comprehension only.
 */
export type PrDiffScope = "layer" | "full-stack";

export interface PrDiffScopeOption {
  id: PrDiffScope;
  label: string;
  description: string;
  /** False when the option can't be offered (e.g. full stack with no local checkout). */
  enabled: boolean;
}

export interface ReviewSource {
  kind: ReviewSourceKind;
  title: string;
  description?: string;
  url?: string;
  diffText: string;
  /** Local-only git metadata; undefined for PR/MR sources. */
  git?: LocalGitMeta;
  /** PR/MR-only metadata (stacked state); undefined for local sources. */
  pr?: PrMeta;
}

export type CommentSide = "old" | "new";

/** Conventional-comment style labels for an inline review comment. */
export type CommentLabel =
  | "praise"
  | "nitpick"
  | "suggestion"
  | "issue"
  | "question"
  | "todo";

export const COMMENT_LABELS: CommentLabel[] = [
  "praise",
  "nitpick",
  "suggestion",
  "issue",
  "question",
  "todo",
];

/** An image attached to a review comment. */
export interface ImageAttachment {
  /** Server-side path returned by `/api/upload` (served via `/api/image`). */
  path: string;
  /** Human-readable name (original filename). */
  name: string;
}

export interface LineComment {
  file: string;
  side: CommentSide;
  /** Start line on `side`. 0 means a file-level comment. */
  line: number;
  /** End line on `side` (== `line` for a single-line comment). */
  endLine: number;
  /** Selected code; multiple lines are joined with "\n". */
  lineContent: string;
  body: string;
  /** Optional conventional-comment label. */
  label?: CommentLabel;
  /** Optional suggested replacement code for the anchored line(s). */
  suggestion?: string;
  /** Optional images attached to the comment. */
  images?: ImageAttachment[];
}

export interface ReviewResult {
  summary: string;
  comments: LineComment[];
  /** True when the reviewer approved the change instead of requesting work. */
  approved?: boolean;
  /** File paths the reviewer marked as viewed/reviewed (optional). */
  viewed?: string[];
}
