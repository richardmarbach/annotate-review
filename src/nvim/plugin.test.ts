import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { parseUnifiedDiff } from "../diff.ts";
import { formatFeedback } from "../feedback.ts";
import { buildReviewSpec, parseReviewResult } from "./spec.ts";
import type { ReviewSource } from "../types.ts";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "plugin.lua");

function hasNvim(): boolean {
  const r = spawnSync("nvim", ["--version"], { encoding: "utf8" });
  return r.status === 0;
}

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

// Per-file buffer layout the plugin renders for foo.ts (1-indexed):
//   1 diff --git   2 ---   3 +++   4 @@   5 " const a"  6 "-const b=2"
//   7 "+const b=3" 8 "+const c=4" 9 " const d"
// So line 7 is new line 2; 7..8 is the new-side range 2..3.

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
  panel_lines: string[];
  panel_rows: Record<string, { kind: string; name: string; file?: string }>;
  current: string;
  extmarks: Record<string, number>;
  comment_count: number;
  panel_hl: number;
  ts_active: boolean;
}

// Whether this nvim has the tree-sitter `diff` parser available.
function hasDiffParser(): boolean {
  const r = spawnSync(
    "nvim",
    [
      "--headless",
      "-n",
      "-c",
      "lua local ok = pcall(vim.treesitter.start, vim.api.nvim_create_buf(false, true), 'diff'); io.stderr:write(ok and 'YES' or 'NO')",
      "-c",
      "qa!",
    ],
    { encoding: "utf8" },
  );
  return (r.stderr ?? "").includes("YES");
}

function runNvim(specText: string, drive: string, resultPath: string): ReturnType<typeof spawnSync> {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  const specPath = join(dir, "spec.json");
  writeFileSync(specPath, specText);
  const r = spawnSync(
    "nvim",
    [
      "--headless",
      "-n",
      "--cmd",
      "set noswapfile",
      "-c",
      "lua dofile(vim.env.ANNOTATE_REVIEW_PLUGIN)",
      "-c",
      drive,
    ],
    {
      env: {
        ...process.env,
        ANNOTATE_REVIEW_PLUGIN: PLUGIN,
        ANNOTATE_REVIEW_SPEC: specPath,
        ANNOTATE_REVIEW_RESULT: resultPath,
      },
      encoding: "utf8",
      timeout: 20_000,
    },
  );
  rmSync(dir, { recursive: true, force: true });
  return r;
}

