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
  tr.line.selecting td.content { background: var(--sel) !important; }
  tr.line.selecting td.gutter { background: rgba(88,166,255,.12); }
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
  .editor .loc { font-size: 11px; color: var(--accent); margin-bottom: 4px; }
  .editor .fields { display: flex; flex-direction: column; gap: 6px; }
  .editor .toolbar { display: flex; gap: 8px; align-items: center; margin-bottom: 4px; }
  .editor .toolbar label { font-size: 11px; color: var(--muted); }
  .editor .row { display: flex; gap: 8px; margin-top: 6px; justify-content: flex-end; }
  .empty { color: var(--muted); padding: 40px; text-align: center; }
  .done { max-width: 520px; margin: 80px auto; text-align: center; }
  .done h2 { color: var(--add-fg); }
  .pill { font-size: 11px; padding: 1px 7px; border-radius: 999px;
    border: 1px solid var(--border); color: var(--muted); }
  .binary { padding: 12px; color: var(--muted); }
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
const LABELS = ["praise","nitpick","suggestion","issue","question","todo"];
let DATA = null;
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
function cid(s){ return btoa(unescape(encodeURIComponent(s))).replace(/[^a-zA-Z0-9]/g,""); }
function labelFor(c){
  if(c.fileLevel) return "file note";
  if(c.line<=0) return "file note";
  if(c.endLine>c.line) return (c.side==="old"?"old lines ":"lines ")+c.line+"–"+c.endLine;
  return (c.side==="old"?"old line ":"line ")+c.line;
}

async function load(){ DATA = await (await api("/api/review")).json(); render(); }

