export type HtmlOriginKind = "file" | "url";

export interface HtmlSource {
  kind: "html";
  /** Human-friendly title (document <title>, filename, or hostname). */
  title: string;
  /** Where the HTML came from: an absolute file path or a URL. */
  origin: string;
  originKind: HtmlOriginKind;
  /** The raw HTML to render and annotate. */
  html: string;
}

export interface HtmlComment {
  /** CSS selector path locating the annotated element in the rendered DOM. */
  selector: string;
  /** Lowercase tag name of the element (e.g. "h2", "p", "button"). */
  tag: string;
  /** Trimmed, whitespace-collapsed text the element contained. */
  text: string;
  body: string;
}

export interface HtmlReviewResult {
  summary: string;
  comments: HtmlComment[];
}
