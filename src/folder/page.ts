import { THEME_PALETTE } from "../annotate/theme.ts";

export function renderFolderBrowserPage(token: string): string {
  // Safe to embed inside an inline <script>: escape `<` so a stray </script> can't break out.
  const tokenLiteral = JSON.stringify(token).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>annotate-folder</title>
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
  .pill { font-size: 11px; padding: 1px 7px; border-radius: 999px;
    border: 1px solid var(--border); color: var(--muted); }
  .layout { flex: 1; min-height: 0; display: flex; }
  aside { width: 360px; flex: none; border-right: 1px solid var(--border);
    background: var(--panel); overflow: auto; padding: 8px; }
  aside h3 { margin: 0 0 6px; font-size: 12px; color: var(--muted);
    text-transform: uppercase; letter-spacing: .04em; padding: 0 4px; }
  .folder { margin-bottom: 2px; }
  .folder > .fhead { display: flex; align-items: center; gap: 6px; width: 100%;
    text-align: left; border: 0; background: transparent; color: var(--muted);
    font: inherit; cursor: pointer; padding: 5px 6px; border-radius: 6px; }
  .folder > .fhead:hover { background: var(--panel2); color: var(--text); }
  .folder > .fhead .caret { flex: none; transition: transform .12s ease;
    color: var(--muted); }
  .folder.collapsed > .fhead .caret { transform: rotate(-90deg); }
  .folder > .fhead .fname { flex: 1; min-width: 0; overflow: hidden;
    text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
  .folder > .fhead .fcount { flex: none; }
  .folder.collapsed > .files { display: none; }
  .files { padding-left: 14px; }
  .file { display: flex; align-items: center; gap: 8px; width: 100%;
    text-align: left; border: 0; background: transparent; color: var(--text);
    font: inherit; cursor: pointer; padding: 5px 8px; border-radius: 6px; }
  .file:hover { background: var(--panel2); }
  .file.active { background: var(--sel); }
  .file .fileicon { flex: none; opacity: .5; }
  .file .filename { flex: 1; min-width: 0; overflow: hidden;
    text-overflow: ellipsis; white-space: nowrap; }
  .kind { font-size: 10px; padding: 0 6px; border-radius: 999px; flex: none;
    border: 1px solid var(--border); text-transform: uppercase; letter-spacing: .04em; }
  .kind.markdown { color: var(--accent); border-color: var(--accent); }
  .kind.html { color: var(--warn); border-color: var(--warn); }
  .main { flex: 1; min-width: 0; display: flex; align-items: center;
    justify-content: center; padding: 32px; }
  .empty { color: var(--muted); text-align: center; max-width: 420px; }
  .empty h2 { color: var(--text); font-weight: 600; margin: 0 0 8px; }
  .none { color: var(--muted); padding: 16px 6px; }
</style>
</head>
<body>
<div id="app"><div class="none" style="padding:40px">Loading file index…</div></div>
<script>
const TOKEN = ${tokenLiteral};
const api = (path, opts={}) => fetch(path, {
  ...opts, headers: { "x-review-token": TOKEN, "content-type": "application/json", ...(opts.headers||{}) }
});
const esc = (s) => (s==null?"":String(s)).replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));

let INDEX = null;
const collapsed = new Set();
let active = null;

const CARET = '<svg class="caret" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg>';
const FILEICON = '<svg class="fileicon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>';

function folderLabel(dir){ return dir === "" ? "(root)" : dir; }

function render(){
  if(!INDEX){ return; }
  const root = String(INDEX.root||"").split(/[\\/]/).pop() || INDEX.root;
  const total = INDEX.entries.length;
  let aside = '<h3>Files</h3>';
  if(total === 0){
    aside += '<div class="none">No annotatable files found.</div>';
  } else {
    for(const g of INDEX.groups){
      const isCollapsed = collapsed.has(g.dir);
      aside += '<div class="folder'+(isCollapsed?" collapsed":"")+'" data-dir="'+esc(g.dir)+'">'
        + '<button class="fhead" onclick="toggleFolder('+JSON.stringify(g.dir).replace(/"/g,"&quot;")+')">'
        + CARET
        + '<span class="fname">'+esc(folderLabel(g.dir))+'</span>'
        + '<span class="pill fcount">'+g.files.length+'</span></button>'
        + '<div class="files">';
      for(const f of g.files){
        const isActive = f.relPath === active;
        aside += '<button class="file'+(isActive?" active":"")+'" title="'+esc(f.relPath)+'" '
          + 'onclick="selectFile('+JSON.stringify(f.relPath).replace(/"/g,"&quot;")+')">'
          + FILEICON
          + '<span class="filename">'+esc(f.name)+'</span>'
          + '<span class="kind '+esc(f.kind)+'">'+(f.kind==="markdown"?"md":"html")+'</span></button>';
      }
      aside += '</div></div>';
    }
  }
  const main = '<div class="empty"><h2>Pick a file to annotate</h2>'
    + '<p>Choose a file from the list on the left. It opens in the annotation '
    + 'view where you can hover and click elements to attach comments.</p></div>';
  document.getElementById("app").innerHTML =
    '<header><span class="title" title="'+esc(INDEX.root)+'">'+esc(root)+'</span>'
    + '<span class="badge">'+total+' file'+(total===1?"":"s")+'</span>'
    + '<span class="spacer"></span></header>'
    + '<div class="layout"><aside id="side">'+aside+'</aside>'
    + '<div class="main" id="main">'+main+'</div></div>';
}

function toggleFolder(dir){
  if(collapsed.has(dir)) collapsed.delete(dir);
  else collapsed.add(dir);
  render();
}

function selectFile(relPath){
  active = relPath;
  render();
  api("/api/select", { method:"POST", body: JSON.stringify({ path: relPath }) })
    .then(r => { if(r && r.redirected) location.href = r.url; })
    .catch(() => {});
}

async function load(){
  INDEX = await (await api("/api/index")).json();
  render();
}

load().catch(e => {
  document.getElementById("app").innerHTML = '<div class="none" style="padding:40px">Failed to load: '+esc(e.message)+'</div>';
});
</script>
</body>
</html>`;
}
