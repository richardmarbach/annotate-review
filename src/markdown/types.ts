import type { HtmlOriginKind } from "../html/types.ts";

export interface MarkdownSource {
  kind: "markdown";
  /** Human-friendly title (first `# heading`, filename, or hostname). */
  title: string;
  /** Where the markdown came from: an absolute file path or a URL. */
  origin: string;
  originKind: HtmlOriginKind;
  /** The raw markdown to render and annotate. */
  markdown: string;
}

// The annotation result is shared with the HTML pipeline so the feedback
// formatter stays common across html / markdown / folder modes.
export type { HtmlComment, HtmlReviewResult } from "../html/types.ts";
