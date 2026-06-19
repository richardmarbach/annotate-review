/**
 * Image upload + serve helpers for comment attachments.
 *
 * Uploaded images are stored under a temp directory and served back by path.
 * Mirrors plannotator's `packages/server/image.ts` (allowed-extension list,
 * temp upload dir, `validateImagePath` / `validateUploadExtension`), adapted to
 * our git-only scope and node:fs. We additionally constrain served paths to the
 * upload directory itself (the same "no escaping" path-safety guard used for
 * `/api/file-content` in §4), since the only images we serve are ones we wrote.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";

const ALLOWED_IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "bmp",
  "ico",
  "tiff",
  "tif",
  "avif",
]);

const EXT_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  ico: "image/x-icon",
  tiff: "image/tiff",
  tif: "image/tiff",
  avif: "image/avif",
};

/** Uploads directory under the OS temp dir, created on demand. */
export function getUploadDir(): string {
  const dir = join(tmpdir(), "annotate-review", "uploads");
  mkdirSync(dir, { recursive: true });
  return dir;
}

function getExtension(filePath: string): string {
  const lastDot = filePath.lastIndexOf(".");
  if (lastDot === -1) return "";
  return filePath.slice(lastDot + 1).toLowerCase();
}

function hasImageExtension(filePath: string): boolean {
  return ALLOWED_IMAGE_EXTENSIONS.has(getExtension(filePath));
}

/** MIME type for a resolved image path (defaults to a binary stream). */
export function mimeForPath(filePath: string): string {
  return EXT_MIME[getExtension(filePath)] ?? "application/octet-stream";
}

/**
 * Validate that a requested image path is safe to serve: it must resolve inside
 * the upload directory (no `..` traversal / absolute escape) and carry a
 * supported image extension.
 */
export function validateImagePath(rawPath: string): {
  valid: boolean;
  resolved: string;
  error?: string;
} {
  const dir = getUploadDir();
  const resolved = isAbsolute(rawPath) ? resolve(rawPath) : resolve(dir, rawPath);
  const rel = relative(dir, resolved);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    return { valid: false, resolved, error: "Path escapes the upload directory." };
  }
  if (!hasImageExtension(resolved)) {
    return { valid: false, resolved, error: "Path does not point to a supported image file." };
  }
  return { valid: true, resolved };
}

/** Validate an upload's extension, derived from its filename (default png). */
export function validateUploadExtension(fileName: string): {
  valid: boolean;
  ext: string;
  error?: string;
} {
  const ext = getExtension(fileName) || "png";
  if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
    return { valid: false, ext, error: `File extension ".${ext}" is not a supported image type.` };
  }
  return { valid: true, ext };
}

/**
 * Persist an uploaded image to the temp upload dir under a random name and
 * return its absolute path. Throws if the extension is unsupported.
 */
export function saveUpload(data: Buffer, fileName: string): { path: string; ext: string } {
  const extResult = validateUploadExtension(fileName);
  if (!extResult.valid) {
    throw new Error(extResult.error ?? "Unsupported image type.");
  }
  const dir = getUploadDir();
  const path = join(dir, `${randomUUID()}.${extResult.ext}`);
  writeFileSync(path, data);
  return { path, ext: extResult.ext };
}
