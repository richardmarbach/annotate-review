/**
 * Detection for the Neovim review surface. Pure and spawn-free so both the
 * router ("is nvim the editor of choice?") and the launcher (which command to
 * spawn) share one parse.
 */

export interface NvimCommand {
  /** The executable (argv[0]). */
  cmd: string;
  /** Any leading arguments the user baked into `$EDITOR` (e.g. `-u NONE`). */
  args: string[];
}

/** Environment slice consulted when resolving the editor of choice. */
export interface NvimEnv {
  VISUAL?: string;
  EDITOR?: string;
  ANNOTATE_REVIEW_NVIM?: string;
}

function commandBasename(cmd: string): string {
  const normalized = cmd.replace(/\\/g, "/");
  const tail = normalized.slice(normalized.lastIndexOf("/") + 1);
  return tail.replace(/\.(exe|cmd|bat)$/i, "").toLowerCase();
}

/** Split an editor command string into its executable + leading args. */
export function parseCommand(raw: string): NvimCommand | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(/\s+/);
  const cmd = parts[0];
  if (!cmd) return null;
  return { cmd, args: parts.slice(1) };
}

/** True when a command word names Neovim (its basename is `nvim`). */
export function isNvimCommand(cmd: string): boolean {
  return commandBasename(cmd) === "nvim";
}

/**
 * Resolve the Neovim command to use for terminal review, or null when Neovim is
 * not the editor of choice.
 *
 * Precedence: an explicit override (`--nvim-cmd`) wins, then
 * `$ANNOTATE_REVIEW_NVIM`, then the editor of choice (`$VISUAL`, then `$EDITOR`)
 * — but the latter only counts when it actually resolves to `nvim`. The two
 * explicit overrides are trusted verbatim (they are how a user opts a
 * vim-compatible setup into this surface).
 */
export function resolveNvimEditor(env: NvimEnv, override?: string): NvimCommand | null {
  const explicit = override?.trim() || env.ANNOTATE_REVIEW_NVIM?.trim();
  if (explicit) return parseCommand(explicit);

  const editor = env.VISUAL?.trim() || env.EDITOR?.trim();
  if (!editor) return null;
  const parsed = parseCommand(editor);
  if (!parsed) return null;
  return isNvimCommand(parsed.cmd) ? parsed : null;
}
