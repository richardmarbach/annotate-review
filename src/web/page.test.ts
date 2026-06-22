import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { renderPage } from "./page.ts";
import { parseUnifiedDiff } from "../diff.ts";

// Execute the real page script in a minimal fake DOM we fully control, so we can
// drive the actual client logic (render/toggle/filter) and inspect the output.
// This is a fake we own end-to-end — not a mock of the code under test.
interface AnchorLine {
  oldLine?: number;
  newLine?: number;
  content: string;
}
interface PageHarness {
  setData(d: unknown): void;
  render(): void;
  toggleViewedIdx(i: number): void;
  toggleHideViewed(): void;
  setViewMode(m: string): void;
  setImgModeIdx(i: number, m: string): void;
  expandGap(row: { dataset: Record<string, string> }): Promise<void>;
  toggleWhitespace(): Promise<void>;
  setPrScope(scope: string): Promise<void>;
  switchPr(url: string): Promise<void>;
  stageFileIdx(i: number): void;
  stageFile(path: string): Promise<void>;
  canStage(): boolean;
  stagedFiles: Set<string>;
  comments: Map<string, Record<string, unknown>>;
  onSummaryInput(v: string): void;
  saveDraftNow(): void;
  restoreDraft(): void;
  clearDrafts(): void;
  summary(): string | undefined;
  app(): string;
  fire(type: string, ev: unknown): void;
  openEditor(file: string, a: number, b: number): void;
  uploadImageFile(file: unknown): Promise<void>;
  removeEditImage(i: number): void;
  save(): void;
  editComment(id: string): void;
  editing(): { file: string; startRidx: number; endRidx: number; images?: Array<{ path: string; name: string }> } | null;
  ld(): Record<string, AnchorLine>;
  resolveAnchor(lines: AnchorLine[]): { side: string; line: number; endLine: number; content: string };
}

