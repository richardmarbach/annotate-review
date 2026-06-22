/**
 * Shared dark-theme palette for every annotation surface (the html/folder
 * single-page apps and the rendered markdown document). Embedding the same
 * `:root` custom-property block keeps the three modes visually identical; the
 * mode-specific styles that consume these vars stay in their own page files.
 */
export const THEME_PALETTE = `:root {
    --bg: #0d1117; --panel: #161b22; --panel2: #1c2330; --border: #30363d;
    --text: #e6edf3; --muted: #8b949e; --accent: #58a6ff;
    --warn: #d29922; --sel: rgba(88,166,255,.20); --shadow: rgba(0,0,0,.4);
  }`;
