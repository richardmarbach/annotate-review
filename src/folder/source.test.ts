import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  EXCLUDE_DIRS,
  buildFileIndex,
  buildFolderIndex,
  groupByFolder,
  parseFolderTarget,
} from "./source.ts";

async function makeTree(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "folder-src-"));
  await writeFile(join(root, "readme.md"), "# Root\n");
  await writeFile(join(root, "page.html"), "<h1>page</h1>");
  await writeFile(join(root, "ignore.txt"), "nope");
  await mkdir(join(root, "guide"), { recursive: true });
  await writeFile(join(root, "guide", "intro.mdx"), "# Intro\n");
  await writeFile(join(root, "guide", "old.htm"), "<p>old</p>");
  // Excluded directory with an annotatable file inside.
  await mkdir(join(root, "node_modules", "pkg"), { recursive: true });
  await writeFile(join(root, "node_modules", "pkg", "doc.md"), "# dep");
  // Dotfile directory should be skipped too.
  await mkdir(join(root, ".cache"), { recursive: true });
  await writeFile(join(root, ".cache", "x.md"), "# cached");
  return root;
}

test("parseFolderTarget accepts a directory inside cwd", async () => {
  const root = await makeTree();
  const target = await parseFolderTarget(".", root);
  assert.ok("kind" in target && target.kind === "folder");
});

test("parseFolderTarget rejects a path outside cwd", async () => {
  const root = await makeTree();
  const target = await parseFolderTarget("..", root);
  assert.ok("error" in target);
});

test("parseFolderTarget rejects a non-directory", async () => {
  const root = await makeTree();
  const target = await parseFolderTarget("readme.md", root);
  assert.ok("error" in target);
});

test("parseFolderTarget rejects a URL", async () => {
  const root = await makeTree();
  const target = await parseFolderTarget("https://example.com", root);
  assert.ok("error" in target);
});

test("buildFileIndex collects annotatable files recursively", async () => {
  const root = await makeTree();
  const index = await buildFileIndex(root, root);
  const rels = index.map((e) => e.relPath);
  assert.deepEqual(rels, ["guide/intro.mdx", "guide/old.htm", "page.html", "readme.md"]);
});

test("buildFileIndex filters non-annotatable extensions", async () => {
  const root = await makeTree();
  const index = await buildFileIndex(root, root);
  assert.ok(!index.some((e) => e.name === "ignore.txt"));
});

test("buildFileIndex drops files that resolve outside cwd", async () => {
  // Walk a tree that lives outside `cwd`: every file's path escapes the working
  // directory, so the inside-`cwd` guard must reject all of them.
  const root = await makeTree();
  const otherCwd = await mkdtemp(join(tmpdir(), "folder-cwd-"));
  const index = await buildFileIndex(root, otherCwd);
  assert.deepEqual(index, []);
});

test("buildFileIndex skips excluded and dotfile directories", async () => {
  const root = await makeTree();
  const index = await buildFileIndex(root, root);
  assert.ok(!index.some((e) => e.relPath.startsWith("node_modules/")));
  assert.ok(!index.some((e) => e.relPath.startsWith(".cache/")));
});

test("buildFileIndex tags kind, dir, name, and size", async () => {
  const root = await makeTree();
  const index = await buildFileIndex(root, root);
  const intro = index.find((e) => e.relPath === "guide/intro.mdx");
  assert.ok(intro);
  assert.equal(intro.kind, "markdown");
  assert.equal(intro.dir, "guide");
  assert.equal(intro.name, "intro.mdx");
  assert.ok(typeof intro.size === "number" && intro.size > 0);

  const page = index.find((e) => e.relPath === "page.html");
  assert.ok(page);
  assert.equal(page.kind, "html");
  assert.equal(page.dir, "");
});

test("groupByFolder buckets files by parent directory", async () => {
  const root = await makeTree();
  const index = await buildFileIndex(root, root);
  const groups = groupByFolder(index);
  const dirs = groups.map((g) => g.dir);
  // Root-level files (dir "") sort before "guide".
  assert.deepEqual(dirs, ["", "guide"]);

  const rootGroup = groups.find((g) => g.dir === "");
  assert.ok(rootGroup);
  assert.deepEqual(rootGroup.files.map((f) => f.name), ["page.html", "readme.md"]);

  const guideGroup = groups.find((g) => g.dir === "guide");
  assert.ok(guideGroup);
  assert.deepEqual(guideGroup.files.map((f) => f.name), ["intro.mdx", "old.htm"]);
});

test("groupByFolder returns no groups for an empty index", () => {
  assert.deepEqual(groupByFolder([]), []);
});

test("buildFolderIndex bundles root, flat entries, and groups", async () => {
  const root = await makeTree();
  const index = await buildFolderIndex(".", root);
  assert.equal(index.root, root);
  assert.deepEqual(
    index.entries.map((e) => e.relPath),
    ["guide/intro.mdx", "guide/old.htm", "page.html", "readme.md"],
  );
  assert.deepEqual(
    index.groups.map((g) => g.dir),
    ["", "guide"],
  );
});

test("buildFolderIndex yields zero entries when no annotatable files exist", async () => {
  const root = await mkdtemp(join(tmpdir(), "folder-empty-"));
  await writeFile(join(root, "notes.txt"), "plain");
  await writeFile(join(root, "data.json"), "{}");
  await mkdir(join(root, "node_modules", "pkg"), { recursive: true });
  await writeFile(join(root, "node_modules", "pkg", "doc.md"), "# excluded");
  const index = await buildFolderIndex(".", root);
  assert.equal(index.entries.length, 0);
  assert.equal(index.groups.length, 0);
});

test("EXCLUDE_DIRS contains the documented build/noise dirs", () => {
  for (const d of ["node_modules", ".git", "_site", "public", ".docusaurus", "dist", "build", ".next", "out"]) {
    assert.ok(EXCLUDE_DIRS.has(d), `missing ${d}`);
  }
});
