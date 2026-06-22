/**
 * HTML-to-Markdown conversion via Turndown.
 *
 * Used when a non-`.md` URL is annotated: the fetched HTML is converted to
 * clean reader-style markdown before it re-enters the markdown render pipeline
 * (§1.3). Mirrors plannotator's `packages/shared/html-to-markdown.ts`.
 */

import TurndownService from "turndown";
// @ts-expect-error — @joplin/turndown-plugin-gfm ships JS only, no type declarations.
import { gfm } from "@joplin/turndown-plugin-gfm";

const td = new TurndownService({
  headingStyle: "atx",
  codeBlockStyle: "fenced",
  bulletListMarker: "-",
});

td.use(gfm);

// Drop these tags (and their text content) entirely. Turndown leaves
// unrecognised elements blank, but the text inside <script>/<style> would
// otherwise leak into the output as plain text.
td.remove(["style", "script", "noscript"]);

/**
 * Convert an HTML string to Markdown.
 *
 * Uses a module-level Turndown singleton (stateless, safe to reuse). GFM
 * tables, strikethrough, and task lists are supported via turndown-plugin-gfm.
 */
export function htmlToMarkdown(html: string): string {
  return td.turndown(html);
}
