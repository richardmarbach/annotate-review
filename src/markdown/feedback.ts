import {
  type FeedbackLabels,
  formatAnnotationFeedback,
} from "../html/feedback.ts";
import type { HtmlReviewResult } from "../html/types.ts";
import type { MarkdownSource } from "./types.ts";

const MARKDOWN_LABELS: FeedbackLabels = {
  artifact: "Markdown document",
  intro:
    "The reviewer annotated the rendered markdown document below. Each element comment is anchored " +
    "by a CSS selector and the text the element contained. Address each comment and the overall notes.",
};

/**
 * Render the human's markdown annotations into a message for the agent. Reuses
 * the shared {@link formatAnnotationFeedback} core so a markdown submission
 * produces the same structured message as the HTML pipeline (overall notes +
 * per-element entries: tag, selector, captured text, comment); only the
 * artifact wording differs. Returns null when there is nothing to send.
 */
export function formatMarkdownFeedback(
  source: MarkdownSource,
  result: HtmlReviewResult,
): string | null {
  return formatAnnotationFeedback(source, result, MARKDOWN_LABELS);
}
