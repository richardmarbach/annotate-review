import { readdir, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { FileEntry, FileEntryKind, FileIndex, FolderGroup } from "./types.ts";

export interface FolderTarget {
  kind: "folder";
  path: string;
}

/**
 * Build/noise directories never worth annotating. Kept as a frozen const so the
 * exclude set is shared and stable (mirrors plannotator's `SKIP_DIRS`, widened
 * for static-site output dirs).
 */
export const EXCLUDE_DIRS: ReadonlySet<string> = new Set([
  "node_modules",
  ".git",
  "_site",
  "public",
  ".docusaurus",
  "dist",
  "build",
  ".next",
  "out",
]);

const MARKDOWN_EXT = /\.mdx?$/i;
const HTML_EXT = /\.html?$/i;

/** Classify the argument as a directory target; the path must resolve inside `cwd`. */
export async function parseFolderTarget(
  arg: string,
  cwd: string,
): Promise<FolderTarget | { error: string }> {
  const trimmed = arg.trim();
  if (!trimmed) {
    return { error: "Pass a directory to browse (e.g. ./docs)." };
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    return { error: "Folder browsing only supports local directories." };
  }
  const abs = isAbsolute(trimmed) ? trimmed : resolve(cwd, trimmed);
  const rel = relative(cwd, abs);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    return { error: "Directory must be inside the current working directory." };
  }
  let isDir = false;
  try {
    isDir = (await stat(abs)).isDirectory();
  } catch {
    return { error: `Could not read directory ${trimmed}.` };
  }
  if (!isDir) {
    return { error: `${trimmed} is not a directory.` };
  }
  return { kind: "folder", path: abs };
}

/** Map a filename to its annotation kind, or `undefined` if not annotatable. */
function classifyFile(name: string): FileEntryKind | undefined {
  if (MARKDOWN_EXT.test(name)) return "markdown";
  if (HTML_EXT.test(name)) return "html";
  return undefined;
}

/**
 * Recursively walk `dir`, collecting annotatable files (`.md`/`.mdx`/`.html`/
 * `.htm`). Skips `EXCLUDE_DIRS` and any dotfile directories. Every returned
 * entry is re-checked to live inside `cwd` so a symlink can't escape the root.
 */
export async function buildFileIndex(dir: string, cwd: string): Promise<FileEntry[]> {
  const root = isAbsolute(dir) ? dir : resolve(cwd, dir);
  const out: FileEntry[] = [];
  await walk(root, root, cwd, out);
  out.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return out;
}

/**
 * Walk `dir` and assemble the complete {@link FileIndex}: the absolute root,
 * the flat sorted entries, and those entries grouped by parent directory — the
 * shape the folder page/server serves.
 */
export async function buildFolderIndex(dir: string, cwd: string): Promise<FileIndex> {
  const root = isAbsolute(dir) ? dir : resolve(cwd, dir);
  const entries = await buildFileIndex(root, cwd);
  return { root, entries, groups: groupByFolder(entries) };
}

/**
 * Group a flat file index by parent directory so the browser can list files
 * under collapsible folder headers. Groups are sorted by directory path
 * (root-level files first), and files within each group alphabetically by name
 * — mirroring plannotator's "folders before files, alphabetical" tree order.
 */
export function groupByFolder(entries: FileEntry[]): FolderGroup[] {
  const byDir = new Map<string, FileEntry[]>();
  for (const entry of entries) {
    const bucket = byDir.get(entry.dir);
    if (bucket) bucket.push(entry);
    else byDir.set(entry.dir, [entry]);
  }
  const groups: FolderGroup[] = [];
  for (const [dir, files] of byDir) {
    files.sort((a, b) => a.name.localeCompare(b.name));
    groups.push({ dir, files });
  }
  groups.sort((a, b) => a.dir.localeCompare(b.dir));
  return groups;
}

async function walk(
  current: string,
  root: string,
  cwd: string,
  out: FileEntry[],
): Promise<void> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await readdir(current, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const abs = join(current, entry.name);
    if (entry.isDirectory()) {
      if (EXCLUDE_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
      await walk(abs, root, cwd, out);
      continue;
    }
    if (!entry.isFile()) continue;
    const kind = classifyFile(entry.name);
    if (!kind) continue;
    const fromCwd = relative(cwd, abs);
    if (fromCwd.startsWith("..") || isAbsolute(fromCwd)) continue;
    const relPath = relative(root, abs).split(sep).join("/");
    const slash = relPath.lastIndexOf("/");
    const dirRel = slash === -1 ? "" : relPath.slice(0, slash);
    let size: number | undefined;
    try {
      size = (await stat(abs)).size;
    } catch {
      size = undefined;
    }
    out.push({ relPath, absPath: abs, kind, dir: dirRel, name: entry.name, size });
  }
}
