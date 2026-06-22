import { startHtmlReviewServer, type HtmlReviewServer } from "../html/server.ts";
import { markdownSourceToHtmlSource } from "./render.ts";
import type { MarkdownSource } from "./types.ts";

export type { HtmlReviewServer } from "../html/server.ts";

/**
 * Start an annotation server for a markdown source. The markdown is rendered to
 * a styled, script-free HTML document and then handed to the shared
 * {@link startHtmlReviewServer}, so the loopback bind, random port, one-time
 * token gate, and `script-src 'none'` artifact CSP all carry over unchanged.
 * This deliberately delegates rather than duplicating the server.
 */
export function startMarkdownReviewServer(
  source: MarkdownSource,
  signal?: AbortSignal,
): Promise<HtmlReviewServer> {
  return startHtmlReviewServer(markdownSourceToHtmlSource(source), signal);
}
