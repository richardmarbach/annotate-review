/**
 * Sanitize an HTML fragment for injection into the annotation page.
 *
 * plannotator uses DOMPurify, which needs a browser DOM. This pipeline renders
 * markdown in plain Node, so we strip the same threat classes with a
 * string-based pass: dangerous elements (and their contents), event-handler
 * attributes, and `javascript:` URLs. This is belt-and-suspenders — the served
 * artifact is also sandboxed in an iframe under a `script-src 'none'` CSP — but
 * it keeps obviously-active content out of the rendered fragment.
 */

// Elements removed wholesale, including any inner content.
const DANGEROUS_ELEMENTS = [
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "applet",
  "noscript",
  "template",
];

// Void/standalone elements that carry no closing tag — drop the open tag only.
const DANGEROUS_VOID_ELEMENTS = ["link", "meta", "base"];

function stripElementWithContent(html: string, tag: string): string {
  const re = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, "gi");
  const open = new RegExp(`<${tag}\\b[^>]*\\/?>`, "gi");
  return html.replace(re, "").replace(open, "");
}

function stripVoidElement(html: string, tag: string): string {
  return html.replace(new RegExp(`<${tag}\\b[^>]*\\/?>`, "gi"), "");
}

// Strip on* event-handler attributes (onclick, onerror, …) in any quote style.
function stripEventHandlers(html: string): string {
  return html
    .replace(/\son[a-z]+\s*=\s*"[^"]*"/gi, "")
    .replace(/\son[a-z]+\s*=\s*'[^']*'/gi, "")
    .replace(/\son[a-z]+\s*=\s*[^\s">]+/gi, "");
}

// Neutralize javascript:/vbscript: in href/src by dropping the attribute.
function stripScriptUrls(html: string): string {
  const proto = /(?:javascript|vbscript)\s*:/i;
  return html.replace(
    /\s(href|src|xlink:href)\s*=\s*("[^"]*"|'[^']*'|[^\s">]+)/gi,
    (match, _name, value: string) => {
      const unquoted = value.replace(/^["']|["']$/g, "");
      return proto.test(unquoted.trim()) ? "" : match;
    },
  );
}

/** Remove active/dangerous markup from a rendered HTML fragment. */
export function sanitizeRenderedHtml(html: string): string {
  let out = html;
  for (const tag of DANGEROUS_ELEMENTS) out = stripElementWithContent(out, tag);
  for (const tag of DANGEROUS_VOID_ELEMENTS) out = stripVoidElement(out, tag);
  out = stripEventHandlers(out);
  out = stripScriptUrls(out);
  return out;
}
