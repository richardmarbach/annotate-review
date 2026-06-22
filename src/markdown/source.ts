import { readFile } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve } from "node:path";
import { htmlToMarkdown } from "./html-to-markdown.ts";
import type { MarkdownSource } from "./types.ts";

export interface MarkdownFileTarget {
  kind: "file";
  path: string;
}

export interface MarkdownUrlTarget {
  kind: "url";
  url: string;
}

export type MarkdownTarget = MarkdownFileTarget | MarkdownUrlTarget;

const MARKDOWN_EXT = /\.mdx?$/i;
const HTML_EXT = /\.html?$/i;

/** Classify the command argument into a markdown annotation target. */
export function parseMarkdownTarget(arg: string): MarkdownTarget | { error: string } {
  const trimmed = arg.trim();
  if (!trimmed) {
    return {
      error: "Pass a local markdown file (e.g. notes.md) or a URL to annotate.",
    };
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return { kind: "url", url: trimmed };
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    return { error: "Only http(s) URLs and local file paths are supported." };
  }
  return { kind: "file", path: trimmed };
}

/** True when a path or URL looks like a markdown document (`.md`/`.mdx`). */
export function isMarkdownPath(value: string): boolean {
  const withoutQuery = value.split(/[?#]/, 1)[0];
  return MARKDOWN_EXT.test(withoutQuery);
}

/** True when a path or URL looks like an HTML document (`.html`/`.htm`). */
export function isHtmlPath(value: string): boolean {
  const withoutQuery = value.split(/[?#]/, 1)[0];
  return HTML_EXT.test(withoutQuery);
}

/** Abort the fetch if the origin server is slow to respond. */
const FETCH_TIMEOUT_MS = 30_000;
/** Refuse to buffer responses larger than this (defends against memory abuse). */
const MAX_BODY_BYTES = 10 * 1024 * 1024;
const MAX_REDIRECTS = 10;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

// Private/loopback IPv4 ranges; matched against the WHATWG URL hostname getter.
const PRIVATE_IPV4 =
  /^(10\.\d{1,3}|192\.168|172\.(1[6-9]|2\d|3[01])|169\.254)\.\d{1,3}\.\d{1,3}$/;
// Bracketed IPv6 private/reserved prefixes (the hostname getter keeps brackets).
const PRIVATE_IPV6 = /^\[(::1|::ffff:|fe80:|fc[0-9a-f]{2}:|fd[0-9a-f]{2}:)/i;

/**
 * True when a URL points at a loopback/private/link-local host. Used to block
 * SSRF via redirects: a public URL must not be able to redirect our fetch into
 * the local network (e.g. cloud metadata endpoints, internal services).
 */
export function isLocalUrl(url: string): boolean {
  try {
    const { hostname } = new URL(url);
    if (
      hostname === "localhost" ||
      hostname === "::1" ||
      hostname === "[::1]" ||
      hostname === "0.0.0.0" ||
      hostname.endsWith(".local") ||
      /^127\./.test(hostname) ||
      PRIVATE_IPV4.test(hostname)
    ) {
      return true;
    }
    return PRIVATE_IPV6.test(hostname);
  } catch {
    return false;
  }
}

export interface FetchedDocument {
  body: string;
  contentType: string;
}

/** Read a response body, refusing anything over `MAX_BODY_BYTES`. */
async function readBodyWithLimit(res: Response): Promise<string> {
  const contentLength = res.headers.get("content-length");
  if (contentLength) {
    const bytes = Number.parseInt(contentLength, 10);
    if (Number.isFinite(bytes) && bytes > MAX_BODY_BYTES) {
      await res.body?.cancel();
      throw new Error(`Response too large (${Math.round(bytes / 1024 / 1024)}MB, max 10MB).`);
    }
  }
  const reader = res.body?.getReader();
  if (!reader) {
    const text = await res.text();
    if (text.length > MAX_BODY_BYTES) {
      throw new Error("Response too large (max 10MB).");
    }
    return text;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new Error("Response too large (max 10MB).");
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/**
 * Fetch a user-supplied http(s) URL with the SSRF/abuse guards plannotator
 * applies to its third-party fetch path:
 *  - a 30s timeout via `AbortController`;
 *  - manual redirect following capped at `MAX_REDIRECTS`, re-validating every
 *    hop with `isLocalUrl` so a public page can't redirect us into the local
 *    network (the initial user-typed URL is trusted and may be local);
 *  - a 10MB body cap.
 *
 * Third-party network access: this issues a direct request to the host the
 * user passed (and any hosts it redirects to). No proxy or reader service
 * (e.g. Jina) is used — see DECISIONS.md §1.3.
 */
export async function safeFetchText(
  url: string,
  signal?: AbortSignal,
): Promise<FetchedDocument> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort);
  const headers = {
    accept: "text/markdown,text/plain,text/html,application/xhtml+xml",
  };
  try {
    let currentUrl = url;
    let res = await fetch(currentUrl, {
      headers,
      redirect: "manual",
      signal: controller.signal,
    });
    for (let i = 0; i < MAX_REDIRECTS && REDIRECT_STATUSES.has(res.status); i++) {
      const location = res.headers.get("location");
      if (!location) break;
      currentUrl = new URL(location, currentUrl).href;
      if (isLocalUrl(currentUrl)) {
        await res.body?.cancel();
        throw new Error(`Redirect to a private/local URL was blocked: ${currentUrl}`);
      }
      await res.body?.cancel();
      res = await fetch(currentUrl, { headers, redirect: "manual", signal: controller.signal });
    }
    if (REDIRECT_STATUSES.has(res.status)) {
      await res.body?.cancel();
      throw new Error(`Failed to fetch ${url}: too many redirects.`);
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`Failed to fetch ${url} (${res.status} ${res.statusText}).`);
    }
    const contentType = res.headers.get("content-type") ?? "";
    const body = await readBodyWithLimit(res);
    return { body, contentType };
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error(`Timed out fetching ${url}.`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * Heuristic: does this response look like an HTML page rather than raw markdown?
 * Used to detect when a `.md` URL is served through a rendered viewer (e.g.
 * GitHub) that returns a full HTML document instead of the source text.
 */
export function looksLikeHtml(contentType: string, body: string): boolean {
  if (/\btext\/html\b/i.test(contentType)) return true;
  const head = body.slice(0, 1000).toLowerCase().trimStart();
  return /^<!doctype\s+html/.test(head) || /^<html[\s>]/.test(head);
}

/** Extract a title from markdown: the first `# heading`, else `undefined`. */
export function extractTitle(markdown: string): string | undefined {
  const m = markdown.match(/^[ \t]*#[ \t]+(.+?)[ \t]*#*[ \t]*$/m);
  if (!m) return undefined;
  const title = m[1].replace(/\s+/g, " ").trim();
  return title || undefined;
}

/**
 * Read a local markdown file. The path must resolve inside `cwd`.
 *
 * When `convertHtml` is set (the `--markdown` flag) and the file is an
 * `.html`/`.htm` document, its HTML is converted to clean reader-style
 * markdown via Turndown; markdown files are always read verbatim.
 */
export async function gatherMarkdownFromFile(
  target: MarkdownFileTarget,
  cwd: string,
  options: { convertHtml?: boolean } = {},
): Promise<MarkdownSource> {
  const abs = isAbsolute(target.path) ? target.path : resolve(cwd, target.path);
  const rel = relative(cwd, abs);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error("Markdown file must be inside the current working directory.");
  }

  let raw: string;
  try {
    raw = await readFile(abs, "utf8");
  } catch (err) {
    throw new Error(
      `Could not read ${target.path}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const markdown =
    options.convertHtml && isHtmlPath(target.path) ? htmlToMarkdown(raw) : raw;
  const name = basename(abs);
  return {
    kind: "markdown",
    title: extractTitle(markdown) ?? name,
    origin: abs,
    originKind: "file",
    markdown,
  };
}

/**
 * Fetch a markdown document over http(s).
 *
 * `.md`/`.mdx` URLs are fetched raw and returned verbatim — unless the server
 * answers with an HTML document (e.g. GitHub's rendered viewer), in which case
 * the HTML is converted to markdown as a fallback. For any other URL the
 * fetched HTML is always converted to clean reader-style markdown via Turndown
 * (§1.3), with `<script>`/`<style>` stripped during conversion.
 *
 * When `convertHtml` is set (the `--markdown` flag) conversion is forced even
 * for a `.md`/`.mdx` URL, so a raw markdown response is never served verbatim.
 */
export async function gatherMarkdownFromUrl(
  target: MarkdownUrlTarget,
  signal?: AbortSignal,
  options: { convertHtml?: boolean } = {},
): Promise<MarkdownSource> {
  const { body, contentType } = await safeFetchText(target.url, signal);
  const serveRaw =
    !options.convertHtml &&
    isMarkdownPath(target.url) &&
    !looksLikeHtml(contentType, body);
  const markdown = serveRaw ? body : htmlToMarkdown(body);

  let host = target.url;
  try {
    host = new URL(target.url).host;
  } catch {
    /* keep the raw url */
  }

  return {
    kind: "markdown",
    title: extractTitle(markdown) ?? host,
    origin: target.url,
    originKind: "url",
    markdown,
  };
}
