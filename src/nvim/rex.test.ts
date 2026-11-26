import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { parseUnifiedDiff } from "../diff.ts";
import {
  ABORT_EXPR,
  detectRex,
  remoteExpr,
  resolveSession,
  type Run,
  runCommand,
  socketAlive,
  socketPathFor,
  startExpr,
  waitForResult,
} from "./rex.ts";
import { buildReviewSpec, parseReviewResult } from "./spec.ts";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "plugin.lua");
const NVIM = { cmd: "nvim", args: [] };
const HAS_NVIM = spawnSync("nvim", ["--version"]).status === 0;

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

test("detectRex needs REX_SESSION or REX_BLOCK and honors the opt-out", () => {
  assert.equal(detectRex({}), null);
  assert.deepEqual(detectRex({ REX_BLOCK: "block:y" }), {
    session: "block:y",
    block: "block:y",
    unresolved: true,
  });
  assert.equal(detectRex({ REX_BLOCK: "block:y", ANNOTATE_REVIEW_REX: "false" }), null);
  assert.deepEqual(detectRex({ REX_SESSION: "session:x", REX_BLOCK: "block:y" }), {
    session: "session:x",
    block: "block:y",
  });
  assert.equal(detectRex({ REX_SESSION: "session:x", ANNOTATE_REVIEW_REX: "0" }), null);
  assert.equal(detectRex({ REX_SESSION: "session:x", ANNOTATE_REVIEW_REX: "off" }), null);
});

const rexReplying = (code: number, stdout: string) => {
  const calls: string[][] = [];
  const run: Run = async (cmd, args) => {
    calls.push([cmd, ...args]);
    return { code, stdout, stderr: code ? "boom" : "" };
  };
  return { run, calls };
};

test("resolveSession swaps a block ID for its session ID", async () => {
  const { run, calls } = rexReplying(0, JSON.stringify({ session_id: "session:s", windows: [] }));
  const target = await resolveSession(run, { session: "block:y", block: "block:y", unresolved: true });
  assert.deepEqual(target, { session: "session:s", block: "block:y" });
  assert.deepEqual(calls, [["rex", "window", "list", "-s", "block:y", "--json"]]);
});

test("resolveSession leaves known sessions alone and keeps the block ID when rex fails", async () => {
  const known = { session: "session:x", block: "block:y" };
  const quiet = rexReplying(0, "{}");
  assert.equal(await resolveSession(quiet.run, known), known);
  assert.equal(quiet.calls.length, 0);

  const fromBlock = { session: "block:y", block: "block:y", unresolved: true };
  assert.equal(await resolveSession(rexReplying(1, "").run, fromBlock), fromBlock);
  assert.equal(await resolveSession(rexReplying(0, "not json").run, fromBlock), fromBlock);
  assert.equal(await resolveSession(rexReplying(0, "{}").run, fromBlock), fromBlock);
});

test("resolveSession finds the live Rex session from REX_BLOCK", { skip: !process.env.REX_BLOCK && "not inside Rex" }, async () => {
  const target = await resolveSession(runCommand, detectRex({ REX_BLOCK: process.env.REX_BLOCK })!);
  assert.match(target.session, /^session:/);
  assert.equal(target.unresolved, undefined);
});

test("socketPathFor is stable per session and short enough for a unix socket", () => {
  const a = socketPathFor("session:01a1e835-5544-78e1-b41e-5fd59dcb99f5");
  assert.equal(a, socketPathFor("session:01a1e835-5544-78e1-b41e-5fd59dcb99f5"));
  assert.notEqual(a, socketPathFor("session:other"));
  assert.ok(a.length < 104, a);
});

let dir = "";
let socket = "";
let nvim: ChildProcess | undefined;

const lua = async (code: string) => {
  const r = await remoteExpr(runCommand, NVIM, socket, `luaeval(${JSON.stringify(code)})`);
  assert.ok(r.ok, r.output);
  return r.output;
};

async function writeSpec(name: string, mode: "edit" | "unified"): Promise<{ spec: string; result: string }> {
  const parsed = parseUnifiedDiff(DIFF);
  const spec = await buildReviewSpec({ kind: "local", title: name, diffText: DIFF }, parsed, {
    mode,
    cwd: dir,
    oldContent: async () => "const a = 1;\nconst b = 2;\nconst d = 5;\n",
  });
  const specPath = join(dir, `${name}.spec.json`);
  writeFileSync(specPath, JSON.stringify(spec));
  return { spec: specPath, result: join(dir, `${name}.result.json`) };
}

