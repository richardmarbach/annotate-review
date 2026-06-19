/**
 * Server-side annotation draft storage.
 *
 * Persists in-progress drafts (summary + comments) to a temp directory so a
 * reload after the page is closed — or a server crash — doesn't lose work.
 * Each draft is keyed by a content hash of the diff it was created against, so
 * the same review restores its own draft across restarts.
 *
 * Mirrors plannotator's `packages/shared/draft.ts` (contentHash + write-then-
 * rename save), adapted to our git-only scope and node:fs.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Drafts directory under the OS temp dir, created on demand. */
export function getDraftDir(): string {
  const dir = join(tmpdir(), "annotate-review", "drafts");
  mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Stable key from content using a truncated SHA-256. The same content always
 * produces the same key across server restarts.
 */
export function contentHash(content: string): string {
  return createHash("sha256").update(content).digest("hex").slice(0, 16);
}

/** Save a draft to disk (atomic write-then-rename so a crash can't truncate it). */
export function saveDraft(key: string, data: unknown): void {
  const dir = getDraftDir();
  const finalPath = join(dir, `${key}.json`);
  const tmpPath = `${finalPath}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(data), "utf8");
  renameSync(tmpPath, finalPath);
}

/** Load a draft from disk. Returns null if not found or unreadable. */
export function loadDraft(key: string): unknown | null {
  const filePath = join(getDraftDir(), `${key}.json`);
  try {
    if (!existsSync(filePath)) return null;
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

/** Delete a draft from disk. No-op if not found. */
export function deleteDraft(key: string): void {
  const filePath = join(getDraftDir(), `${key}.json`);
  try {
    if (existsSync(filePath)) unlinkSync(filePath);
  } catch {
    // Ignore delete failures.
  }
}
