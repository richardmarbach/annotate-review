import assert from "node:assert/strict";
import { test } from "node:test";
import { isNvimCommand, parseCommand, resolveNvimEditor } from "./detect.ts";

test("EDITOR=nvim resolves to the nvim command", () => {
  assert.deepEqual(resolveNvimEditor({ EDITOR: "nvim" }), { cmd: "nvim", args: [] });
});

test("VISUAL wins over EDITOR", () => {
  assert.deepEqual(resolveNvimEditor({ VISUAL: "nvim", EDITOR: "vim" }), {
    cmd: "nvim",
    args: [],
  });
  // A non-nvim VISUAL short-circuits even when EDITOR is nvim (pi's precedence).
  assert.equal(resolveNvimEditor({ VISUAL: "vim", EDITOR: "nvim" }), null);
});

test("EDITOR args are preserved", () => {
  assert.deepEqual(resolveNvimEditor({ EDITOR: "nvim -u NONE" }), {
    cmd: "nvim",
    args: ["-u", "NONE"],
  });
});

test("a full-path nvim is recognized by basename", () => {
  assert.deepEqual(resolveNvimEditor({ EDITOR: "/usr/local/bin/nvim" }), {
    cmd: "/usr/local/bin/nvim",
    args: [],
  });
});

test("non-nvim editors do not resolve", () => {
  assert.equal(resolveNvimEditor({ EDITOR: "vim" }), null);
  assert.equal(resolveNvimEditor({ EDITOR: "code -w" }), null);
  assert.equal(resolveNvimEditor({ EDITOR: "emacs" }), null);
});

test("unset env resolves to null", () => {
  assert.equal(resolveNvimEditor({}), null);
});

test("$ANNOTATE_REVIEW_NVIM is trusted verbatim and wins over EDITOR", () => {
  assert.deepEqual(
    resolveNvimEditor({ ANNOTATE_REVIEW_NVIM: "vim", EDITOR: "code" }),
    { cmd: "vim", args: [] },
  );
});

test("an explicit override wins over everything", () => {
  assert.deepEqual(
    resolveNvimEditor({ ANNOTATE_REVIEW_NVIM: "nvim", EDITOR: "code" }, "gvim -f"),
    { cmd: "gvim", args: ["-f"] },
  );
});

test("isNvimCommand matches only real nvim basenames", () => {
  assert.equal(isNvimCommand("nvim"), true);
  assert.equal(isNvimCommand("/opt/bin/nvim"), true);
  assert.equal(isNvimCommand("NVIM"), true);
  assert.equal(isNvimCommand("vim"), false);
  assert.equal(isNvimCommand("neovide"), false);
});

test("parseCommand splits executable from args", () => {
  assert.deepEqual(parseCommand("  nvim  -u  NONE "), { cmd: "nvim", args: ["-u", "NONE"] });
  assert.equal(parseCommand("   "), null);
});
