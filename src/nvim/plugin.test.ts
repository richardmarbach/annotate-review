import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { parseUnifiedDiff } from "../diff.ts";
import { formatFeedback } from "../feedback.ts";
import { buildReviewSpec, parseReviewResult, type ReviewSpec } from "./spec.ts";
import type { ReviewSource } from "../types.ts";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "plugin.lua");

function hasNvim(): boolean {
  return spawnSync("nvim", ["--version"], { encoding: "utf8" }).status === 0;
}

const OLD_FOO = "const a = 1;\nconst b = 2;\nconst d = 5;\n";
const NEW_FOO = "const a = 1;\nconst b = 3;\nconst c = 4;\nconst d = 5;\n";

const DIFF = `diff --git a/foo.ts b/foo.ts
--- a/foo.ts
+++ b/foo.ts
@@ -1,3 +1,4 @@
 const a = 1;
-const b = 2;
+const b = 3;
+const c = 4;
 const d = 5;
`;

// Worktree foo.ts (new side) is the real buffer, so its rows ARE new-side line
// numbers at launch:
//   1 const a = 1;   2 const b = 3;   3 const c = 4;   4 const d = 5;
// The old scratch holds OLD_FOO:
//   1 const a = 1;   2 const b = 2;   3 const d = 5;

const MULTI_DIFF = `diff --git a/src/one.ts b/src/one.ts
--- a/src/one.ts
+++ b/src/one.ts
@@ -1,2 +1,3 @@
 const a = 1;
+const b = 2;
 const c = 3;
diff --git a/src/two.ts b/src/two.ts
--- a/src/two.ts
+++ b/src/two.ts
@@ -1,2 +1,2 @@
-const x = 1;
+const x = 2;
 const y = 3;
diff --git a/README.md b/README.md
--- a/README.md
+++ b/README.md
@@ -1,1 +1,2 @@
 # Title
+more
`;

interface Dump {
  mode: string;
  title: string;
  qf: { bufname: string; lnum: number; text: string }[];
  current: string;
  comment_count: number;
  extmarks: Record<string, number>;
  edit_diff: boolean;
  old_diff: boolean;
  winhighlight: string;
  difftext_fg: number | false;
  difftext_underline: boolean;
  modified: number;
}

function source(title = "Uncommitted changes"): ReviewSource {
  return { kind: "local", title, diffText: DIFF };
}

function writeSpecFile(dir: string, spec: ReviewSpec): string {
  const specPath = join(dir, "spec.json");
  writeFileSync(specPath, JSON.stringify(spec));
  return specPath;
}

function runNvim(
  specPath: string,
  drive: string,
  resultPath: string,
  cwd?: string,
  extraEnv: Record<string, string> = {},
): ReturnType<typeof spawnSync> {
  return spawnSync(
    "nvim",
    ["--headless", "-c", "lua dofile(vim.env.ANNOTATE_REVIEW_PLUGIN)", "-c", drive],
    {
      cwd,
      env: {
        ...process.env,
        ANNOTATE_REVIEW_PLUGIN: PLUGIN,
        ANNOTATE_REVIEW_SPEC: specPath,
        ANNOTATE_REVIEW_RESULT: resultPath,
        ...extraEnv,
      },
      encoding: "utf8",
      timeout: 20_000,
    },
  );
}

async function editSpec(cwd: string, diffText = DIFF, old = OLD_FOO): Promise<ReviewSpec> {
  return buildReviewSpec({ kind: "local", title: "Uncommitted changes", diffText }, parseUnifiedDiff(diffText), {
    mode: "edit",
    cwd,
    oldContent: async () => old,
  });
}

// ---------------------------------------------------------------------------
// Edit mode.
// ---------------------------------------------------------------------------

