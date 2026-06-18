import {
  type Component,
  Key,
  matchesKey,
  truncateToWidth,
  type TUI,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { countChanges, fileStatusLabel } from "./diff.ts";
import type {
  CommentSide,
  DiffFile,
  LineComment,
  ParsedDiff,
  ReviewResult,
  ReviewSource,
} from "./types.ts";

interface Theme {
  fg(color: string, text: string): string;
  bg(color: string, text: string): string;
  bold(text: string): string;
}

type Row =
  | { type: "fileHeader"; key: string; file: DiffFile }
  | { type: "note"; text: string }
  | { type: "hunkHeader"; text: string }
  | { type: "line"; key: string; kind: "add" | "del" | "context"; oldNo?: number; newNo?: number; content: string }
  | { type: "comment"; body: string }
  | { type: "spacer" };

interface NavItem {
  rowIndex: number;
  key: string;
}

interface LineMeta {
  file: string;
  side: CommentSide;
  line: number;
  content: string;
}

type Mode = "navigate" | "comment" | "summary";

export class ReviewComponent implements Component {
  private rows: Row[] = [];
  private nav: NavItem[] = [];
  private lineMeta = new Map<string, LineMeta>();
  private comments = new Map<string, string[]>();
  private summary = "";

  private cursor = 0;
  private scrollTop = 0;
  private mode: Mode = "navigate";
  private inputBuffer = "";
  private inputTargetKey = "";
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

  private buildMeta(): void {
    for (const file of this.parsed.files) {
      this.lineMeta.set(`F:${file.path}`, {
        file: file.path,
        side: "new",
        line: 0,
        content: "",
      });
      for (const hunk of file.hunks) {
        for (const l of hunk.lines) {
          let side: CommentSide;
          let lineNo: number;
          if (l.kind === "del") {
            side = "old";
            lineNo = l.oldLine ?? 0;
          } else {
            side = "new";
            lineNo = l.newLine ?? 0;
          }
          const key = `L:${file.path}|${side}|${lineNo}`;
          this.lineMeta.set(key, { file: file.path, side, line: lineNo, content: l.content });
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
      for (const body of list) {
        for (const bodyLine of body.split("\n")) {
          rows.push({ type: "comment", body: bodyLine });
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
          let side: CommentSide;
          let lineNo: number;
          if (l.kind === "del") {
            side = "old";
            lineNo = l.oldLine ?? 0;
          } else {
            side = "new";
            lineNo = l.newLine ?? 0;
          }
          const key = `L:${file.path}|${side}|${lineNo}`;
          nav.push({ rowIndex: rows.length, key });
          rows.push({
            type: "line",
            key,
            kind: l.kind,
            oldNo: l.oldLine,
            newNo: l.newLine,
            content: l.content,
          });
          pushComments(key);
        }
      }
      rows.push({ type: "spacer" });
    }

    this.rows = rows;
    this.nav = nav;

    if (prevKey) {
      const idx = nav.findIndex((n) => n.key === prevKey);
      this.cursor = idx >= 0 ? idx : Math.min(this.cursor, nav.length - 1);
    }
    if (this.cursor < 0) this.cursor = 0;
    if (this.cursor >= nav.length) this.cursor = Math.max(0, nav.length - 1);
  }

  private totalComments(): number {
    let n = 0;
    for (const list of this.comments.values()) n += list.length;
    return n;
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
    if (matchesKey(data, Key.enter)) {
      this.commitInput();
      this.tui.requestRender();
      return;
    }
    if (matchesKey(data, Key.escape)) {
      this.mode = "navigate";
      this.inputBuffer = "";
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

  private commitInput(): void {
    const text = this.inputBuffer.trim();
    if (this.mode === "summary") {
      this.summary = this.inputBuffer;
      this.statusMsg = text ? "summary saved" : "summary cleared";
    } else if (this.mode === "comment") {
      if (text) {
        const list = this.comments.get(this.inputTargetKey) ?? [];
        list.push(this.inputBuffer);
        this.comments.set(this.inputTargetKey, list);
        this.statusMsg = "comment added";
      }
    }
    this.mode = "navigate";
    this.inputBuffer = "";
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
    } else if (data === "c" || matchesKey(data, Key.enter)) {
      this.startComment();
    } else if (data === "e") {
      this.editComment();
    } else if (data === "x") {
      this.deleteComment();
    } else if (data === "m") {
      this.mode = "summary";
      this.inputBuffer = this.summary;
      this.statusMsg = "";
    } else if (data === "S" || matchesKey(data, Key.ctrl("s"))) {
      this.submit();
      return;
    } else if (data === "q" || matchesKey(data, Key.escape)) {
      this.done(null);
      return;
    } else {
      return;
    }
    this.tui.requestRender();
  }

  private currentKey(): string | undefined {
    return this.nav[this.cursor]?.key;
  }

  private startComment(): void {
    const key = this.currentKey();
    if (!key) return;
    this.mode = "comment";
    this.inputTargetKey = key;
    this.inputBuffer = "";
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
    this.mode = "comment";
    this.inputTargetKey = key;
    // Editing collapses existing comments into one editable buffer.
    this.inputBuffer = list.join("\n");
    this.comments.delete(key);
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
    // Find current file boundary relative to cursor.
    let pos = 0;
    for (let i = 0; i < fileIdx.length; i++) {
      if (fileIdx[i] <= this.cursor) pos = i;
    }
    const target = Math.max(0, Math.min(fileIdx.length - 1, pos + dir));
    this.cursor = fileIdx[target];
  }

  private submit(): void {
    const comments: LineComment[] = [];
    for (const [key, bodies] of this.comments) {
      const meta = this.lineMeta.get(key);
      if (!meta) continue;
      for (const body of bodies) {
        comments.push({
          file: meta.file,
          side: meta.side,
          line: meta.line,
          lineContent: meta.content,
          body,
        });
      }
    }
    this.done({ summary: this.summary, comments });
  }

  // ---- rendering ----

  private viewportHeight(): number {
    const termRows = this.tui.terminal.rows || 30;
    // top section (4) + separators (2) + footer (3)
    const reserved = 9;
    return Math.max(3, termRows - reserved);
  }

  private padTo(str: string, width: number): string {
    const w = visibleWidth(str);
    if (w >= width) return str;
    return str + " ".repeat(width - w);
  }

  private gutterWidth = 4;

  private renderRow(row: Row, width: number, isCursor: boolean, hasComments: boolean): string {
    const t = this.theme;
    const marker = isCursor ? t.fg("accent", "▌") : " ";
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
        body = t.fg("dim", "   ┊ ") + t.fg("warning", row.body);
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
        const content = t.fg(color, `${sign} ${row.content}`);
        body = gutter + content;
        break;
      }
    }

    let line = `${marker}${commentDot} ${body}`;
    line = truncateToWidth(line, width);
    if (isCursor) {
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
    const meta = `${fileCount} file${fileCount === 1 ? "" : "s"} • ${this.totalComments()} comment${this.totalComments() === 1 ? "" : "s"}`;
    out.push(t.fg("muted", truncateToWidth(meta + (this.summary.trim() ? " • summary set" : ""), width)));
    if (this.source.url) {
      out.push(t.fg("dim", truncateToWidth(this.source.url, width)));
    } else {
      out.push("");
    }
    out.push(t.fg("border", "─".repeat(width)));

    // Body
    const cursorRow = this.nav[this.cursor]?.rowIndex ?? -1;
    const end = Math.min(this.rows.length, this.scrollTop + viewH);
    let rendered = 0;
    for (let i = this.scrollTop; i < end; i++) {
      const row = this.rows[i];
      const isCursor = i === cursorRow;
      let hasComments = false;
      if (row.type === "fileHeader" || row.type === "line") {
        hasComments = (this.comments.get(row.key)?.length ?? 0) > 0;
      }
      out.push(this.renderRow(row, width, isCursor, hasComments));
      rendered++;
    }
    for (; rendered < viewH; rendered++) out.push("");

    // Footer
    out.push(t.fg("border", "─".repeat(width)));
    if (this.mode === "comment" || this.mode === "summary") {
      const label = this.mode === "summary" ? "overall summary" : "comment";
      out.push(t.fg("accent", `${label} (enter to save, esc to cancel):`));
      out.push(truncateToWidth("> " + this.inputBuffer + t.fg("accent", "▏"), width));
    } else {
      const help =
        "↑↓/jk move • n/p file • c comment • e edit • x delete • m summary • ^S submit • q cancel";
      out.push(t.fg("dim", truncateToWidth(help, width)));
      out.push(t.fg("muted", truncateToWidth(this.statusMsg, width)));
    }

    return out;
  }

  invalidate(): void {
    // Stateless render; nothing cached.
  }
}
