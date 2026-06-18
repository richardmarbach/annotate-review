import type { LineComment, ReviewResult, ReviewSource } from "./types.ts";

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
  if (!summary && comments.length === 0) return null;

  const out: string[] = [];
  out.push(`# Code review feedback: ${source.title}`);
  if (source.url) out.push(`Source: ${source.url}`);
  out.push("");
  out.push(
    "The reviewer annotated the diff below. Address each inline comment and the overall notes. " +
      "Treat line references as anchors into the diff that was reviewed.",
  );
  out.push("");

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
        out.push(`- **${anchorLabel(c)}:**`);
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
      }
    }
    out.push("");
  }

  return out.join("\n").trimEnd();
}
