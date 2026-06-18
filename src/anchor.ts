import type { CommentSide } from "./types.ts";

export interface AnchorLine {
  oldLine?: number;
  newLine?: number;
  content: string;
}

export interface ResolvedAnchor {
  side: CommentSide;
  line: number;
  endLine: number;
  content: string;
}

/**
 * Resolve a selection of one or more diff lines into a single comment anchor.
 *
 * The selection's side is "new" if any selected line exists on the new side,
 * otherwise "old" (a pure deletion selection). `line`/`endLine` are the min/max
 * line numbers on that side, and `content` is the selected code joined by "\n".
 */
export function resolveAnchor(lines: AnchorLine[]): ResolvedAnchor {
  if (lines.length === 0) {
    return { side: "new", line: 0, endLine: 0, content: "" };
  }
  const hasNew = lines.some((l) => typeof l.newLine === "number");
  const side: CommentSide = hasNew ? "new" : "old";

  const nums: number[] = [];
  for (const l of lines) {
    const n = side === "new" ? l.newLine : l.oldLine;
    if (typeof n === "number") nums.push(n);
  }

  const line = nums.length ? Math.min(...nums) : 0;
  const endLine = nums.length ? Math.max(...nums) : 0;
  const content = lines.map((l) => l.content).join("\n");
  return { side, line, endLine, content };
}
