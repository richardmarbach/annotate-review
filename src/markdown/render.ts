import { marked } from "marked";
import { THEME_PALETTE } from "../annotate/theme.ts";
import type { HtmlSource } from "../html/types.ts";
import { sanitizeRenderedHtml } from "./sanitize.ts";
import type { MarkdownSource } from "./types.ts";

// Rendered-document chrome. The palette mirrors src/html/page.ts so a markdown
// artifact reads as part of the same tool. The document is served under a
// `script-src 'none'` CSP and loaded in a sandboxed iframe, so inline <style>
// is fine but no scripts run here.
const DOCUMENT_STYLE = `
  ${THEME_PALETTE}
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 32px 24px;
    background: var(--bg); color: var(--text);
    font: 15px/1.7 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  }
  .markdown-body { max-width: 860px; margin: 0 auto; }
  .markdown-body > :first-child { margin-top: 0; }
  h1, h2, h3, h4, h5, h6 {
    margin: 1.6em 0 0.6em; line-height: 1.25; font-weight: 600; color: var(--text);
  }
  h1 { font-size: 2em; padding-bottom: .3em; border-bottom: 1px solid var(--border); }
  h2 { font-size: 1.5em; padding-bottom: .3em; border-bottom: 1px solid var(--border); }
  h3 { font-size: 1.25em; }
  h4 { font-size: 1em; }
  h5 { font-size: .9em; }
  h6 { font-size: .85em; color: var(--muted); }
  p, ul, ol, blockquote, table, pre { margin: 0 0 1em; }
  a { color: var(--accent); text-decoration: none; }
  a:hover { text-decoration: underline; }
  ul, ol { padding-left: 2em; }
  li { margin: .25em 0; }
  li > input[type="checkbox"] { margin-right: .5em; }
  blockquote {
    margin-left: 0; padding: 0 1em; color: var(--muted);
    border-left: .25em solid var(--border);
  }
  code {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: .9em; background: rgba(110,118,129,.18);
    padding: .2em .4em; border-radius: 6px;
  }
  pre {
    background: var(--panel); border: 1px solid var(--border); border-radius: 8px;
    padding: 14px 16px; overflow: auto;
  }
  pre code { background: transparent; padding: 0; font-size: .875em; }
  table { border-collapse: collapse; display: block; overflow: auto; width: 100%; }
  th, td { padding: 6px 13px; border: 1px solid var(--border); }
  th { background: var(--panel); font-weight: 600; }
  tr:nth-child(2n) { background: rgba(110,118,129,.08); }
  img { max-width: 100%; height: auto; }
  hr { height: 1px; margin: 1.6em 0; border: 0; background: var(--border); }
`;

/**
 * Render markdown to a complete, styled, script-free HTML document suitable for
 * serving as an annotation artifact. GFM is enabled (tables, task lists, fenced
 * code). The rendered fragment is sanitized before it reaches the page.
 */
export function renderMarkdownToHtml(markdown: string, title?: string): string {
  const fragment = marked.parse(markdown, { gfm: true, async: false }) as string;
  const safe = sanitizeRenderedHtml(fragment);
  const docTitle = (title ?? "Markdown").replace(/[<>&]/g, (c) =>
    c === "<" ? "&lt;" : c === ">" ? "&gt;" : "&amp;",
  );
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${docTitle}</title>
<style>${DOCUMENT_STYLE}</style>
</head>
<body>
<article class="markdown-body">
${safe}
</article>
</body>
</html>`;
}

/**
 * Bridge a markdown source onto the existing HTML annotation pipeline: render
 * its markdown to a styled document and present it as an {@link HtmlSource} so
 * `startHtmlReviewServer` and the annotation page work unchanged. The selector
 * anchoring (hover-highlight, click-to-comment) operates on the rendered DOM.
 */
export function markdownSourceToHtmlSource(source: MarkdownSource): HtmlSource {
  return {
    kind: "html",
    title: source.title,
    origin: source.origin,
    originKind: source.originKind,
    html: renderMarkdownToHtml(source.markdown, source.title),
  };
}
