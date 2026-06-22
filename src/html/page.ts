import { THEME_PALETTE } from "../annotate/theme.ts";

export function renderHtmlAnnotatePage(token: string): string {
  // Safe to embed inside an inline <script>: escape `<` so a stray </script> can't break out.
  const tokenLiteral = JSON.stringify(token).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>annotate-html</title>
<style>
  ${THEME_PALETTE}
  * { box-sizing: border-box; }
  html, body { height: 100%; }
  body { margin: 0; background: var(--bg); color: var(--text);
    font: 13px/1.5 ui-sans-serif, system-ui, -apple-system, sans-serif;
    display: flex; flex-direction: column; }
  code, .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  header { flex: none; background: var(--panel); border-bottom: 1px solid var(--border);
    padding: 10px 16px; display: flex; align-items: center; gap: 12px; }
  header .title { font-weight: 600; min-width: 0; overflow: hidden;
    text-overflow: ellipsis; white-space: nowrap; }
  header .badge { font-size: 11px; color: var(--muted); padding: 1px 7px;
    border: 1px solid var(--border); border-radius: 999px; }
  header .spacer { flex: 1; }
  button { font: inherit; cursor: pointer; border-radius: 6px; padding: 6px 12px;
    border: 1px solid var(--border); background: var(--panel2); color: var(--text); }
  button:hover { border-color: var(--accent); }
  button.primary { background: #238636; border-color: #2ea043; color: #fff; }
  button.primary:hover { background: #2ea043; }
  button.ghost { background: transparent; }
  .pill { font-size: 11px; padding: 1px 7px; border-radius: 999px;
    border: 1px solid var(--border); color: var(--muted); }
  .layout { flex: 1; min-height: 0; display: flex; }
  .frame-wrap { flex: 1; min-width: 0; background: #fff; }
  iframe { width: 100%; height: 100%; border: 0; display: block; background: #fff; }
  aside { width: 340px; flex: none; border-left: 1px solid var(--border);
    background: var(--panel); overflow: auto; padding: 12px; }
  aside h3 { margin: 0 0 6px; font-size: 12px; color: var(--muted);
    text-transform: uppercase; letter-spacing: .04em; }
  .hint { color: var(--muted); font-size: 12px; margin: 0 0 12px; }
  label { display: block; color: var(--muted); margin-bottom: 6px; font-size: 12px; }
  textarea { width: 100%; background: var(--bg); color: var(--text);
    border: 1px solid var(--border); border-radius: 6px; padding: 8px;
    font-family: ui-monospace, monospace; font-size: 12px; resize: vertical; }
  .summary { margin-bottom: 16px; }
  .cmt { background: var(--bg); border: 1px solid var(--border);
    border-left: 3px solid var(--warn); border-radius: 6px; padding: 8px 10px;
    margin-bottom: 8px; cursor: pointer; }
  .cmt:hover { border-color: var(--accent); }
  .cmt .loc { font-size: 11px; color: var(--accent); margin-bottom: 4px;
    word-break: break-word; }
  .cmt .loc .tag { color: var(--warn); }
  .cmt .body { white-space: pre-wrap; word-break: break-word; }
  .cmt .row { display: flex; gap: 8px; margin-top: 6px; }
  .cmt .row button { padding: 2px 8px; font-size: 12px; }
  .editor { background: var(--bg); border: 1px solid var(--accent);
    border-radius: 6px; padding: 8px 10px; margin-bottom: 12px; }
  .editor .loc { font-size: 11px; color: var(--accent); margin-bottom: 4px;
    word-break: break-word; }
  .editor .row { display: flex; gap: 8px; margin-top: 6px; justify-content: flex-end; }
  .empty { color: var(--muted); padding: 16px 4px; }
  .done { max-width: 520px; margin: 80px auto; text-align: center; }
  .done h2 { color: #3fb950; }
  .mut { color: var(--muted); }
</style>
</head>
<body>
<div id="app"><div class="empty" style="padding:40px">Loading artifact…</div></div>
<script>
const TOKEN = ${tokenLiteral};
const api = (path, opts={}) => fetch(path, {
  ...opts, headers: { "x-review-token": TOKEN, "content-type": "application/json", ...(opts.headers||{}) }
});
const esc = (s) => (s==null?"":String(s)).replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
// Source badge: hostname for URLs, basename for files (matches plannotator DocBadges).
function sourceLabel(s){
  if(s.originKind === "url"){ try { return new URL(s.origin).hostname; } catch(e){ return s.origin; } }
  return String(s.origin||"").split(/[\\/]/).pop() || s.origin;
}
function sourceBadge(s){
  if(!s || !s.origin) return "";
  const label = sourceLabel(s);
  return '<span class="badge" title="'+esc(s.origin)+'">'+esc(truncate(label,60))+'</span>';
}
const truncate = (s, n) => { const t=(s||"").replace(/\\s+/g," ").trim(); return t.length>n ? t.slice(0,n-1)+"…" : t; };

const comments = new Map(); // id -> {selector, tag, text, body}
let DATA = null;
let nextId = 1;
let editing = null;   // {id?, selector, tag, text, prefill}
let idoc = null;      // the artifact iframe document
let hovered = null;

const STYLE_ID = "__ar-style";
const HL_CSS = ""
  + ".__ar-hover{outline:2px dashed #58a6ff !important;outline-offset:1px !important;cursor:pointer !important;}"
  + ".__ar-commented{outline:2px solid #d29922 !important;outline-offset:1px !important;}"
  + ".__ar-active{outline:2px solid #58a6ff !important;outline-offset:1px !important;}"
  + ".__ar-flash{animation:__ar-flash .9s ease-out;}"
  + "@keyframes __ar-flash{0%{background:rgba(88,166,255,.45);}100%{background:transparent;}}";

function selectorFor(el){
  if(!el || el.nodeType !== 1) return "";
  if(el.id) return "#"+CSS.escape(el.id);
  const parts = [];
  let node = el;
  while(node && node.nodeType === 1 && node !== idoc.body && node.tagName !== "HTML"){
    if(node.id){ parts.unshift("#"+CSS.escape(node.id)); break; }
    let part = node.tagName.toLowerCase();
    const parent = node.parentElement;
    if(parent){
      const same = Array.from(parent.children).filter(c => c.tagName === node.tagName);
      if(same.length > 1) part += ":nth-of-type("+(same.indexOf(node)+1)+")";
    }
    parts.unshift(part);
    node = parent;
  }
  return parts.join(" > ");
}

function describe(el){
  return { selector: selectorFor(el), tag: el.tagName.toLowerCase(), text: truncate(el.textContent, 240) };
}

function frameReady(){
  const frame = document.getElementById("frame");
  if(!frame) return;
  try { idoc = frame.contentDocument; } catch(e){ idoc = null; }
  if(!idoc) return;
  if(!idoc.getElementById(STYLE_ID)){
    const st = idoc.createElement("style");
    st.id = STYLE_ID; st.textContent = HL_CSS;
    (idoc.head || idoc.documentElement).appendChild(st);
  }
  idoc.addEventListener("mouseover", onHover, true);
  idoc.addEventListener("mouseout", onHoverOut, true);
  idoc.addEventListener("click", onPick, true);
  idoc.addEventListener("submit", e => e.preventDefault(), true);
  applyHighlights();
}

function selectable(el){
  return el && el.nodeType === 1 && el !== idoc.body && el !== idoc.documentElement
    && el.tagName !== "HTML" && el.tagName !== "HEAD";
}
function onHover(e){
  if(window.__done) return;
  const el = e.target;
  if(!selectable(el)) return;
  if(hovered && hovered !== el) hovered.classList.remove("__ar-hover");
  hovered = el; el.classList.add("__ar-hover");
}
function onHoverOut(e){ if(e.target && e.target.classList) e.target.classList.remove("__ar-hover"); }
function onPick(e){
  if(window.__done) return;
  const el = e.target;
  if(!selectable(el)) return;
  e.preventDefault(); e.stopPropagation();
  el.classList.remove("__ar-hover");
  const d = describe(el);
  editing = { selector: d.selector, tag: d.tag, text: d.text, prefill: "" };
  render(); focusEditor();
}

function applyHighlights(){
  if(!idoc) return;
  idoc.querySelectorAll(".__ar-commented,.__ar-active").forEach(el => {
    el.classList.remove("__ar-commented"); el.classList.remove("__ar-active");
  });
  for(const c of comments.values()){
    let el; try { el = idoc.querySelector(c.selector); } catch(e){ el = null; }
    if(el) el.classList.add("__ar-commented");
  }
  if(editing && editing.selector){
    let el; try { el = idoc.querySelector(editing.selector); } catch(e){ el = null; }
    if(el) el.classList.add("__ar-active");
  }
}

function reveal(selector){
  if(!idoc) return;
  let el; try { el = idoc.querySelector(selector); } catch(e){ el = null; }
  if(!el) return;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.classList.remove("__ar-flash"); void el.offsetWidth; el.classList.add("__ar-flash");
}

async function load(){
  DATA = await (await api("/api/review")).json();
  const s = DATA.source;
  document.getElementById("app").innerHTML =
    '<header><span class="title" title="'+esc(s.origin)+'">'+esc(s.title)+'</span>'
    + sourceBadge(s)
    + '<span class="spacer"></span>'
    + '<span class="pill" id="count">0 comments</span>'
    + '<button class="ghost" onclick="cancel()">Cancel</button>'
    + '<button class="primary" onclick="submit()">Send annotations</button></header>'
    + '<div class="layout"><div class="frame-wrap">'
    + '<iframe id="frame" src="/artifact" sandbox="allow-same-origin"></iframe>'
    + '</div><aside id="side"></aside></div>';
  document.getElementById("frame").addEventListener("load", frameReady);
  render();
}

function render(){
  const side = document.getElementById("side");
  if(!side) return;
  let html = '<div class="hint">Hover the artifact and click any element to attach a comment.</div>';
  html += '<div class="summary"><label>Overall notes (optional)</label>'
    + '<textarea id="summary" rows="3" placeholder="High-level feedback for the agent…" '
    + 'oninput="window.__summary=this.value">'+esc(window.__summary||"")+'</textarea></div>';

  if(editing){
    const loc = '<span class="tag">&lt;'+esc(editing.tag)+'&gt;</span> '+esc(truncate(editing.text,80) || editing.selector);
    html += '<div class="editor"><div class="loc">'+loc+'</div>'
      + '<textarea id="ed" rows="3" placeholder="Comment on this element… (Ctrl+Enter to save)" '
      + 'onkeydown="if(event.ctrlKey&&event.key===\\'Enter\\'){save()}">'+esc(editing.prefill||"")+'</textarea>'
      + '<div class="row"><button onclick="cancelEdit()">Cancel</button>'
      + '<button class="primary" onclick="save()">Save</button></div></div>';
  }

  html += '<h3>Comments</h3>';
  if(comments.size === 0){
    html += '<div class="empty">No comments yet.</div>';
  } else {
    for(const [id, c] of comments){
      const loc = '<span class="tag">&lt;'+esc(c.tag)+'&gt;</span> '+esc(truncate(c.text,70) || c.selector);
      html += '<div class="cmt" onclick="reveal('+JSON.stringify(c.selector).replace(/"/g,"&quot;")+')">'
        + '<div class="loc">'+loc+'</div>'
        + '<div class="body">'+esc(c.body)+'</div>'
        + '<div class="row"><button onclick="event.stopPropagation();editComment('+id+')">Edit</button>'
        + '<button onclick="event.stopPropagation();deleteComment('+id+')">Delete</button></div></div>';
    }
  }
  side.innerHTML = html;
  const count = document.getElementById("count");
  if(count) count.textContent = comments.size + " comment" + (comments.size===1?"":"s");
  applyHighlights();
}

function focusEditor(){ const e = document.getElementById("ed"); if(e){ e.focus(); e.selectionStart = e.value.length; } }

function save(){
  if(!editing) return;
  const ta = document.getElementById("ed");
  const v = ta ? ta.value.trim() : "";
  const id = editing.id || nextId++;
  if(v) comments.set(id, { selector: editing.selector, tag: editing.tag, text: editing.text, body: v });
  else comments.delete(id);
  editing = null; render();
}
function editComment(id){
  const c = comments.get(id); if(!c) return;
  editing = { id, selector: c.selector, tag: c.tag, text: c.text, prefill: c.body };
  render(); focusEditor(); reveal(c.selector);
}
function deleteComment(id){ comments.delete(id); render(); }
function cancelEdit(){ editing = null; render(); }

async function submit(){
  const out = [];
  for(const c of comments.values()) out.push({ selector:c.selector, tag:c.tag, text:c.text, body:c.body });
  await api("/api/submit", { method:"POST", body: JSON.stringify({ summary: window.__summary||"", comments: out }) });
  finish("Annotations sent", out.length + " comment" + (out.length===1?"":"s") + " sent to the agent.");
}
async function cancel(){
  await api("/api/cancel", { method:"POST", body:"{}" });
  finish("Annotation cancelled", "No feedback was sent.");
}
function finish(h, p){ window.__done = true; showDone(h, p); closeTab(); }
function closeTab(){ setTimeout(() => { try { window.close(); } catch(e){} }, 120); }
function closedElsewhere(){
  if(window.__done) return;
  window.__done = true;
  showDone("Annotation closed", "This was completed in the terminal.");
  closeTab();
}
function showDone(h, p){
  document.getElementById("app").innerHTML =
    '<div class="done"><h2>'+esc(h)+'</h2><p class="mut">'+esc(p)+'</p>'
    + '<p class="mut">You can close this tab.</p></div>';
}
function startWatch(){
  setInterval(async () => {
    if(window.__done) return;
    try { const r = await api("/api/status"); if(!r.ok) return; const d = await r.json(); if(!d.open) closedElsewhere(); }
    catch(e){ closedElsewhere(); }
  }, 1000);
}

load().then(startWatch).catch(e => {
  document.getElementById("app").innerHTML = '<div class="empty" style="padding:40px">Failed to load: '+esc(e.message)+'</div>';
});
</script>
</body>
</html>`;
}
