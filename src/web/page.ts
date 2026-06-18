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
    --warn: #d29922; --shadow: rgba(0,0,0,.4);
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text);
    font: 13px/1.5 ui-sans-serif, system-ui, -apple-system, sans-serif; }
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
  nav .navfile .badge { font-size: 11px; }
  main { flex: 1; min-width: 0; padding: 16px; }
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
  tr.line { }
  tr.line:hover .content { background: rgba(88,166,255,.08); }
  tr.line td { padding: 0; }
  td.gutter { width: 1%; white-space: nowrap; text-align: right; padding: 0 8px;
    color: var(--muted); user-select: none; font-family: ui-monospace, monospace;
    font-size: 12px; border-right: 1px solid var(--border); }
  td.content { padding: 0 10px; white-space: pre-wrap; word-break: break-word;
    font-family: ui-monospace, monospace; font-size: 12.5px; cursor: pointer; }
  tr.add td.content { background: var(--add-bg); }
  tr.add td.gutter { background: var(--add-gutter); }
  tr.del td.content { background: var(--del-bg); }
  tr.del td.gutter { background: var(--del-gutter); }
  tr.hunk td { background: #10243e; color: var(--accent); padding: 3px 10px;
    font-family: ui-monospace, monospace; font-size: 12px; }
  td.content { scroll-margin-top: 96px; }
  .has-comment td.content { box-shadow: inset 3px 0 0 var(--warn); }
  .comment-cell { padding: 8px 10px 10px 10px; background: var(--panel2);
    border-top: 1px dashed var(--border); }
  .cmt { background: var(--bg); border: 1px solid var(--border); border-left: 3px solid var(--warn);
    border-radius: 6px; padding: 8px 10px; margin-bottom: 8px; }
  .cmt .body { white-space: pre-wrap; }
  .cmt .row { display: flex; gap: 8px; margin-top: 6px; }
  .cmt .row button { padding: 2px 8px; font-size: 12px; }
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
const comments = new Map();     // id -> body
const meta = new Map();         // id -> {file, side, line, content}
let DATA = null;

function lineId(file, side, line) { return "L|" + file + "|" + side + "|" + line; }
function fileId(file) { return "F|" + file; }

function lineSideAndNo(l) {
  if (l.kind === "del") return { side: "old", line: l.oldLine || 0 };
  return { side: "new", line: l.newLine || 0 };
}

async function load() {
  const res = await api("/api/review");
  DATA = await res.json();
  render();
}

function counts(file) {
  let a=0,d=0;
  for (const h of file.hunks) for (const l of h.lines) {
    if (l.kind==="add") a++; else if (l.kind==="del") d++;
  }
  return {a,d};
}

function render() {
  const app = document.getElementById("app");
  const s = DATA.source;
  const totalComments = comments.size;
  let nav = "";
  DATA.files.forEach((f, i) => {
    const {a,d} = counts(f);
    nav += '<div class="navfile" onclick="document.getElementById(\\'file-'+i+'\\').scrollIntoView()">'
      + '<span class="p mono" title="'+esc(f.path)+'">'+esc(f.path)+'</span>'
      + '<span class="n add">+'+a+'</span><span class="n del">-'+d+'</span></div>';
  });

  let main = '<div class="summary"><label>Overall review notes (optional)</label>'
    + '<textarea id="summary" rows="3" placeholder="High-level feedback for the agent…" '
    + 'oninput="window.__summary=this.value">'+esc(window.__summary||"")+'</textarea></div>';

  DATA.files.forEach((f, i) => {
    const {a,d} = counts(f);
    main += '<div class="file" id="file-'+i+'">';
    main += '<div class="file-head"><span class="path mono">'+esc(f.path)+'</span>'
      + '<span class="status">'+esc(f.status)+'</span>'
      + '<span class="add">+'+a+'</span><span class="del">-'+d+'</span>'
      + '<button class="ghost" onclick="addFileComment('+i+')">+ file note</button></div>';

    const fid = fileId(f.path);
    if (!meta.has(fid)) meta.set(fid, { file:f.path, side:"new", line:0, content:"" });
    main += '<div class="comment-cell" id="cc-'+cssId(fid)+'" '+(comments.has(fid)||window.__editing===fid?'':'style="display:none"')+'>'
      + renderComments(fid) + '</div>';

    if (f.binary) { main += '<div class="binary">binary file (no line-level diff)</div></div>'; return; }

    main += '<table>';
    f.hunks.forEach(h => {
      main += '<tr class="hunk"><td colspan="3">'+esc(h.header)+'</td></tr>';
      h.lines.forEach(l => {
        const {side, line} = lineSideAndNo(l);
        const id = lineId(f.path, side, line);
        meta.set(id, { file:f.path, side, line, content:l.content });
        const cls = l.kind==="add"?"add":l.kind==="del"?"del":"ctx";
        const sign = l.kind==="add"?"+":l.kind==="del"?"-":" ";
        const has = comments.has(id) ? " has-comment" : "";
        main += '<tr class="line '+cls+has+'">'
          + '<td class="gutter">'+(l.oldLine||"")+'</td>'
          + '<td class="gutter">'+(l.newLine||"")+'</td>'
          + '<td class="content" onclick="toggleEditor(\\''+jsId(id)+'\\')">'+esc(sign+" "+l.content)+'</td></tr>';
        main += '<tr class="cmtrow"><td colspan="3" style="padding:0">'
          + '<div class="comment-cell" id="cc-'+cssId(id)+'" '+(comments.has(id)||window.__editing===id?'':'style="display:none"')+'>'
          + renderComments(id) + '</div></td></tr>';
      });
    });
    main += '</table></div>';
  });

  app.innerHTML =
    '<header><span class="title" title="'+esc(s.title)+'">'+esc(s.title)+'</span>'
    + (s.url?'<a href="'+esc(s.url)+'" target="_blank" class="meta">source ↗</a>':'')
    + '<span class="pill" id="cc-count">'+totalComments+' comment'+(totalComments===1?'':'s')+'</span>'
    + '<button class="ghost" onclick="cancel()">Cancel</button>'
    + '<button class="primary" onclick="submit()">Submit review</button></header>'
    + '<div class="layout"><nav>'+nav+'</nav><main>'+main+'</main></div>';
}