async function startReview(paths: { spec: string; result: string }): Promise<void> {
  const r = await remoteExpr(runCommand, NVIM, socket, startExpr(PLUGIN, paths.spec, paths.result));
  assert.deepEqual(r, { ok: true, output: "1" });
}

before(async () => {
  if (!HAS_NVIM) return;
  dir = mkdtempSync(join(tmpdir(), "ar-rex-"));
  writeFileSync(join(dir, "foo.ts"), "const a = 1;\nconst b = 3;\nconst c = 4;\nconst d = 5;\n");
  socket = join(dir, "n.sock");
  nvim = spawn("nvim", ["--headless", "--clean", "--listen", socket], { cwd: dir, stdio: "ignore" });
  for (let i = 0; i < 50 && !(await socketAlive(socket)); i++) {
    await new Promise((r) => setTimeout(r, 100));
  }
});

after(() => {
  nvim?.kill();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test("persistent nvim: submit writes the result and tears the review down", { skip: !HAS_NVIM }, async () => {
  const paths = await writeSpec("one", "unified");
  await startReview(paths);
  assert.equal(await lua("#vim.api.nvim_list_tabpages()"), "2");

  await lua("AnnotateReview.test_add_comment('foo.ts', 7, 7, nil, 'why 3?', 'question')");
  await lua("AnnotateReview.submit(false)");

  const raw = await waitForResult(paths.result, socket, new AbortController().signal, 20);
  const result = parseReviewResult(raw ?? "");
  assert.equal(result?.comments.length, 1);
  assert.equal(result?.comments[0]?.body, "why 3?");

  assert.ok(await socketAlive(socket), "nvim keeps running");
  assert.equal(await lua("#vim.api.nvim_list_tabpages()"), "1");
  assert.equal(
    await lua("#vim.tbl_filter(function(b) return vim.api.nvim_buf_get_name(b):find('annotate%-review://') end, vim.api.nvim_list_bufs())"),
    "0",
  );
  assert.equal(await lua("AnnotateReview.active and 1 or 0"), "0");
});

test("persistent nvim: edit mode cleans up keymaps and real buffers on cancel", { skip: !HAS_NVIM }, async () => {
  const paths = await writeSpec("two", "edit");
  await startReview(paths);
  const buf = await lua("vim.fn.bufnr(vim.fn.getcwd() .. '/foo.ts')");
  assert.notEqual(buf, "-1");
  assert.ok(Number(await lua(`#vim.api.nvim_buf_get_keymap(${buf}, 'n')`)) > 0);

  await lua("AnnotateReview.cancel()");
  const raw = await waitForResult(paths.result, socket, new AbortController().signal, 20);
  assert.equal(raw?.trim(), "", "cancel writes an empty result");
  assert.equal(await lua("#vim.api.nvim_list_tabpages()"), "1");
  assert.equal(await lua("vim.fn.bufnr(vim.fn.getcwd() .. '/foo.ts')"), "-1", "unmodified buffer opened by the review is removed");
});

test("persistent nvim: a new review aborts the active one; ABORT_EXPR cancels", { skip: !HAS_NVIM }, async () => {
  const first = await writeSpec("three", "unified");
  const second = await writeSpec("four", "unified");
  await startReview(first);
  await startReview(second);
  assert.equal(readFileSync(first.result, "utf8").trim(), "", "superseded review reads as cancel");
  assert.equal(await lua("#vim.api.nvim_list_tabpages()"), "2");

  const r = await remoteExpr(runCommand, NVIM, socket, ABORT_EXPR);
  assert.ok(r.ok, r.output);
  assert.ok(existsSync(second.result));
  assert.equal(await lua("#vim.api.nvim_list_tabpages()"), "1");
});

test("persistent nvim: closing the review tab cancels", { skip: !HAS_NVIM }, async () => {
  const paths = await writeSpec("five", "edit");
  await startReview(paths);
  await lua("vim.cmd('tabclose')");
  const raw = await waitForResult(paths.result, socket, new AbortController().signal, 20);
  assert.equal(raw?.trim(), "");
  assert.equal(await lua("AnnotateReview.active and 1 or 0"), "0");
});