test("headless nvim renders the diff, anchors a comment, and submits", { skip: !hasNvim() }, () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    const resultPath = join(dir, "result.json");
    const source: ReviewSource = {
      kind: "local",
      title: "Uncommitted changes",
      diffText: DIFF,
    };
    const specText = JSON.stringify(buildReviewSpec(source, parseUnifiedDiff(DIFF)));

    const drive =
      "lua AnnotateReview.summary = 'Overall notes'; " +
      "AnnotateReview.test_add_comment('foo.ts', 7, 8, 'Range comment', 'suggestion', 'const b = 3;'); " +
      "AnnotateReview.submit(false)";

    const r = runNvim(specText, drive, resultPath);
    assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);

    const result = parseReviewResult(readFileSync(resultPath, "utf8"));
    assert.ok(result, "result.json should deserialize");
    assert.equal(result!.summary, "Overall notes");
    assert.equal(result!.approved, false);
    assert.equal(result!.comments.length, 1);
    const c = result!.comments[0];
    assert.equal(c.file, "foo.ts");
    assert.equal(c.side, "new");
    assert.equal(c.line, 2);
    assert.equal(c.endLine, 3);
    assert.equal(c.body, "Range comment");
    assert.equal(c.label, "suggestion");
    assert.equal(c.suggestion, "const b = 3;");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("headless nvim quit-without-submit leaves no result (a cancel)", { skip: !hasNvim() }, () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    const resultPath = join(dir, "result.json");
    const source: ReviewSource = { kind: "local", title: "Uncommitted changes", diffText: DIFF };
    const specText = JSON.stringify(buildReviewSpec(source, parseUnifiedDiff(DIFF)));
    const r = runNvim(specText, "qa!", resultPath);
    assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);
    assert.throws(() => readFileSync(resultPath, "utf8"), /ENOENT/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("panel renders a directory tree with status letters and stats", { skip: !hasNvim() }, () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    const dumpPath = join(dir, "dump.json");
    const resultPath = join(dir, "result.json");
    const source: ReviewSource = { kind: "local", title: "Changes", diffText: MULTI_DIFF };
    const specText = JSON.stringify(buildReviewSpec(source, parseUnifiedDiff(MULTI_DIFF)));

    const drive = `lua AnnotateReview.test_dump('${dumpPath}'); vim.cmd('qa!')`;
    const r = runNvim(specText, drive, resultPath);
    assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);

    const dump = JSON.parse(readFileSync(dumpPath, "utf8")) as Dump;
    const text = dump.panel_lines.join("\n");
    // Header summarizes the whole change set (3 files).
    assert.match(dump.panel_lines[0], /Changes\s+3 files/);
    // Root file (README.md) shows before the src/ directory node.
    assert.match(text, /M .*README\.md\s+\+1 -0/);
    assert.match(text, /\u25be src\//);
    assert.match(text, /M .*one\.ts\s+\+1 -0/);
    assert.match(text, /M .*two\.ts\s+\+1 -1/);
    // panel_rows maps some line to the src/one.ts file node.
    const fileRows = Object.values(dump.panel_rows).filter((n) => n.file === "src/one.ts");
    assert.equal(fileRows.length, 1);
    assert.equal(fileRows[0].kind, "file");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sidebar colors elements and diff buffers use tree-sitter when available", { skip: !hasNvim() }, () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    const dumpPath = join(dir, "dump.json");
    const resultPath = join(dir, "result.json");
    const source: ReviewSource = { kind: "local", title: "Changes", diffText: MULTI_DIFF };
    const specText = JSON.stringify(buildReviewSpec(source, parseUnifiedDiff(MULTI_DIFF)));

    const drive = `lua AnnotateReview.test_dump('${dumpPath}'); vim.cmd('qa!')`;
    const r = runNvim(specText, drive, resultPath);
    assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);

    const dump = JSON.parse(readFileSync(dumpPath, "utf8")) as Dump;
    // The panel applies highlight-group extmarks (status letters, stats, dirs)
    // so it tracks the active colorscheme rather than rendering plain text.
    assert.ok(dump.panel_hl > 0, "panel should carry colorscheme highlight spans");
    // Tree-sitter highlighting is active on the diff buffer exactly when the
    // `diff` parser is installed; otherwise it falls back to regex syntax.
    assert.equal(dump.ts_active, hasDiffParser());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("open_file swaps the diff buffer; hidden buffers keep their comments", { skip: !hasNvim() }, () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    const dumpPath = join(dir, "dump.json");
    const resultPath = join(dir, "result.json");
    const source: ReviewSource = { kind: "local", title: "Changes", diffText: MULTI_DIFF };
    const specText = JSON.stringify(buildReviewSpec(source, parseUnifiedDiff(MULTI_DIFF)));

    // Comment on one.ts (new line 2 = buffer row 6), then on two.ts, then switch
    // back to one.ts and dump: one.ts must still carry its extmark.
    const drive =
      "lua " +
      "AnnotateReview.test_add_comment('src/one.ts', 6, 6, 'on one'); " +
      "AnnotateReview.test_add_comment('src/two.ts', 6, 6, 'on two'); " +
      "AnnotateReview.test_open_file('src/one.ts'); " +
      `AnnotateReview.test_dump('${dumpPath}'); vim.cmd('qa!')`;
    const r = runNvim(specText, drive, resultPath);
    assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);

    const dump = JSON.parse(readFileSync(dumpPath, "utf8")) as Dump;
    assert.equal(dump.current, "src/one.ts");
    assert.equal(dump.comment_count, 2);
    // Each file's own buffer kept its comment extmark across the hide/show swap.
    assert.equal(dump.extmarks["src/one.ts"], 1);
    assert.equal(dump.extmarks["src/two.ts"], 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("marking files viewed populates result.viewed and formats cross-surface", { skip: !hasNvim() }, () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    const resultPath = join(dir, "result.json");
    const source: ReviewSource = { kind: "local", title: "Changes", diffText: MULTI_DIFF };
    const specText = JSON.stringify(buildReviewSpec(source, parseUnifiedDiff(MULTI_DIFF)));

    const drive =
      "lua " +
      "AnnotateReview.summary = 'Looks good'; " +
      "AnnotateReview.test_mark_viewed('src/two.ts'); " +
      "AnnotateReview.test_mark_viewed('README.md'); " +
      "AnnotateReview.submit(false)";
    const r = runNvim(specText, drive, resultPath);
    assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);

    const result = parseReviewResult(readFileSync(resultPath, "utf8"));
    assert.ok(result);
    assert.deepEqual(result!.viewed, ["README.md", "src/two.ts"]);

    const feedback = formatFeedback(source, result!);
    assert.ok(feedback);
    assert.match(feedback!, /## Files marked reviewed\n- README\.md\n- src\/two\.ts/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("g? opens a floating help window listing the keybindings", { skip: !hasNvim() }, () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    const helpPath = join(dir, "help.json");
    const resultPath = join(dir, "result.json");
    const source: ReviewSource = { kind: "local", title: "Changes", diffText: MULTI_DIFF };
    const specText = JSON.stringify(buildReviewSpec(source, parseUnifiedDiff(MULTI_DIFF)));

    const drive =
      "lua " +
      "AnnotateReview.test_show_help(); " +
      "local win = AnnotateReview.help_win; " +
      "local cfg = vim.api.nvim_win_get_config(win); " +
      "local lines = vim.api.nvim_buf_get_lines(vim.api.nvim_win_get_buf(win), 0, -1, false); " +
      `vim.fn.writefile({ vim.json.encode({ relative = cfg.relative, lines = lines }) }, '${helpPath}'); ` +
      "vim.cmd('qa!')";
    const r = runNvim(specText, drive, resultPath);
    assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);

    const help = JSON.parse(readFileSync(helpPath, "utf8")) as {
      relative: string;
      lines: string[];
    };
    assert.equal(help.relative, "editor", "help is a floating window");
    const text = help.lines.join("\n");
    assert.match(text, /File panel/);
    assert.match(text, /Diff window/);
    assert.match(text, /Global/);
    assert.match(text, /<CR> \/ o\s+Open file/);
    assert.match(text, /g\?\s+Toggle this help/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("folding a directory hides its children; toggling restores them", { skip: !hasNvim() }, () => {
  const dir = mkdtempSync(join(tmpdir(), "nvim-review-"));
  try {
    const foldedPath = join(dir, "folded.json");
    const restoredPath = join(dir, "restored.json");
    const resultPath = join(dir, "result.json");
    const source: ReviewSource = { kind: "local", title: "Changes", diffText: MULTI_DIFF };
    const specText = JSON.stringify(buildReviewSpec(source, parseUnifiedDiff(MULTI_DIFF)));

    const drive =
      "lua " +
      "AnnotateReview.test_toggle_fold('src'); " +
      `AnnotateReview.test_dump('${foldedPath}'); ` +
      "AnnotateReview.test_toggle_fold('src'); " +
      `AnnotateReview.test_dump('${restoredPath}'); vim.cmd('qa!')`;
    const r = runNvim(specText, drive, resultPath);
    assert.equal(r.status, 0, `nvim exited non-zero: ${r.stderr}`);

    const folded = JSON.parse(readFileSync(foldedPath, "utf8")) as Dump;
    const restored = JSON.parse(readFileSync(restoredPath, "utf8")) as Dump;
    const foldedText = folded.panel_lines.join("\n");
    const restoredText = restored.panel_lines.join("\n");
    // Collapsed: src/ shows a ▸ marker and neither child file is listed.
    assert.match(foldedText, /\u25b8 src\//);
    assert.doesNotMatch(foldedText, /one\.ts/);
    assert.doesNotMatch(foldedText, /two\.ts/);
    // Restored: children are back.
    assert.match(restoredText, /\u25be src\//);
    assert.match(restoredText, /one\.ts/);
    assert.match(restoredText, /two\.ts/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