function render(){
  const app = document.getElementById("app");
  const s = DATA.source;
  window.__ld = {}; // "file::ridx" -> {oldLine,newLine,content}

  // covered rows per file (for the in-comment marker)
  const covered = {};
  for(const c of comments.values()){
    if(c.fileLevel) continue;
    (covered[c.file] = covered[c.file] || new Set());
    for(let r=c.lo; r<=c.hi; r++) covered[c.file].add(r);
  }

  let nav = "";
  DATA.files.forEach((f, i) => {
    const {a,d} = counts(f);
    nav += '<div class="navfile" onclick="document.getElementById(\\'file-'+i+'\\').scrollIntoView()">'
      + '<span class="p mono" title="'+esc(f.path)+'">'+esc(f.path)+'</span>'
      + '<span class="n add">+'+a+'</span><span class="n del">-'+d+'</span></div>';
  });

  let main = '<div class="hint">Tip: click a line to comment, or drag (or shift-click) across lines to comment on a whole section.</div>'
    + '<div class="summary"><label>Overall review notes (optional)</label>'
    + '<textarea id="summary" rows="3" placeholder="High-level feedback for the agent…" '
    + 'oninput="window.__summary=this.value">'+esc(window.__summary||"")+'</textarea></div>';

  DATA.files.forEach((f, i) => {
    const {a,d} = counts(f);
    main += '<div class="file" id="file-'+i+'">';
    main += '<div class="file-head"><span class="path mono">'+esc(f.path)+'</span>'
      + '<span class="status">'+esc(f.status)+'</span>'
      + '<span class="add">+'+a+'</span><span class="del">-'+d+'</span>'
      + '<button class="ghost" onclick="editFile('+i+')">+ file note</button></div>';

    main += renderCell(cellComments(f.path, "file"), editingMatches(f.path, "file"), f.path, "file");

    if(f.binary){ main += '<div class="binary">binary file (no line-level diff)</div></div>'; return; }

    main += '<table>';
    let ridx = 0;
    f.hunks.forEach(h => {
      main += '<tr class="hunk"><td colspan="3">'+esc(h.header)+'</td></tr>';
      h.lines.forEach(l => {
        window.__ld[f.path+"::"+ridx] = {oldLine:l.oldLine, newLine:l.newLine, content:l.content};
        const cls = l.kind==="add"?"add":l.kind==="del"?"del":"ctx";
        const sign = l.kind==="add"?"+":l.kind==="del"?"-":" ";
        const inc = covered[f.path] && covered[f.path].has(ridx) ? " in-comment" : "";
        main += '<tr class="line '+cls+inc+'" data-file="'+esc(f.path)+'" data-ridx="'+ridx+'">'
          + '<td class="gutter">'+(l.oldLine||"")+'</td>'
          + '<td class="gutter">'+(l.newLine||"")+'</td>'
          + '<td class="content">'+esc(sign+" "+l.content)+'</td></tr>';
        main += '<tr class="cmtrow"><td colspan="3" style="padding:0">'
          + renderCell(cellComments(f.path, ridx), editingMatches(f.path, ridx), f.path, ridx)
          + '</td></tr>';
        ridx++;
      });
    });
    main += '</table></div>';
  });

  const total = comments.size;
  app.innerHTML =
    '<header><span class="title" title="'+esc(s.title)+'">'+esc(s.title)+'</span>'
    + (s.url?'<a href="'+esc(s.url)+'" target="_blank" class="meta">source ↗</a>':'')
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
    html += '<div class="cmt"><div class="loc">'+tag+'<span>'+esc(labelFor(c))+'</span></div>'
      + '<div class="body">'+esc(c.body)+'</div>'+sug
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
document.addEventListener("mousedown", e => {
  if(window.__done) return;
  if(e.target.closest(".comment-cell") || e.target.closest("header") || e.target.closest("nav")) return;
  const tr = e.target.closest("tr.line");
  if(!tr) return;
  const file = tr.dataset.file, ridx = +tr.dataset.ridx;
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
  const tr = e.target.closest("tr.line");
  if(!tr || tr.dataset.file !== drag.file) return;
  drag.end = +tr.dataset.ridx;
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
function applyDragHighlight(){
  clearDragHighlight();
  if(!drag) return;
  const lo = Math.min(drag.start, drag.end), hi = Math.max(drag.start, drag.end);
  document.querySelectorAll('tr.line[data-file="'+cssAttr(drag.file)+'"]').forEach(tr => {
    const r = +tr.dataset.ridx; if(r>=lo && r<=hi) tr.classList.add("selecting");
  });
}
function clearDragHighlight(){ document.querySelectorAll("tr.line.selecting").forEach(tr => tr.classList.remove("selecting")); }
function cssAttr(s){ return String(s).replace(/(["\\\\])/g, "\\\\$1"); }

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
  if(ed.fileLevel){
    const id = "F|"+ed.file;
    if(v||sug) comments.set(id, {file:ed.file, fileLevel:true, side:"new", line:0, endLine:0, content:"", body:v, label, suggestion:sug||undefined});
    else comments.delete(id);
  } else {
    const lines=[]; for(let r=ed.startRidx; r<=ed.endRidx; r++){ const d=window.__ld[ed.file+"::"+r]; if(d) lines.push(d); }
    const a = resolveAnchorJS(lines);
    const id = "R|"+ed.file+"|"+ed.startRidx+"|"+ed.endRidx;
    if(v||sug) comments.set(id, {file:ed.file, side:a.side, line:a.line, endLine:a.endLine, content:a.content, body:v, label, suggestion:sug||undefined, lo:ed.startRidx, hi:ed.endRidx});
    else comments.delete(id);
  }
  window.__editing = null; render();
}
function editComment(id){
  const c = comments.get(id); if(!c) return;
  window.__editing = c.fileLevel
    ? { file:c.file, fileLevel:true, prefill:c.body, prefillSug:c.suggestion||"", label:c.label }
    : { file:c.file, startRidx:c.lo, endRidx:c.hi, prefill:c.body, prefillSug:c.suggestion||"", label:c.label };
  comments.delete(id); render(); focusEditor();
}
function deleteComment(id){ comments.delete(id); render(); }
function cancelEdit(){ window.__editing = null; render(); }

function collectComments(){
  const out = [];
  for(const c of comments.values()){
    out.push({ file:c.file, side:c.side, line:c.line, endLine:c.endLine, lineContent:c.content, body:c.body, label:c.label, suggestion:c.suggestion });
  }
  return out;
}
async function submit(){
  const out = collectComments();
  await api("/api/submit", { method:"POST", body: JSON.stringify({ summary: window.__summary||"", comments: out, approved:false }) });
  finish("Review submitted", out.length + " comment" + (out.length===1?"":"s") + " sent to the agent.");
}
async function approve(){
  const out = collectComments();
  await api("/api/submit", { method:"POST", body: JSON.stringify({ summary: window.__summary||"", comments: out, approved:true }) });
  finish("Review approved", out.length ? ("Approved with "+out.length+" note"+(out.length===1?"":"s")+".") : "Approval sent to the agent.");
}
async function cancel(){
  await api("/api/cancel", { method:"POST", body:"{}" });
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