// A tiny fake DOM element supporting the CSS selectors the page's pointer
// handlers use (tag + .class + [data-attr] + closest()). Lets tests dispatch
// real mousedown/mouseup events at specific diff cells.
interface FakeEl {
  tag: string;
  classes: Set<string>;
  dataset: Record<string, string>;
  parent: FakeEl | null;
  classList: { add(c: string): void; remove(c: string): void; contains(c: string): boolean };
  closest(sel: string): FakeEl | null;
}
function selMatch(n: FakeEl, sel: string): boolean {
  const tag = sel.match(/^[a-z]+/);
  if (tag && n.tag !== tag[0]) return false;
  for (const m of sel.matchAll(/\.([\w-]+)/g)) if (!n.classes.has(m[1])) return false;
  for (const m of sel.matchAll(/\[data-([\w-]+)\]/g)) {
    const key = m[1].replace(/-([a-z])/g, (_x, c) => c.toUpperCase());
    if (n.dataset[key] === undefined) return false;
  }
  return true;
}
function el(tag: string, opts: { classes?: string[]; dataset?: Record<string, string>; parent?: FakeEl | null } = {}): FakeEl {
  const classes = new Set(opts.classes || []);
  const node: FakeEl = {
    tag,
    classes,
    dataset: opts.dataset || {},
    parent: opts.parent || null,
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
    closest(sel) {
      let cur: FakeEl | null = node;
      while (cur) {
        if (selMatch(cur, sel)) return cur;
        cur = cur.parent;
      }
      return null;
    },
  };
  return node;
}
function lineRange(ld: Record<string, AnchorLine>, file: string, lo: number, hi: number): AnchorLine[] {
  const out: AnchorLine[] = [];
  for (let r = lo; r <= hi; r++) {
    const d = ld[file + "::" + r];
    if (d) out.push(d);
  }
  return out;
}
function ridxOf(ld: Record<string, AnchorLine>, content: string): number {
  for (const [k, v] of Object.entries(ld)) if (v.content === content) return Number(k.split("::")[1]);
  throw new Error("no ridx for " + content);
}
function makeLocalStorage(seed?: Record<string, string>) {
  const m = new Map<string, string>(Object.entries(seed || {}));
  return { getItem: (k: string) => (m.has(k) ? m.get(k)! : null), setItem: (k: string, v: string) => { m.set(k, String(v)); }, removeItem: (k: string) => { m.delete(k); } };
}
function loadPage(fetchImpl?: (url: string, opts?: { body?: string }) => Promise<unknown>, localStorage?: ReturnType<typeof makeLocalStorage>): PageHarness {
  const html = renderPage("tok");
  const script = html.split("<script>")[1].split("</script>")[0];
  const appEl = { innerHTML: "" };
  const noop = () => {};
  const handlers: Record<string, (e?: unknown) => void> = {};
  const sandbox: Record<string, unknown> = {
    document: {
      getElementById: (id: string) => (id === "app" ? appEl : null),
      body: { classList: { toggle: noop, add: noop, remove: noop } },
      addEventListener: (type: string, fn: (e?: unknown) => void) => { handlers[type] = fn; },
      querySelectorAll: () => [],
    },
    localStorage: localStorage || makeLocalStorage(),
    fetch: fetchImpl || (() => Promise.reject(new Error("no network in test"))),
    btoa: (s: string) => Buffer.from(s, "binary").toString("base64"),
    alert: noop,
    setInterval: () => 0,
    setTimeout: () => 0,
    console,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  const expose =
    ";globalThis.__h = { setData(d){DATA=d}, render, toggleViewedIdx, toggleHideViewed," +
    " expandGap, toggleWhitespace, setViewMode, setPrScope, switchPr, stageFileIdx, stageFile, canStage, stagedFiles, comments," +
    " setImgModeIdx," +
    " openEditor, uploadImageFile, removeEditImage, save, editComment," +
    " onSummaryInput, saveDraftNow: saveDraft, restoreDraft, clearDrafts, summary(){return window.__summary}, app(){return document.getElementById('app').innerHTML}," +
    " editing(){return window.__editing}, ld(){return window.__ld}, resolveAnchor: resolveAnchorJS };";
  vm.runInContext(script + expose, sandbox);
  const h = sandbox.__h as PageHarness;
  h.fire = (type, ev) => { if (handlers[type]) handlers[type](ev); };
  return h;
}

const TWO_HUNK_DIFF = [
  "diff --git a/a.ts b/a.ts",
  "--- a/a.ts",
  "+++ b/a.ts",
  "@@ -3,2 +3,2 @@",
  " line3",
  "-old4",
  "+new4",
  "@@ -10,2 +10,2 @@",
  " line10",
  "-old11",
  "+new11",
].join("\n");

function payloadFor(diff: string) {
  return {
    source: { title: "t", url: null, kind: "local" },
    files: parseUnifiedDiff(diff).files,
    capabilities: { rediff: true },
    gitContext: null,
  };
}

function fileContentResponder(content: string) {
  // Only answer file-content; reject everything else so the page's startup
  // load()/status polling can't clobber the DATA we inject via setData.
  return async (url: string) => {
    if (url.includes("/api/file-content")) {
      return { ok: true, status: 200, json: async () => ({ content }) };
    }
    throw new Error("no network in test");
  };
}

const SAMPLE = {
  source: { title: "t", url: null, kind: "local" },
  files: [
    { path: "a.ts", status: "modified", binary: false, hunks: [] },
    { path: "b.ts", status: "modified", binary: false, hunks: [] },
  ],
  capabilities: { rediff: false },
  gitContext: null,
};

test("behavior: toggling viewed updates the progress count and collapses the file", () => {
  const h = loadPage();
  h.setData(structuredClone(SAMPLE));
  h.render();
  assert.match(h.app(), /0 \/ 2 files viewed/);
  assert.doesNotMatch(h.app(), /viewed — collapsed/);

  h.toggleViewedIdx(0); // mark a.ts viewed (re-renders)
  assert.match(h.app(), /1 \/ 2 files viewed/);
  assert.match(h.app(), /viewed — collapsed/);

  h.toggleViewedIdx(0); // unmark
  assert.match(h.app(), /0 \/ 2 files viewed/);
  assert.doesNotMatch(h.app(), /viewed — collapsed/);
});

test("behavior: hide-viewed filters viewed files out of the nav + diff list", () => {
  const h = loadPage();
  h.setData(structuredClone(SAMPLE));
  h.toggleViewedIdx(0); // a.ts viewed
  h.toggleHideViewed(); // hide viewed
  const out = h.app();
  assert.match(out, /1 \/ 2 files viewed/);
  // a.ts (file-0) is hidden entirely; b.ts (file-1) remains.
  assert.doesNotMatch(out, /id="file-0"/);
  assert.match(out, /id="file-1"/);

  h.toggleHideViewed(); // show again
  assert.match(h.app(), /id="file-0"/);
});

test("renders expand affordances and a splice helper in the page JS", () => {
  const html = renderPage("abc123");
  assert.match(html, /function expandRow\(file, key, from, to, offset\)/);
  assert.match(html, /async function expandGap\(row\)/);
  assert.match(html, /async function fetchFileLines\(file\)/);
  assert.match(html, /onclick="expandGap\(this\)"/);
  assert.match(html, /\/api\/file-content\?path=/);
});

test("behavior: render emits expand rows for top, middle, and bottom gaps with correct math", () => {
  const h = loadPage();
  h.setData(payloadFor(TWO_HUNK_DIFF));
  h.render();
  const out = h.app();
  // Top gap: lines 1..2 (offset 0). Middle gap: 5..9. Bottom: 12..eof.
  assert.match(out, /class="expand" data-file="a\.ts" data-from="1" data-to="2" data-offset="0"/);
  assert.match(out, /data-from="5" data-to="9" data-offset="0"/);
  assert.match(out, /data-from="12" data-to="eof" data-offset="0"/);
});

test("behavior: expanding a gap splices selectable context rows (real ridx)", async () => {
  const content = Array.from({ length: 12 }, (_, i) => "a" + (i + 1)).join("\n") + "\n";
  const h = loadPage(fileContentResponder(content));
  h.setData(payloadFor(TWO_HUNK_DIFF));
  h.render();
  await h.expandGap({ dataset: { file: "a.ts", gap: "g1" } }); // middle gap (new 5..9)
  const out = h.app();
  // Expanded rows are first-class: they carry data-ridx (selectable) and the
  // correct old/new line numbers + content from the fetched file.
  assert.match(out, /class="line ctx expanded" data-file="a\.ts" data-ridx="\d+">/);
  assert.match(out, /<td class="gutter">5<\/td><td class="gutter">5<\/td><td class="content">  a5<\/td>/);
  assert.match(out, /a9/);
  // The affordance for that gap is gone once expanded.
  assert.doesNotMatch(out, /data-from="5" data-to="9"/);
});

test("behavior: a comment on a line revealed by expansion re-anchors correctly", async () => {
  const content = Array.from({ length: 12 }, (_, i) => "a" + (i + 1)).join("\n") + "\n";
  const h = loadPage(fileContentResponder(content));
  h.setData(payloadFor(TWO_HUNK_DIFF));
  // Comment anchored to new line 7, which only exists once the middle gap opens.
  h.comments.set("R|a.ts|new|7|7", { file: "a.ts", side: "new", line: 7, endLine: 7, content: "a7", body: "note here" });
  h.render();
  assert.doesNotMatch(h.app(), /note here/); // not displayed while collapsed

  await h.expandGap({ dataset: { file: "a.ts", gap: "g1" } });
  const out = h.app();
  assert.match(out, /note here/); // now rendered inline at the revealed line
  assert.match(out, /class="line ctx in-comment expanded"/); // covered marker on the anchored row
});

test("renders the image-diff component (modes + endpoint) in the page JS", () => {
  const html = renderPage("abc123");
  assert.match(html, /function buildImageDiff\(f, i\)/);
  assert.match(html, /function imgSliderDown\(e\)/);
  assert.match(html, /function imgSetOpacity\(input\)/);
  assert.match(html, /\/api\/file-image\?path=/);
  assert.match(html, /Side by side/);
  assert.match(html, /Slider/);
  assert.match(html, /Overlay/);
});

test("behavior: a modified binary image renders the side-by-side viewer when fileImage is available", () => {
  const h = loadPage();
  h.setData({
    source: { title: "t", url: null, kind: "local" },
    files: [{ path: "logo.png", oldPath: "logo.png", newPath: "logo.png", status: "modified", binary: true, hunks: [] }],
    capabilities: { rediff: true, fileImage: true },
    gitContext: null,
  });
  h.render();
  const out = h.app();
  assert.match(out, /class="imgdiff"/);
  assert.match(out, /imgdiff-side/);
  assert.match(out, /\/api\/file-image\?path=logo\.png&amp;side=old&amp;t=tok/);
  assert.match(out, /\/api\/file-image\?path=logo\.png&amp;side=new&amp;t=tok/);
  // The plain "binary file" fallback is not used for images.
  assert.doesNotMatch(out, /no line-level diff/);
});

test("behavior: switching to slider / overlay modes re-renders the matching viewer", () => {
  const h = loadPage();
  h.setData({
    source: { title: "t", url: null, kind: "local" },
    files: [{ path: "logo.png", oldPath: "logo.png", newPath: "logo.png", status: "modified", binary: true, hunks: [] }],
    capabilities: { rediff: true, fileImage: true },
    gitContext: null,
  });
  h.render();
  h.setImgModeIdx(0, "slider");
  let out = h.app();
  assert.match(out, /class="imgslider"/);
  assert.match(out, /imgslider-handle/);
  assert.match(out, /onmousedown="imgSliderDown\(event\)"/);

  h.setImgModeIdx(0, "overlay");
  out = h.app();
  assert.match(out, /class="imgoverlay"/);
  assert.match(out, /imgoverlay-top/);
  assert.match(out, /type="range"/);
});

test("behavior: an added image shows only the new side; a deleted image only the old", () => {
  const h = loadPage();
  h.setData({
    source: { title: "t", url: null, kind: "local" },
    files: [
      { path: "added.png", oldPath: "added.png", newPath: "added.png", status: "added", binary: true, hunks: [] },
      { path: "gone.png", oldPath: "gone.png", newPath: "gone.png", status: "deleted", binary: true, hunks: [] },
    ],
    capabilities: { rediff: true, fileImage: true },
    gitContext: null,
  });
  h.render();
  const out = h.app();
  assert.match(out, /imgdiff-single/);
  assert.match(out, /side=new&amp;t=tok"[^>]*alt="added\.png"/);
  assert.match(out, /side=old&amp;t=tok"[^>]*alt="gone\.png"/);
});

test("behavior: binary image falls back to the plain message when fileImage is unavailable", () => {
  const h = loadPage();
  h.setData({
    source: { title: "t", url: null, kind: "github" },
    files: [{ path: "logo.png", oldPath: "logo.png", newPath: "logo.png", status: "modified", binary: true, hunks: [] }],
    capabilities: { rediff: false },
    gitContext: null,
  });
  h.render();
  const out = h.app();
  assert.doesNotMatch(out, /imgdiff/);
  assert.match(out, /binary file \(no line-level diff\)/);
});

test("renders an ignore-whitespace toggle wired to re-run the switch", () => {
  const html = renderPage("abc123");
  assert.match(html, /class="local-only ws-toggle"/);
  assert.match(html, /onchange="toggleWhitespace\(\)"/);
  assert.match(html, /function toggleWhitespace\(\)/);
  assert.match(html, /const body = \{ diffType, hideWhitespace \}/);
});

test("behavior: toggling ignore-whitespace re-runs the switch with the flag", async () => {
  let lastBody: Record<string, unknown> | null = null;
  const gc = { diffType: "uncommitted", base: null, availableDiffTypes: ["uncommitted"] };
  const fetchImpl = async (url: string, opts?: { body?: string }) => {
    if (url.includes("/api/diff/switch")) {
      lastBody = JSON.parse(opts!.body!);
      return {
        ok: true,
        status: 200,
        json: async () => ({ source: { title: "t", url: null, kind: "local" }, files: parseUnifiedDiff(TWO_HUNK_DIFF).files, gitContext: gc }),
      };
    }
    throw new Error("no network in test");
  };
  const h = loadPage(fetchImpl);
  h.setData({ ...payloadFor(TWO_HUNK_DIFF), gitContext: gc });
  h.render();
  await h.toggleWhitespace();
  assert.ok(lastBody);
  assert.equal((lastBody as Record<string, unknown>).hideWhitespace, true);
  assert.equal((lastBody as Record<string, unknown>).diffType, "uncommitted");
});

test("renders a Split / Unified view toggle wired to setViewMode", () => {
  const html = renderPage("abc123");
  assert.match(html, /let viewMode = \(lsGet\(VIEW_MODE_KEY\)==="split"\)/);
  assert.match(html, /function setViewMode\(m\)/);
  assert.match(html, /class="viewmode"/);
  assert.match(html, /onclick="setViewMode\(\\'split\\'\)"/);
  assert.match(html, /onclick="setViewMode\(\\'unified\\'\)"/);
});

test("behavior: the view toggle defaults to unified and switches active state", () => {
  const h = loadPage();
  h.setData(structuredClone(SAMPLE));
  h.render();
  assert.match(h.app(), /<button class="active" onclick="setViewMode\('unified'\)">Unified<\/button>/);
  assert.match(h.app(), /<button class="" onclick="setViewMode\('split'\)">Split<\/button>/);
  h.setViewMode("split");
  assert.match(h.app(), /<button class="active" onclick="setViewMode\('split'\)">Split<\/button>/);
  assert.match(h.app(), /<button class="" onclick="setViewMode\('unified'\)">Unified<\/button>/);
});

test("behavior: view mode persists to localStorage and restores on reload", () => {
  const store = makeLocalStorage();
  const h = loadPage(undefined, store);
  h.setData(structuredClone(SAMPLE));
  h.render();
  assert.match(h.app(), /<button class="active" onclick="setViewMode\('unified'\)">Unified<\/button>/);
  h.setViewMode("split");
  assert.equal(store.getItem("annotate-review:viewMode"), "split");

  // A fresh page sharing the same storage starts in split mode.
  const h2 = loadPage(undefined, store);
  h2.setData(structuredClone(SAMPLE));
  h2.render();
  assert.match(h2.app(), /<button class="active" onclick="setViewMode\('split'\)">Split<\/button>/);
});

test("behavior: split mode renders a two-column table pairing old/new lines", () => {
  const h = loadPage();
  h.setData(payloadFor(TWO_HUNK_DIFF));
  h.render();
  // Unified default: single content column, no split table.
  assert.doesNotMatch(h.app(), /table class="split"/);

  h.setViewMode("split");
  const out = h.app();
  assert.match(out, /<table class="split">/);
  // The changed pair old4/new4 sits in one row: a del cell and an add cell.
  assert.match(out, /<td class="content del"[^>]*>old4<\/td>/);
  assert.match(out, /<td class="content add"[^>]*>new4<\/td>/);
  // Context line keeps its gutters on both sides (old line 3, new line 3).
  assert.match(out, /<td class="gutter ctx">3<\/td><td class="content ctx"[^>]*>line3<\/td>/);
  // Hunk headers span all four split columns.
  assert.match(out, /<tr class="hunk"><td colspan="4">/);

  h.setViewMode("unified");
  assert.doesNotMatch(h.app(), /table class="split"/);
});

test("split renderer anchors selection on per-side content cells", () => {
  const html = renderPage("abc123");
  // The pointer handlers resolve the clicked line from the per-side content
  // cell first (split), falling back to the row (unified).
  assert.match(html, /function hitRow\(target\)/);
  assert.match(html, /closest\("td\.content\[data-ridx\]"\)/);
  assert.match(html, /closest\("tr\.line\[data-ridx\]"\)/);
  // Drag highlight covers split cells in range, and the CSS marks them.
  assert.match(html, /td\.content\[data-file="/);
  assert.match(html, /table\.split td\.content\.selecting/);
});

test("behavior: split and unified produce identical ridx→line anchors", () => {
  const h = loadPage();
  h.setData(payloadFor(TWO_HUNK_DIFF));
  h.render();
  const unified = structuredClone(h.ld());
  h.setViewMode("split");
  const split = structuredClone(h.ld());
  // Same item model feeds both renderers, so the anchor map is byte-identical:
  // a comment resolves to the same side/line regardless of view mode.
  assert.deepEqual(split, unified);
  assert.ok(Object.keys(split).length > 0);
});

test("behavior: a comment renders + resolves identically in unified and split modes", () => {
  const h = loadPage();
  h.setData(payloadFor(TWO_HUNK_DIFF));
  // Anchor a comment to new line 4 (the add line in the first hunk).
  h.comments.set("R|a.ts|new|4|4", { file: "a.ts", side: "new", line: 4, endLine: 4, content: "new4", body: "view-mode-parity" });

  // Unified: comment body shows and the add row is marked in-comment.
  h.render();
  const uni = h.app();
  assert.doesNotMatch(uni, /table class="split"/);
  assert.match(uni, /view-mode-parity/);
  assert.match(uni, /<tr class="line add in-comment"/);
  // Resolve the anchor against the ridx range the renderer computed.
  const ldUni = h.ld();
  const addRidx = ridxOf(ldUni, "new4");
  const uniAnchor = h.resolveAnchor(lineRange(ldUni, "a.ts", addRidx, addRidx));

  // Split: same body shows, the add content cell is marked in-comment.
  h.setViewMode("split");
  const spl = h.app();
  assert.match(spl, /<table class="split">/);
  assert.match(spl, /view-mode-parity/);
  assert.match(spl, /<td class="content add in-comment"[^>]*>new4<\/td>/);
  const ldSpl = h.ld();
  const splAnchor = h.resolveAnchor(lineRange(ldSpl, "a.ts", ridxOf(ldSpl, "new4"), ridxOf(ldSpl, "new4")));

  // The comment resolves to byte-identical anchors regardless of view mode.
  assert.deepEqual(splAnchor, uniAnchor);
  assert.equal(splAnchor.side, "new");
  assert.equal(splAnchor.line, 4);
  assert.equal(splAnchor.endLine, 4);
});

test("behavior: clicking a split del cell anchors old side, add cell anchors new side", () => {
  const h = loadPage();
  h.setData(payloadFor(TWO_HUNK_DIFF));
  h.setViewMode("split");
  h.render();
  const ld = h.ld();
  const delRidx = ridxOf(ld, "old4"); // left column (deletion)
  const addRidx = ridxOf(ld, "new4"); // right column (addition)

  // Click + release on the del (left) cell → anchors to the old side, line 4.
  const delCell = el("td", { classes: ["content", "del"], dataset: { file: "a.ts", ridx: String(delRidx) } });
  h.fire("mousedown", { target: delCell, shiftKey: false, preventDefault() {} });
  h.fire("mouseup", {});
  let ed = h.editing();
  assert.ok(ed && ed.startRidx === delRidx && ed.endRidx === delRidx);
  let a = h.resolveAnchor(lineRange(ld, "a.ts", ed!.startRidx, ed!.endRidx));
  assert.equal(a.side, "old");
  assert.equal(a.line, 4);

  // Click + release on the add (right) cell → anchors to the new side, line 4.
  const addCell = el("td", { classes: ["content", "add"], dataset: { file: "a.ts", ridx: String(addRidx) } });
  h.fire("mousedown", { target: addCell, shiftKey: false, preventDefault() {} });
  h.fire("mouseup", {});
  ed = h.editing();
  assert.ok(ed && ed.startRidx === addRidx && ed.endRidx === addRidx);
  a = h.resolveAnchor(lineRange(ld, "a.ts", ed!.startRidx, ed!.endRidx));
  assert.equal(a.side, "new");
  assert.equal(a.line, 4);
});

test("behavior: shift-click extends a range across split cells", () => {
  const h = loadPage();
  h.setData(payloadFor(TWO_HUNK_DIFF));
  h.setViewMode("split");
  h.render();
  const ld = h.ld();
  const ctxRidx = ridxOf(ld, "line3"); // context (both sides)
  const addRidx = ridxOf(ld, "new4");

  // Anchor on the context cell, then shift-click the add cell to extend.
  const ctxCell = el("td", { classes: ["content", "ctx"], dataset: { file: "a.ts", ridx: String(ctxRidx) } });
  h.fire("mousedown", { target: ctxCell, shiftKey: false, preventDefault() {} });
  h.fire("mouseup", {});
  const addCell = el("td", { classes: ["content", "add"], dataset: { file: "a.ts", ridx: String(addRidx) } });
  h.fire("mousedown", { target: addCell, shiftKey: true, preventDefault() {} });
  const ed = h.editing();
  assert.ok(ed);
  assert.equal(Math.min(ed!.startRidx, ed!.endRidx), Math.min(ctxRidx, addRidx));
  assert.equal(Math.max(ed!.startRidx, ed!.endRidx), Math.max(ctxRidx, addRidx));
  // The spanning range includes new-side lines, so it resolves to the new side.
  const a = h.resolveAnchor(lineRange(ld, "a.ts", Math.min(ed!.startRidx, ed!.endRidx), Math.max(ed!.startRidx, ed!.endRidx)));
  assert.equal(a.side, "new");
});

test("behavior: hiding all viewed files shows the empty note", () => {
  const h = loadPage();
  h.setData(structuredClone(SAMPLE));
  h.toggleViewedIdx(0);
  h.toggleViewedIdx(1);
  h.toggleHideViewed();
  assert.match(h.app(), /All files are marked viewed/);
});

test("renders an html page embedding the token", () => {
  const html = renderPage("abc123");
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /const TOKEN = "abc123"/);
  assert.match(html, /\/api\/review/);
  assert.match(html, /\/api\/submit/);
  assert.match(html, /\/api\/cancel/);
});

test("renders a diff-type select wired to /api/diff/switch", () => {
  const html = renderPage("abc123");
  assert.match(html, /availableDiffTypes/);
  assert.match(html, /onchange="switchDiff\(this\.value\)"/);
  assert.match(html, /async function switchDiff\(diffType, base, force\)/);
  assert.match(html, /\/api\/diff\/switch/);
  // The select carries the local-only class so it hides for PR/MR sources.
  assert.match(html, /<select class="local-only"/);
});

test("tracks a viewedFiles Set with a toggle helper in the page JS", () => {
  const html = renderPage("abc123");
  assert.match(html, /const viewedFiles = new Set\(\)/);
  assert.match(html, /function toggleViewed\(path\)/);
});

test("binds the 'v' key to toggle viewed on the active file", () => {
  const html = renderPage("abc123");
  assert.match(html, /document\.addEventListener\("keydown"/);
  assert.match(html, /e\.key==="v" \|\| e\.key==="V"/);
  assert.match(html, /function activeFilePath\(\)/);
  // Ignores typing fields and paste (modifiers) so it can't clash.
  assert.match(html, /if\(e\.metaKey \|\| e\.ctrlKey \|\| e\.altKey\) return;/);
  assert.match(html, /t\.tagName==="TEXTAREA"/);
});

test("renders a hide-viewed toggle that filters nav + diff list", () => {
  const html = renderPage("abc123");
  assert.match(html, /let hideViewedFiles = false/);
  assert.match(html, /function toggleHideViewed\(\)/);
  assert.match(html, /class="hide-viewed"/);
  assert.match(html, /onchange="toggleHideViewed\(\)"/);
  // Both the nav loop and the diff loop skip viewed files when hiding.
  assert.match(html, /if\(hideViewedFiles && isViewed\) return;/);
});

test("renders a header progress indicator of files viewed", () => {
  const html = renderPage("abc123");
  assert.match(html, /class="pill viewedprog"/);
  assert.match(html, /'\+viewedCount\+' \/ '\+totalFiles\+' files viewed/);
  assert.match(html, /for\(const f of DATA\.files\) if\(viewedFiles\.has\(f\.path\)\) viewedCount\+\+/);
});

test("renders viewed checkboxes in the sidebar + file header that collapse the body", () => {
  const html = renderPage("abc123");
  // Sidebar checkbox (stops nav-click propagation) and file-header toggle.
  assert.match(html, /class="navchk"/);
  assert.match(html, /onclick="event\.stopPropagation\(\)"/);
  assert.match(html, /class="viewed-toggle"/);
  assert.match(html, /onchange="toggleViewedIdx\('\+i\+'\)"/);
  assert.match(html, /function toggleViewedIdx\(i\)/);
  // Viewed files collapse their body.
  assert.match(html, /if\(isViewed\)\{ main \+= '<div class="collapsed">viewed/);
});

test("header title reuses source.title (which encodes <branch> vs <base>)", () => {
  const html = renderPage("abc123");
  // The header title span renders DATA.source.title verbatim; the switch updates
  // DATA.source, so the active base shows as e.g. "feature vs main".
  assert.match(html, /<span class="title" title="'\+esc\(s\.title\)\+'">'\+esc\(s\.title\)\+'<\/span>/);
});

test("renders a base picker for branch diffs fed by /api/git/commits", () => {
  const html = renderPage("abc123");
  assert.match(html, /async function ensureGitInfo\(\)/);
  assert.match(html, /\/api\/git\/commits/);
  // The base select appears only for branch diffs and re-runs the switch.
  assert.match(html, /gc\.diffType==="branch"/);
  assert.match(html, /onchange="switchDiff\(\\'branch\\', this\.value\)"/);
  assert.match(html, /<optgroup label="Branches">/);
  assert.match(html, /<optgroup label="Recent commits">/);
});

test("preserves in-flight comments across a switch and warns about missing files", () => {
  const html = renderPage("abc123");
  // Builds a set of files present in the new diff and warns (not silently drops)
  // about comments whose file is no longer there.
  assert.match(html, /const present = new Set\(DATA\.files\.map\(f => f\.path\)\)/);
  assert.match(html, /not in this diff and/);
  assert.match(html, /hidden until you switch back/);
});

test("hides local-only controls for read-only sources via the no-rediff class", () => {
  const html = renderPage("abc123");
  assert.match(html, /body\.no-rediff \.local-only/);
  assert.match(html, /classList\.toggle\("no-rediff", !canRediff\)/);
  assert.match(html, /DATA\.capabilities && DATA\.capabilities\.rediff/);
});

test("shows a stage control per file only when staging a stageable local diff", () => {
  const gc = { diffType: "unstaged", base: null, availableDiffTypes: ["uncommitted", "unstaged"] };
  // PR/MR-like source: no stage capability → no control, canStage() false.
  const pr = loadPage();
  pr.setData({ ...structuredClone(SAMPLE), capabilities: { rediff: false, stage: false }, gitContext: gc });
  pr.render();
  assert.equal(pr.canStage(), false);
  assert.doesNotMatch(pr.app(), /class="navstage/);

  // Local source on a stageable diff type → control shown, canStage() true.
  const local = loadPage();
  local.setData({ ...structuredClone(SAMPLE), capabilities: { rediff: true, stage: true }, gitContext: gc });
  local.render();
  assert.equal(local.canStage(), true);
  assert.match(local.app(), /class="navstage local-only"[^>]*onclick="event\.stopPropagation\(\);stageFileIdx\(0\)"/);
  assert.match(local.app(), />stage</);

  // Diff types without a working-tree side (e.g. last-commit) can't stage.
  const committed = loadPage();
  committed.setData({ ...structuredClone(SAMPLE), capabilities: { rediff: true, stage: true },
    gitContext: { diffType: "last-commit", base: null, availableDiffTypes: ["uncommitted", "last-commit"] } });
  committed.render();
  assert.equal(committed.canStage(), false);
  assert.doesNotMatch(committed.app(), /class="navstage/);
});

test("behavior: staging a file POSTs git-add, refreshes the diff, and marks it viewed", async () => {
  const gc = { diffType: "unstaged", base: null, availableDiffTypes: ["uncommitted", "unstaged"] };
  let lastUrl = "", lastBody: Record<string, unknown> | null = null;
  const fetchImpl = async (url: string, opts?: { body?: string }) => {
    if (url.includes("/api/git-add")) {
      lastUrl = url; lastBody = JSON.parse(opts!.body!);
      return {
        ok: true, status: 200,
        json: async () => ({ ok: true, source: { title: "t", url: null, kind: "local" },
          files: parseUnifiedDiff(TWO_HUNK_DIFF).files, gitContext: gc }),
      };
    }
    throw new Error("no network in test");
  };
  const h = loadPage(fetchImpl);
  h.setData({ ...structuredClone(SAMPLE), capabilities: { rediff: true, stage: true }, gitContext: gc });
  h.render();
  await h.stageFile("a.ts");
  assert.equal(lastUrl, "/api/git-add");
  assert.ok(lastBody);
  assert.equal((lastBody as Record<string, unknown>).path, "a.ts");
  assert.equal((lastBody as Record<string, unknown>).staged, true);
  assert.ok(h.stagedFiles.has("a.ts"));
  // After a refresh the sidebar reflects the new diff and the control toggles to "unstage".
  assert.match(h.app(), />unstage</);
  // The file row shows a "staged" badge once staged.
  assert.match(h.app(), /class="staged-badge local-only"[^>]*>staged</);
});

test("no staged badge until a file is staged", () => {
  const gc = { diffType: "unstaged", base: null, availableDiffTypes: ["uncommitted", "unstaged"] };
  const h = loadPage();
  h.setData({ ...structuredClone(SAMPLE), capabilities: { rediff: true, stage: true }, gitContext: gc });
  h.render();
  assert.doesNotMatch(h.app(), /staged-badge/);
});

test("escapes < so an embedded token cannot break out of the script", () => {
  const html = renderPage('a"b</script>');
  assert.doesNotMatch(html, /const TOKEN = [^\n]*<\/script>/);
  assert.match(html, /\\u003c\/script>/);
});

const STACKED_PR = {
  source: {
    title: "PR #2: feature on top of base",
    url: "https://github.com/o/r/pull/2",
    kind: "github",
    pr: { baseRefName: "feature-base", headRefName: "feature-top", defaultBranch: "main", stacked: true },
  },
  files: [{ path: "a.ts", status: "modified", binary: false, hunks: [] }],
  capabilities: { rediff: false },
  gitContext: null,
  prScopeOptions: [
    { id: "layer", label: "Layer", description: "", enabled: true },
    { id: "full-stack", label: "Full stack", description: "", enabled: true },
  ],
};

test("behavior: stacked PR shows a Stacked label + Layer/Full-stack toggle, Layer active by default", () => {
  const h = loadPage();
  h.setData(structuredClone(STACKED_PR));
  h.render();
  const out = h.app();
  assert.match(out, /class="stacked-label"[^>]*>.*Stacked.*vs feature-base/s);
  assert.match(out, /<button class="active"[^>]*onclick="setPrScope\('layer'\)"/);
  assert.match(out, /onclick="setPrScope\('full-stack'\)"/);
  // Full-stack enabled (not disabled) since the scope option is enabled.
  assert.doesNotMatch(out, /disabled[^>]*onclick="setPrScope\('full-stack'\)"/);
  // No full-stack warning while on Layer.
  assert.doesNotMatch(out, /scope-warn/);
});

test("behavior: full-stack option is disabled when no local checkout", () => {
  const h = loadPage();
  const data = structuredClone(STACKED_PR);
  data.prScopeOptions = [
    { id: "layer", label: "Layer", description: "", enabled: true },
    { id: "full-stack", label: "Full stack", description: "", enabled: false },
  ];
  h.setData(data);
  h.render();
  assert.match(h.app(), /disabled[^>]*onclick="setPrScope\('full-stack'\)"/);
});

test("behavior: switching to full-stack swaps the diff and shows the comprehension-only warning", async () => {
  const fullStackPayload = {
    source: { ...STACKED_PR.source, title: "Full stack: feature-top vs origin/main" },
    files: [
      { path: "a.ts", status: "modified", binary: false, hunks: [] },
      { path: "base.ts", status: "added", binary: false, hunks: [] },
    ],
    prScopeOptions: STACKED_PR.prScopeOptions,
  };
  const fetchImpl = async (url: string) => {
    if (url.includes("/api/pr-scope")) {
      return { ok: true, status: 200, json: async () => ({ ok: true, ...fullStackPayload }) };
    }
    throw new Error("no network in test");
  };
  const h = loadPage(fetchImpl);
  h.setData(structuredClone(STACKED_PR));
  h.render();
  await h.setPrScope("full-stack");
  const out = h.app();
  assert.match(out, /<button class="active"[^>]*onclick="setPrScope\('full-stack'\)"/);
  assert.match(out, /class="scope-warn"[^>]*>.*comprehension only/s);
  // The full-stack diff's extra file is now in the list.
  assert.match(out, /base\.ts/);
});

test("no stacked controls for a non-stacked source", () => {
  const h = loadPage();
  const data = structuredClone(STACKED_PR);
  data.source.pr.stacked = false;
  h.setData(data);
  h.render();
  assert.doesNotMatch(h.app(), /stacked-label/);
  assert.doesNotMatch(h.app(), /setPrScope/);
});

test("renders a PR picker wired to /api/pr-list + /api/pr-switch only when prSwitch is available", () => {
  const html = renderPage("abc123");
  assert.match(html, /\/api\/pr-list/);
  assert.match(html, /\/api\/pr-switch/);
  assert.match(html, /async function ensurePrList\(\)/);
  assert.match(html, /async function switchPr\(url\)/);
  assert.match(html, /onchange="switchPr\(this\.value\)"/);
  assert.match(html, /DATA\.capabilities && DATA\.capabilities\.prSwitch/);
  // No picker is rendered for local sources (no prSwitch capability).
  const local = loadPage();
  local.setData({ ...structuredClone(SAMPLE), capabilities: { rediff: true, stage: true } });
  local.render();
  assert.doesNotMatch(local.app(), /class="pr-picker"/);
});

const PR_SOURCE = {
  source: { title: "PR #1: first", url: "https://github.com/o/r/pull/1", kind: "github", pr: { stacked: false } },
  files: [{ path: "a.ts", status: "modified", binary: false, hunks: [] }],
  capabilities: { rediff: false, stage: false, prSwitch: true },
  gitContext: null,
  prScopeOptions: null,
};

test("behavior: PR picker lists open PRs once /api/pr-list resolves", async () => {
  const fetchImpl = async (url: string) => {
    if (url.includes("/api/pr-list")) {
      return {
        ok: true, status: 200,
        json: async () => ({
          prs: [
            { number: 1, title: "first", author: "alice", baseRefName: "main", headRefName: "f1", url: "https://github.com/o/r/pull/1" },
            { number: 2, title: "second", author: "bob", baseRefName: "main", headRefName: "f2", url: "https://github.com/o/r/pull/2" },
          ],
        }),
      };
    }
    throw new Error("no network in test");
  };
  const h = loadPage(fetchImpl);
  h.setData(structuredClone(PR_SOURCE));
  h.render();
  // First paint shows the picker with the current PR as the lone option.
  assert.match(h.app(), /class="pr-picker"/);
  // ensurePrList fetches asynchronously; flush microtasks and the re-render lands.
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  const out = h.app();
  assert.match(out, /#1 first @alice/);
  assert.match(out, /#2 second @bob/);
});

test("behavior: switching PRs reloads the diff and clears + warns about open comments", async () => {
  const switched = {
    ok: true,
    source: { title: "PR #2: second", url: "https://github.com/o/r/pull/2", kind: "github", pr: { stacked: false } },
    files: [{ path: "z.ts", status: "modified", binary: false, hunks: [] }],
    prScopeOptions: null,
  };
  let switchBody: Record<string, unknown> | null = null;
  const fetchImpl = async (url: string, opts?: { body?: string }) => {
    if (url.includes("/api/pr-list")) return { ok: true, status: 200, json: async () => ({ prs: [] }) };
    if (url.includes("/api/pr-switch")) {
      switchBody = JSON.parse(opts!.body!);
      return { ok: true, status: 200, json: async () => switched };
    }
    throw new Error("no network in test");
  };
  const h = loadPage(fetchImpl);
  h.setData(structuredClone(PR_SOURCE));
  h.render();
  h.comments.set("R|a.ts|new|1|1", { file: "a.ts", side: "new", line: 1, endLine: 1, body: "hi" });
  await h.switchPr("https://github.com/o/r/pull/2");
  // POSTed the target url, reloaded the diff, and cleared the stale comment.
  assert.deepEqual(switchBody, { url: "https://github.com/o/r/pull/2" });
  assert.equal(h.comments.size, 0);
  assert.match(h.app(), /z\.ts/);
  assert.match(h.app(), /PR #2: second/);
});

test("behavior: switching to the PR already under review is a no-op", async () => {
  let calls = 0;
  const fetchImpl = async (url: string) => {
    if (url.includes("/api/pr-list")) return { ok: true, status: 200, json: async () => ({ prs: [] }) };
    if (url.includes("/api/pr-switch")) { calls++; return { ok: true, status: 200, json: async () => ({}) }; }
    throw new Error("no network in test");
  };
  const h = loadPage(fetchImpl);
  h.setData(structuredClone(PR_SOURCE));
  h.render();
  await h.switchPr("https://github.com/o/r/pull/1"); // same as current
  assert.equal(calls, 0);
});

test("behavior: draft summary + comments save to localStorage and restore on reload", () => {
  const store = makeLocalStorage();
  const h = loadPage(undefined, store);
  h.setData(structuredClone(SAMPLE));
  h.render();
  h.onSummaryInput("overall: looks good but check the edge cases");
  h.comments.set("R|a.ts|new|4|4", { file: "a.ts", side: "new", line: 4, endLine: 4, content: "new4", body: "rename this", label: "suggestion" });
  h.saveDraftNow();
  // A fresh page (same origin/store) restores both the summary and the comment.
  const h2 = loadPage(undefined, store);
  h2.setData(structuredClone(SAMPLE));
  h2.restoreDraft();
  h2.render();
  assert.equal(h2.summary(), "overall: looks good but check the edge cases");
  assert.equal(h2.comments.size, 1);
  const c = h2.comments.get("R|a.ts|new|4|4")!;
  assert.equal(c.body, "rename this");
  assert.equal(c.label, "suggestion");
});

test("behavior: drafts are cleared after submit so a reload starts clean", () => {
  const store = makeLocalStorage();
  const h = loadPage(undefined, store);
  h.setData(structuredClone(SAMPLE));
  h.render();
  h.onSummaryInput("draft notes");
  h.comments.set("R|a.ts|new|4|4", { file: "a.ts", side: "new", line: 4, endLine: 4, content: "new4", body: "fix", label: "issue" });
  h.saveDraftNow();
  h.clearDrafts();
  // Reload: nothing should be restored.
  const h2 = loadPage(undefined, store);
  h2.setData(structuredClone(SAMPLE));
  h2.restoreDraft();
  assert.equal(h2.summary(), undefined);
  assert.equal(h2.comments.size, 0);
});

test("behavior: drafts are scoped by diffType so different views don't clobber", () => {
  const store = makeLocalStorage();
  const gcUncommitted = { branchName: "main", diffType: "uncommitted", base: null, availableDiffTypes: ["uncommitted", "staged"] };
  const gcStaged = { branchName: "main", diffType: "staged", base: null, availableDiffTypes: ["uncommitted", "staged"] };
  const h = loadPage(undefined, store);
  h.setData({ ...structuredClone(SAMPLE), gitContext: gcUncommitted });
  h.render();
  h.onSummaryInput("uncommitted notes");
  h.saveDraftNow();
  // Same repo, different diffType: its own (empty) draft, not the uncommitted one.
  const h2 = loadPage(undefined, store);
  h2.setData({ ...structuredClone(SAMPLE), gitContext: gcStaged });
  h2.restoreDraft();
  assert.equal(h2.summary(), undefined);
});

function fakeImageFile(name: string, type = "image/png") {
  return { name, type, arrayBuffer: async () => new ArrayBuffer(8) };
}

test("renders image-attachment wiring (upload + paste/drop handlers + thumbnails)", () => {
  const html = renderPage("abc123");
  assert.match(html, /async function uploadImageFile\(file\)/);
  assert.match(html, /function onAttachPaste\(e\)/);
  assert.match(html, /function onAttachDrop\(e\)/);
  assert.match(html, /function thumbsHtml\(images, removeFn\)/);
  assert.match(html, /onpaste="onAttachPaste\(event\)"/);
  assert.match(html, /ondrop="onAttachDrop\(event\)"/);
  assert.match(html, /\/api\/upload\?filename=/);
  assert.match(html, /function imageSrc\(path\)\{ return "\/api\/image\?path="/);
});

test("behavior: uploading an image attaches a thumbnail and persists onto the saved comment", async () => {
  const fetchImpl = async (url: string) => {
    if (url.includes("/api/upload")) {
      return { ok: true, status: 200, json: async () => ({ path: "/tmp/up/x.png", ext: "png", originalName: "shot.png" }) };
    }
    throw new Error("no network in test");
  };
  const h = loadPage(fetchImpl);
  h.setData(payloadFor(TWO_HUNK_DIFF));
  h.render();
  const ridx = ridxOf(h.ld(), "new4");
  h.openEditor("a.ts", ridx, ridx);

  await h.uploadImageFile(fakeImageFile("shot.png"));
  const ed = h.editing()!;
  assert.equal(ed.images!.length, 1);
  assert.equal(ed.images![0].path, "/tmp/up/x.png");
  assert.equal(ed.images![0].name, "shot.png");
  // Thumbnail rendered in the editor's attach area (served via /api/image).
  assert.match(h.app(), /class="thumb"><img src="\/api\/image\?path=%2Ftmp%2Fup%2Fx\.png"/);

  // Save with no body text: an image alone is enough to persist the comment.
  h.save();
  let saved: Record<string, unknown> | undefined;
  for (const c of h.comments.values()) saved = c;
  assert.ok(saved, "comment persisted");
  const savedImgs = saved!.images as Array<{ path: string; name: string }>;
  assert.equal(savedImgs.length, 1);
  assert.equal(savedImgs[0].path, "/tmp/up/x.png");
  assert.equal(savedImgs[0].name, "shot.png");
  // Saved comment renders its thumbnail too.
  assert.match(h.app(), /class="cmt"[\s\S]*\/api\/image\?path=%2Ftmp%2Fup%2Fx\.png/);
});

test("behavior: removeEditImage drops a thumbnail and preserves it across editComment", async () => {
  const fetchImpl = async (url: string) => {
    if (url.includes("/api/upload")) {
      return { ok: true, status: 200, json: async () => ({ path: "/tmp/up/y.png", ext: "png", originalName: "y.png" }) };
    }
    throw new Error("no network in test");
  };
  const h = loadPage(fetchImpl);
  h.setData(payloadFor(TWO_HUNK_DIFF));
  h.render();
  const ridx = ridxOf(h.ld(), "new4");
  h.openEditor("a.ts", ridx, ridx);
  await h.uploadImageFile(fakeImageFile("y.png"));
  await h.uploadImageFile(fakeImageFile("y.png"));
  assert.equal(h.editing()!.images!.length, 2);
  h.removeEditImage(0);
  assert.equal(h.editing()!.images!.length, 1);
  h.save();

  // Re-open via editComment: the attached image is restored into the editor.
  let id = "";
  for (const k of h.comments.keys()) id = k;
  h.editComment(id);
  const ed = h.editing()!;
  assert.equal(ed.images!.length, 1);
  assert.equal(ed.images![0].path, "/tmp/up/y.png");
});
