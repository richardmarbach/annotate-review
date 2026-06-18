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

export interface ReviewSource {
  kind: ReviewSourceKind;
  title: string;
  description?: string;
  url?: string;
  diffText: string;
}

export type CommentSide = "old" | "new";

export interface LineComment {
  file: string;
  side: CommentSide;
  line: number;
  lineContent: string;
  body: string;
}

export interface ReviewResult {
  summary: string;
  comments: LineComment[];
}
