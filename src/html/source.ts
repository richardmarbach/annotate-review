import { readFile } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve } from "node:path";
import type { HtmlSource } from "./types.ts";

export interface HtmlFileTarget {
  kind: "file";
  path: string;
}

export interface HtmlUrlTarget {
  kind: "url";
  url: string;
}

export type HtmlTarget = HtmlFileTarget | HtmlUrlTarget;

/** Classify the command argument into an HTML annotation target. */
export function parseHtmlTarget(arg: string): HtmlTarget | { error: string } {
  const trimmed = arg.trim();
  if (!trimmed) {
    return {
      error: "Pass a local HTML file (e.g. report.html) or a URL to annotate.",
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

/** Extract the document title from raw HTML, if present. */
export function extractTitle(html: string): string | undefined {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!m) return undefined;
  const title = m[1].replace(/\s+/g, " ").trim();
  return title || undefined;
}

/** Read a local HTML file. The path must resolve inside `cwd`. */
export async function gatherHtmlFromFile(
  target: HtmlFileTarget,
  cwd: string,
): Promise<HtmlSource> {
  const abs = isAbsolute(target.path) ? target.path : resolve(cwd, target.path);
  const rel = relative(cwd, abs);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error("HTML file must be inside the current working directory.");
  }

  let html: string;
  try {
    html = await readFile(abs, "utf8");
  } catch (err) {
    throw new Error(
      `Could not read ${target.path}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const name = basename(abs);
  return {
    kind: "html",
    title: extractTitle(html) ?? name,
    origin: abs,
    originKind: "file",
    html,
  };
}

/** Fetch an HTML page over http(s) and return it for rendering. */
export async function gatherHtmlFromUrl(
  target: HtmlUrlTarget,
  signal?: AbortSignal,
): Promise<HtmlSource> {
  let res: Response;
  try {
    res = await fetch(target.url, {
      signal,
      headers: { accept: "text/html,application/xhtml+xml" },
      redirect: "follow",
    });
  } catch (err) {
    throw new Error(
      `Failed to fetch ${target.url}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!res.ok) {
    throw new Error(`Failed to fetch ${target.url} (${res.status} ${res.statusText}).`);
  }
  const html = await res.text();

  let host = target.url;
  try {
    host = new URL(target.url).host;
  } catch {
    /* keep the raw url */
  }

  return {
    kind: "html",
    title: extractTitle(html) ?? host,
    origin: target.url,
    originKind: "url",
    html,
  };
}
