import type { Exec } from "../sources.ts";

/** Open a URL in the platform's default browser. Best-effort; returns success. */
export async function openBrowser(url: string, exec: Exec): Promise<boolean> {
  const platform = process.platform;
  let command: string;
  let args: string[];

  if (platform === "darwin") {
    command = "open";
    args = [url];
  } else if (platform === "win32") {
    // `start` is a cmd builtin; the empty title arg avoids quoting issues.
    command = "cmd";
    args = ["/c", "start", "", url];
  } else {
    command = "xdg-open";
    args = [url];
  }

  try {
    const r = await exec(command, args);
    return r.code === 0;
  } catch {
    return false;
  }
}
