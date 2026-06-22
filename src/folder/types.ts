import type { HtmlReviewResult } from "../html/types.ts";

/** Kind of an annotatable file in a folder index. */
export type FileEntryKind = "markdown" | "html";

/** One annotatable file discovered while walking a directory. */
export interface FileEntry {
  /** Path relative to the folder root (POSIX separators). */
  relPath: string;
  /** Absolute path on disk. */
  absPath: string;
  /** What annotation pipeline renders this file. */
  kind: FileEntryKind;
  /** Parent directory relative to the root (`""` for root-level files). */
  dir: string;
  /** File basename. */
  name: string;
  /** File size in bytes, when stat succeeded. */
  size?: number;
}

/**
 * Annotatable files that share a parent directory, ready to render under a
 * single collapsible folder header in the browser.
 */
export interface FolderGroup {
  /** Parent directory relative to the root (`""` for root-level files). */
  dir: string;
  /** Files directly inside `dir`, sorted alphabetically by name. */
  files: FileEntry[];
}

/**
 * The complete annotatable-file index for a folder target: the absolute root,
 * the flat (sorted) list of entries, and those entries grouped by parent
 * directory for the collapsible browser tree. This is the shape the folder
 * page/server serves behind the one-time token.
 */
export interface FileIndex {
  /** Absolute path of the folder root that was walked. */
  root: string;
  /** Flat list of annotatable files, sorted by relative path. */
  entries: FileEntry[];
  /** Entries grouped by parent directory, ready for collapsible headers. */
  groups: FolderGroup[];
}

/** One file's annotation submission within a folder browsing session. */
export interface FolderFileFeedback {
  /** Relative path (POSIX) of the annotated file within the folder root. */
  relPath: string;
  /** Annotation kind of the file (markdown | html). */
  kind: FileEntryKind;
  /** The annotations submitted for this file. */
  result: HtmlReviewResult;
}

/**
 * The accumulated outcome of a folder browsing session: every file the user
 * annotated and submitted, in submission order. Resolves (possibly with an
 * empty `files` list) when the session is closed or cancelled.
 */
export interface FolderReviewResult {
  files: FolderFileFeedback[];
}
