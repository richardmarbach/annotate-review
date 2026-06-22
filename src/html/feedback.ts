import type { HtmlComment, HtmlReviewResult, HtmlSource } from "./types.ts";

function truncate(s: string, max: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}\u2026` : t;
}

function commentBlock(c: HtmlComment): string[] {
  const out: string[] = [];
  out.push("");
  out.push(`- **<${c.tag}>** \`${c.selector}\``);
  const text = truncate(c.text, 200);
  if (text) out.push(`  > ${text}`);
  for (const line of c.body.split("\n")) out.push(`  ${line}`);
  return out;
}

/** Identifying metadata shared by every annotatable source (html/markdown). */
export interface FeedbackSourceMeta {
  title: string;
  origin: string;
}

/** Per-artifact wording so the shared formatter reads correctly per mode. */
export interface FeedbackLabels {
  /** Heading lead, e.g. "HTML artifact" or "Markdown document". */
  artifact: string;
  /** Sentence describing what was annotated. */
  intro: string;
}

const HTML_LABELS: FeedbackLabels = {
  artifact: "HTML artifact",
  intro:
    "The reviewer annotated the rendered HTML artifact below. Each element comment is anchored " +
    "by a CSS selector and the text the element contained. Address each comment and the overall notes.",
};

/**
 * Render the human's annotations into a markdown message for the agent. Shared
 * across html / markdown modes so every source produces the same structured
 * message (overall notes + per-element entries: tag, selector, text, comment).
 * Returns null when there is nothing actionable to send.
 */
export function formatAnnotationFeedback(
  source: FeedbackSourceMeta,
  result: HtmlReviewResult,
  labels: FeedbackLabels,
): string | null {
  const summary = result.summary.trim();
  const comments = result.comments;
  if (!summary && comments.length === 0) return null;

  const out: string[] = [];
  out.push(`# ${labels.artifact} annotation: ${source.title}`);
  out.push(`Source: ${source.origin}`);
  out.push("");
  out.push(labels.intro);
  out.push("");

  if (summary) {
    out.push("## Overall notes");
    out.push(summary);
    out.push("");
  }

  if (comments.length > 0) {
    out.push("## Element comments");
    for (const c of comments) out.push(...commentBlock(c));
    out.push("");
  }

  return out.join("\n").trimEnd();
}

/**
 * Render the human's HTML annotations into a markdown message for the agent.
 * Returns null when there is nothing actionable to send.
 */
export function formatHtmlFeedback(
  source: HtmlSource,
  result: HtmlReviewResult,
): string | null {
  return formatAnnotationFeedback(source, result, HTML_LABELS);
}
