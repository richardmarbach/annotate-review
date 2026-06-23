import {
  type Component,
  Key,
  matchesKey,
  truncateToWidth,
  type TUI,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { getLanguageFromPath, highlightCode } from "@earendil-works/pi-coding-agent";
import { type AnchorLine, resolveAnchor } from "./anchor.ts";
import { countChanges, fileStatusLabel } from "./diff.ts";
import {
  COMMENT_LABELS,
  type CommentLabel,
  type DiffFile,
  type LineComment,
  type ParsedDiff,
  type ReviewResult,
  type ReviewSource,
} from "./types.ts";

/** Label cycle order: none, then each conventional label. */
const LABEL_CYCLE: (CommentLabel | undefined)[] = [undefined, ...COMMENT_LABELS];

function nextLabel(label: CommentLabel | undefined): CommentLabel | undefined {
  const idx = LABEL_CYCLE.indexOf(label ?? undefined);
  return LABEL_CYCLE[(idx + 1) % LABEL_CYCLE.length];
}

interface Theme {
  fg(color: string, text: string): string;
  bg(color: string, text: string): string;
  bold(text: string): string;
}

type Row =
  | { type: "fileHeader"; key: string; file: DiffFile }
  | { type: "note"; text: string }
  | { type: "hunkHeader"; text: string }
  | {
      type: "line";
      key: string;
      kind: "add" | "del" | "context";
      oldNo?: number;
      newNo?: number;
      content: string;
      lang?: string;
    }
  | { type: "comment"; text: string; tone: "label" | "body" }
  | { type: "spacer" };

interface NavItem {
  rowIndex: number;
  key: string;
}

interface LineMeta {
  file: string;
  oldLine?: number;
  newLine?: number;
  content: string;
  fileLevel?: boolean;
}

interface CommentEntry {
  body: string;
  startKey: string;
  endKey: string;
  file: string;
  side: "old" | "new";
  line: number;
  endLine: number;
  content: string;
  label?: CommentLabel;
  suggestion?: string;
}

type Mode = "navigate" | "comment" | "summary";
type InputField = "body" | "suggestion";

export class ReviewComponent implements Component {
  private rows: Row[] = [];
  private nav: NavItem[] = [];
  private navIndexByKey = new Map<string, number>();
  private lineMeta = new Map<string, LineMeta>();
  // Keyed by the comment's end nav key (where it renders inline).
  private comments = new Map<string, CommentEntry[]>();
  private coveredIndices = new Set<number>();
  private summary = "";
  private fileLang = new Map<string, string | undefined>();
  private highlightCache = new Map<string, string>();

  private cursor = 0;
  private scrollTop = 0;
  private mode: Mode = "navigate";
  private inputBuffer = "";
  private inputField: InputField = "body";
  private pendingAnchor: CommentEntry | null = null;
  private approved = false;
  private selectionAnchorKey: string | null = null;
  private statusMsg = "";

  private readonly tui: TUI;
  private readonly theme: Theme;
  private readonly source: ReviewSource;
  private readonly parsed: ParsedDiff;
  private readonly done: (result: ReviewResult | null) => void;

  constructor(
    tui: TUI,
    theme: Theme,
    source: ReviewSource,
    parsed: ParsedDiff,
    done: (result: ReviewResult | null) => void,
  ) {
    this.tui = tui;
    this.theme = theme;
    this.source = source;
    this.parsed = parsed;
    this.done = done;
    this.buildMeta();
    this.rebuildRows();
  }

  private lineKey(file: string, l: { kind: string; oldLine?: number; newLine?: number }): string {
    if (l.kind === "del") return `L:${file}|old|${l.oldLine ?? 0}`;
    return `L:${file}|new|${l.newLine ?? 0}`;
  }

  /** Syntax-highlight a single line for the file's language; null when unknown. */
  private highlightContent(lang: string | undefined, content: string): string | null {
    if (!lang) return null;
    const key = `${lang}\u0000${content}`;
    const cached = this.highlightCache.get(key);
    if (cached !== undefined) return cached;
    let out: string;
    try {
      out = highlightCode(content, lang)[0] ?? content;
    } catch {
      out = content;
    }
    this.highlightCache.set(key, out);
    return out;
  }

  private buildMeta(): void {
    for (const file of this.parsed.files) {
      this.fileLang.set(file.path, getLanguageFromPath(file.path));
      this.lineMeta.set(`F:${file.path}`, { file: file.path, content: "", fileLevel: true });
      for (const hunk of file.hunks) {
        for (const l of hunk.lines) {
          const key = this.lineKey(file.path, l);
          this.lineMeta.set(key, {
            file: file.path,
            oldLine: l.oldLine,
            newLine: l.newLine,
            content: l.content,
          });
        }
      }
    }
  }

  private rebuildRows(): void {
    const prevKey = this.nav[this.cursor]?.key;
    const rows: Row[] = [];
    const nav: NavItem[] = [];

    const pushComments = (key: string) => {
      const list = this.comments.get(key);
      if (!list) return;
      for (const entry of list) {
        const tag = entry.label ? `[${entry.label}] ` : "";
        rows.push({ type: "comment", text: tag + this.rangeLabel(entry), tone: "label" });
        for (const bodyLine of entry.body.split("\n")) {
          rows.push({ type: "comment", text: bodyLine, tone: "body" });
        }
        if (entry.suggestion !== undefined && entry.suggestion.trim()) {
          rows.push({ type: "comment", text: "suggested:", tone: "body" });
          for (const sugLine of entry.suggestion.split("\n")) {
            rows.push({ type: "comment", text: "  " + sugLine, tone: "body" });
          }
        }
      }
    };

    for (const file of this.parsed.files) {
      const fileKey = `F:${file.path}`;
      nav.push({ rowIndex: rows.length, key: fileKey });
      rows.push({ type: "fileHeader", key: fileKey, file });
      pushComments(fileKey);

      if (file.binary) {
        rows.push({ type: "note", text: "binary file (no line-level diff)" });
      }

      for (const hunk of file.hunks) {
        rows.push({ type: "hunkHeader", text: hunk.header });
        for (const l of hunk.lines) {
          const key = this.lineKey(file.path, l);
          nav.push({ rowIndex: rows.length, key });
          rows.push({
            type: "line",
            key,
            kind: l.kind,
            oldNo: l.oldLine,
            newNo: l.newLine,
            content: l.content,
            lang: this.fileLang.get(file.path),
          });
          pushComments(key);
        }
      }
      rows.push({ type: "spacer" });
    }

    this.rows = rows;
    this.nav = nav;
    this.navIndexByKey = new Map(nav.map((n, i) => [n.key, i]));
    this.recomputeCovered();

    if (prevKey) {
      const idx = this.navIndexByKey.get(prevKey);
      this.cursor = idx !== undefined ? idx : Math.min(this.cursor, nav.length - 1);
    }
    if (this.cursor < 0) this.cursor = 0;
    if (this.cursor >= nav.length) this.cursor = Math.max(0, nav.length - 1);
  }

  private recomputeCovered(): void {
    this.coveredIndices = new Set();
    for (const entries of this.comments.values()) {
      for (const e of entries) {
        const s = this.navIndexByKey.get(e.startKey);
        const t = this.navIndexByKey.get(e.endKey);
        if (s === undefined || t === undefined) continue;
        for (let i = Math.min(s, t); i <= Math.max(s, t); i++) this.coveredIndices.add(i);
      }
    }
  }

  private rangeLabel(e: CommentEntry): string {
    if (e.line <= 0) return "file-level note";
    const word = e.side === "old" ? "old line" : "line";
    if (e.endLine > e.line) return `${e.side === "old" ? "old lines" : "lines"} ${e.line}–${e.endLine}`;
    return `${word} ${e.line}`;
  }

  private totalComments(): number {
    let n = 0;
    for (const list of this.comments.values()) n += list.length;
    return n;
  }

  // ---- selection ----

  /** Nav indices currently in the visual selection (anchor..cursor, same file). */
  private selectionRange(): { lo: number; hi: number } | null {
    if (this.selectionAnchorKey === null) return null;
    const a = this.navIndexByKey.get(this.selectionAnchorKey);
    if (a === undefined) return null;
    const lo = Math.min(a, this.cursor);
    const hi = Math.max(a, this.cursor);
    return { lo, hi };
  }

  /** Resolve the lines the next comment will anchor to. */
  private selectionLines(): { keys: string[]; lines: AnchorLine[]; file: string } | null {
    const cur = this.nav[this.cursor];
    if (!cur) return null;
    const curMeta = this.lineMeta.get(cur.key);
    if (!curMeta) return null;

    const range = this.selectionRange();
    if (!range || curMeta.fileLevel) {
      // Single line (or file header handled separately by caller).
      if (curMeta.fileLevel) return { keys: [cur.key], lines: [], file: curMeta.file };
      return {
        keys: [cur.key],
        lines: [{ oldLine: curMeta.oldLine, newLine: curMeta.newLine, content: curMeta.content }],
        file: curMeta.file,
      };
    }

    const anchorMeta = this.lineMeta.get(this.selectionAnchorKey!);
    const file = anchorMeta?.file ?? curMeta.file;
    const keys: string[] = [];
    const lines: AnchorLine[] = [];
    for (let i = range.lo; i <= range.hi; i++) {
      const key = this.nav[i].key;
      const m = this.lineMeta.get(key);
      if (!m || m.fileLevel || m.file !== file) continue;
      keys.push(key);
      lines.push({ oldLine: m.oldLine, newLine: m.newLine, content: m.content });
    }
    if (keys.length === 0) {
      return {
        keys: [cur.key],
        lines: [{ oldLine: curMeta.oldLine, newLine: curMeta.newLine, content: curMeta.content }],
        file: curMeta.file,
      };
    }
    return { keys, lines, file };
  }

  // ---- input handling ----

  handleInput(data: string): void {
    if (this.mode === "comment" || this.mode === "summary") {
      this.handleInputMode(data);
      return;
    }
    this.handleNavigate(data);
  }

  private handleInputMode(data: string): void {
    if (this.mode === "comment" && this.pendingAnchor) {
      if (matchesKey(data, Key.ctrl("l"))) {
        this.pendingAnchor.label = nextLabel(this.pendingAnchor.label);
        this.tui.requestRender();
        return;
      }
      if (matchesKey(data, Key.ctrl("g"))) {
        this.toggleInputField();
        this.tui.requestRender();
        return;
      }
    }
    if (matchesKey(data, Key.enter)) {
      this.commitInput();
      this.tui.requestRender();
      return;
    }
    if (matchesKey(data, Key.escape)) {
      this.mode = "navigate";
      this.inputBuffer = "";
      this.inputField = "body";
      this.pendingAnchor = null;
      this.tui.requestRender();
      return;
    }
    if (matchesKey(data, Key.backspace)) {
      this.inputBuffer = this.inputBuffer.slice(0, -1);
      this.tui.requestRender();
      return;
    }
    if (matchesKey(data, Key.ctrl("u"))) {
      this.inputBuffer = "";
      this.tui.requestRender();
      return;
    }
    if (this.isPrintable(data)) {
      this.inputBuffer += data;
      this.tui.requestRender();
    }
  }

  private isPrintable(data: string): boolean {
    if (data.length === 0) return false;
    for (const ch of data) {
      const code = ch.codePointAt(0)!;
      if (code < 0x20 || code === 0x7f) return false;
    }
    return true;
  }

  /** Stash the current buffer into the active field, then switch fields. */
  private toggleInputField(): void {
    if (!this.pendingAnchor) return;
    if (this.inputField === "body") {
      this.pendingAnchor.body = this.inputBuffer;
      this.inputField = "suggestion";
      this.inputBuffer = this.pendingAnchor.suggestion ?? "";
    } else {
      this.pendingAnchor.suggestion = this.inputBuffer;
      this.inputField = "body";
      this.inputBuffer = this.pendingAnchor.body ?? "";
    }
  }

  private commitInput(): void {
    if (this.mode === "summary") {
      this.summary = this.inputBuffer;
      this.statusMsg = this.inputBuffer.trim() ? "summary saved" : "summary cleared";
    } else if (this.mode === "comment" && this.pendingAnchor) {
      // Fold the active buffer back into its field before committing.
      if (this.inputField === "body") this.pendingAnchor.body = this.inputBuffer;
      else this.pendingAnchor.suggestion = this.inputBuffer;

      const body = this.pendingAnchor.body.trim();
      const suggestion = (this.pendingAnchor.suggestion ?? "").trim();
      if (body || suggestion) {
        const entry: CommentEntry = {
          ...this.pendingAnchor,
          suggestion: suggestion ? this.pendingAnchor.suggestion : undefined,
        };
        const list = this.comments.get(entry.endKey) ?? [];
        list.push(entry);
        this.comments.set(entry.endKey, list);
        this.statusMsg =
          entry.endLine > entry.line ? `comment on lines ${entry.line}–${entry.endLine}` : "comment added";
      }
    }
    this.mode = "navigate";
    this.inputBuffer = "";
    this.inputField = "body";
    this.pendingAnchor = null;
    this.selectionAnchorKey = null;
    this.rebuildRows();
  }

  private handleNavigate(data: string): void {
    const viewH = Math.max(1, this.viewportHeight());

    if (matchesKey(data, Key.up) || data === "k") {
      this.moveCursor(-1);
    } else if (matchesKey(data, Key.down) || data === "j") {
      this.moveCursor(1);
    } else if (matchesKey(data, Key.pageUp) || matchesKey(data, Key.ctrl("u"))) {
      this.moveCursor(-Math.floor(viewH / 2));
    } else if (matchesKey(data, Key.pageDown) || matchesKey(data, Key.ctrl("d"))) {
      this.moveCursor(Math.floor(viewH / 2));
    } else if (data === "g") {
      this.cursor = 0;
    } else if (data === "G") {
      this.cursor = this.nav.length - 1;
    } else if (data === "n") {
      this.jumpFile(1);
    } else if (data === "p") {
      this.jumpFile(-1);
    } else if (data === "v") {
      this.toggleSelection();
    } else if (data === "c" || matchesKey(data, Key.enter)) {
      this.startComment();
    } else if (data === "e") {
      this.editComment();
    } else if (data === "x") {
      this.deleteComment();
    } else if (data === "l") {
      this.cycleRowLabel();
    } else if (data === "a") {
      this.submit(true);
      return;
    } else if (data === "m") {
      this.mode = "summary";
      this.inputBuffer = this.summary;
      this.statusMsg = "";
    } else if (data === "S" || matchesKey(data, Key.ctrl("s"))) {
      this.submit();
      return;
    } else if (data === "q") {
      this.done(null);
      return;
    } else if (matchesKey(data, Key.escape)) {
      if (this.selectionAnchorKey !== null) {
        this.selectionAnchorKey = null;
        this.statusMsg = "selection cleared";
      } else {
        this.done(null);
        return;
      }
    } else {
      return;
    }
    this.tui.requestRender();
  }

  private currentKey(): string | undefined {
    return this.nav[this.cursor]?.key;
  }

  private toggleSelection(): void {
    const key = this.currentKey();
    if (!key) return;
    const meta = this.lineMeta.get(key);
    if (!meta || meta.fileLevel) {
      this.statusMsg = "select starts on a diff line";
      return;
    }
    if (this.selectionAnchorKey === null) {
      this.selectionAnchorKey = key;
      this.statusMsg = "selecting — move to extend, c to comment, esc to clear";
    } else {
      this.selectionAnchorKey = null;
      this.statusMsg = "selection cleared";
    }
  }

  private startComment(): void {
    const key = this.currentKey();
    if (!key) return;
    const curMeta = this.lineMeta.get(key);
    if (!curMeta) return;

    let entry: CommentEntry;
    if (curMeta.fileLevel) {
      entry = {
        body: "",
        startKey: key,
        endKey: key,
        file: curMeta.file,
        side: "new",
        line: 0,
        endLine: 0,
        content: "",
      };
    } else {
      const sel = this.selectionLines();
      if (!sel) return;
      const a = resolveAnchor(sel.lines);
      // End nav key is the largest nav index among selected keys (renders below).
      let endKey = sel.keys[0];
      let endIdx = -1;
      for (const k of sel.keys) {
        const idx = this.navIndexByKey.get(k) ?? -1;
        if (idx > endIdx) {
          endIdx = idx;
          endKey = k;
        }
      }
      entry = {
        body: "",
        startKey: sel.keys[0],
        endKey,
        file: sel.file,
        side: a.side,
        line: a.line,
        endLine: a.endLine,
        content: a.content,
      };
    }

    this.mode = "comment";
    this.pendingAnchor = entry;
    this.inputBuffer = "";
    this.inputField = "body";
    this.statusMsg = "";
  }

  private editComment(): void {
    const key = this.currentKey();
    if (!key) return;
    const list = this.comments.get(key);
    if (!list || list.length === 0) {
      this.statusMsg = "no comment to edit here";
      return;
    }
    // Edit the most recent comment anchored at this row; collapse into the buffer.
    const entry = list[list.length - 1];
    this.mode = "comment";
    this.pendingAnchor = { ...entry };
    this.inputField = "body";
    this.inputBuffer = entry.body;
    list.pop();
    if (list.length === 0) this.comments.delete(key);
    this.rebuildRows();
  }

  /** Cycle the conventional label of the last comment anchored at the current row. */
  private cycleRowLabel(): void {
    const key = this.currentKey();
    if (!key) return;
    const list = this.comments.get(key);
    if (!list || list.length === 0) {
      this.statusMsg = "no comment here to label";
      return;
    }
    const entry = list[list.length - 1];
    entry.label = nextLabel(entry.label);
    this.statusMsg = entry.label ? `label: ${entry.label}` : "label cleared";
    this.rebuildRows();
  }

  private deleteComment(): void {
    const key = this.currentKey();
    if (!key) return;
    if (this.comments.delete(key)) {
      this.statusMsg = "comment removed";
      this.rebuildRows();
    } else {
      this.statusMsg = "no comment here";
    }
  }

  private moveCursor(delta: number): void {
    this.cursor = Math.max(0, Math.min(this.nav.length - 1, this.cursor + delta));
  }

  private jumpFile(dir: number): void {
    const fileIdx: number[] = [];
    this.nav.forEach((n, i) => {
      if (n.key.startsWith("F:")) fileIdx.push(i);
    });
    if (fileIdx.length === 0) return;
    let pos = 0;
    for (let i = 0; i < fileIdx.length; i++) {
      if (fileIdx[i] <= this.cursor) pos = i;
    }
    const target = Math.max(0, Math.min(fileIdx.length - 1, pos + dir));
    this.cursor = fileIdx[target];
  }

  private submit(approved = false): void {
    const comments: LineComment[] = [];
    for (const entries of this.comments.values()) {
      for (const e of entries) {
        comments.push({
          file: e.file,
          side: e.side,
          line: e.line,
          endLine: e.endLine,
          lineContent: e.content,
          body: e.body,
          label: e.label,
          suggestion: e.suggestion?.trim() ? e.suggestion : undefined,
        });
      }
    }
    this.done({ summary: this.summary, comments, approved });
  }

  // ---- rendering ----

  private viewportHeight(): number {
    const termRows = this.tui.terminal.rows || 30;
    const reserved = 9;
    return Math.max(3, termRows - reserved);
  }

  private padTo(str: string, width: number): string {
    const w = visibleWidth(str);
    if (w >= width) return str;
    return str + " ".repeat(width - w);
  }

  private gutterWidth = 4;

  private renderRow(
    row: Row,
    width: number,
    isCursor: boolean,
    isSelected: boolean,
    hasComments: boolean,
  ): string {
    const t = this.theme;
    const marker = isCursor ? t.fg("accent", "▌") : isSelected ? t.fg("accent", "┃") : " ";
    const commentDot = hasComments ? t.fg("warning", "●") : " ";

    let body: string;
    switch (row.type) {
      case "fileHeader": {
        const { added, removed } = countChanges(row.file);
        const status = fileStatusLabel(row.file.status);
        const stats = t.fg("toolDiffAdded", `+${added}`) + " " + t.fg("toolDiffRemoved", `-${removed}`);
        body = t.bold(t.fg("toolTitle", row.file.path)) + "  " + t.fg("muted", `(${status})`) + "  " + stats;
        break;
      }
      case "note":
        body = t.fg("muted", row.text);
        break;
      case "hunkHeader":
        body = t.fg("accent", row.text);
        break;
      case "comment":
        body =
          row.tone === "label"
            ? t.fg("dim", "   ┊ ") + t.fg("warning", t.bold(row.text))
            : t.fg("dim", "   ┊   ") + t.fg("warning", row.text);
        break;
      case "spacer":
        body = "";
        break;
      case "line": {
        const gw = this.gutterWidth;
        const oldNo = row.oldNo !== undefined ? String(row.oldNo).padStart(gw) : " ".repeat(gw);
        const newNo = row.newNo !== undefined ? String(row.newNo).padStart(gw) : " ".repeat(gw);
        let sign = " ";
        let color = "toolDiffContext";
        if (row.kind === "add") {
          sign = "+";
          color = "toolDiffAdded";
        } else if (row.kind === "del") {
          sign = "-";
          color = "toolDiffRemoved";
        }
        const gutter = t.fg("dim", `${oldNo} ${newNo} `);
        const highlighted = this.highlightContent(row.lang, row.content);
        const content =
          highlighted !== null
            ? t.fg(color, `${sign} `) + highlighted
            : t.fg(color, `${sign} ${row.content}`);
        body = gutter + content;
        break;
      }
    }

    let line = `${marker}${commentDot} ${body}`;
    line = truncateToWidth(line, width);
    if (isCursor || isSelected) {
      line = this.theme.bg("selectedBg", this.padTo(line, width));
    }
    return line;
  }

  private ensureVisible(viewH: number): void {
    const cursorRow = this.nav[this.cursor]?.rowIndex ?? 0;
    if (cursorRow < this.scrollTop) {
      this.scrollTop = cursorRow;
    } else if (cursorRow >= this.scrollTop + viewH) {
      this.scrollTop = cursorRow - viewH + 1;
    }
    const maxTop = Math.max(0, this.rows.length - viewH);
    if (this.scrollTop > maxTop) this.scrollTop = maxTop;
    if (this.scrollTop < 0) this.scrollTop = 0;
  }

  render(width: number): string[] {
    const t = this.theme;
    const out: string[] = [];
    const viewH = this.viewportHeight();
    this.ensureVisible(viewH);

    // Top section
    out.push(t.bold(t.fg("accent", truncateToWidth(this.source.title, width))));
    const fileCount = this.parsed.files.length;
    const cc = this.totalComments();
    const meta = `${fileCount} file${fileCount === 1 ? "" : "s"} • ${cc} comment${cc === 1 ? "" : "s"}`;
    out.push(t.fg("muted", truncateToWidth(meta + (this.summary.trim() ? " • summary set" : ""), width)));
    if (this.source.url) {
      out.push(t.fg("dim", truncateToWidth(this.source.url, width)));
    } else {
      out.push("");
    }
    out.push(t.fg("border", "─".repeat(width)));

    // Body
    const cursorRow = this.nav[this.cursor]?.rowIndex ?? -1;
    const selection = this.selectionRange();
    const selectedRowSet = new Set<number>();
    if (selection) {
      const anchorFile = this.lineMeta.get(this.selectionAnchorKey!)?.file;
      for (let i = selection.lo; i <= selection.hi; i++) {
        const m = this.lineMeta.get(this.nav[i].key);
        if (m && !m.fileLevel && m.file === anchorFile) {
          selectedRowSet.add(this.nav[i].rowIndex);
        }
      }
    }

    const end = Math.min(this.rows.length, this.scrollTop + viewH);
    let rendered = 0;
    for (let i = this.scrollTop; i < end; i++) {
      const row = this.rows[i];
      const isCursor = i === cursorRow;
      const isSelected = !isCursor && selectedRowSet.has(i);
      let hasComments = false;
      if (row.type === "fileHeader" || row.type === "line") {
        hasComments = (this.comments.get(row.key)?.length ?? 0) > 0 || this.coveredIndices.has(this.navIndexByKey.get(row.key) ?? -1);
      }
      out.push(this.renderRow(row, width, isCursor, isSelected, hasComments));
      rendered++;
    }
    for (; rendered < viewH; rendered++) out.push("");

    // Footer
    out.push(t.fg("border", "─".repeat(width)));
    if (this.mode === "comment" || this.mode === "summary") {
      let label: string;
      if (this.mode === "summary") {
        label = "overall summary";
      } else if (this.pendingAnchor) {
        const field = this.inputField === "suggestion" ? "suggestion" : "comment";
        const tag = this.pendingAnchor.label ? ` [${this.pendingAnchor.label}]` : "";
        label = `${field} (${this.rangeLabel(this.pendingAnchor)})${tag}`;
      } else {
        label = "comment";
      }
      const hints =
        this.mode === "comment"
          ? " — enter save • ^G body/suggestion • ^L label • esc cancel"
          : " (enter to save, esc to cancel)";
      out.push(t.fg("accent", `${label}${hints}:`));
      out.push(truncateToWidth("> " + this.inputBuffer + t.fg("accent", "▏"), width));
    } else {
      const help = this.selectionAnchorKey
        ? "selecting • move to extend • c comment • esc clear • ^S submit"
        : "↑↓/jk move • v select • n/p file • c comment • e edit • x del • l label • m summary • a approve • ^S submit • q quit";
      out.push(t.fg("dim", truncateToWidth(help, width)));
      out.push(t.fg("muted", truncateToWidth(this.statusMsg, width)));
    }

    return out;
  }

  invalidate(): void {
    // Stateless render; nothing cached.
  }
}
