import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { parseUnifiedDiff } from "./diff.ts";
import { ReviewComponent } from "./review-ui.ts";
import type { ReviewResult, ReviewSource } from "./types.ts";

const theme = {
  fg: (_c: string, t: string) => t,
  bg: (_c: string, t: string) => t,
  bold: (t: string) => t,
};

class FakeTerminal {
  rows = 30;
  columns = 100;
}
class FakeTui {
  terminal = new FakeTerminal();
  renders = 0;
  requestRender() {
    this.renders++;
  }
}

const source: ReviewSource = {
  kind: "local",
  title: "Uncommitted changes on main",
  url: "local",
  diffText: "",
};

function makeComponent() {
  const parsed = parseUnifiedDiff(
    [
      "diff --git a/src/foo.ts b/src/foo.ts",
      "--- a/src/foo.ts",
      "+++ b/src/foo.ts",
      "@@ -1,3 +1,4 @@",
      " const a = 1;",
      "-const b = 2;",
      "+const b = 3;",
      "+const c = 4;",
      " const d = 5;",
    ].join("\n"),
  );
  const tui = new FakeTui();
  let result: ReviewResult | null | undefined;
  const comp = new ReviewComponent(
    tui as never,
    theme,
    source,
    parsed,
    (r) => {
      result = r;
    },
  );
  return { comp, tui, getResult: () => result };
}

function type(comp: ReviewComponent, text: string) {
  for (const ch of text) comp.handleInput(ch);
}

test("renders without exceeding the viewport width", () => {
  const { comp } = makeComponent();
  const width = 60;
  const lines = comp.render(width);
  assert.ok(lines.length > 0);
  for (const line of lines) {
    assert.ok(visibleWidth(line) <= width, `line too wide: ${JSON.stringify(line)}`);
  }
});

test("add an inline comment on a line and submit", () => {
  const { comp, getResult } = makeComponent();
  comp.render(80);
  // Move from the file header down to a diff line.
  comp.handleInput("j");
  comp.handleInput("j");
  // Start a comment, type, save.
  comp.handleInput("c");
  type(comp, "rename b to value");
  comp.handleInput("\r");
  // Submit.
  comp.handleInput("\x13"); // ctrl+s

  const result = getResult();
  assert.ok(result, "expected a submitted result");
  assert.equal(result!.comments.length, 1);
  assert.equal(result!.comments[0].body, "rename b to value");
  assert.equal(result!.comments[0].file, "src/foo.ts");
});

test("visual selection comments on a multi-line range", () => {
  const { comp, getResult } = makeComponent();
  comp.render(80);
  comp.handleInput("j");        // nav1: context "const a = 1;" (new line 1)
  comp.handleInput("v");        // start selection
  comp.handleInput("j");        // extend to del "const b = 2;"
  comp.handleInput("j");        // extend to add "const b = 3;" (new line 2)
  comp.handleInput("c");        // comment on the range
  type(comp, "refactor this block");
  comp.handleInput("\r");
  comp.handleInput("\x13");     // submit

  const result = getResult();
  assert.ok(result);
  assert.equal(result!.comments.length, 1);
  const c = result!.comments[0];
  assert.equal(c.side, "new");
  assert.equal(c.line, 1);
  assert.equal(c.endLine, 2);
  assert.equal(c.body, "refactor this block");
  assert.equal(c.lineContent, "const a = 1;\nconst b = 2;\nconst b = 3;");
});

test("escape clears an active selection before cancelling the review", () => {
  const { comp, getResult } = makeComponent();
  comp.render(80);
  comp.handleInput("j");
  comp.handleInput("v");        // selecting
  comp.handleInput("\x1b");     // first escape clears selection, does not cancel
  assert.equal(getResult(), undefined);
  comp.handleInput("\x1b");     // second escape cancels
  assert.equal(getResult(), null);
});

test("escape cancels with a null result", () => {
  const { comp, getResult } = makeComponent();
  comp.render(80);
  comp.handleInput("\x1b"); // escape
  assert.equal(getResult(), null);
});

test("overall summary is captured", () => {
  const { comp, getResult } = makeComponent();
  comp.render(80);
  comp.handleInput("m");
  type(comp, "Looks good overall");
  comp.handleInput("\r");
  comp.handleInput("\x13");
  assert.equal(getResult()!.summary, "Looks good overall");
});

test("delete removes a comment", () => {
  const { comp, getResult } = makeComponent();
  comp.render(80);
  comp.handleInput("j");
  comp.handleInput("c");
  type(comp, "temp");
  comp.handleInput("\r");
  comp.handleInput("x"); // delete on same row
  comp.handleInput("\x13");
  assert.equal(getResult()!.comments.length, 0);
});
