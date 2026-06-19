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

export interface ReviewSource {
  kind: ReviewSourceKind;
  title: string;
  description?: string;
  url?: string;
  diffText: string;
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
}

export interface ReviewResult {
  summary: string;
  comments: LineComment[];
  /** True when the reviewer approved the change instead of requesting work. */
  approved?: boolean;
}