function renderComments(id) {
  let html = "";
  if (comments.has(id)) {
    html += '<div class="cmt"><div class="body">'+esc(comments.get(id))+'</div>'
      + '<div class="row"><button onclick="editComment(\\''+jsId(id)+'\\')">Edit</button>'
      + '<button onclick="deleteComment(\\''+jsId(id)+'\\')">Delete</button></div></div>';
  }
  if (window.__editing === id) {
    html += '<div class="editor"><textarea id="ed-'+cssId(id)+'" rows="2" autofocus '
      + 'placeholder="Write a comment… (Ctrl+Enter to save)" '
      + 'onkeydown="if(event.ctrlKey&&event.key===\\'Enter\\'){saveComment(\\''+jsId(id)+'\\')}">'
      + esc(comments.get(id)||"") + '</textarea>'
      + '<div class="row"><button onclick="cancelEdit()">Cancel</button>'
      + '<button class="primary" onclick="saveComment(\\''+jsId(id)+'\\')">Save</button></div></div>';
  }
  return html;
}

function cssId(id){ return btoa(unescape(encodeURIComponent(id))).replace(/[^a-zA-Z0-9]/g,""); }
function jsId(id){ return id.replace(/\\\\/g,"\\\\\\\\").replace(/'/g,"\\\\'"); }

function toggleEditor(id){ window.__editing = (window.__editing===id?null:id); render(); focusEditor(id); }
function editComment(id){ window.__editing = id; render(); focusEditor(id); }
function addFileComment(i){ const id = fileId(DATA.files[i].path); window.__editing = id; render(); focusEditor(id); }
function cancelEdit(){ window.__editing = null; render(); }
function focusEditor(id){ const e = document.getElementById("ed-"+cssId(id)); if(e){ e.focus(); e.selectionStart=e.value.length; } }

function saveComment(id){
  const e = document.getElementById("ed-"+cssId(id));
  const v = e ? e.value.trim() : "";
  if (v) comments.set(id, v); else comments.delete(id);
  window.__editing = null; render();
}
function deleteComment(id){ comments.delete(id); window.__editing = null; render(); }

async function submit(){
  const out = [];
  for (const [id, body] of comments) {
    const m = meta.get(id); if (!m) continue;
    out.push({ file:m.file, side:m.side, line:m.line, lineContent:m.content, body });
  }
  await api("/api/submit", { method:"POST", body: JSON.stringify({ summary: window.__summary||"", comments: out }) });
  finish("Review submitted", out.length + " inline comment" + (out.length===1?"":"s") + " sent to the agent.");
}
async function cancel(){
  await api("/api/cancel", { method:"POST", body:"{}" });
  finish("Review cancelled", "No feedback was sent.");
}
function finish(h, p){
  window.__done = true;
  showDone(h, p);
  closeTab();
}
function closeTab(){
  // Best-effort: close the tab. Works when the browser opened a fresh tab
  // (a top-level context with a single history entry is script-closable).
  setTimeout(() => { try { window.close(); } catch (e) {} }, 120);
}
function closedElsewhere(){
  if (window.__done) return;
  window.__done = true;
  showDone("Review closed", "This review was completed in the terminal.");
  closeTab();
}
// Watch the server: if the review finishes elsewhere (terminal cancel) or the
// server goes away, close this tab too.
function startWatch(){
  setInterval(async () => {
    if (window.__done) return;
    try {
      const r = await api("/api/status");
      if (!r.ok) return;
      const d = await r.json();
      if (!d.open) closedElsewhere();
    } catch (e) {
      closedElsewhere();
    }
  }, 1000);
}
function showDone(h, p){
  document.getElementById("app").innerHTML =
    '<div class="done"><h2>'+esc(h)+'</h2><p class="mut">'+esc(p)+'</p>'
    + '<p class="mut">You can close this tab.</p></div>';
}
load().then(startWatch).catch(e => { document.getElementById("app").innerHTML = '<div class="empty">Failed to load: '+esc(e.message)+'</div>'; });
</script>
</body>
</html>`;
}
