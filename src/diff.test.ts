import assert from "node:assert/strict";
import { test } from "node:test";
import { countChanges, gitlabChangesToUnifiedDiff, parseUnifiedDiff } from "./diff.ts";

test("parses a simple modification with line numbers", () => {
  const diff = [
    "diff --git a/src/foo.ts b/src/foo.ts",
    "index 111..222 100644",
    "--- a/src/foo.ts",
    "+++ b/src/foo.ts",
    "@@ -1,3 +1,4 @@",
    " const a = 1;",
    "-const b = 2;",
    "+const b = 3;",
    "+const c = 4;",
    " const d = 5;",
  ].join("\n");

  const parsed = parseUnifiedDiff(diff);
  assert.equal(parsed.files.length, 1);
  const file = parsed.files[0];
  assert.equal(file.path, "src/foo.ts");
  assert.equal(file.status, "modified");
  assert.equal(file.hunks.length, 1);

  const lines = file.hunks[0].lines;
  assert.equal(lines[0].kind, "context");
  assert.equal(lines[0].oldLine, 1);
  assert.equal(lines[0].newLine, 1);

  const del = lines.find((l) => l.kind === "del");
  assert.equal(del?.content, "const b = 2;");
  assert.equal(del?.oldLine, 2);

  const adds = lines.filter((l) => l.kind === "add");
  assert.equal(adds.length, 2);
  assert.equal(adds[0].newLine, 2);
  assert.equal(adds[1].newLine, 3);

  const last = lines[lines.length - 1];
  assert.equal(last.kind, "context");
  assert.equal(last.oldLine, 3);
  assert.equal(last.newLine, 4);

  const { added, removed } = countChanges(file);
  assert.equal(added, 2);
  assert.equal(removed, 1);
});

test("treats '--- '/'+++ ' lines inside a hunk as body, not file headers", () => {
  const diff = [
    "diff --git a/plugin.lua b/plugin.lua",
    "--- a/plugin.lua",
    "+++ b/plugin.lua",
    "@@ -1,4 +1,4 @@",
    " local a = 1",
    "--- removed comment",
    "+++ added increment",
    " local b = 2",
    " local c = 3",
    "diff --git a/next.ts b/next.ts",
    "--- a/next.ts",
    "+++ b/next.ts",
    "@@ -1 +1 @@",
    "-x",
    "+y",
  ].join("\n");
  const { files } = parseUnifiedDiff(diff);
  assert.equal(files.length, 2);
  const [lua, next] = files;
  assert.equal(lua.oldPath, "plugin.lua");
  assert.equal(lua.newPath, "plugin.lua");
  assert.deepEqual(
    lua.hunks[0].lines.map((l) => [l.kind, l.content, l.oldLine, l.newLine]),
    [
      ["context", "local a = 1", 1, 1],
      ["del", "-- removed comment", 2, undefined],
      ["add", "++ added increment", undefined, 2],
      ["context", "local b = 2", 3, 3],
      ["context", "local c = 3", 4, 4],
    ],
  );
  assert.equal(next.oldPath, "next.ts");
  assert.equal(next.hunks[0].lines.length, 2);
});

test("detects added and deleted files", () => {
  const diff = [
    "diff --git a/new.txt b/new.txt",
    "new file mode 100644",
    "index 000..111",
    "--- /dev/null",
    "+++ b/new.txt",
    "@@ -0,0 +1,2 @@",
    "+line one",
    "+line two",
    "diff --git a/old.txt b/old.txt",
    "deleted file mode 100644",
    "index 111..000",
    "--- a/old.txt",
    "+++ /dev/null",
    "@@ -1,1 +0,0 @@",
    "-gone",
  ].join("\n");

  const parsed = parseUnifiedDiff(diff);
  assert.equal(parsed.files.length, 2);
  assert.equal(parsed.files[0].status, "added");
  assert.equal(parsed.files[0].path, "new.txt");
  assert.equal(parsed.files[1].status, "deleted");
  assert.equal(parsed.files[1].path, "old.txt");
});

test("handles renames", () => {
  const diff = [
    "diff --git a/a/old.ts b/b/new.ts",
    "similarity index 90%",
    "rename from a/old.ts",
    "rename to b/new.ts",
    "--- a/a/old.ts",
    "+++ b/b/new.ts",
    "@@ -1 +1 @@",
    "-x",
    "+y",
  ].join("\n");
  const parsed = parseUnifiedDiff(diff);
  assert.equal(parsed.files[0].status, "renamed");
  assert.equal(parsed.files[0].oldPath, "a/old.ts");
  assert.equal(parsed.files[0].newPath, "b/new.ts");
});

test("marks binary files", () => {
  const diff = [
    "diff --git a/img.png b/img.png",
    "index 111..222 100644",
    "Binary files a/img.png and b/img.png differ",
  ].join("\n");
  const parsed = parseUnifiedDiff(diff);
  assert.equal(parsed.files[0].binary, true);
  assert.equal(parsed.files[0].hunks.length, 0);
});

test("handles quoted paths with spaces", () => {
  const diff = [
    'diff --git a/my file.txt b/my file.txt',
    "--- a/my file.txt",
    "+++ b/my file.txt",
    "@@ -1 +1 @@",
    "-a",
    "+b",
  ].join("\n");
  const parsed = parseUnifiedDiff(diff);
  assert.equal(parsed.files[0].path, "my file.txt");
});

test("empty diff yields no files", () => {
  assert.equal(parseUnifiedDiff("").files.length, 0);
  assert.equal(parseUnifiedDiff("\n\n").files.length, 0);
});

test("converts gitlab changes to a parseable unified diff", () => {
  const unified = gitlabChangesToUnifiedDiff([
    {
      old_path: "src/app.ts",
      new_path: "src/app.ts",
      diff: "@@ -1,2 +1,2 @@\n-old\n+new\n const keep = 1;\n",
    },
    {
      old_path: "fresh.ts",
      new_path: "fresh.ts",
      new_file: true,
      diff: "@@ -0,0 +1 @@\n+hello\n",
    },
  ]);

  const parsed = parseUnifiedDiff(unified);
  assert.equal(parsed.files.length, 2);
  assert.equal(parsed.files[0].path, "src/app.ts");
  assert.equal(parsed.files[1].status, "added");
  const adds = parsed.files[0].hunks[0].lines.filter((l) => l.kind === "add");
  assert.equal(adds[0].content, "new");
  assert.equal(adds[0].newLine, 1);
});
