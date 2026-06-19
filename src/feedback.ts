import type { CommentLabel, LineComment, ReviewResult, ReviewSource } from "./types.ts";

const LABEL_TITLES: Record<CommentLabel, string> = {
  praise: "Praise",
  nitpick: "Nitpick",
  suggestion: "Suggestion",
  issue: "Issue",
  question: "Question",
  todo: "Todo",
};

function anchorLabel(c: LineComment): string {
  if (c.line <= 0) return "file-level";
  const end = Math.max(c.endLine, c.line);
  if (end > c.line) {
    return `${c.side === "old" ? "old lines" : "lines"} ${c.line}\u2013${end}`;
  }
  return `${c.side === "old" ? "old line" : "line"} ${c.line}`;
}

function groupByFile(comments: LineComment[]): Map<string, LineComment[]> {
  const map = new Map<string, LineComment[]>();
  for (const c of comments) {
    const arr = map.get(c.file) ?? [];
    arr.push(c);
    map.set(c.file, arr);
  }
  for (const arr of map.values()) {
    arr.sort((a, b) => a.line - b.line);
  }
  return map;
}

/**
 * Render the human's review into a markdown message for the agent. Returns null
 * when there is nothing actionable to send.
 */
export function formatFeedback(source: ReviewSource, result: ReviewResult): string | null {
  const summary = result.summary.trim();
  const comments = result.comments;
  const approved = result.approved === true;
  if (!summary && comments.length === 0 && !approved) return null;

  const viewedNote =
    result.viewed && result.viewed.length > 0
      ? ["## Files marked reviewed", ...result.viewed.map((f) => `- ${f}`), ""]
      : [];

  const out: string[] = [];
  if (approved) {
    out.push(`# Code review approved: ${source.title}`);
    if (source.url) out.push(`Source: ${source.url}`);
    out.push("");
    out.push(
      "The reviewer approved this change. No blocking issues were raised. " +
        (comments.length || summary
          ? "Optional notes follow — apply them at your discretion, then proceed."
          : "You may proceed (e.g. commit or continue)."),
    );
    out.push("");
    if (!summary && comments.length === 0) {
      out.push(...viewedNote);
      return out.join("\n").trimEnd();
    }
  } else {
    out.push(`# Code review feedback: ${source.title}`);
    if (source.url) out.push(`Source: ${source.url}`);
    out.push("");
    out.push(
      "The reviewer annotated the diff below. Address each inline comment and the overall notes. " +
        "Treat line references as anchors into the diff that was reviewed.",
    );
    out.push("");
  }

  if (summary) {
    out.push("## Overall notes");
    out.push(summary);
    out.push("");
  }

  if (comments.length > 0) {
    out.push("## Inline comments");
    const byFile = groupByFile(comments);
    for (const [file, fileComments] of byFile) {
      out.push("");
      out.push(`### ${file}`);
      for (const c of fileComments) {
        out.push("");
        const labelTag = c.label ? `**[${LABEL_TITLES[c.label]}]** ` : "";
        out.push(`- ${labelTag}**${anchorLabel(c)}:**`);
        if (c.lineContent.trim()) {
          out.push("  ```");
          for (const codeLine of c.lineContent.split("\n")) {
            out.push(`  ${codeLine}`);
          }
          out.push("  ```");
        }
        for (const bodyLine of c.body.split("\n")) {
          out.push(`  ${bodyLine}`);
        }
        if (c.suggestion !== undefined && c.suggestion.trim()) {
          out.push("  Suggested change:");
          out.push("  ```suggestion");
          for (const sugLine of c.suggestion.split("\n")) {
            out.push(`  ${sugLine}`);
          }
          out.push("  ```");
        }
        if (c.images && c.images.length > 0) {
          out.push("  Attached images:");
          for (const img of c.images) {
            const name = img.name || img.path;
            out.push(`  - ![${name}](${img.path})`);
          }
        }
      }
    }
    out.push("");
  }

  out.push(...viewedNote);
  return out.join("\n").trimEnd();
}