test("edit mode builds a quickfix list of files + hunks and diffs both panes", { skip: !hasNvim() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    writeFileSync(join(dir, "foo.ts"), NEW_FOO);
    const dumpPath = join(dir, "dump.json");
    const resultPath = join(dir, "result.json");
    const specPath = writeSpecFile(dir, await editSpec(dir));

    const drive = `lua AnnotateReview.test_open_file('foo.ts'); AnnotateReview.test_dump('${dumpPath}'); vim.cmd('qa!')`;
    const r = runNvim(specPath, drive, resultPath, dir);
    assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);

    const dump = JSON.parse(readFileSync(dumpPath, "utf8")) as Dump;
    assert.equal(dump.mode, "edit");
    assert.equal(dump.title, "Uncommitted changes");
    // Header entry for the file + one hunk entry.
    // foo.ts has a single hunk, so there is exactly one entry: it carries the
    // file header and lands on the first *changed* line (new-side line 2,
    // `const b = 3;`), not the hunk's leading context (line 1).
    const fooEntries = dump.qf.filter((q) => q.bufname.endsWith("foo.ts"));
    assert.equal(fooEntries.length, 1, `expected one entry for foo.ts, got ${JSON.stringify(dump.qf)}`);
    assert.match(fooEntries[0].text, /M foo\.ts\s+\+2 -1/);
    assert.equal(fooEntries[0].lnum, 2, "quickfix lands on the first changed line");
    // No redundant whole-file entry at line 1.
    assert.equal(dump.qf.filter((q) => q.lnum === 1 && q.bufname.endsWith("foo.ts")).length, 0);
    // Native diff mode is active in both panes.
    assert.equal(dump.edit_diff, true);
    assert.equal(dump.old_diff, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("edit mode softens diff highlights per-window without a harsh DiffText fg", { skip: !hasNvim() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    writeFileSync(join(dir, "foo.ts"), NEW_FOO);
    const dumpPath = join(dir, "dump.json");
    const resultPath = join(dir, "result.json");
    const specPath = writeSpecFile(dir, await editSpec(dir));

    const drive = `lua AnnotateReview.test_open_file('foo.ts'); AnnotateReview.test_dump('${dumpPath}'); vim.cmd('qa!')`;
    const r = runNvim(specPath, drive, resultPath, dir);
    assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);

    const dump = JSON.parse(readFileSync(dumpPath, "utf8")) as Dump;
    // Diff groups are remapped only in our windows (global colors untouched).
    assert.match(dump.winhighlight, /DiffText:AnnotateReviewDiffText/);
    assert.match(dump.winhighlight, /DiffAdd:AnnotateReviewDiffAdd/);
    // The softened DiffText carries no foreground (syntax stays legible) and
    // marks the changed region with an underline instead of a color block.
    assert.equal(dump.difftext_fg, false);
    assert.equal(dump.difftext_underline, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("edit mode opens the real file; :w writes edits to disk", { skip: !hasNvim() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    const foo = join(dir, "foo.ts");
    writeFileSync(foo, NEW_FOO);
    const resultPath = join(dir, "result.json");
    const specPath = writeSpecFile(dir, await editSpec(dir));

    const drive =
      "lua AnnotateReview.test_open_file('foo.ts'); " +
      "vim.api.nvim_buf_set_lines(0, 1, 2, false, {'const b = 42;'}); " +
      "vim.cmd('write'); vim.cmd('qa!')";
    const r = runNvim(specPath, drive, resultPath, dir);
    assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);

    assert.match(readFileSync(foo, "utf8"), /const b = 42;/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("edit mode anchors new / old / file-level comments at creation coordinates", { skip: !hasNvim() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    writeFileSync(join(dir, "foo.ts"), NEW_FOO);
    const resultPath = join(dir, "result.json");
    const specPath = writeSpecFile(dir, await editSpec(dir));

    const drive =
      "lua AnnotateReview.summary = 'Overall'; " +
      "AnnotateReview.test_add_comment('foo.ts', 2, 2, 'new', 'new-side note', 'suggestion'); " +
      "AnnotateReview.test_add_comment('foo.ts', 2, 2, 'old', 'old-side note'); " +
      "AnnotateReview.test_add_comment('foo.ts', 0, 0, nil, 'file note'); " +
      "AnnotateReview.submit(false)";
    const r = runNvim(specPath, drive, resultPath, dir);
    assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);

    const result = parseReviewResult(readFileSync(resultPath, "utf8"));
    assert.ok(result);
    const byBody = (b: string) => result!.comments.find((c) => c.body === b)!;

    const newC = byBody("new-side note");
    assert.equal(newC.side, "new");
    assert.equal(newC.line, 2);
    assert.equal(newC.endLine, 2);
    assert.equal(newC.lineContent, "const b = 3;");
    assert.equal(newC.label, "suggestion");

    const oldC = byBody("old-side note");
    assert.equal(oldC.side, "old");
    assert.equal(oldC.line, 2);
    assert.equal(oldC.lineContent, "const b = 2;");

    const fileC = byBody("file note");
    assert.equal(fileC.line, 0);
    assert.equal(fileC.endLine, 0);

    // Feedback renders without throwing for every anchor kind.
    assert.ok(formatFeedback(source(), result!));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("edit mode keeps the creation-time line when text drifts above a comment", { skip: !hasNvim() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    writeFileSync(join(dir, "foo.ts"), NEW_FOO);
    const resultPath = join(dir, "result.json");
    const specPath = writeSpecFile(dir, await editSpec(dir));

    // Comment on new-side line 2, then insert a line at the very top.
    const drive =
      "lua AnnotateReview.test_add_comment('foo.ts', 2, 2, 'new', 'anchored'); " +
      "vim.api.nvim_buf_set_lines(0, 0, 0, false, {'// inserted top'}); " +
      "AnnotateReview.submit(false)";
    const r = runNvim(specPath, drive, resultPath, dir);
    assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);

    const result = parseReviewResult(readFileSync(resultPath, "utf8"));
    assert.ok(result);
    assert.equal(result!.comments[0].line, 2, "anchor keeps its creation-time line number");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("edit mode dirty submit: force-yes writes buffers and result", { skip: !hasNvim() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    const foo = join(dir, "foo.ts");
    writeFileSync(foo, NEW_FOO);
    const resultPath = join(dir, "result.json");
    const specPath = writeSpecFile(dir, await editSpec(dir));

    const drive =
      "lua AnnotateReview.test_open_file('foo.ts'); " +
      "vim.api.nvim_buf_set_lines(0, 1, 2, false, {'const b = 7;'}); " +
      "AnnotateReview.set_force_confirm(1); " +
      "AnnotateReview.submit(false)";
    const r = runNvim(specPath, drive, resultPath, dir);
    assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);

    assert.match(readFileSync(foo, "utf8"), /const b = 7;/, "buffer written on submit");
    assert.ok(parseReviewResult(readFileSync(resultPath, "utf8")), "result written");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("edit mode dirty submit: cancel leaves no result", { skip: !hasNvim() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    const foo = join(dir, "foo.ts");
    writeFileSync(foo, NEW_FOO);
    const resultPath = join(dir, "result.json");
    const specPath = writeSpecFile(dir, await editSpec(dir));

    const drive =
      "lua AnnotateReview.test_open_file('foo.ts'); " +
      "vim.api.nvim_buf_set_lines(0, 1, 2, false, {'const b = 9;'}); " +
      "AnnotateReview.set_force_confirm(3); " +
      "AnnotateReview.submit(false); " +
      "vim.cmd('qa!')";
    const r = runNvim(specPath, drive, resultPath, dir);
    assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);
    assert.throws(() => readFileSync(resultPath, "utf8"), /ENOENT/, "cancel submits nothing");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("edit mode marks files viewed and formats cross-surface", { skip: !hasNvim() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    writeFileSync(join(dir, "foo.ts"), NEW_FOO);
    const resultPath = join(dir, "result.json");
    const specPath = writeSpecFile(dir, await editSpec(dir));

    const drive =
      "lua AnnotateReview.summary = 'Looks good'; " +
      "AnnotateReview.test_mark_viewed('foo.ts'); " +
      "AnnotateReview.submit(false)";
    const r = runNvim(specPath, drive, resultPath, dir);
    assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);

    const result = parseReviewResult(readFileSync(resultPath, "utf8"));
    assert.ok(result);
    assert.deepEqual(result!.viewed, ["foo.ts"]);
    assert.match(formatFeedback(source(), result!)!, /## Files marked reviewed\n- foo\.ts/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("edit mode survives a null oldContent in the spec", { skip: !hasNvim() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    writeFileSync(join(dir, "foo.ts"), NEW_FOO);
    const dumpPath = join(dir, "dump.json");
    const resultPath = join(dir, "result.json");
    // A failed old-side read serializes as `"oldContent": null`, which
    // vim.json decodes to the truthy vim.NIL sentinel.
    const spec = await buildReviewSpec(source(), parseUnifiedDiff(DIFF), {
      mode: "edit",
      cwd: dir,
      oldContent: async () => {
        throw new Error("fatal: path does not exist in HEAD");
      },
    });
    assert.equal(spec.files[0].oldContent, null);
    assert.match(JSON.stringify(spec), /"oldContent":null/);
    const specPath = writeSpecFile(dir, spec);

    const drive =
      "lua AnnotateReview.test_open_file('foo.ts'); " +
      "AnnotateReview.test_add_comment('foo.ts', 2, 2, 'old', 'still works'); " +
      `AnnotateReview.test_dump('${dumpPath}'); vim.cmd('qa!')`;
    const r = runNvim(specPath, drive, resultPath, dir);
    assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);

    const dump = JSON.parse(readFileSync(dumpPath, "utf8")) as Dump;
    assert.equal(dump.current, "foo.ts");
    assert.equal(dump.old_diff, true, "old pane still opens (empty)");
    assert.equal(dump.comment_count, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("edit mode keeps a clean two-way diff across many files (no hidden-buffer leak / E96)", { skip: !hasNvim() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    const n = 12;
    const oldText = Array.from({ length: 20 }, (_, k) => `const v${k} = ${k};`).join("\n") + "\n";
    const newText = oldText.replace("const v10 = 10;", "const v10 = 99;");
    let diffText = "";
    for (let i = 0; i < n; i++) {
      const name = `f${String(i).padStart(2, "0")}.ts`;
      writeFileSync(join(dir, name), newText);
      diffText +=
        `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n` +
        `@@ -10,3 +10,3 @@\n const v9 = 9;\n-const v10 = 10;\n+const v10 = 99;\n const v11 = 11;\n`;
    }
    const specPath = writeSpecFile(dir, await editSpec(dir, diffText, oldText));
    const resultPath = join(dir, "result.json");

    // Diff highlight of the changed line (11) in both panes after each step. A
    // leaked hidden buffer turns DiffChange into DiffAdd; 8 of them raise E96.
    const probe = (outPath: string, step: string) =>
      `lua local R, out = AnnotateReview, {} ` +
      `for i = 1, ${n} do ` +
      `  local ok, err = pcall(function() ${step} end) ` +
      `  local function hl(w) local h = vim.api.nvim_win_call(w, function() return vim.fn.diff_hlID(11, 1) end) return h ~= 0 and vim.fn.synIDattr(h, 'name') or '-' end ` +
      `  out[#out + 1] = (ok and '' or tostring(err)) .. '|' .. tostring(vim.wo[R.old_win].diff) .. '|' .. tostring(vim.wo[R.edit_win].diff) .. '|' .. hl(R.old_win) .. '|' .. hl(R.edit_win) ` +
      `end ` +
      `vim.fn.writefile(out, '${outPath}') vim.cmd('qa!')`;

    const paths = {
      open_file: `R.test_open_file(string.format('f%02d.ts', i - 1))`,
      quickfix: `vim.cmd(i == 1 and 'cfirst' or 'cnext')`,
    };
    for (const [label, step] of Object.entries(paths)) {
      const outPath = join(dir, `${label}.txt`);
      const r = runNvim(specPath, probe(outPath, step), resultPath, dir);
      assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);
      const rows = readFileSync(outPath, "utf8").trim().split("\n");
      assert.equal(rows.length, n);
      rows.forEach((row, i) => {
        assert.equal(row, "|true|true|DiffChange|DiffChange", `${label} step ${i + 1}: ${row}`);
      });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("edit mode loads file buffers lazily, only when a file is shown", { skip: !hasNvim() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "one.ts"), "const a = 1;\nconst b = 2;\nconst c = 3;\n");
    writeFileSync(join(dir, "src", "two.ts"), "const x = 2;\nconst y = 3;\n");
    writeFileSync(join(dir, "README.md"), "# Title\nmore\n");
    const specPath = writeSpecFile(dir, await editSpec(dir, MULTI_DIFF, "const a = 1;\nconst c = 3;\n"));
    const outPath = join(dir, "loaded.json");
    const resultPath = join(dir, "result.json");

    const drive =
      "lua local R = AnnotateReview " +
      "local function loaded() local t = {} for _, f in ipairs(R.files) do t[f.path] = vim.api.nvim_buf_is_loaded(f.new_bufnr) end return t end " +
      "local before = loaded() " +
      "R.test_open_file('src/two.ts') " +
      `vim.fn.writefile({ vim.json.encode({ before = before, after = loaded() }) }, '${outPath}') vim.cmd('qa!')`;
    const r = runNvim(specPath, drive, resultPath, dir);
    assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);

    const { before, after } = JSON.parse(readFileSync(outPath, "utf8")) as Record<string, Record<string, boolean>>;
    // Only the file shown at startup is loaded; the rest wait until opened.
    assert.equal(Object.values(before).filter(Boolean).length, 1, JSON.stringify(before));
    assert.equal(after["src/two.ts"], true);
    assert.equal(Object.values(after).filter(Boolean).length, 2, JSON.stringify(after));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("edit mode handles added, deleted, and binary files without crashing", { skip: !hasNvim() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    writeFileSync(join(dir, "added.ts"), "const fresh = 1;\n");
    const dumpPath = join(dir, "dump.json");
    const resultPath = join(dir, "result.json");
    const spec: ReviewSpec = {
      source: { title: "Mixed", kind: "local" },
      mode: "edit",
      cwd: dir,
      files: [
        {
          oldPath: "added.ts",
          newPath: "added.ts",
          path: "added.ts",
          status: "added",
          binary: false,
          hunks: [
            {
              header: "@@ -0,0 +1 @@",
              oldStart: 0,
              oldCount: 0,
              newStart: 1,
              newCount: 1,
              lines: [{ kind: "add", content: "const fresh = 1;", newLine: 1 }],
            },
          ],
        },
        {
          oldPath: "gone.ts",
          newPath: "gone.ts",
          path: "gone.ts",
          status: "deleted",
          binary: false,
          oldContent: "const gone = 1;\nconst also = 2;\n",
          hunks: [
            {
              header: "@@ -1,2 +0,0 @@",
              oldStart: 1,
              oldCount: 2,
              newStart: 0,
              newCount: 0,
              lines: [
                { kind: "del", content: "const gone = 1;", oldLine: 1 },
                { kind: "del", content: "const also = 2;", oldLine: 2 },
              ],
            },
          ],
        },
        {
          oldPath: "logo.png",
          newPath: "logo.png",
          path: "logo.png",
          status: "modified",
          binary: true,
          hunks: [],
        },
      ],
    };
    const specPath = writeSpecFile(dir, spec);

    const drive =
      "lua AnnotateReview.test_open_file('gone.ts'); " +
      `AnnotateReview.test_dump('${dumpPath}'); vim.cmd('qa!')`;
    const r = runNvim(specPath, drive, resultPath, dir);
    assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);

    const dump = JSON.parse(readFileSync(dumpPath, "utf8")) as Dump;
    const text = dump.qf.map((q) => q.text).join("\n");
    assert.match(text, /A added\.ts/);
    assert.match(text, /D gone\.ts/);
    assert.match(text, /logo\.png/);
    assert.match(text, /\(binary\)/);
    // Deleted file: old pane shows the removed content (diff active there).
    assert.equal(dump.current, "gone.ts");
    assert.equal(dump.old_diff, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Unified mode (PR/MR fallback).
// ---------------------------------------------------------------------------

test("unified mode renders scratch diffs and a working quickfix list", { skip: !hasNvim() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    const dumpPath = join(dir, "dump.json");
    const resultPath = join(dir, "result.json");
    const src: ReviewSource = { kind: "github", title: "PR #1", diffText: MULTI_DIFF };
    const spec = await buildReviewSpec(src, parseUnifiedDiff(MULTI_DIFF), { mode: "unified" });
    const specPath = writeSpecFile(dir, spec);

    const drive =
      "lua AnnotateReview.test_add_comment('src/one.ts', 6, 6, nil, 'on one'); " +
      `AnnotateReview.test_dump('${dumpPath}'); vim.cmd('qa!')`;
    const r = runNvim(specPath, drive, resultPath, dir);
    assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);

    const dump = JSON.parse(readFileSync(dumpPath, "utf8")) as Dump;
    assert.equal(dump.mode, "unified");
    assert.equal(dump.title, "PR #1");
    const text = dump.qf.map((q) => q.text).join("\n");
    assert.match(text, /M src\/one\.ts\s+\+1 -0/);
    assert.match(text, /M src\/two\.ts\s+\+1 -1/);
    assert.match(text, /M README\.md/);
    // One entry per file (all single-hunk), landing on the changed line: for
    // src/one.ts the `+const b = 2;` row (rendered row 6), not the @@ header.
    const oneEntries = dump.qf.filter((q) => q.bufname.endsWith("src/one.ts"));
    assert.equal(oneEntries.length, 1);
    assert.equal(oneEntries[0].lnum, 6);
    // The comment landed on src/one.ts's scratch buffer.
    assert.equal(dump.extmarks["src/one.ts"], 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("unified mode anchors a range comment on the new side", { skip: !hasNvim() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    const resultPath = join(dir, "result.json");
    const src: ReviewSource = { kind: "github", title: "PR", diffText: DIFF };
    const spec = await buildReviewSpec(src, parseUnifiedDiff(DIFF), { mode: "unified" });
    const specPath = writeSpecFile(dir, spec);

    // Unified buffer layout for foo.ts (1-indexed): row 7 = "+const b = 3",
    // row 8 = "+const c = 4" → new-side range 2..3.
    const drive =
      "lua AnnotateReview.test_add_comment('foo.ts', 7, 8, nil, 'Range', 'suggestion', 'const b = 3;'); " +
      "AnnotateReview.submit(false)";
    const r = runNvim(specPath, drive, resultPath, dir);
    assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);

    const result = parseReviewResult(readFileSync(resultPath, "utf8"));
    assert.ok(result);
    const c = result!.comments[0];
    assert.equal(c.side, "new");
    assert.equal(c.line, 2);
    assert.equal(c.endLine, 3);
    assert.equal(c.label, "suggestion");
    assert.equal(c.suggestion, "const b = 3;");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Common flows.
// ---------------------------------------------------------------------------

test("quit-without-submit leaves no result (a cancel)", { skip: !hasNvim() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    writeFileSync(join(dir, "foo.ts"), NEW_FOO);
    const resultPath = join(dir, "result.json");
    const specPath = writeSpecFile(dir, await editSpec(dir));
    const r = runNvim(specPath, "qa!", resultPath, dir);
    assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);
    assert.throws(() => readFileSync(resultPath, "utf8"), /ENOENT/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("comments are written in a floating scratch buffer, submitted from normal mode", { skip: !hasNvim() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    writeFileSync(join(dir, "foo.ts"), NEW_FOO);
    const editorPath = join(dir, "editor.json");
    const resultPath = join(dir, "result.json");
    const specPath = writeSpecFile(dir, await editSpec(dir));

    // <leader>rc on new-side line 2 opens a modifiable float; typing multiple
    // lines and pressing <CR> in normal mode submits the comment.
    const drive =
      "lua AnnotateReview.test_comment('foo.ts', 2); " +
      "local buf = AnnotateReview.editor_buf; " +
      "local cfg = vim.api.nvim_win_get_config(AnnotateReview.editor_win); " +
      "vim.fn.writefile({ vim.json.encode({ relative = cfg.relative, " +
      "modifiable = vim.api.nvim_get_option_value('modifiable', { buf = buf }), " +
      `title = cfg.title and cfg.title[1] and cfg.title[1][1] or '' }) }, '${editorPath}'); ` +
      "AnnotateReview.test_editor_feed('<Esc>'); " +
      "AnnotateReview.test_editor_type({ 'first line', '', 'second line' }); " +
      "AnnotateReview.test_editor_feed('<CR>'); " +
      "AnnotateReview.submit(false)";
    const r = runNvim(specPath, drive, resultPath, dir);
    assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);

    const editor = JSON.parse(readFileSync(editorPath, "utf8")) as {
      relative: string;
      modifiable: boolean;
      title: string;
    };
    assert.equal(editor.relative, "editor", "comment entry is a floating window");
    assert.equal(editor.modifiable, true, "the comment buffer is freely editable");
    assert.match(editor.title, /Comment/);
    assert.match(editor.title, /<CR> submit/);

    const result = parseReviewResult(readFileSync(resultPath, "utf8"));
    assert.ok(result);
    assert.equal(result!.comments.length, 1);
    assert.equal(result!.comments[0].body, "first line\n\nsecond line");
    assert.equal(result!.comments[0].line, 2);
    assert.equal(result!.comments[0].side, "new");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the visual-mode comment keymap opens the float for a range", { skip: !hasNvim() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    writeFileSync(join(dir, "foo.ts"), NEW_FOO);
    const resultPath = join(dir, "result.json");
    const specPath = writeSpecFile(dir, await editSpec(dir));

    // Select new-side lines 2..3 and hit the real `,rc` mapping.
    const feed = (keys: string) =>
      `vim.api.nvim_feedkeys(vim.api.nvim_replace_termcodes('${keys}', true, false, true), 'x', false); `;
    const drive =
      "lua AnnotateReview.test_open_file('foo.ts'); " +
      "vim.api.nvim_set_current_win(AnnotateReview.edit_win); " +
      "vim.api.nvim_win_set_cursor(AnnotateReview.edit_win, { 2, 0 }); " +
      feed("Vj") +
      feed(",rc") +
      "assert(AnnotateReview.editor_win, 'comment float did not open'); " +
      "AnnotateReview.test_editor_feed('<Esc>'); " +
      "AnnotateReview.test_editor_type({ 'ranged note', 'second line' }); " +
      "AnnotateReview.test_editor_feed('<CR>'); " +
      "AnnotateReview.submit(false)";
    const r = runNvim(specPath, drive, resultPath, dir, { ANNOTATE_REVIEW_PREFIX: ",r" });
    assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);

    const result = parseReviewResult(readFileSync(resultPath, "utf8"));
    assert.ok(result);
    assert.equal(result!.comments.length, 1);
    const c = result!.comments[0];
    assert.equal(c.line, 2);
    assert.equal(c.endLine, 3);
    assert.equal(c.lineContent, "const b = 3;\nconst c = 4;");
    assert.equal(c.body, "ranged note\nsecond line");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cancelling the comment float keeps no comment; q closes it", { skip: !hasNvim() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    writeFileSync(join(dir, "foo.ts"), NEW_FOO);
    const dumpPath = join(dir, "dump.json");
    const resultPath = join(dir, "result.json");
    const specPath = writeSpecFile(dir, await editSpec(dir));

    const drive =
      "lua AnnotateReview.test_comment('foo.ts', 2); " +
      "AnnotateReview.test_editor_feed('<Esc>'); " +
      "AnnotateReview.test_editor_type({ 'discard me' }); " +
      "AnnotateReview.test_editor_feed('q'); " +
      `AnnotateReview.test_dump('${dumpPath}'); vim.cmd('qa!')`;
    const r = runNvim(specPath, drive, resultPath, dir);
    assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);

    const dump = JSON.parse(readFileSync(dumpPath, "utf8")) as Dump;
    assert.equal(dump.comment_count, 0, "cancel adds no comment");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the float edits an existing comment body, suggestion, and the summary", { skip: !hasNvim() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    writeFileSync(join(dir, "foo.ts"), NEW_FOO);
    const resultPath = join(dir, "result.json");
    const specPath = writeSpecFile(dir, await editSpec(dir));

    const drive =
      "lua AnnotateReview.test_add_comment('foo.ts', 2, 2, 'new', 'original'); " +
      "vim.api.nvim_win_set_cursor(AnnotateReview.edit_win, { 2, 0 }); " +
      "AnnotateReview.test_edit_comment(); " +
      "AnnotateReview.test_editor_type({ 'rewritten', 'over two lines' }); " +
      "AnnotateReview.test_editor_feed('<CR>'); " +
      "AnnotateReview.test_edit_suggestion(); " +
      "AnnotateReview.test_editor_feed('<Esc>'); " +
      "AnnotateReview.test_editor_type({ 'const b = 3;', 'const c = 4;' }); " +
      "AnnotateReview.test_editor_feed('<CR>'); " +
      "AnnotateReview.test_edit_summary(); " +
      "AnnotateReview.test_editor_feed('<Esc>'); " +
      "AnnotateReview.test_editor_type({ 'line one', 'line two' }); " +
      "AnnotateReview.test_editor_feed('<CR>'); " +
      "AnnotateReview.submit(false)";
    const r = runNvim(specPath, drive, resultPath, dir);
    assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);

    const result = parseReviewResult(readFileSync(resultPath, "utf8"));
    assert.ok(result);
    assert.equal(result!.comments.length, 1);
    assert.equal(result!.comments[0].body, "rewritten\nover two lines");
    assert.equal(result!.comments[0].suggestion, "const b = 3;\nconst c = 4;");
    assert.equal(result!.summary, "line one\nline two");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("submitting an empty edit float deletes the comment", { skip: !hasNvim() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    writeFileSync(join(dir, "foo.ts"), NEW_FOO);
    const dumpPath = join(dir, "dump.json");
    const resultPath = join(dir, "result.json");
    const specPath = writeSpecFile(dir, await editSpec(dir));

    const drive =
      "lua AnnotateReview.test_add_comment('foo.ts', 2, 2, 'new', 'original'); " +
      "vim.api.nvim_win_set_cursor(AnnotateReview.edit_win, { 2, 0 }); " +
      "AnnotateReview.test_edit_comment(); " +
      "AnnotateReview.test_editor_type({ '' }); " +
      "AnnotateReview.test_editor_feed('<CR>'); " +
      `AnnotateReview.test_dump('${dumpPath}'); vim.cmd('qa!')`;
    const r = runNvim(specPath, drive, resultPath, dir);
    assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);

    const dump = JSON.parse(readFileSync(dumpPath, "utf8")) as Dump;
    assert.equal(dump.comment_count, 0, "empty body deletes the comment");
    assert.equal(dump.extmarks["foo.ts"], 0, "and clears its extmark");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("g? opens a floating help window listing the keybindings", { skip: !hasNvim() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    writeFileSync(join(dir, "foo.ts"), NEW_FOO);
    const helpPath = join(dir, "help.json");
    const resultPath = join(dir, "result.json");
    const specPath = writeSpecFile(dir, await editSpec(dir));

    const drive =
      "lua AnnotateReview.test_show_help(); " +
      "local win = AnnotateReview.help_win; " +
      "local cfg = vim.api.nvim_win_get_config(win); " +
      "local lines = vim.api.nvim_buf_get_lines(vim.api.nvim_win_get_buf(win), 0, -1, false); " +
      `vim.fn.writefile({ vim.json.encode({ relative = cfg.relative, lines = lines }) }, '${helpPath}'); ` +
      "vim.cmd('qa!')";
    const r = runNvim(specPath, drive, resultPath, dir);
    assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);

    const help = JSON.parse(readFileSync(helpPath, "utf8")) as { relative: string; lines: string[] };
    assert.equal(help.relative, "editor");
    const text = help.lines.join("\n");
    assert.match(text, /Navigation/);
    assert.match(text, /Review actions/);
    assert.match(text, /Global/);
    assert.match(text, /:copen/);
    assert.match(text, /g\?\s+Toggle this help/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
