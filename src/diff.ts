import type {
  DiffFile,
  DiffFileStatus,
  DiffHunk,
  DiffLine,
  ParsedDiff,
} from "./types.ts";

const HUNK_RE = /^@@+ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function stripPrefix(path: string): string {
  if (path === "/dev/null") return path;
  if (path.startsWith("a/") || path.startsWith("b/")) return path.slice(2);
  return path;
}

function unquote(path: string): string {
  // git may quote paths containing special chars: "path\twith\ttabs"
  if (path.length >= 2 && path.startsWith('"') && path.endsWith('"')) {
    try {
      return JSON.parse(path) as string;
    } catch {
      return path.slice(1, -1);
    }
  }
  return path;
}

function newFile(): DiffFile {
  return {
    oldPath: "",
    newPath: "",
    path: "",
    status: "modified",
    binary: false,
    hunks: [],
  };
}

function finalizeFile(file: DiffFile): void {
  if (!file.path) {
    if (file.status === "deleted") file.path = file.oldPath;
    else file.path = file.newPath || file.oldPath;
  }
}

/**
 * Parse a unified diff (git/gh/gitlab style) into structured files and hunks.
 * Tracks old/new line numbers for every line so comments can be anchored.
 */
export function parseUnifiedDiff(text: string): ParsedDiff {
  const files: DiffFile[] = [];
  const lines = text.split("\n");

  let current: DiffFile | null = null;
  let hunk: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;
  // Body lines still owed by the current hunk header. While non-zero, a line
  // like "--- foo" is a deleted "-- foo", not a file header.
  let oldRemaining = 0;
  let newRemaining = 0;

  const pushFile = () => {
    if (current) {
      finalizeFile(current);
      files.push(current);
    }
    current = null;
    hunk = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const inHunkBody: boolean = hunk !== null && (oldRemaining > 0 || newRemaining > 0);

    if (line.startsWith("diff --git ")) {
      pushFile();
      oldRemaining = newRemaining = 0;
      current = newFile();
      // diff --git a/old b/new — paths may be quoted/contain spaces.
      const m = line.match(/^diff --git (.+) (.+)$/);
      if (m) {
        current.oldPath = stripPrefix(unquote(m[1]));
        current.newPath = stripPrefix(unquote(m[2]));
      }
      continue;
    }

    if (!current) {
      oldRemaining = newRemaining = 0;
      // Tolerate a bare diff with no "diff --git" header (e.g. git diff --no-index).
      if (line.startsWith("--- ")) {
        current = newFile();
      } else {
        continue;
      }
    }

    if (!inHunkBody) {
      if (line.startsWith("new file mode")) {
        current.status = "added";
        continue;
      }
      if (line.startsWith("deleted file mode")) {
        current.status = "deleted";
        continue;
      }
      if (line.startsWith("rename from ")) {
        current.status = "renamed";
        current.oldPath = unquote(line.slice("rename from ".length));
        continue;
      }
      if (line.startsWith("rename to ")) {
        current.status = "renamed";
        current.newPath = unquote(line.slice("rename to ".length));
        continue;
      }
      if (line.startsWith("Binary files") || line.startsWith("GIT binary patch")) {
        current.binary = true;
        continue;
      }
      if (line.startsWith("--- ")) {
        const p = unquote(line.slice(4).trim());
        if (p !== "/dev/null") current.oldPath = stripPrefix(p);
        continue;
      }
      if (line.startsWith("+++ ")) {
        const p = unquote(line.slice(4).trim());
        if (p !== "/dev/null") current.newPath = stripPrefix(p);
        continue;
      }
    }

    const hm: RegExpMatchArray | null = inHunkBody ? null : line.match(HUNK_RE);
    if (hm) {
      oldLine = parseInt(hm[1], 10);
      newLine = parseInt(hm[3], 10);
      hunk = {
        header: line,
        oldStart: oldLine,
        oldCount: hm[2] ? parseInt(hm[2], 10) : 1,
        newStart: newLine,
        newCount: hm[4] ? parseInt(hm[4], 10) : 1,
        lines: [],
      };
      oldRemaining = hunk.oldCount;
      newRemaining = hunk.newCount;
      current.hunks.push(hunk);
      continue;
    }

    if (!hunk) continue;

    if (line.startsWith("\\")) {
      // "\ No newline at end of file" — attach to nothing, ignore.
      continue;
    }

    const marker = line[0];
    const content = line.slice(1);
    if (marker === "+") {
      const dl: DiffLine = { kind: "add", content, newLine };
      hunk.lines.push(dl);
      newLine++;
      newRemaining--;
    } else if (marker === "-") {
      const dl: DiffLine = { kind: "del", content, oldLine };
      hunk.lines.push(dl);
      oldLine++;
      oldRemaining--;
    } else if (marker === " ") {
      const dl: DiffLine = { kind: "context", content, oldLine, newLine };
      hunk.lines.push(dl);
      oldLine++;
      newLine++;
      oldRemaining--;
      newRemaining--;
    } else if (line === "") {
      // Blank line inside a hunk represents an empty context line.
      const dl: DiffLine = { kind: "context", content: "", oldLine, newLine };
      hunk.lines.push(dl);
      oldLine++;
      newLine++;
      oldRemaining--;
      newRemaining--;
    }
    // Anything else (e.g. trailing metadata) is ignored.
  }

  pushFile();
  return { files };
}

export interface GitLabChange {
  old_path: string;
  new_path: string;
  new_file?: boolean;
  deleted_file?: boolean;
  renamed_file?: boolean;
  diff: string;
}

/**
 * Convert GitLab merge-request "changes" into a standard unified diff so the
 * same parser handles every source.
 */
export function gitlabChangesToUnifiedDiff(changes: GitLabChange[]): string {
  const out: string[] = [];
  for (const c of changes) {
    const oldPath = c.old_path || c.new_path;
    const newPath = c.new_path || c.old_path;
    out.push(`diff --git a/${oldPath} b/${newPath}`);
    if (c.new_file) out.push("new file mode 100644");
    if (c.deleted_file) out.push("deleted file mode 100644");
    if (c.renamed_file) {
      out.push(`rename from ${oldPath}`);
      out.push(`rename to ${newPath}`);
    }
    if (!c.diff) {
      // Binary or empty change.
      out.push(`Binary files a/${oldPath} and b/${newPath} differ`);
      continue;
    }
    out.push(`--- ${c.deleted_file ? "/dev/null" : `a/${oldPath}`}`);
    out.push(`+++ ${c.new_file ? "/dev/null" : `b/${newPath}`}`);
    const body = c.diff.endsWith("\n") ? c.diff.slice(0, -1) : c.diff;
    out.push(body);
  }
  return out.join("\n");
}

export function fileStatusLabel(status: DiffFileStatus): string {
  switch (status) {
    case "added":
      return "added";
    case "deleted":
      return "deleted";
    case "renamed":
      return "renamed";
    default:
      return "modified";
  }
}

export function countChanges(file: DiffFile): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const h of file.hunks) {
    for (const l of h.lines) {
      if (l.kind === "add") added++;
      else if (l.kind === "del") removed++;
    }
  }
  return { added, removed };
}
