import {
  type FeedbackLabels,
  formatAnnotationFeedback,
} from "../html/feedback.ts";
import type { FileEntryKind } from "./types.ts";
import type { FolderFileFeedback, FolderReviewResult } from "./types.ts";

const MARKDOWN_LABELS: FeedbackLabels = {
  artifact: "Markdown document",
  intro:
    "The reviewer annotated the rendered markdown document below. Each element comment is anchored " +
    "by a CSS selector and the text the element contained. Address each comment and the overall notes.",
};

const HTML_LABELS: FeedbackLabels = {
  artifact: "HTML artifact",
  intro:
    "The reviewer annotated the rendered HTML artifact below. Each element comment is anchored " +
    "by a CSS selector and the text the element contained. Address each comment and the overall notes.",
};

function labelsFor(kind: FileEntryKind): FeedbackLabels {
  return kind === "markdown" ? MARKDOWN_LABELS : HTML_LABELS;
}

/**
 * Render one folder file's annotations into a message for the agent. The file's
 * relative path is used as both the title and `Source:` line so every emitted
 * message is unambiguously attributed to the file it belongs to (mirroring
 * plannotator's `File: {{filePath}}` header). Returns null when the file has
 * nothing actionable to send.
 */
export function formatFolderFileFeedback(file: FolderFileFeedback): string | null {
  return formatAnnotationFeedback(
    { title: file.relPath, origin: file.relPath },
    file.result,
    labelsFor(file.kind),
  );
}

/**
 * Render every annotated file in a folder session, each as its own
 * path-attributed block, separated by a horizontal rule. Files with no
 * actionable annotations are skipped. Returns null when nothing was annotated.
 */
export function formatFolderFeedback(result: FolderReviewResult): string | null {
  const blocks: string[] = [];
  for (const file of result.files) {
    const block = formatFolderFileFeedback(file);
    if (block) blocks.push(block);
  }
  if (blocks.length === 0) return null;
  return blocks.join("\n\n---\n\n");
}
