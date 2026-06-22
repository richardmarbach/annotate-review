export function renderPage(token: string): string {
  // Safe to embed inside an inline <script>: escape `<` so a stray </script> can't break out.
  const tokenLiteral = JSON.stringify(token).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>annotate-review</title>
<style>
  :root {
    --bg: #0d1117; --panel: #161b22; --panel2: #1c2330; --border: #30363d;
    --text: #e6edf3; --muted: #8b949e; --accent: #58a6ff;
    --add-bg: #12261e; --add-fg: #3fb950; --add-gutter: #1b3326;
    --del-bg: #2a1518; --del-fg: #f85149; --del-gutter: #3c1a1d;
    --warn: #d29922; --sel: rgba(88,166,255,.20); --shadow: rgba(0,0,0,.4);
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text);
    font: 13px/1.5 ui-sans-serif, system-ui, -apple-system, sans-serif; }
  body.dragging { user-select: none; cursor: ns-resize; }
  code, .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  header { position: sticky; top: 0; z-index: 20; background: var(--panel);
    border-bottom: 1px solid var(--border); padding: 10px 16px;
    display: flex; align-items: center; gap: 12px; }
  header .title { font-weight: 600; flex: 1; min-width: 0; overflow: hidden;
    text-overflow: ellipsis; white-space: nowrap; }
  header .meta { color: var(--muted); font-size: 12px; }
  header a { color: var(--accent); text-decoration: none; }
  button { font: inherit; cursor: pointer; border-radius: 6px; padding: 6px 12px;
    border: 1px solid var(--border); background: var(--panel2); color: var(--text); }
  button:hover { border-color: var(--accent); }
  button.primary { background: #238636; border-color: #2ea043; color: #fff; }
  button.primary:hover { background: #2ea043; }
  button.ghost { background: transparent; }
  .layout { display: flex; align-items: flex-start; }
  nav { position: sticky; top: 53px; align-self: flex-start; width: 240px;
    flex: none; max-height: calc(100vh - 53px); overflow: auto;
    border-right: 1px solid var(--border); padding: 8px; }
  nav .navfile { display: flex; gap: 6px; padding: 5px 8px; border-radius: 6px;
    cursor: pointer; color: var(--text); align-items: baseline; }
  nav .navfile:hover { background: var(--panel2); }
  nav .navfile .p { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis;
    white-space: nowrap; direction: rtl; text-align: left; }
  nav .navfile .n { font-size: 11px; }
  main { flex: 1; min-width: 0; padding: 16px; }
  .hint { color: var(--muted); font-size: 12px; margin: -4px 0 12px 2px; }
  .summary { background: var(--panel); border: 1px solid var(--border);
    border-radius: 8px; padding: 12px; margin-bottom: 16px; }
  .summary label { display: block; color: var(--muted); margin-bottom: 6px; font-size: 12px; }
  textarea { width: 100%; background: var(--bg); color: var(--text);
    border: 1px solid var(--border); border-radius: 6px; padding: 8px;
    font-family: ui-monospace, monospace; font-size: 12px; resize: vertical; }
  .file { border: 1px solid var(--border); border-radius: 8px; margin-bottom: 16px;
    overflow: hidden; background: var(--panel); }
  .file-head { display: flex; align-items: center; gap: 10px; padding: 8px 12px;
    background: var(--panel2); border-bottom: 1px solid var(--border);
    position: sticky; top: 53px; z-index: 10; }
  .file-head .path { font-weight: 600; flex: 1; min-width: 0; overflow: hidden;
    text-overflow: ellipsis; white-space: nowrap; }
  .file-head .status { font-size: 11px; color: var(--muted); }
  .add { color: var(--add-fg); } .del { color: var(--del-fg); } .mut { color: var(--muted); }
  table { width: 100%; border-collapse: collapse; }
  tr.line td { padding: 0; }
  tr.line:hover td.content { background: rgba(88,166,255,.08); }
  td.gutter { width: 1%; white-space: nowrap; text-align: right; padding: 0 8px;
    color: var(--muted); user-select: none; font-family: ui-monospace, monospace;
    font-size: 12px; border-right: 1px solid var(--border); }
  td.content { padding: 0 10px; white-space: pre-wrap; word-break: break-word;
    font-family: ui-monospace, monospace; font-size: 12.5px; cursor: pointer; scroll-margin-top: 96px; }
  tr.add td.content { background: var(--add-bg); }
  tr.add td.gutter { background: var(--add-gutter); }
  tr.del td.content { background: var(--del-bg); }
  tr.del td.gutter { background: var(--del-gutter); }
  tr.hunk td { background: #10243e; color: var(--accent); padding: 3px 10px;
    font-family: ui-monospace, monospace; font-size: 12px; }
  table.split { table-layout: fixed; }
  table.split td.content { width: 50%; }
  table.split td.content.del { background: var(--del-bg); }
  table.split td.gutter.del { background: var(--del-gutter); }
  table.split td.content.add { background: var(--add-bg); }
  table.split td.gutter.add { background: var(--add-gutter); }
  table.split td.empty { background: rgba(255,255,255,.015); }
  table.split td.gutter.right { border-left: 1px solid var(--border); }
  table.split td.content.in-comment { box-shadow: inset 3px 0 0 var(--warn); }
  tr.line.selecting td.content { background: var(--sel) !important; }
  tr.line.selecting td.gutter { background: rgba(88,166,255,.12); }
  table.split td.content.selecting { background: var(--sel) !important; }
  tr.line.in-comment td.content { box-shadow: inset 3px 0 0 var(--warn); }
  .comment-cell { padding: 8px 10px 10px 10px; background: var(--panel2);
    border-top: 1px dashed var(--border); }
  .cmt { background: var(--bg); border: 1px solid var(--border); border-left: 3px solid var(--warn);
    border-radius: 6px; padding: 8px 10px; margin-bottom: 8px; }
  .cmt .loc { font-size: 11px; color: var(--accent); margin-bottom: 4px;
    display: flex; align-items: center; gap: 8px; }
  .cmt .body { white-space: pre-wrap; }
  .cmt .row { display: flex; gap: 8px; margin-top: 6px; }
  .cmt .row button { padding: 2px 8px; font-size: 12px; }
  .tag { font-size: 10px; text-transform: uppercase; letter-spacing: .04em;
    padding: 1px 6px; border-radius: 999px; border: 1px solid var(--border);
    color: var(--text); background: var(--panel2); }
  .tag.praise { color: var(--add-fg); border-color: var(--add-fg); }
  .tag.nitpick { color: var(--muted); }
  .tag.suggestion { color: var(--accent); border-color: var(--accent); }
  .tag.issue { color: var(--del-fg); border-color: var(--del-fg); }
  .tag.question { color: var(--warn); border-color: var(--warn); }
  .tag.todo { color: var(--warn); }
  .sug { margin-top: 6px; border: 1px solid var(--add-gutter); border-left: 3px solid var(--add-fg);
    border-radius: 6px; background: var(--add-bg); padding: 6px 8px; }
  .sug .sug-h { font-size: 10px; text-transform: uppercase; letter-spacing: .04em;
    color: var(--add-fg); margin-bottom: 3px; }
  .sug pre { margin: 0; white-space: pre-wrap; word-break: break-word;
    font-family: ui-monospace, monospace; font-size: 12px; }
  select { font: inherit; background: var(--bg); color: var(--text);
    border: 1px solid var(--border); border-radius: 6px; padding: 4px 6px; }
  select.pr-picker { max-width: 320px; }
  .editor .loc { font-size: 11px; color: var(--accent); margin-bottom: 4px; }
  .editor .fields { display: flex; flex-direction: column; gap: 6px; }
  .editor .toolbar { display: flex; gap: 8px; align-items: center; margin-bottom: 4px; }
  .editor .toolbar label { font-size: 11px; color: var(--muted); }
  .editor .row { display: flex; gap: 8px; margin-top: 6px; justify-content: flex-end; }
  .attach { margin-top: 6px; border: 1px dashed var(--border); border-radius: 6px;
    padding: 6px 8px; transition: border-color .12s, background .12s; }
  .attach.dragover { border-color: var(--accent); background: var(--add-bg); }
  .attach .attach-hint { font-size: 11px; color: var(--muted); }
  .thumbs { display: flex; flex-wrap: wrap; gap: 6px; }
  .thumbs:not(:empty) { margin-bottom: 6px; }
  .thumb { position: relative; display: inline-block; }
  .thumb img { width: 48px; height: 48px; object-fit: cover; border-radius: 4px;
    border: 1px solid var(--border); display: block; }
  .thumb .rm { position: absolute; top: -6px; right: -6px; width: 16px; height: 16px;
    border-radius: 999px; border: 1px solid var(--border); background: var(--panel2);
    color: var(--text); font-size: 11px; line-height: 1; padding: 0; cursor: pointer; }
  .cmt .thumbs { margin-top: 6px; }
  .empty { color: var(--muted); padding: 40px; text-align: center; }
  .done { max-width: 520px; margin: 80px auto; text-align: center; }
  .done h2 { color: var(--add-fg); }
  .pill { font-size: 11px; padding: 1px 7px; border-radius: 999px;
    border: 1px solid var(--border); color: var(--muted); }
  .binary { padding: 12px; color: var(--muted); }
  .collapsed { padding: 12px; color: var(--muted); font-size: 12px; }
  .imgdiff { padding: 12px; }
  .imgdiff-toolbar { display: flex; align-items: center; gap: 14px; margin-bottom: 10px; flex-wrap: wrap; }
  .imgdiff figcaption { font-size: 10px; color: var(--muted); margin-bottom: 4px;
    text-transform: uppercase; letter-spacing: .04em; }
  .imgcheck { background-color: #161d27;
    background-image: linear-gradient(45deg,#222c3a 25%,transparent 25%),
      linear-gradient(-45deg,#222c3a 25%,transparent 25%),
      linear-gradient(45deg,transparent 75%,#222c3a 75%),
      linear-gradient(-45deg,transparent 75%,#222c3a 75%);
    background-size: 16px 16px; background-position: 0 0,0 8px,8px -8px,-8px 0; }
  .imgdiff img { max-width: 100%; height: auto; display: block;
    border: 1px solid var(--border); border-radius: 4px; }
  .imgdiff-side { display: flex; gap: 16px; flex-wrap: wrap; align-items: flex-start; }
  .imgdiff-side figure { margin: 0; flex: 1 1 280px; min-width: 0; }
  .imgdiff-single figure { margin: 0; max-width: 560px; }
  .imgslider { --pos: 50%; position: relative; max-width: 640px;
    user-select: none; touch-action: none; cursor: ew-resize; }
  .imgslider img { width: 100%; }
  .imgslider-old { display: block; position: relative; }
  .imgslider-new { position: absolute; top: 0; left: 0; width: 100%; height: 100%;
    object-fit: contain; object-position: top left;
    clip-path: inset(0 calc(100% - var(--pos)) 0 0); }
  .imgslider-handle { position: absolute; top: 0; bottom: 0; left: var(--pos);
    width: 0; border-left: 2px solid var(--accent); transform: translateX(-1px);
    pointer-events: none; }
  .imgslider-handle::after { content: ""; position: absolute; top: 50%; left: 0;
    width: 22px; height: 22px; transform: translate(-50%,-50%); border-radius: 999px;
    background: var(--accent); border: 2px solid #0d1117; box-shadow: 0 0 0 1px var(--border); }
  .imgslider-lab { position: absolute; top: 6px; font-size: 10px; padding: 1px 6px;
    border-radius: 4px; background: rgba(0,0,0,.6); color: #fff;
    text-transform: uppercase; letter-spacing: .04em; pointer-events: none; }
  .imgslider-lab.lab-new { left: 6px; } .imgslider-lab.lab-old { right: 6px; }
  .imgoverlay { position: relative; max-width: 640px; }
  .imgoverlay img { width: 100%; }
  .imgoverlay-top { position: absolute; top: 0; left: 0; width: 100%; height: 100%;
    object-fit: contain; object-position: top left; }
  .imgoverlay-ctl { display: flex; align-items: center; gap: 8px; margin-top: 8px;
    font-size: 11px; color: var(--muted); }
  .imgoverlay-ctl input[type=range] { flex: 1; max-width: 260px; }
  tr.expand td { background: #0f1722; color: var(--accent); padding: 3px 10px; cursor: pointer;
    font-family: ui-monospace, monospace; font-size: 12px; text-align: center; user-select: none; }
  tr.expand:hover td { background: #13202f; }
  .viewed-toggle, .hide-viewed, .ws-toggle { display: inline-flex; align-items: center; gap: 4px; font-size: 11px;
    color: var(--muted); cursor: pointer; user-select: none; }
  .viewmode { display: inline-flex; gap: 0; border: 1px solid var(--border); border-radius: 6px;
    overflow: hidden; }
  .viewmode button { border: none; border-radius: 0; padding: 4px 10px; font-size: 11px;
    background: var(--panel2); color: var(--muted); }
  .viewmode button:hover { border: none; color: var(--text); }
  .viewmode button.active { background: var(--accent); color: #0d1117; }
  nav .navfile .navchk { flex: none; cursor: pointer; }
  nav .navfile .navstage { flex: none; margin-left: 4px; font-size: 10px; padding: 1px 6px;
    border: 1px solid var(--border); border-radius: 4px; background: var(--panel2); color: var(--muted); }
  nav .navfile .navstage:hover { color: var(--text); }
  nav .navfile .navstage:disabled { opacity: .5; cursor: default; }
  .staged-badge { flex: none; font-size: 10px; padding: 1px 6px; border-radius: 4px;
    background: rgba(63,185,80,.15); color: var(--accent); border: 1px solid rgba(63,185,80,.4);
    text-transform: uppercase; letter-spacing: .04em; }
  nav .navfile .staged-badge { margin-left: 4px; }
  .stacked-label { display: inline-flex; align-items: center; gap: 5px; font-size: 11px;
    color: var(--muted); padding: 2px 8px; border: 1px solid var(--border); border-radius: 6px;
    background: rgba(56,139,253,.1); }
  .stacked-label .tag { text-transform: uppercase; letter-spacing: .04em; font-weight: 600;
    color: var(--accent); font-size: 10px; }
  .viewmode button:disabled { opacity: .5; cursor: not-allowed; }
  .scope-warn { margin: 8px 0; padding: 7px 10px; font-size: 12px; border-radius: 6px;
    background: rgba(210,153,34,.12); border: 1px solid rgba(210,153,34,.4); color: var(--text); }
  nav .navfile.viewed .p, .file.viewed .file-head .path { text-decoration: line-through; opacity: .6; }
  /* Local-only controls (diff switch, whitespace, stage) hide for read-only
     PR/MR sources, which cannot recompute diffs server-side. */
  body.no-rediff .local-only { display: none !important; }
</style>
</head>
<body>
<div id="app"><div class="empty">Loading review…</div></div>
<script>
const TOKEN = ${tokenLiteral};
const api = (path, opts={}) => fetch(path, {
  ...opts, headers: { "x-review-token": TOKEN, "content-type": "application/json", ...(opts.headers||{}) }
});
const esc = (s) => (s==null?"":String(s)).replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const comments = new Map(); // id -> {file, side, line, endLine, content, body, label?, suggestion?, lo?, hi?, fileLevel?}
const viewedFiles = new Set(); // file paths the reviewer has marked as viewed
function toggleViewed(path){ if(viewedFiles.has(path)) viewedFiles.delete(path); else viewedFiles.add(path); render(); }
function toggleViewedIdx(i){ const f = DATA.files[i]; if(f) toggleViewed(f.path); }
let hideViewedFiles = false;   // when true, viewed files are filtered out of the nav + diff list
function toggleHideViewed(){ hideViewedFiles = !hideViewedFiles; render(); }
const stagedFiles = new Set(); // optimistic client tracking of files staged via the UI
let staging = null;            // path currently being staged/unstaged (disables controls)
// git add only makes sense for diff types that still have a working-tree side.
const STAGEABLE_DIFF_TYPES = ["uncommitted", "unstaged"];
function canStage(){
  const gc = DATA && DATA.gitContext;
  return !!(DATA && DATA.capabilities && DATA.capabilities.stage && gc
    && STAGEABLE_DIFF_TYPES.indexOf(gc.diffType) >= 0);
}
async function stageFile(path){
  if(window.__done || staging || !canStage() || !path) return;
  const staged = !stagedFiles.has(path); // toggle: stage if not already, else unstage
  staging = path; render();
  try {
    const res = await api("/api/git-add", { method:"POST", body: JSON.stringify({ path, staged }) });
    if(!res.ok){
      let msg = "Failed to "+(staged?"stage":"unstage")+" ("+res.status+")";
      try { const e = await res.json(); if(e && e.error) msg = e.error; } catch(_e){}
      staging = null; render(); alert(msg); return;
    }
    const d = await res.json();
    if(d && d.files){ DATA.source = d.source; DATA.files = d.files; DATA.gitContext = d.gitContext; }
    if(staged){ stagedFiles.add(path); viewedFiles.add(path); } // staging marks the file viewed
    else stagedFiles.delete(path);
  } catch(e){ staging = null; render(); alert("Failed to stage: "+(e && e.message ? e.message : e)); return; }
  staging = null; render();
}
function stageFileIdx(i){ const f = DATA && DATA.files[i]; if(f) stageFile(f.path); }
const LABELS = ["praise","nitpick","suggestion","issue","question","todo"];
const DIFF_LABELS = { uncommitted:"Uncommitted", staged:"Staged", unstaged:"Unstaged", "last-commit":"Last commit", branch:"Branch" };
let DATA = null;
let switching = false;
let hideWhitespace = false; // re-run diffs ignoring whitespace-only changes
const VIEW_MODE_KEY = "annotate-review:viewMode";
function lsGet(k){ try { return window.localStorage.getItem(k); } catch(e){ return null; } }
function lsSet(k,v){ try { window.localStorage.setItem(k,v); } catch(e){} }
let viewMode = (lsGet(VIEW_MODE_KEY)==="split") ? "split" : "unified"; // "unified" | "split" — persisted client-side render mode
function setViewMode(m){ if(m!=="split" && m!=="unified") return; if(viewMode===m) return; viewMode = m; lsSet(VIEW_MODE_KEY, m); render(); }
// --- Draft auto-save: persist in-progress summary + comments to localStorage,
// keyed by repo + diffType, so a reload/crash doesn't lose work. Restored on
// load(); cleared on submit/approve/cancel. -------------------------------
const DRAFT_PREFIX = "annotate-review:draft:";
const writtenDraftKeys = new Set(); // keys we've written this session (clearable without LS enumeration)
let draftTimer = null;
function draftKey(){
  if(!DATA) return null;
  const s = DATA.source || {};
  const gc = DATA.gitContext || {};
  const repo = s.url || (gc && gc.branchName) || s.title || "review";
  const scope = (gc && gc.diffType) || s.kind || "diff";
  return DRAFT_PREFIX + repo + "::" + scope;
}
function saveDraft(){
  const k = draftKey(); if(!k) return;
  try {
    const summary = window.__summary || "";
    const entries = [...comments.entries()];
    if(summary || entries.length){
      lsSet(k, JSON.stringify({ summary, comments: entries }));
      writtenDraftKeys.add(k);
    } else {
      try { window.localStorage.removeItem(k); } catch(_e){}
      writtenDraftKeys.delete(k);
    }
  } catch(_e){}
}
function scheduleDraftSave(){
  try { clearTimeout(draftTimer); } catch(_e){}
  draftTimer = setTimeout(saveDraft, 400);
}
function restoreDraft(){
  const k = draftKey(); if(!k) return;
  const raw = lsGet(k); if(!raw) return;
  try {
    const d = JSON.parse(raw);
    if(d && typeof d.summary === "string" && !window.__summary) window.__summary = d.summary;
    if(d && Array.isArray(d.comments)){
      for(const pair of d.comments){
        const id = pair && pair[0], c = pair && pair[1];
        if(id && c && !comments.has(id)) comments.set(id, c);
      }
    }
    writtenDraftKeys.add(k);
  } catch(_e){}
}
function clearDrafts(){
  for(const k of writtenDraftKeys){ try { window.localStorage.removeItem(k); } catch(_e){} }
  writtenDraftKeys.clear();
  const k = draftKey(); if(k){ try { window.localStorage.removeItem(k); } catch(_e){} }
}
function onSummaryInput(v){ window.__summary = v; scheduleDraftSave(); }
function toggleWhitespace(){
  hideWhitespace = !hideWhitespace;
  const gc = DATA.gitContext;
  return switchDiff(gc ? gc.diffType : "uncommitted", gc ? (gc.base || undefined) : undefined, true);
}
let prScope = "layer";        // "layer" | "full-stack" — stacked PR/MR diff scope (default Layer)
async function setPrScope(scope){
  if(window.__done || switching || scope===prScope) return;
  const opt = (DATA.prScopeOptions||[]).find(o => o.id===scope);
  if(opt && !opt.enabled) return;
  switching = true; render();
  try {
    const res = await api("/api/pr-scope", { method:"POST", body: JSON.stringify({ scope }) });
    if(!res.ok){
      let msg = "Failed to switch scope ("+res.status+")";
      try { const e = await res.json(); if(e && e.error) msg = e.error; } catch(_e){}
      switching = false; render(); alert(msg); return;
    }
    const d = await res.json();
    DATA.source = d.source;
    DATA.files = d.files;
    if(d.prScopeOptions) DATA.prScopeOptions = d.prScopeOptions;
    prScope = scope;
  } catch(e){
    switching = false; render(); alert("Failed to switch scope: "+(e && e.message ? e.message : e)); return;
  }
  switching = false;
  window.__editing = null;
  const present = new Set(DATA.files.map(f => f.path));
  const missing = [];
  for(const c of comments.values()){ if(!present.has(c.file) && missing.indexOf(c.file)<0) missing.push(c.file); }
  render();
  if(missing.length){
    alert(missing.length+" comment"+(missing.length===1?"":"s")+" reference "+(missing.length===1?"a file":"files")
      + " not in this view and "+(missing.length===1?"is":"are")+" hidden until you switch back:\\n"+missing.join("\\n"));
  }
}
let prList = null;         // [{number,title,author,baseRefName,headRefName,url}] for the PR picker
let prListLoading = false;
// Lazily fetch the repo's open PRs/MRs the first time the picker needs them
// (mirrors plannotator's PRSelector fetching on open). Re-renders when ready.
async function ensurePrList(){
  if(prList || prListLoading) return;
  prListLoading = true;
  try { const res = await api("/api/pr-list"); if(res.ok){ const d = await res.json(); prList = (d && d.prs) || []; } }
  catch(_e){}
  prListLoading = false;
  render();
}
// Switch the review to a different PR/MR in place. Re-fetches the diff/metadata
// via /api/pr-switch, resets PR-scoped state, and clears+warns about open
// comments (their anchors no longer apply to the new diff).
async function switchPr(url){
  if(window.__done || switching || !url) return;
  if(DATA.source && DATA.source.url === url) return; // already on this PR/MR
  switching = true; render();
  try {
    const res = await api("/api/pr-switch", { method:"POST", body: JSON.stringify({ url }) });
    if(!res.ok){
      let msg = "Failed to switch PR ("+res.status+")";
      try { const e = await res.json(); if(e && e.error) msg = e.error; } catch(_e){}
      switching = false; render(); alert(msg); return;
    }
    const d = await res.json();
    DATA.source = d.source;
    DATA.files = d.files;
    if(d.prScopeOptions !== undefined) DATA.prScopeOptions = d.prScopeOptions;
  } catch(e){
    switching = false; render(); alert("Failed to switch PR: "+(e && e.message ? e.message : e)); return;
  }
  switching = false;
  window.__editing = null;
  // The new PR is a fresh context: reset scope, drop the picker cache, and
  // clear per-file expansion caches keyed by the old diff.
  prScope = "layer";
  prList = null;
  expandedGaps.clear(); fileLinesCache.clear();
  const had = comments.size;
  comments.clear();
  render();
  if(had){
    alert(had+" open comment"+(had===1?"":"s")+" "+(had===1?"was":"were")
      + " cleared because you switched to a different PR.");
  }
}
let gitInfo = null;        // { commits:[], branches:[] } for the base picker
let gitInfoLoading = false;
const fileLinesCache = new Map(); // file path -> new-side full text split into lines
const expandedGaps = new Map();   // file path -> Set of expanded gap keys ("top" | "g<i>" | "bottom")

// Build an "expand context" affordance row for a gap. "to" is the last new-side
// line to reveal, or "eof" to reveal through end of file. "offset" is the
// constant (oldLine - newLine) within the unchanged gap. "key" identifies the
// gap so it survives re-renders (the lines are spliced via the render model so
// they become first-class, selectable/commentable rows).
function expandRow(file, key, from, to, offset){
  const label = (to==="eof")
    ? "\u22ef expand to end of file \u22ef"
    : ("\u22ef expand "+(to-from+1)+" line"+((to-from+1)===1?"":"s")+" \u22ef");
  return '<tr class="expand" data-file="'+esc(file)+'" data-from="'+from+'" data-to="'+to+'" data-offset="'+offset+'" data-gap="'+esc(key)+'" onclick="expandGap(this)">'
    + '<td colspan="3">'+esc(label)+'</td></tr>';
}

async function fetchFileLines(file){
  if(fileLinesCache.has(file)) return fileLinesCache.get(file);
  const res = await api("/api/file-content?path="+encodeURIComponent(file)+"&side=new");
  if(!res.ok){ let m="HTTP "+res.status; try{ const e=await res.json(); if(e&&e.error)m=e.error; }catch(_e){} throw new Error(m); }
  const d = await res.json();
  const arr = String(d.content||"").split("\\n");
  if(arr.length && arr[arr.length-1]==="") arr.pop(); // drop the trailing newline's empty element
  fileLinesCache.set(file, arr);
  return arr;
}

// Mark a gap expanded and re-render: render then splices its context lines in as
// real rows (with ridx), so they're selectable/commentable like any other line.
async function expandGap(row){
  if(row.dataset.loading) return;
  row.dataset.loading = "1";
  const file = row.dataset.file, key = row.dataset.gap;
  try { await fetchFileLines(file); }
  catch(e){ delete row.dataset.loading; alert("Could not expand: "+(e&&e.message?e.message:e)); return; }
  if(!expandedGaps.has(file)) expandedGaps.set(file, new Set());
  expandedGaps.get(file).add(key);
  render();
}

// Build a file's diff table. Hunk lines and any expanded-gap context lines are
// emitted as one contiguous, sequentially-indexed (ridx) row list — so expanded
// lines participate in selection/anchoring identically. Comments are re-anchored
// by line number against the current rows (covered + placement), which keeps
// them correct even as expansion shifts ridx.
function buildFileTable(f){
  const file = f.path;
  const items = [];
  let ridx = 0;
  const gapOpen = (key) => expandedGaps.has(file) && expandedGaps.get(file).has(key) && fileLinesCache.has(file);
  const reg = (oldLine, newLine, content) => { window.__ld[file+"::"+ridx] = {oldLine, newLine, content}; };
  const emitContext = (from, to, offset) => {
    const lines = fileLinesCache.get(file) || [];
    const end = to==="eof" ? lines.length : to;
    for(let n=from; n<=end; n++){
      const oldLine = n + offset;
      const content = lines[n-1]!=null ? lines[n-1] : "";
      reg(oldLine, n, content);
      items.push({ t:"line", kind:"context", oldLine, newLine:n, content, ridx, expanded:true });
      ridx++;
    }
  };
  f.hunks.forEach((h, hi) => {
    let gap = null, key = null;
    if(hi===0){ if(h.newStart>1){ gap={from:1,to:h.newStart-1,offset:h.oldStart-h.newStart}; key="top"; } }
    else {
      const ph=f.hunks[hi-1]; const pNew=ph.newStart+ph.newCount-1; const pOld=ph.oldStart+ph.oldCount-1;
      if(h.newStart>pNew+1){ gap={from:pNew+1,to:h.newStart-1,offset:pOld-pNew}; key="g"+hi; }
    }
    if(gap){
      if(gapOpen(key)) emitContext(gap.from, gap.to, gap.offset);
      else items.push({ t:"expand", key, from:gap.from, to:gap.to, offset:gap.offset });
    }
    items.push({ t:"hunk", header:h.header });
    h.lines.forEach(l => { reg(l.oldLine, l.newLine, l.content); items.push({ t:"line", kind:l.kind, oldLine:l.oldLine, newLine:l.newLine, content:l.content, ridx }); ridx++; });
  });
  if(f.hunks.length){
    const lh=f.hunks[f.hunks.length-1]; const lNew=lh.newStart+lh.newCount-1; const lOld=lh.oldStart+lh.oldCount-1;
    const offset=lOld-lNew;
    if(gapOpen("bottom")) emitContext(lNew+1, "eof", offset);
    else items.push({ t:"expand", key:"bottom", from:lNew+1, to:"eof", offset });
  }

  // Re-anchor this file's comments by line number against the current rows.
  const newMap={}, oldMap={};
  for(const it of items){ if(it.t!=="line") continue; if(typeof it.newLine==="number") newMap[it.newLine]=it.ridx; if(typeof it.oldLine==="number") oldMap[it.oldLine]=it.ridx; }
  const covered = new Set();
  for(const c of comments.values()){
    if(c.fileLevel || c.file!==file) continue;
    const map = c.side==="old" ? oldMap : newMap;
    c.lo = map[c.line]; c.hi = map[c.endLine];
    for(const it of items){ if(it.t!=="line") continue; const v = c.side==="old"?it.oldLine:it.newLine; if(typeof v==="number" && v>=c.line && v<=c.endLine) covered.add(it.ridx); }
  }

  return viewMode==="split"
    ? renderSplitTable(file, items, covered)
    : renderUnifiedTable(file, items, covered);
}

function renderUnifiedTable(file, items, covered){
  let html = '<table>';
  for(const it of items){
    if(it.t==="hunk"){ html += '<tr class="hunk"><td colspan="3">'+esc(it.header)+'</td></tr>'; continue; }
    if(it.t==="expand"){ html += expandRow(file, it.key, it.from, it.to, it.offset); continue; }
    const cls = it.kind==="add"?"add":it.kind==="del"?"del":"ctx";
    const sign = it.kind==="add"?"+":it.kind==="del"?"-":" ";
    const inc = covered.has(it.ridx) ? " in-comment" : "";
    const exp = it.expanded ? " expanded" : "";
    html += '<tr class="line '+cls+inc+exp+'" data-file="'+esc(file)+'" data-ridx="'+it.ridx+'">'
      + '<td class="gutter">'+(it.oldLine||"")+'</td>'
      + '<td class="gutter">'+(it.newLine||"")+'</td>'
      + '<td class="content">'+esc(sign+" "+it.content)+'</td></tr>';
    html += '<tr class="cmtrow"><td colspan="3" style="padding:0">'
      + renderCell(cellComments(file, it.ridx), editingMatches(file, it.ridx), file, it.ridx)
      + '</td></tr>';
  }
  html += '</table>';
  return html;
}

// Side-by-side renderer. Reuses the same item model as unified: context lines
// occupy both columns; a run of del/add lines is paired old-left / new-right,
// padding the shorter side with blank cells. Each side carries its own
// data-ridx/data-file so anchoring stays per-side (commenting wiring lands in a
// later task; existing comments still render here by ridx).
function renderSplitTable(file, items, covered){
  let html = '<table class="split">';
  let dels = [], adds = [];
  const sideCell = (it, side) => {
    if(!it) return '<td class="gutter empty"></td><td class="content empty"></td>';
    const line = side==="old" ? it.oldLine : it.newLine;
    const kind = side==="old" ? (it.kind==="del"?"del":"ctx") : (it.kind==="add"?"add":"ctx");
    const inc = covered.has(it.ridx) ? " in-comment" : "";
    const rightCls = side==="new" ? " right" : "";
    return '<td class="gutter '+kind+rightCls+'">'+(line||"")+'</td>'
      + '<td class="content '+kind+inc+'" data-file="'+esc(file)+'" data-ridx="'+it.ridx+'">'+esc(it.content)+'</td>';
  };
  const cmtFor = (it) => it
    ? ('<tr class="cmtrow"><td colspan="4" style="padding:0">'
        + renderCell(cellComments(file, it.ridx), editingMatches(file, it.ridx), file, it.ridx)
        + '</td></tr>')
    : "";
  const flush = () => {
    const n = Math.max(dels.length, adds.length);
    for(let i=0;i<n;i++){
      const L = dels[i], R = adds[i];
      html += '<tr class="line split">'+sideCell(L,"old")+sideCell(R,"new")+'</tr>';
      html += cmtFor(L) + (R && (!L || R.ridx!==L.ridx) ? cmtFor(R) : "");
    }
    dels = []; adds = [];
  };
  for(const it of items){
    if(it.t==="hunk"){ flush(); html += '<tr class="hunk"><td colspan="4">'+esc(it.header)+'</td></tr>'; continue; }
    if(it.t==="expand"){ flush(); html += expandRow(file, it.key, it.from, it.to, it.offset).replace('colspan="3"','colspan="4"'); continue; }
    if(it.kind==="del"){ dels.push(it); continue; }
    if(it.kind==="add"){ adds.push(it); continue; }
    flush();
    html += '<tr class="line split ctx">'+sideCell(it,"old")+sideCell(it,"new")+'</tr>';
    html += cmtFor(it);
  }
  flush();
  html += '</table>';
  return html;
}
let drag = null;           // {file, start, end} during a drag-select

function resolveAnchorJS(lines){
  if(!lines.length) return {side:"new", line:0, endLine:0, content:""};
  const hasNew = lines.some(l => typeof l.newLine === "number");
  const side = hasNew ? "new" : "old";
  const nums = [];
  for(const l of lines){ const n = side==="new"?l.newLine:l.oldLine; if(typeof n==="number") nums.push(n); }
  return { side, line: nums.length?Math.min(...nums):0, endLine: nums.length?Math.max(...nums):0,
    content: lines.map(l=>l.content).join("\\n") };
}
function lineSideAndNo(l){ return l.kind==="del" ? {side:"old", line:l.oldLine||0} : {side:"new", line:l.newLine||0}; }
function counts(file){ let a=0,d=0; for(const h of file.hunks) for(const l of h.lines){ if(l.kind==="add")a++; else if(l.kind==="del")d++; } return {a,d}; }

// ---- image diffing (binary image files) ----
const IMG_EXT = ["png","jpg","jpeg","gif","webp","bmp","ico","tiff","tif","avif"];
function isImageFile(f){
  const p = String(f.newPath||f.path||f.oldPath||"").toLowerCase();
  const dot = p.lastIndexOf("."); if(dot<0) return false;
  return IMG_EXT.indexOf(p.slice(dot+1))>=0;
}
function canImageDiff(){ return !!(DATA && DATA.capabilities && DATA.capabilities.fileImage); }
const imgModes = new Map();   // file path -> "side" | "slider" | "overlay"
const imgOpacity = new Map(); // file path -> 0..100 (overlay top opacity)
function imgMode(p){ return imgModes.get(p) || "side"; }
function setImgModeIdx(i, m){ const f = DATA && DATA.files[i]; if(f){ imgModes.set(f.path, m); render(); } }
function imgUrl(path, side){
  return "/api/file-image?path="+encodeURIComponent(path)+"&side="+side+"&t="+encodeURIComponent(TOKEN);
}
function imgModeBtns(i, mode){
  const b = (m, lbl) => '<button class="'+(mode===m?'active':'')+'" onclick="setImgModeIdx('+i+',\\''+m+'\\')">'+lbl+'</button>';
  return '<span class="viewmode" title="Image diff mode">'+b("side","Side by side")+b("slider","Slider")+b("overlay","Overlay")+'</span>';
}
function buildImageDiff(f, i){
  const hasOld = f.status!=="added";
  const hasNew = f.status!=="deleted";
  const oldSrc = imgUrl(f.oldPath||f.path, "old");
  const newSrc = imgUrl(f.newPath||f.path, "new");
  if(!hasOld || !hasNew){
    const src = hasNew ? newSrc : oldSrc;
    const lbl = hasNew ? "added" : "deleted";
    return '<div class="imgdiff"><div class="imgdiff-single"><figure><figcaption>'+lbl+'</figcaption>'
      + '<img class="imgcheck" src="'+esc(src)+'" alt="'+esc(f.path)+'"></figure></div></div>';
  }
  const mode = imgMode(f.path);
  let body = "";
  if(mode==="slider"){
    body = '<div class="imgslider" style="--pos:50%" onmousedown="imgSliderDown(event)" ontouchstart="imgSliderDown(event)">'
      + '<img class="imgslider-old imgcheck" src="'+esc(oldSrc)+'" alt="old" draggable="false">'
      + '<img class="imgslider-new imgcheck" src="'+esc(newSrc)+'" alt="new" draggable="false">'
      + '<span class="imgslider-lab lab-new">new</span><span class="imgslider-lab lab-old">old</span>'
      + '<div class="imgslider-handle"></div></div>';
  } else if(mode==="overlay"){
    const op = imgOpacity.has(f.path) ? imgOpacity.get(f.path) : 50;
    body = '<div class="imgoverlay" data-file="'+esc(f.path)+'">'
      + '<img class="imgcheck" src="'+esc(oldSrc)+'" alt="old" draggable="false">'
      + '<img class="imgoverlay-top imgcheck" src="'+esc(newSrc)+'" alt="new" draggable="false" style="opacity:'+(op/100)+'">'
      + '</div>'
      + '<div class="imgoverlay-ctl">old<input type="range" min="0" max="100" value="'+op+'" '
      + 'oninput="imgSetOpacity(this)">new</div>';
  } else {
    body = '<div class="imgdiff-side">'
      + '<figure><figcaption>old</figcaption><img class="imgcheck" src="'+esc(oldSrc)+'" alt="old"></figure>'
      + '<figure><figcaption>new</figcaption><img class="imgcheck" src="'+esc(newSrc)+'" alt="new"></figure></div>';
  }
  return '<div class="imgdiff"><div class="imgdiff-toolbar">'+imgModeBtns(i, mode)+'</div>'+body+'</div>';
}
function imgSliderDown(e){
  const wrap = e.target.closest(".imgslider"); if(!wrap) return;
  e.preventDefault();
  const apply = (ev) => {
    const r = wrap.getBoundingClientRect();
    const cx = (ev.touches && ev.touches.length) ? ev.touches[0].clientX : ev.clientX;
    let pos = (cx - r.left) / r.width * 100;
    pos = Math.max(0, Math.min(100, pos));
    wrap.style.setProperty("--pos", pos+"%");
  };
  const up = () => {
    document.removeEventListener("mousemove", apply);
    document.removeEventListener("mouseup", up);
    document.removeEventListener("touchmove", apply);
    document.removeEventListener("touchend", up);
  };
  document.addEventListener("mousemove", apply);
  document.addEventListener("mouseup", up);
  document.addEventListener("touchmove", apply, { passive: false });
  document.addEventListener("touchend", up);
  apply(e);
}
function imgSetOpacity(input){
  const wrap = input.closest(".imgdiff") || input.parentElement;
  const box = wrap.querySelector(".imgoverlay");
  const top = box && box.querySelector(".imgoverlay-top");
  if(top) top.style.opacity = (input.value/100);
  if(box && box.dataset.file) imgOpacity.set(box.dataset.file, +input.value);
}
function cid(s){ return btoa(unescape(encodeURIComponent(s))).replace(/[^a-zA-Z0-9]/g,""); }
function labelFor(c){
  if(c.fileLevel) return "file note";
  if(c.line<=0) return "file note";
  if(c.endLine>c.line) return (c.side==="old"?"old lines ":"lines ")+c.line+"–"+c.endLine;
  return (c.side==="old"?"old line ":"line ")+c.line;
}

async function load(){
  DATA = await (await api("/api/review")).json();
  const canRediff = !!(DATA.capabilities && DATA.capabilities.rediff);
  document.body.classList.toggle("no-rediff", !canRediff);
  restoreDraft();
  render();
}

async function ensureGitInfo(){
  if(gitInfo || gitInfoLoading) return;
  gitInfoLoading = true;
  try { const res = await api("/api/git/commits"); if(res.ok) gitInfo = await res.json(); } catch(_e){}
  gitInfoLoading = false;
  render();
}

async function switchDiff(diffType, base, force){
  if(window.__done || switching) return;
  const curBase = (DATA.gitContext && DATA.gitContext.base) || "";
  const newBase = base || "";
  if(!force && DATA.gitContext && diffType===DATA.gitContext.diffType && newBase===curBase) return;
  switching = true; render();
  try {
    const body = { diffType, hideWhitespace };
    if(base) body.base = base;
    const res = await api("/api/diff/switch", { method:"POST", body: JSON.stringify(body) });
    if(!res.ok){
      let msg = "Failed to switch diff ("+res.status+")";
      try { const e = await res.json(); if(e && e.error) msg = e.error; } catch(_e){}
      switching = false; render(); alert(msg); return;
    }
    const d = await res.json();
    DATA.source = d.source;
    DATA.files = d.files;
    DATA.gitContext = d.gitContext;
  } catch(e){
    switching = false; render(); alert("Failed to switch diff: "+(e && e.message ? e.message : e)); return;
  }
  switching = false;
  window.__editing = null;
  // Preserve in-flight comments: those whose file is still in the new diff stay
  // visible; comments on files no longer present are kept (not dropped) but
  // hidden until you switch back — warn so they aren't lost silently.
  const present = new Set(DATA.files.map(f => f.path));
  const missingFiles = [];
  for(const c of comments.values()){ if(!present.has(c.file) && missingFiles.indexOf(c.file)<0) missingFiles.push(c.file); }
  render();
  if(missingFiles.length){
    let n = 0; for(const c of comments.values()){ if(!present.has(c.file)) n++; }
    alert(n+" comment"+(n===1?"":"s")+" reference "+(missingFiles.length===1?"a file":"files")
      + " not in this diff and "+(n===1?"is":"are")+" hidden until you switch back:\\n"
      + missingFiles.join("\\n"));
  }
}

function render(){
  const app = document.getElementById("app");
  const s = DATA.source;
  window.__ld = {}; // "file::ridx" -> {oldLine,newLine,content}

  let nav = "";
  let shownFiles = 0;
  DATA.files.forEach((f, i) => {
    const isViewed = viewedFiles.has(f.path);
    if(hideViewedFiles && isViewed) return;
    shownFiles++;
    const {a,d} = counts(f);
    nav += '<div class="navfile'+(isViewed?' viewed':'')+'" onclick="document.getElementById(\\'file-'+i+'\\').scrollIntoView()">'
      + '<input type="checkbox" class="navchk" '+(isViewed?'checked ':'')+'title="Mark file viewed" onclick="event.stopPropagation()" onchange="toggleViewedIdx('+i+')">'
      + '<span class="p mono" title="'+esc(f.path)+'">'+esc(f.path)+'</span>'
      + '<span class="n add">+'+a+'</span><span class="n del">-'+d+'</span>'
      + (stagedFiles.has(f.path)?'<span class="staged-badge local-only" title="Staged for commit">staged</span>':'')
      + (canStage()
          ? '<button class="navstage local-only" title="Stage / unstage (git add)"'
            + (staging?' disabled':'')+' onclick="event.stopPropagation();stageFileIdx('+i+')">'
            + (stagedFiles.has(f.path)?'unstage':'stage')+'</button>'
          : '')
      + '</div>';
  });

  let main = ((s.pr && s.pr.stacked && prScope==="full-stack")
      ? '<div class="scope-warn">Full-stack view: all changes from the default branch through HEAD. This is for <b>comprehension only</b> — inline comments still post against the Layer (platform) diff.</div>'
      : '')
    + '<div class="hint">Tip: click a line to comment, or drag (or shift-click) across lines to comment on a whole section. Press <b>v</b> to mark the file you\\'re viewing as reviewed.</div>'
    + '<div class="summary"><label>Overall review notes (optional)</label>'
    + '<textarea id="summary" rows="3" placeholder="High-level feedback for the agent…" '
    + 'oninput="onSummaryInput(this.value)">'+esc(window.__summary||"")+'</textarea></div>';
  if(hideViewedFiles && shownFiles===0){
    main += '<div class="empty">All files are marked viewed. Uncheck “hide viewed” to see them.</div>';
  }

  DATA.files.forEach((f, i) => {
    const isViewed = viewedFiles.has(f.path);
    if(hideViewedFiles && isViewed) return;
    const {a,d} = counts(f);
    main += '<div class="file'+(isViewed?' viewed':'')+'" id="file-'+i+'">';
    main += '<div class="file-head">'
      + '<label class="viewed-toggle" title="Mark file viewed"><input type="checkbox" '+(isViewed?'checked ':'')+'onchange="toggleViewedIdx('+i+')"> viewed</label>'
      + '<span class="path mono">'+esc(f.path)+'</span>'
      + '<span class="status">'+esc(f.status)+'</span>'
      + (stagedFiles.has(f.path)?'<span class="staged-badge local-only" title="Staged for commit">staged</span>':'')
      + '<span class="add">+'+a+'</span><span class="del">-'+d+'</span>'
      + '<button class="ghost" onclick="editFile('+i+')">+ file note</button></div>';

    main += renderCell(cellComments(f.path, "file"), editingMatches(f.path, "file"), f.path, "file");

    // Toggling viewed collapses the file body (matches plannotator).
    if(isViewed){ main += '<div class="collapsed">viewed — collapsed</div></div>'; return; }
    if(f.binary){
      if(isImageFile(f) && canImageDiff()){ main += buildImageDiff(f, i) + '</div>'; return; }
      main += '<div class="binary">binary file (no line-level diff)</div></div>'; return;
    }

    main += buildFileTable(f) + '</div>';
  });

  const total = comments.size;
  const gc = DATA.gitContext;
  let diffSel = "";
  if(gc && gc.availableDiffTypes && gc.availableDiffTypes.length){
    let opts = "";
    for(const t of gc.availableDiffTypes){
      let lbl = DIFF_LABELS[t] || t;
      if(t==="branch" && gc.base) lbl = "vs "+gc.base;
      opts += '<option value="'+esc(t)+'"'+(t===gc.diffType?' selected':'')+'>'+esc(lbl)+'</option>';
    }
    diffSel = '<select class="local-only" title="Diff type"'+(switching?' disabled':'')
      + ' onchange="switchDiff(this.value)">'+opts+'</select>';
  }
  // "Ignore whitespace" toggle (local repos only); re-runs the current diff.
  let wsToggle = "";
  if(gc){
    wsToggle = '<label class="local-only ws-toggle" title="Ignore whitespace changes"><input type="checkbox" '
      + (hideWhitespace?'checked ':'')+(switching?'disabled ':'')+'onchange="toggleWhitespace()"> ignore whitespace</label>';
  }
  // Split / Unified view toggle (pure client-side; available for every source).
  const viewModeToggle = '<span class="viewmode" title="Diff view mode">'
    + '<button class="'+(viewMode==="split"?'active':'')+'" onclick="setViewMode(\\'split\\')">Split</button>'
    + '<button class="'+(viewMode==="unified"?'active':'')+'" onclick="setViewMode(\\'unified\\')">Unified</button>'
    + '</span>';
  // Stacked PR/MR: "Stacked" label + Layer / Full-stack switch. Default Layer
  // (the only mode safe for inline comments); Full stack is comprehension only.
  let stackedCtl = "";
  if(s.pr && s.pr.stacked){
    const opts = DATA.prScopeOptions || [];
    const fullOpt = opts.find(o => o.id==="full-stack");
    const fullEnabled = !!(fullOpt && fullOpt.enabled);
    const baseLbl = s.pr.baseRefName || "base";
    stackedCtl = '<span class="stacked-label" title="This PR targets a non-default branch"><span class="tag">Stacked</span> vs '+esc(baseLbl)+'</span>'
      + '<span class="viewmode" title="Diff scope">'
      + '<button class="'+(prScope==="layer"?'active':'')+'"'+(switching?' disabled':'')+' onclick="setPrScope(\\'layer\\')" title="Only changes relative to '+esc(baseLbl)+'">Layer</button>'
      + '<button class="'+(prScope==="full-stack"?'active':'')+'"'+((!fullEnabled||switching)?' disabled':'')
        + ' onclick="setPrScope(\\'full-stack\\')" title="'+(fullEnabled?'All changes from the default branch to HEAD (comprehension only)':'Requires a local checkout of the PR branch')+'">Full stack</button>'
      + '</span>';
  }
  // Base picker: only for branch diffs. Lists branches + recent commits from
  // the commits endpoint (lazily fetched; re-renders when it arrives).
  let basePicker = "";
  if(gc && gc.diffType==="branch"){
    ensureGitInfo();
    const cur = gc.base || "";
    const values = [];
    if(gitInfo){
      if(gitInfo.branches) for(const b of gitInfo.branches) values.push(b);
      if(gitInfo.commits) for(const c of gitInfo.commits) values.push(c.hash);
    }
    let opts = "";
    if(cur && values.indexOf(cur)<0){
      opts += '<option value="'+esc(cur)+'" selected>'+esc(cur)+' (current)</option>';
    }
    if(gitInfo && gitInfo.branches && gitInfo.branches.length){
      opts += '<optgroup label="Branches">';
      for(const b of gitInfo.branches) opts += '<option value="'+esc(b)+'"'+(b===cur?' selected':'')+'>'+esc(b)+'</option>';
      opts += '</optgroup>';
    }
    if(gitInfo && gitInfo.commits && gitInfo.commits.length){
      opts += '<optgroup label="Recent commits">';
      for(const c of gitInfo.commits){
        const lbl = c.shortHash+' '+c.subject+(c.date?' ('+c.date+')':'');
        opts += '<option value="'+esc(c.hash)+'"'+(c.hash===cur?' selected':'')+'>'+esc(lbl)+'</option>';
      }
      opts += '</optgroup>';
    }
    if(!opts) opts = '<option value="">'+(gitInfoLoading?'loading…':'(default base)')+'</option>';
    basePicker = '<select class="local-only" title="Base branch / commit"'+(switching?' disabled':'')
      + ' onchange="switchDiff(\\'branch\\', this.value)">'+opts+'</select>';
  }
  // PR/MR picker: switch which PR/MR is under review in place. Only shown when
  // the server exposes a prSwitch capability (GitHub PR / GitLab MR sources).
  let prPicker = "";
  if(DATA.capabilities && DATA.capabilities.prSwitch){
    ensurePrList();
    const curUrl = s.url || "";
    const list = prList || [];
    const inList = list.some(p => p.url===curUrl);
    let opts = "";
    if(!inList && curUrl){
      opts += '<option value="'+esc(curUrl)+'" selected>'+esc(s.title)+'</option>';
    }
    for(const p of list){
      const lbl = "#"+p.number+" "+p.title+(p.author?" @"+p.author:"");
      opts += '<option value="'+esc(p.url)+'"'+(p.url===curUrl?' selected':'')+'>'+esc(lbl)+'</option>';
    }
    if(!opts) opts = '<option value="">'+(prListLoading?'loading…':'(no open PRs)')+'</option>';
    prPicker = '<select class="pr-picker" title="Switch PR / MR"'+(switching?' disabled':'')
      + ' onchange="switchPr(this.value)">'+opts+'</select>';
  }
  const totalFiles = DATA.files.length;
  let viewedCount = 0;
  for(const f of DATA.files) if(viewedFiles.has(f.path)) viewedCount++;
  app.innerHTML =
    '<header><span class="title" title="'+esc(s.title)+'">'+esc(s.title)+'</span>'
    + (s.url?'<a href="'+esc(s.url)+'" target="_blank" class="meta">source ↗</a>':'')
    + prPicker
    + stackedCtl
    + diffSel
    + basePicker
    + wsToggle
    + viewModeToggle
    + '<span class="pill viewedprog">'+viewedCount+' / '+totalFiles+' files viewed</span>'
    + '<label class="hide-viewed" title="Hide files marked viewed"><input type="checkbox" '+(hideViewedFiles?'checked ':'')+'onchange="toggleHideViewed()"> hide viewed</label>'
    + '<span class="pill">'+total+' comment'+(total===1?'':'s')+'</span>'
    + '<button class="ghost" onclick="cancel()">Cancel</button>'
    + '<button class="ghost" onclick="approve()">Approve</button>'
    + '<button class="primary" onclick="submit()">Submit review</button></header>'
    + '<div class="layout"><nav>'+nav+'</nav><main>'+main+'</main></div>';
}

// comments anchored such that they render in this cell (file end-row === ridx, or file-level)
function cellComments(file, ridx){
  const out = [];
  for(const [id, c] of comments){
    if(ridx === "file"){ if(c.fileLevel && c.file===file) out.push([id,c]); }
    else if(!c.fileLevel && c.file===file && c.hi===ridx) out.push([id,c]);
  }
  return out;
}
function editingMatches(file, ridx){
  const ed = window.__editing; if(!ed || ed.file!==file) return null;
  if(ridx==="file") return ed.fileLevel ? ed : null;
  return (!ed.fileLevel && ed.endRidx===ridx) ? ed : null;
}

function renderCell(list, ed, file, ridx){
  let html = "";
  for(const [id, c] of list){
    const tag = c.label ? '<span class="tag '+esc(c.label)+'">'+esc(c.label)+'</span>' : '';
    const sug = (c.suggestion && c.suggestion.trim())
      ? '<div class="sug"><div class="sug-h">suggested change</div><pre>'+esc(c.suggestion)+'</pre></div>' : '';
    const imgs = (c.images && c.images.length) ? '<div class="thumbs">'+thumbsHtml(c.images, null)+'</div>' : '';
    html += '<div class="cmt"><div class="loc">'+tag+'<span>'+esc(labelFor(c))+'</span></div>'
      + '<div class="body">'+esc(c.body)+'</div>'+sug+imgs
      + '<div class="row"><button onclick="editComment(\\''+id+'\\')">Edit</button>'
      + '<button onclick="deleteComment(\\''+id+'\\')">Delete</button></div></div>';
  }
  if(ed){
    const loc = ed.fileLevel ? "file note"
      : (ed.endRidx>ed.startRidx ? "lines "+(rangeLabel(file, ed.startRidx, ed.endRidx)) : "this line");
    let opts = '<option value="">no label</option>';
    for(const L of LABELS){ opts += '<option value="'+L+'"'+(ed.label===L?' selected':'')+'>'+L+'</option>'; }
    html += '<div class="editor"><div class="loc">'+esc(loc)+'</div>'
      + '<div class="toolbar"><label for="edlabel">Label</label><select id="edlabel">'+opts+'</select></div>'
      + '<div class="fields">'
      + '<textarea id="ed" rows="2" placeholder="Write a comment… (Ctrl+Enter to save)" '
      + 'onkeydown="if(event.ctrlKey&&event.key===\\'Enter\\'){save()}">'+esc(ed.prefill||"")+'</textarea>'
      + '<textarea id="edsug" rows="2" placeholder="Suggested replacement code (optional)" '
      + 'onkeydown="if(event.ctrlKey&&event.key===\\'Enter\\'){save()}">'+esc(ed.prefillSug||"")+'</textarea>'
      + '</div>'
      + '<div class="attach" ondragover="onAttachDragOver(event)" ondragleave="onAttachDragLeave(event)" ondrop="onAttachDrop(event)" onpaste="onAttachPaste(event)">'
      + '<div class="thumbs">'+thumbsHtml(ed.images||[], "removeEditImage")+'</div>'
      + '<div class="attach-hint">Paste or drop an image to attach</div></div>'
      + '<div class="row"><button onclick="cancelEdit()">Cancel</button>'
      + '<button class="primary" onclick="save()">Save</button></div></div>';
  }
  if(!html) return '<div class="comment-cell" style="display:none"></div>';
  return '<div class="comment-cell">'+html+'</div>';
}
function rangeLabel(file, lo, hi){
  const lines=[]; for(let r=lo;r<=hi;r++){ const d=window.__ld[file+"::"+r]; if(d) lines.push(d); }
  const a=resolveAnchorJS(lines);
  return a.line+"–"+a.endLine;
}

// ---- selection (drag + shift-click) ----
// Find the anchored line under a click. In unified mode data-ridx/data-file
// live on the <tr.line>; in split mode each side's <td.content> carries its own
// data-ridx/data-file, so clicking the old (left) or new (right) cell anchors
// to that side's line. Cell lookup wins so split picks the correct column.
function hitRow(target){
  const cell = target.closest && target.closest("td.content[data-ridx]");
  if(cell) return { file: cell.dataset.file, ridx: +cell.dataset.ridx };
  const tr = target.closest && target.closest("tr.line[data-ridx]");
  if(tr) return { file: tr.dataset.file, ridx: +tr.dataset.ridx };
  return null;
}
document.addEventListener("mousedown", e => {
  if(window.__done) return;
  if(e.target.closest(".comment-cell") || e.target.closest("header") || e.target.closest("nav")) return;
  const hit = hitRow(e.target);
  if(!hit) return;
  const { file, ridx } = hit;
  if(e.shiftKey && window.__lastAnchor && window.__lastAnchor.file===file){
    openEditor(file, window.__lastAnchor.ridx, ridx);
    e.preventDefault();
    return;
  }
  drag = { file, start: ridx, end: ridx };
  document.body.classList.add("dragging");
  applyDragHighlight();
  e.preventDefault();
});
document.addEventListener("mouseover", e => {
  if(!drag) return;
  const hit = hitRow(e.target);
  if(!hit || hit.file !== drag.file) return;
  drag.end = hit.ridx;
  applyDragHighlight();
});
document.addEventListener("mouseup", () => {
  if(!drag) return;
  const d = drag; drag = null;
  document.body.classList.remove("dragging");
  clearDragHighlight();
  window.__lastAnchor = { file: d.file, ridx: d.start };
  openEditor(d.file, d.start, d.end);
});

// The "active file" for keyboard actions is the one whose header sits at or just
// above the sticky header line (i.e. the file you're currently looking at).
function activeFilePath(){
  const els = document.querySelectorAll(".file");
  if(!els.length) return null;
  const offset = 60; // just below the sticky header
  let best = null, bestTop = -Infinity;
  for(const el of els){
    const top = el.getBoundingClientRect().top;
    if(top - offset <= 1 && top > bestTop){ bestTop = top; best = el; }
  }
  if(!best) best = els[0];
  const i = parseInt(String(best.id).slice("file-".length), 10);
  const f = DATA && DATA.files[i];
  return f ? f.path : null;
}

// Keyboard: 'v' toggles viewed on the active file. Ignored while typing in a
// field or with modifiers held (so Cmd/Ctrl+V paste still works).
document.addEventListener("keydown", e => {
  if(window.__done) return;
  if(e.metaKey || e.ctrlKey || e.altKey) return;
  const t = e.target;
  if(t && (t.tagName==="TEXTAREA" || t.tagName==="INPUT" || t.tagName==="SELECT" || t.isContentEditable)) return;
  if(e.key==="v" || e.key==="V"){
    const path = activeFilePath();
    if(path){ toggleViewed(path); e.preventDefault(); }
  } else if(e.key==="a" || e.key==="A"){
    if(!canStage()) return;
    const path = activeFilePath();
    if(path){ stageFile(path); e.preventDefault(); }
  }
});
function applyDragHighlight(){
  clearDragHighlight();
  if(!drag) return;
  const lo = Math.min(drag.start, drag.end), hi = Math.max(drag.start, drag.end);
  // Unified: highlight whole rows. Split: highlight the per-side content cells
  // (only the cells in range, so a half-empty paired row highlights correctly).
  document.querySelectorAll('tr.line[data-file="'+cssAttr(drag.file)+'"]').forEach(tr => {
    const r = +tr.dataset.ridx; if(r>=lo && r<=hi) tr.classList.add("selecting");
  });
  document.querySelectorAll('td.content[data-file="'+cssAttr(drag.file)+'"]').forEach(td => {
    const r = +td.dataset.ridx; if(r>=lo && r<=hi) td.classList.add("selecting");
  });
}
function clearDragHighlight(){
  document.querySelectorAll("tr.line.selecting").forEach(tr => tr.classList.remove("selecting"));
  document.querySelectorAll("td.content.selecting").forEach(td => td.classList.remove("selecting"));
}
function cssAttr(s){ return String(s).replace(/(["\\\\])/g, "\\\\$1"); }

// ---- image attachments on comments ----
function imageSrc(path){ return "/api/image?path="+encodeURIComponent(path); }
function thumbsHtml(images, removeFn){
  let h = "";
  for(let i=0;i<images.length;i++){
    const img = images[i];
    const rm = removeFn ? '<button type="button" class="rm" title="Remove" onclick="'+removeFn+'('+i+')">\u00d7</button>' : '';
    h += '<span class="thumb"><img src="'+esc(imageSrc(img.path))+'" alt="'+esc(img.name||"")+'" title="'+esc(img.name||"")+'">'+rm+'</span>';
  }
  return h;
}
// Persist the editor's current field values onto window.__editing before a
// re-render (so typing isn't lost when thumbnails are added/removed).
function captureEditorFields(){
  const ed = window.__editing; if(!ed) return;
  const ta = document.getElementById("ed"); if(ta) ed.prefill = ta.value;
  const sug = document.getElementById("edsug"); if(sug) ed.prefillSug = sug.value;
  const lab = document.getElementById("edlabel"); if(lab) ed.label = (lab.value && LABELS.includes(lab.value)) ? lab.value : undefined;
}
async function uploadImageFile(file){
  const ed = window.__editing; if(!ed || !file) return;
  if(file.type && file.type.indexOf("image/")!==0) return;
  try {
    const buf = await file.arrayBuffer();
    const name = file.name || "paste.png";
    const r = await fetch("/api/upload?filename="+encodeURIComponent(name),
      { method:"POST", headers:{ "content-type": file.type||"application/octet-stream" }, body: buf });
    if(!r.ok) return;
    const d = await r.json();
    if(!d || !d.path) return;
    captureEditorFields();
    ed.images = ed.images || [];
    ed.images.push({ path: d.path, name: d.originalName || name });
    render(); focusEditor();
  } catch {}
}
function removeEditImage(i){
  const ed = window.__editing; if(!ed || !ed.images) return;
  captureEditorFields();
  ed.images.splice(i, 1);
  render(); focusEditor();
}
function onAttachDragOver(e){ e.preventDefault(); e.stopPropagation();
  const z = e.currentTarget; if(z) z.classList.add("dragover"); }
function onAttachDragLeave(e){ const z = e.currentTarget; if(z) z.classList.remove("dragover"); }
function onAttachDrop(e){
  e.preventDefault(); e.stopPropagation();
  const z = e.currentTarget; if(z) z.classList.remove("dragover");
  const files = e.dataTransfer && e.dataTransfer.files;
  if(!files) return;
  for(const f of files){ if(f.type && f.type.indexOf("image/")===0) uploadImageFile(f); }
}
function onAttachPaste(e){
  const items = e.clipboardData && e.clipboardData.items;
  if(!items) return;
  for(const it of items){
    if(it.type && it.type.indexOf("image/")===0){
      const f = it.getAsFile();
      if(f){ e.preventDefault(); e.stopPropagation(); uploadImageFile(f); return; }
    }
  }
}

function openEditor(file, a, b){
  const lo = Math.min(a,b), hi = Math.max(a,b);
  window.__editing = { file, startRidx: lo, endRidx: hi };
  render(); focusEditor();
}
function editFile(i){ window.__editing = { file: DATA.files[i].path, fileLevel: true }; render(); focusEditor(); }
function focusEditor(){ const e = document.getElementById("ed"); if(e){ e.focus(); e.selectionStart = e.value.length; } }

function save(){
  const ed = window.__editing; if(!ed) return;
  const ta = document.getElementById("ed"); const v = ta ? ta.value.trim() : "";
  const sugEl = document.getElementById("edsug"); const sug = sugEl ? sugEl.value.trim() : "";
  const labEl = document.getElementById("edlabel"); const label = (labEl && LABELS.includes(labEl.value)) ? labEl.value : undefined;
  const images = (ed.images && ed.images.length) ? ed.images.slice() : undefined;
  if(ed.fileLevel){
    const id = "F|"+ed.file;
    if(v||sug||images) comments.set(id, {file:ed.file, fileLevel:true, side:"new", line:0, endLine:0, content:"", body:v, label, suggestion:sug||undefined, images});
    else comments.delete(id);
  } else {
    const lines=[]; for(let r=ed.startRidx; r<=ed.endRidx; r++){ const d=window.__ld[ed.file+"::"+r]; if(d) lines.push(d); }
    const a = resolveAnchorJS(lines);
    // Line-based id so a comment keeps its identity even as expansion shifts ridx.
    const id = "R|"+ed.file+"|"+a.side+"|"+a.line+"|"+a.endLine;
    if(v||sug||images) comments.set(id, {file:ed.file, side:a.side, line:a.line, endLine:a.endLine, content:a.content, body:v, label, suggestion:sug||undefined, lo:ed.startRidx, hi:ed.endRidx, images});
    else comments.delete(id);
  }
  window.__editing = null; scheduleDraftSave(); render();
}
function editComment(id){
  const c = comments.get(id); if(!c) return;
  const imgs = (c.images && c.images.length) ? c.images.slice() : [];
  window.__editing = c.fileLevel
    ? { file:c.file, fileLevel:true, prefill:c.body, prefillSug:c.suggestion||"", label:c.label, images:imgs }
    : { file:c.file, startRidx:c.lo, endRidx:c.hi, prefill:c.body, prefillSug:c.suggestion||"", label:c.label, images:imgs };
  comments.delete(id); render(); focusEditor();
}
function deleteComment(id){ comments.delete(id); scheduleDraftSave(); render(); }
function cancelEdit(){ window.__editing = null; render(); }

function collectComments(){
  const out = [];
  for(const c of comments.values()){
    out.push({ file:c.file, side:c.side, line:c.line, endLine:c.endLine, lineContent:c.content, body:c.body, label:c.label, suggestion:c.suggestion, images:c.images });
  }
  return out;
}
async function submit(){
  const out = collectComments();
  await api("/api/submit", { method:"POST", body: JSON.stringify({ summary: window.__summary||"", comments: out, approved:false, viewed: [...viewedFiles] }) });
  clearDrafts();
  finish("Review submitted", out.length + " comment" + (out.length===1?"":"s") + " sent to the agent.");
}
async function approve(){
  const out = collectComments();
  await api("/api/submit", { method:"POST", body: JSON.stringify({ summary: window.__summary||"", comments: out, approved:true, viewed: [...viewedFiles] }) });
  clearDrafts();
  finish("Review approved", out.length ? ("Approved with "+out.length+" note"+(out.length===1?"":"s")+".") : "Approval sent to the agent.");
}
async function cancel(){
  await api("/api/cancel", { method:"POST", body:"{}" });
  clearDrafts();
  finish("Review cancelled", "No feedback was sent.");
}
function finish(h, p){ window.__done = true; showDone(h, p); closeTab(); }
function closeTab(){
  // Best-effort: close the tab. Works when the browser opened a fresh tab
  // (a top-level context with a single history entry is script-closable).
  setTimeout(() => { try { window.close(); } catch (e) {} }, 120);
}
function closedElsewhere(){
  if(window.__done) return;
  window.__done = true;
  showDone("Review closed", "This review was completed in the terminal.");
  closeTab();
}
function showDone(h, p){
  document.getElementById("app").innerHTML =
    '<div class="done"><h2>'+esc(h)+'</h2><p class="mut">'+esc(p)+'</p>'
    + '<p class="mut">You can close this tab.</p></div>';
}
// Watch the server: if the review finishes elsewhere (terminal cancel) or the
// server goes away, close this tab too.
function startWatch(){
  setInterval(async () => {
    if(window.__done) return;
    try { const r = await api("/api/status"); if(!r.ok) return; const d = await r.json(); if(!d.open) closedElsewhere(); }
    catch(e){ closedElsewhere(); }
  }, 1000);
}

load().then(startWatch).catch(e => { document.getElementById("app").innerHTML = '<div class="empty">Failed to load: '+esc(e.message)+'</div>'; });
</script>
</body>
</html>`;
}
