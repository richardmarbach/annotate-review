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

/**
 * Render the human's HTML annotations into a markdown message for the agent.
 * Returns null when there is nothing actionable to send.
 */
export function formatHtmlFeedback(
  source: HtmlSource,
  result: HtmlReviewResult,
): string | null {
  const summary = result.summary.trim();
  const comments = result.comments;
  if (!summary && comments.length === 0) return null;

  const out: string[] = [];
  out.push(`# HTML artifact annotation: ${source.title}`);
  out.push(`Source: ${source.origin}`);
  out.push("");
  out.push(
    "The reviewer annotated the rendered HTML artifact below. Each element comment is anchored " +
      "by a CSS selector and the text the element contained. Address each comment and the overall notes.",
  );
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
