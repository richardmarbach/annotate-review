-- annotate-review Neovim client plugin.
--
-- Loaded by `annotate-review` via `nvim -c 'lua dofile(vim.env.ANNOTATE_REVIEW_PLUGIN)'`.
-- It reads the diff spec from `$ANNOTATE_REVIEW_SPEC` and renders it in one of
-- two modes, selected by `spec.mode`:
--
--   * "edit"  (local git): each changed file is shown as nvim's **native diff**
--     over the real working-tree file (right pane, modifiable, `:w` writes to
--     disk) against a read-only scratch of the old side (left pane). Navigation
--     is the **quickfix list** (`:copen`, `:cnext`, `:cprev`) — one header entry
--     per file plus one entry per hunk.
--   * "unified" (PR/MR): each file is a read-only unified-diff scratch buffer;
--     navigation is the same quickfix list.
--
-- Review actions (comment/label/suggest/summary/viewed/approve/submit) live
-- behind a buffer-local prefix (default `<leader>r`) so normal editing keys stay
-- free in edit mode. Text entry (comment body, suggestion, summary) happens in a
-- floating scratch buffer that is edited like any other buffer and submitted from
-- normal mode with `<CR>` (see open_editor). On submit it writes a ReviewResult to
-- `$ANNOTATE_REVIEW_RESULT` before quitting; quitting without submitting leaves
-- the result file absent, which pi reads as a cancel.
--
-- Persistent mode (`M.start(spec, result, { persistent = true })`, driven over
-- `--server` RPC into a long-lived nvim such as a Rex tab): the review opens in
-- its own tabpage and, instead of quitting, tears itself down (keymaps,
-- extmarks, scratch buffers, autocmds, options) on submit/cancel. A cancel
-- writes an empty result file so pi can tell "done" from "still reviewing".
--
-- Line anchoring: in unified mode it mirrors src/anchor.ts (a selection's side is
-- "new" when any selected line exists on the new side, else "old"; line/endLine
-- are the min/max numbers on that side). In edit mode the buffer *is* the file,
-- so the buffer row is the new-side line number (captured at comment creation);
-- old-pane comments capture old-side rows. This keeps feedback byte-identical
-- across surfaces.

local api = vim.api

local LABELS = { "praise", "nitpick", "suggestion", "issue", "question", "todo" }

local M = {
  spec = nil,
  title = "review",
  cwd = "",
  mode = "unified",
  result_path = nil,
  ns = nil, -- comment extmark namespace
  help_win = nil,
  editor = nil, -- open text-entry float (see open_editor)
  editor_win = nil,
  editor_buf = nil,
  edit_win = nil, -- new/right pane (edit mode) or the diff window (unified)
  old_win = nil, -- old/left pane (edit mode only)
  empty_buf = nil, -- shared empty scratch for added-file old panes
  files = {}, -- entry per file (see build_files)
  buf_file = {}, -- new-side bufnr -> file index (drives the sync autocmd)
  comments = {}, -- { file, side, line, endLine, lineContent, body, label, suggestion, bufnr, extmark_id, row }
  summary = "",
  viewed = {}, -- viewed[path] = true
  current = 1,
  syncing = false, -- guards the BufWinEnter sync autocmd against our own set_buf
  prefix = "<leader>r",
  _force_confirm = nil, -- test seam: forces the dirty-buffer confirm choice
  active = false,
  persistent = false,
  tab = nil, -- review tabpage (persistent mode)
  mapped = {}, -- bufnr -> { {mode, lhs}, ... } review keymaps to remove on teardown
  preexisting = {}, -- bufnr -> true for real-file buffers that existed before the review
  saved_opts = nil,
}

local AUGROUP = "AnnotateReview"

-- vim.json decodes JSON null to the vim.NIL sentinel (a userdata), which is
-- truthy in Lua and so slips through every `x or default` guard downstream (the
-- spec carries `"oldContent": null` whenever the old side could not be read).
-- Drop those keys at the boundary so absent and null read the same.
local function strip_json_nulls(v)
  if type(v) ~= "table" then
    return v
  end
  for k, item in pairs(v) do
    if item == vim.NIL then
      v[k] = nil
    else
      strip_json_nulls(item)
    end
  end
  return v
end

local function read_json(path)
  local ok, lines = pcall(vim.fn.readfile, path)
  if not ok or not lines then
    return nil
  end
  local text = table.concat(lines, "\n")
  local decoded_ok, decoded = pcall(vim.json.decode, text)
  if not decoded_ok then
    return nil
  end
  return strip_json_nulls(decoded)
end

local function notify(msg)
  api.nvim_echo({ { "[annotate-review] " .. msg, "None" } }, false, {})
end

local function valid_win(w)
  return w and api.nvim_win_is_valid(w)
end

local function valid_buf(b)
  return b and api.nvim_buf_is_valid(b)
end

local function status_letter(status)
  if status == "added" then
    return "A"
  elseif status == "deleted" then
    return "D"
  elseif status == "renamed" then
    return "R"
  end
  return "M"
end

-- Split file text into buffer lines, dropping a single trailing newline so we
-- don't render a spurious blank last line.
local function to_lines(s)
  if type(s) ~= "string" then
    s = ""
  end
  if s:sub(-1) == "\n" then
    s = s:sub(1, -2)
  end
  return vim.split(s, "\n", { plain = true })
end

-- Resolve a set of line metas into a single comment anchor (see src/anchor.ts).
-- Used by unified mode, where buffer rows map to diff lines via `meta`.
local function resolve_anchor(metas)
  if #metas == 0 then
    return { side = "new", line = 0, endLine = 0, lineContent = "" }
  end
  local has_new = false
  for _, m in ipairs(metas) do
    if m.new ~= nil then
      has_new = true
      break
    end
  end
  local side = has_new and "new" or "old"
  local nums = {}
  local contents = {}
  for _, m in ipairs(metas) do
    local n = side == "new" and m.new or m.old
    if n ~= nil then
      nums[#nums + 1] = n
    end
    contents[#contents + 1] = m.content or ""
  end
  local line, endLine = 0, 0
  for _, n in ipairs(nums) do
    if line == 0 or n < line then
      line = n
    end
    if n > endLine then
      endLine = n
    end
  end
  return { side = side, line = line, endLine = endLine, lineContent = table.concat(contents, "\n") }
end

local function count_changes(hunks)
  local adds, dels = 0, 0
  for _, h in ipairs(hunks or {}) do
    for _, l in ipairs(h.lines or {}) do
      if l.kind == "add" then
        adds = adds + 1
      elseif l.kind == "del" then
        dels = dels + 1
      end
    end
  end
  return adds, dels
end

local function hunk_first_change(h)
  for _, l in ipairs(h.lines or {}) do
    if l.kind == "add" or l.kind == "del" then
      return l.content or ""
    end
  end
  return ""
end

-- Line number of a hunk's first *changed* line on `side` ("new"/"old"), so
-- quickfix jumps land on the change rather than the hunk's leading context.
local function first_change_line(h, side)
  for _, l in ipairs(h.lines or {}) do
    if side == "old" then
      if l.kind == "del" and l.oldLine then
        return l.oldLine
      end
    elseif l.kind == "add" and l.newLine then
      return l.newLine
    end
  end
  return side == "old" and (h.oldStart or 1) or (h.newStart or 1)
end

local function abs_path(self, path)
  if path:sub(1, 1) == "/" then
    return path
  end
  local base = self.cwd
  if base == nil or base == "" then
    base = vim.fn.getcwd()
  end
  return base .. "/" .. path
end

-- ---------------------------------------------------------------------------
-- Unified-mode rendering (read-only scratch diff buffers, PR/MR path).
-- ---------------------------------------------------------------------------

-- Render one file's diff into buffer lines + per-line metadata + hunk rows, and
-- count adds/dels. Header rows carry a nil meta (file-level anchor).
local function render_file_diff(file)
  local lines = {}
  local meta = {}
  local hunk_rows = {}
  local adds, dels = 0, 0
  local path = file.path or file.newPath or file.oldPath or "?"
  local function push(text, m)
    lines[#lines + 1] = text
    meta[#lines] = m
    return #lines
  end
  push("diff --git a/" .. (file.oldPath or path) .. " b/" .. (file.newPath or path), nil)
  push("--- a/" .. (file.oldPath or path), nil)
  push("+++ b/" .. (file.newPath or path), nil)
  if file.binary then
    push("Binary file (no line-level review)", nil)
  end
  for _, hunk in ipairs(file.hunks or {}) do
    local row = push(hunk.header or "@@", nil)
    local hr = { row = row, change_row = nil, header = hunk.header or "@@", first = hunk_first_change(hunk) }
    hunk_rows[#hunk_rows + 1] = hr
    for _, dl in ipairs(hunk.lines or {}) do
      local prefix = " "
      if dl.kind == "add" then
        prefix = "+"
        adds = adds + 1
      elseif dl.kind == "del" then
        prefix = "-"
        dels = dels + 1
      end
      local lrow = push(prefix .. (dl.content or ""), {
        file = path,
        old = dl.oldLine,
        new = dl.newLine,
        content = dl.content or "",
      })
      if hr.change_row == nil and (dl.kind == "add" or dl.kind == "del") then
        hr.change_row = lrow
      end
    end
    hr.change_row = hr.change_row or hr.row
  end
  if #lines == 0 then
    push("No changes to review.", nil)
  end
  return lines, meta, adds, dels, hunk_rows
end

local function make_diff_buffer(path, lines)
  local bufnr = api.nvim_create_buf(false, true)
  api.nvim_buf_set_lines(bufnr, 0, -1, false, lines)
  api.nvim_set_option_value("modifiable", false, { buf = bufnr })
  api.nvim_set_option_value("buftype", "nofile", { buf = bufnr })
  api.nvim_set_option_value("bufhidden", "hide", { buf = bufnr })
  api.nvim_set_option_value("filetype", "diff", { buf = bufnr })
  if vim.treesitter and vim.treesitter.start then
    pcall(vim.treesitter.start, bufnr, "diff")
  end
  pcall(api.nvim_buf_set_name, bufnr, "annotate-review://" .. path)
  return bufnr
end

-- First real diff line (skip diff --git / --- / +++ headers) so a comment maps
-- to a change immediately after opening a unified file.
local function first_diff_line(entry)
  for i = 1, #(entry.lines or {}) do
    if entry.meta and entry.meta[i] then
      return i
    end
  end
  return 1
end

-- ---------------------------------------------------------------------------
-- Edit-mode buffers.
-- ---------------------------------------------------------------------------

local function make_placeholder(path, text)
  local buf = api.nvim_create_buf(false, true)
  api.nvim_buf_set_lines(buf, 0, -1, false, text and { text } or {})
  api.nvim_set_option_value("modifiable", false, { buf = buf })
  api.nvim_set_option_value("buftype", "nofile", { buf = buf })
  api.nvim_set_option_value("bufhidden", "hide", { buf = buf })
  pcall(api.nvim_buf_set_name, buf, "annotate-review://new/" .. path)
  return buf
end

-- Lazily create the read-only old-side scratch buffer for a file.
local function ensure_old_buf(self, file)
  if valid_buf(file.old_bufnr) then
    return file.old_bufnr
  end
  local buf = api.nvim_create_buf(false, true)
  api.nvim_buf_set_lines(buf, 0, -1, false, to_lines(file.oldContent))
  api.nvim_set_option_value("modifiable", false, { buf = buf })
  api.nvim_set_option_value("buftype", "nofile", { buf = buf })
  api.nvim_set_option_value("bufhidden", "hide", { buf = buf })
  pcall(api.nvim_buf_set_name, buf, "annotate-review://old/" .. file.path)
  local ok, ft = pcall(vim.filetype.match, { filename = file.path })
  if ok and ft and ft ~= "" then
    api.nvim_set_option_value("filetype", ft, { buf = buf })
  end
  file.old_bufnr = buf
  return buf
end

-- Build one entry per file in the spec. Edit mode creates real-file buffers (and
-- placeholders for deleted/binary); unified mode renders scratch diffs.
local function build_files(self, spec)
  local files = {}
  for i, file in ipairs(spec.files or {}) do
    local path = file.path or file.newPath or file.oldPath or "?"
    local status = file.status or "modified"
    local binary = file.binary or false
    local entry = {
      path = path,
      oldPath = file.oldPath,
      newPath = file.newPath,
      status = status,
      binary = binary,
      hunks = file.hunks or {},
      oldContent = file.oldContent,
    }
    if self.mode == "edit" then
      local adds, dels = count_changes(entry.hunks)
      entry.adds = adds
      entry.dels = dels
      if binary then
        entry.new_bufnr = make_placeholder(path, "Binary file (no line-level review)")
        entry.scratch_new = true
      elseif status == "deleted" then
        entry.new_bufnr = make_placeholder(path, nil)
        entry.scratch_new = true
        ensure_old_buf(self, entry) -- quickfix hunk entries anchor at the old buffer
      else
        -- Loaded lazily in sync_diff: loading runs the user's FileType/LSP
        -- setup, which can cost hundreds of ms per file (e.g. rust_analyzer).
        local abs = abs_path(self, entry.newPath or path)
        local existing = vim.fn.bufnr(abs)
        entry.new_bufnr = vim.fn.bufadd(abs)
        if existing ~= -1 then
          self.preexisting[entry.new_bufnr] = true
        end
      end
      entry.qf_bufnr = entry.new_bufnr
      self.buf_file[entry.new_bufnr] = i
      -- One quickfix entry per hunk, anchored at the first *changed* line. On
      -- deleted files that line lives in the old-side buffer.
      entry.qf_hunks = {}
      if not binary then
        local side = status == "deleted" and "old" or "new"
        local hbuf = status == "deleted" and entry.old_bufnr or entry.new_bufnr
        for _, h in ipairs(entry.hunks) do
          entry.qf_hunks[#entry.qf_hunks + 1] = {
            bufnr = hbuf,
            lnum = first_change_line(h, side),
            header = h.header or "@@",
            first = hunk_first_change(h),
          }
        end
      end
    else
      local lines, meta, adds, dels, hunk_rows = render_file_diff(file)
      entry.lines = lines
      entry.meta = meta
      entry.hunk_rows = hunk_rows
      entry.adds = adds
      entry.dels = dels
      entry.bufnr = make_diff_buffer(path, lines)
      entry.qf_bufnr = entry.bufnr
      self.buf_file[entry.bufnr] = i
      entry.qf_hunks = {}
      for _, hr in ipairs(hunk_rows) do
        entry.qf_hunks[#entry.qf_hunks + 1] = {
          bufnr = entry.bufnr,
          lnum = hr.change_row or hr.row,
          header = hr.header,
          first = hr.first,
        }
      end
    end
    files[#files + 1] = entry
  end
  if #files == 0 then
    if self.mode == "edit" then
      files[1] = {
        path = "(no changes)",
        status = "modified",
        binary = false,
        hunks = {},
        adds = 0,
        dels = 0,
        new_bufnr = make_placeholder("(no changes)", "No changes to review."),
        scratch_new = true,
        qf_hunks = {},
      }
      files[1].qf_bufnr = files[1].new_bufnr
      self.buf_file[files[1].new_bufnr] = 1
    else
      local lines = { "No changes to review." }
      files[1] = {
        path = "(no changes)",
        status = "modified",
        binary = false,
        hunks = {},
        adds = 0,
        dels = 0,
        lines = lines,
        meta = {},
        hunk_rows = {},
        qf_hunks = {},
        bufnr = make_diff_buffer("(no changes)", lines),
      }
      files[1].qf_bufnr = files[1].bufnr
      self.buf_file[files[1].bufnr] = 1
    end
  end
  return files
end

local function resolve_index(self, sel)
  if type(sel) == "number" then
    if sel >= 1 and sel <= #self.files then
      return sel
    end
    return nil
  end
  for i, e in ipairs(self.files) do
    if e.path == sel then
      return i
    end
  end
  return nil
end

-- ---------------------------------------------------------------------------
-- Quickfix list.
-- ---------------------------------------------------------------------------

-- Build the quickfix list: one entry per hunk, each landing on the first
-- *changed* line. A file's first hunk carries the file header (status, path,
-- +/- counts, viewed ✓) so single-hunk files are a single, self-describing entry
-- with no redundant whole-file row; extra hunks are indented sub-entries. Files
-- with no hunks (binary / empty) get one header-only entry.
local function build_qflist(self, replace)
  local items = {}
  for _, file in ipairs(self.files) do
    local head = string.format(
      "%s %s  +%d -%d",
      status_letter(file.status),
      file.path,
      file.adds or 0,
      file.dels or 0
    )
    if self.viewed[file.path] then
      head = head .. "  \u{2713}"
    end
    local hunks = file.qf_hunks or {}
    if file.binary then
      items[#items + 1] = { bufnr = file.qf_bufnr, lnum = 1, col = 1, text = head .. "  (binary)" }
    elseif #hunks == 0 then
      items[#items + 1] = { bufnr = file.qf_bufnr, lnum = 1, col = 1, text = head }
    else
      for i, h in ipairs(hunks) do
        local text
        if i == 1 then
          text = head
        else
          text = "    " .. h.header .. "  " .. (h.first or "")
        end
        items[#items + 1] = { bufnr = h.bufnr, lnum = h.lnum, col = 1, text = text }
      end
    end
  end
  vim.fn.setqflist({}, replace and "r" or " ", { items = items, title = self.title })
end

-- ---------------------------------------------------------------------------
-- Windows & diff synchronization.
-- ---------------------------------------------------------------------------

-- Native diff mode fills changed lines with the Diff* groups, whose foregrounds
-- clobber syntax colors and whose DiffText paints a harsh intra-line block —
-- both make code hard to read. We derive softer, background-only variants
-- (keeping each theme's diff tint but letting the syntax-highlighted text show
-- through) and remap them per-window with `winhighlight`, so the user's global
-- diff colors stay untouched.
local DIFF_WINHL = table.concat({
  "DiffAdd:AnnotateReviewDiffAdd",
  "DiffChange:AnnotateReviewDiffChange",
  "DiffText:AnnotateReviewDiffText",
  "DiffDelete:AnnotateReviewDiffDelete",
}, ",")

local function setup_diff_highlights()
  local function bg_of(name)
    local ok, hl = pcall(api.nvim_get_hl, 0, { name = name, link = false })
    if ok and hl and hl.bg then
      return hl.bg
    end
    return nil
  end
  local add_bg = bg_of("DiffAdd")
  local change_bg = bg_of("DiffChange")
  -- Background-only (no fg) so syntax highlighting stays legible.
  api.nvim_set_hl(0, "AnnotateReviewDiffAdd", { bg = add_bg, default = false })
  api.nvim_set_hl(0, "AnnotateReviewDiffChange", { bg = change_bg, default = false })
  -- Mark the changed region with an underline instead of DiffText's harsh block.
  api.nvim_set_hl(0, "AnnotateReviewDiffText", { bg = change_bg, underline = true, default = false })
  -- Deleted-side filler lines are already subtle; keep the theme's group.
  api.nvim_set_hl(0, "AnnotateReviewDiffDelete", { link = "DiffDelete", default = false })
end

local function apply_diff_win_opts(w)
  if not valid_win(w) then
    return
  end
  api.nvim_set_option_value("number", true, { win = w })
  api.nvim_set_option_value("signcolumn", "yes", { win = w })
  api.nvim_set_option_value("wrap", false, { win = w })
  api.nvim_set_option_value("winhighlight", DIFF_WINHL, { win = w })
end

-- Recreate whichever diff pane the user may have closed. In unified mode there
-- is only the single diff window.
local function ensure_windows(self)
  if self.mode ~= "edit" then
    if not valid_win(self.edit_win) then
      self.edit_win = api.nvim_get_current_win()
    end
    return
  end
  local edit_ok = valid_win(self.edit_win)
  local old_ok = valid_win(self.old_win)
  if edit_ok and old_ok then
    return
  end
  if not edit_ok and not old_ok then
    self.edit_win = api.nvim_get_current_win()
    vim.cmd("leftabove vsplit")
    self.old_win = api.nvim_get_current_win()
    api.nvim_set_current_win(self.edit_win)
  elseif not old_ok then
    api.nvim_set_current_win(self.edit_win)
    vim.cmd("leftabove vsplit")
    self.old_win = api.nvim_get_current_win()
    api.nvim_set_current_win(self.edit_win)
  else
    api.nvim_set_current_win(self.old_win)
    vim.cmd("rightbelow vsplit")
    self.edit_win = api.nvim_get_current_win()
  end
  apply_diff_win_opts(self.old_win)
  apply_diff_win_opts(self.edit_win)
end

local attach_review_keymaps -- forward declaration

local function win_diffthis(w)
  if valid_win(w) then
    api.nvim_win_call(w, function()
      vim.cmd("diffthis")
    end)
  end
end

-- Keep the two panes in step for file `i`: put the new side in the edit window,
-- the old side in the old window, and re-run native diff. Idempotent; guarded by
-- `state.syncing` so its own set_buf calls don't re-trigger the sync autocmd.
local function sync_diff(self, i)
  local file = self.files[i]
  if not file then
    return
  end
  self.current = i
  if self.mode ~= "edit" then
    attach_review_keymaps(self, file.bufnr)
    return
  end
  self.syncing = true
  ensure_windows(self)

  local old_buf, new_buf, do_diff
  if file.binary then
    old_buf, new_buf, do_diff = self.empty_buf, file.new_bufnr, false
  elseif file.status == "added" then
    old_buf, new_buf, do_diff = self.empty_buf, file.new_bufnr, true
  elseif file.status == "deleted" then
    old_buf, new_buf, do_diff = ensure_old_buf(self, file), file.new_bufnr, true
  else
    old_buf, new_buf, do_diff = ensure_old_buf(self, file), file.new_bufnr, true
  end
  if valid_buf(new_buf) and not api.nvim_buf_is_loaded(new_buf) then
    pcall(vim.fn.bufload, new_buf)
  end

  -- Buffers hidden from a 'diff' window stay in the tab page's diff list (see
  -- :h diffoff!). Quickfix jumps swap the buffer before we get here, so plain
  -- :diffoff leaks them: 3-way highlights, then E96 at 8 buffers.
  if valid_win(self.edit_win) then
    api.nvim_win_call(self.edit_win, function()
      vim.cmd("diffoff!")
    end)
  end

  if valid_win(self.old_win) and api.nvim_win_get_buf(self.old_win) ~= old_buf then
    api.nvim_win_set_buf(self.old_win, old_buf)
  end
  if valid_win(self.edit_win) and api.nvim_win_get_buf(self.edit_win) ~= new_buf then
    api.nvim_win_set_buf(self.edit_win, new_buf)
  end

  if do_diff then
    win_diffthis(self.old_win)
    win_diffthis(self.edit_win)
  end
  apply_diff_win_opts(self.old_win)
  apply_diff_win_opts(self.edit_win)

  attach_review_keymaps(self, new_buf)
  if valid_buf(old_buf) then
    attach_review_keymaps(self, old_buf)
  end
  self.syncing = false
end

local function open_file(self, i)
  if i < 1 or i > #self.files then
    return
  end
  if self.mode == "edit" then
    sync_diff(self, i)
    if valid_win(self.edit_win) then
      api.nvim_set_current_win(self.edit_win)
    end
    local file = self.files[i]
    local target = 1
    if not file.binary and file.status ~= "deleted" and #file.hunks > 0 then
      target = first_change_line(file.hunks[1], "new")
    end
    pcall(api.nvim_win_set_cursor, self.edit_win, { target, 0 })
  else
    ensure_windows(self)
    local file = self.files[i]
    self.current = i
    self.syncing = true
    api.nvim_win_set_buf(self.edit_win, file.bufnr)
    self.syncing = false
    apply_diff_win_opts(self.edit_win)
    attach_review_keymaps(self, file.bufnr)
    pcall(api.nvim_win_set_cursor, self.edit_win, { first_diff_line(file), 0 })
    if valid_win(self.edit_win) then
      api.nvim_set_current_win(self.edit_win)
    end
  end
end

local function goto_file(self, delta)
  local n = #self.files
  if n == 0 then
    return
  end
  local nextpos = ((self.current - 1 + delta) % n) + 1
  open_file(self, nextpos)
end

-- ---------------------------------------------------------------------------
-- Text entry: a floating scratch buffer instead of a single-line prompt, so
-- comments / suggestions / the summary are edited with normal vim motions and
-- can span multiple lines. Submitted from normal mode.
-- ---------------------------------------------------------------------------

local function close_editor(self)
  local ed = self.editor
  self.editor = nil
  self.editor_win = nil
  self.editor_buf = nil
  if not ed then
    return
  end
  if valid_win(ed.win) then
    pcall(api.nvim_win_close, ed.win, true)
  end
  if valid_win(ed.from_win) then
    pcall(api.nvim_set_current_win, ed.from_win)
  end
end

-- Drop trailing blank space but keep leading indentation (suggestions are code).
local function trim_trailing(s)
  return (s:gsub("%s+$", ""))
end

-- opts: { title, text, insert, filetype, width }. `on_accept` receives the
-- buffer text; it is not called when the editor is cancelled.
local function open_editor(self, opts, on_accept)
  if self.editor then
    if valid_win(self.editor.win) then
      api.nvim_set_current_win(self.editor.win)
    end
    return
  end
  local lines = vim.split(opts.text or "", "\n", { plain = true })
  local buf = api.nvim_create_buf(false, true)
  api.nvim_buf_set_lines(buf, 0, -1, false, lines)
  api.nvim_set_option_value("bufhidden", "wipe", { buf = buf })
  api.nvim_set_option_value("filetype", opts.filetype or "markdown", { buf = buf })
  local w = math.min(72, math.max(vim.o.columns - 4, 20))
  local h = math.min(math.max(#lines, 8), math.max(vim.o.lines - 6, 3))
  local from_win = api.nvim_get_current_win()
  local win = api.nvim_open_win(buf, true, {
    relative = "editor",
    width = w,
    height = h,
    row = math.floor((vim.o.lines - h) / 2),
    col = math.floor((vim.o.columns - w) / 2),
    style = "minimal",
    border = "rounded",
    title = " " .. (opts.title or "Text") .. "  \u{2014}  <CR> submit  q cancel ",
    title_pos = "center",
  })
  local ed = { win = win, buf = buf, from_win = from_win }
  self.editor = ed
  self.editor_win = win
  self.editor_buf = buf
  api.nvim_set_option_value("wrap", true, { win = win })
  api.nvim_set_option_value("linebreak", true, { win = win })

  local function finish(accepted)
    if self.editor ~= ed then
      return
    end
    local text
    if accepted and valid_buf(buf) then
      text = trim_trailing(table.concat(api.nvim_buf_get_lines(buf, 0, -1, false), "\n"))
    end
    close_editor(self)
    if accepted then
      on_accept(text or "")
    end
  end
  ed.accept = function()
    finish(true)
  end
  ed.cancel = function()
    finish(false)
  end

  local function map(mode, lhs, fn)
    vim.keymap.set(mode, lhs, fn, { buffer = buf, nowait = true, silent = true })
  end
  map("n", "<CR>", ed.accept)
  map({ "n", "i" }, "<C-s>", ed.accept)
  map("n", "q", ed.cancel)
  map("n", "<C-c>", ed.cancel)

  -- `:q` / any other close of the float is a cancel, not a lost callback.
  api.nvim_create_autocmd("WinClosed", {
    pattern = tostring(win),
    once = true,
    callback = function()
      finish(false)
    end,
  })

  local last = #lines
  pcall(api.nvim_win_set_cursor, win, { last, #(lines[last] or "") })
  if opts.insert then
    vim.cmd("startinsert!")
  end
end

-- ---------------------------------------------------------------------------
-- Comments.
-- ---------------------------------------------------------------------------

local function build_comment_virt(c)
  local head = "\u{258e} "
  if c.label then
    head = head .. "[" .. c.label .. "] "
  end
  if c.line <= 0 then
    head = head .. "file-level"
  elseif c.endLine > c.line then
    head = head .. c.side .. " lines " .. c.line .. "\u{2013}" .. c.endLine
  else
    head = head .. c.side .. " line " .. c.line
  end
  local virt = { { { head, "DiagnosticInfo" } } }
  for _, part in ipairs(vim.split(c.body, "\n", { plain = true })) do
    virt[#virt + 1] = { { "\u{258e}   " .. part, "Comment" } }
  end
  if c.suggestion and c.suggestion ~= "" then
    for _, part in ipairs(vim.split(c.suggestion, "\n", { plain = true })) do
      virt[#virt + 1] = { { "\u{258e} + " .. part, "DiffAdd" } }
    end
  end
  return virt
end

-- Place or refresh a comment's marker, reusing its extmark id so the tracked
-- display position (which moves with edits) is preserved across label/body edits.
local function set_comment_extmark(self, c)
  local buf = c.bufnr
  if not valid_buf(buf) then
    return
  end
  local row
  if c.extmark_id then
    local pos = api.nvim_buf_get_extmark_by_id(buf, self.ns, c.extmark_id, {})
    if pos and pos[1] ~= nil then
      row = pos[1]
    end
  end
  if row == nil then
    row = math.max((c.row or 1) - 1, 0)
  end
  local nlines = api.nvim_buf_line_count(buf)
  if row > nlines - 1 then
    row = nlines - 1
  end
  if row < 0 then
    row = 0
  end
  c.extmark_id = api.nvim_buf_set_extmark(buf, self.ns, row, 0, {
    id = c.extmark_id,
    virt_lines = build_comment_virt(c),
    sign_text = "\u{2503}",
    sign_hl_group = "DiagnosticInfo",
  })
end

local function find_comment_at_cursor(self)
  local win = api.nvim_get_current_win()
  local buf = api.nvim_win_get_buf(win)
  local row = api.nvim_win_get_cursor(win)[1]
  for i, c in ipairs(self.comments) do
    if c.bufnr == buf and c.extmark_id then
      local pos = api.nvim_buf_get_extmark_by_id(buf, self.ns, c.extmark_id, {})
      if pos and pos[1] ~= nil and (pos[1] + 1) == row then
        return i, c
      end
    end
  end
  return nil, nil
end

-- Compute the anchor for a row range in the currently focused window.
local function capture_anchor(self, first, last, file_level)
  local file = self.files[self.current]
  local win = api.nvim_get_current_win()
  local buf = api.nvim_win_get_buf(win)
  if file_level then
    if self.mode ~= "edit" then
      buf = file.bufnr
    end
    return {
      file = file.path,
      side = "new",
      line = 0,
      endLine = 0,
      lineContent = "",
      bufnr = buf,
      row = math.max(first, 1),
    }
  end
  if self.mode == "edit" then
    local side = (win == self.old_win) and "old" or "new"
    local lines = api.nvim_buf_get_lines(buf, first - 1, last, false)
    return {
      file = file.path,
      side = side,
      line = first,
      endLine = last,
      lineContent = table.concat(lines, "\n"),
      bufnr = buf,
      row = last,
    }
  end
  local metas = {}
  for row = first, last do
    local m = file.meta and file.meta[row]
    if m then
      metas[#metas + 1] = m
    end
  end
  local a = resolve_anchor(metas)
  return {
    file = file.path,
    side = a.side,
    line = a.line,
    endLine = a.endLine,
    lineContent = a.lineContent,
    bufnr = file.bufnr,
    row = last,
  }
end

local function add_comment(self, first, last, file_level)
  local anchor = capture_anchor(self, first, last, file_level)
  open_editor(self, { title = "Comment", insert = true }, function(input)
    if vim.trim(input) == "" then
      return
    end
    local c = {
      file = anchor.file,
      side = anchor.side,
      line = anchor.line,
      endLine = anchor.endLine,
      lineContent = anchor.lineContent,
      body = input,
      label = nil,
      suggestion = nil,
      bufnr = anchor.bufnr,
      row = anchor.row,
    }
    self.comments[#self.comments + 1] = c
    set_comment_extmark(self, c)
  end)
end

local function comment_normal(self)
  local row = api.nvim_win_get_cursor(0)[1]
  add_comment(self, row, row, false)
end

local function comment_visual(self)
  local a = vim.fn.getpos("v")[2]
  local b = vim.fn.getpos(".")[2]
  local first = math.min(a, b)
  local last = math.max(a, b)
  api.nvim_feedkeys(api.nvim_replace_termcodes("<Esc>", true, false, true), "x", false)
  add_comment(self, first, last, false)
end

local function comment_file(self)
  local row = api.nvim_win_get_cursor(0)[1]
  add_comment(self, row, row, true)
end

local function edit_comment(self)
  local _, c = find_comment_at_cursor(self)
  if not c then
    notify("no comment on this line")
    return
  end
  open_editor(self, { title = "Edit comment", text = c.body }, function(input)
    if vim.trim(input) == "" then
      for i, other in ipairs(self.comments) do
        if other == c then
          table.remove(self.comments, i)
          break
        end
      end
      if c.extmark_id then
        pcall(api.nvim_buf_del_extmark, c.bufnr, self.ns, c.extmark_id)
      end
    else
      c.body = input
      set_comment_extmark(self, c)
    end
  end)
end

local function delete_comment(self)
  local idx, c = find_comment_at_cursor(self)
  if not idx then
    notify("no comment on this line")
    return
  end
  table.remove(self.comments, idx)
  if c.extmark_id then
    pcall(api.nvim_buf_del_extmark, c.bufnr, self.ns, c.extmark_id)
  end
end

local function cycle_label(self)
  local _, c = find_comment_at_cursor(self)
  if not c then
    notify("no comment on this line")
    return
  end
  local idx = 0
  for i, l in ipairs(LABELS) do
    if l == c.label then
      idx = i
      break
    end
  end
  local nextIdx = idx + 1
  if nextIdx > #LABELS then
    c.label = nil
  else
    c.label = LABELS[nextIdx]
  end
  set_comment_extmark(self, c)
end

local function edit_suggestion(self)
  local _, c = find_comment_at_cursor(self)
  if not c then
    notify("place the cursor on a commented line to attach a suggestion")
    return
  end
  open_editor(
    self,
    { title = "Suggested change", text = c.suggestion or "", insert = (c.suggestion or "") == "", filetype = "" },
    function(input)
      c.suggestion = vim.trim(input) ~= "" and input or nil
      set_comment_extmark(self, c)
    end
  )
end

local function edit_summary(self)
  open_editor(self, { title = "Overall summary", text = self.summary, insert = (self.summary or "") == "" }, function(input)
    self.summary = input
  end)
end

local function mark_viewed(self, i)
  local e = self.files[i]
  if not e then
    return
  end
  if self.viewed[e.path] then
    self.viewed[e.path] = nil
  else
    self.viewed[e.path] = true
  end
  build_qflist(self, true)
end

local function toggle_viewed_current(self)
  mark_viewed(self, self.current)
end

-- ---------------------------------------------------------------------------
-- Submit / cancel.
-- ---------------------------------------------------------------------------

-- Modifiable review buffers with unsaved changes (edit-mode real files).
local function modified_review_bufs(self)
  local out = {}
  for buf in pairs(self.buf_file) do
    if valid_buf(buf) and api.nvim_get_option_value("modified", { buf = buf }) then
      out[#out + 1] = buf
    end
  end
  return out
end

local function write_bufs(bufs)
  for _, b in ipairs(bufs) do
    pcall(api.nvim_buf_call, b, function()
      vim.cmd("silent write")
    end)
  end
end

-- Prompt to write/discard modified buffers. Returns "write", "discard", or
-- "cancel". Honors the `_force_confirm` test seam (1=yes, 2=no, 3=cancel).
local function ask_dirty(self, verb)
  local n = #modified_review_bufs(self)
  if n == 0 then
    return "discard"
  end
  local choice = self._force_confirm
  if choice == nil then
    choice = vim.fn.confirm(
      string.format("Write %d modified buffer(s) before %s?", n, verb),
      "&Yes\n&No\n&Cancel",
      1
    )
  end
  if choice == 1 then
    return "write"
  elseif choice == 2 then
    return "discard"
  end
  return "cancel"
end

-- Write via rename so a poller never observes a half-written result.
local function write_file_atomic(path, lines)
  if not path or path == "" then
    return false
  end
  local tmp = path .. ".tmp"
  if not pcall(vim.fn.writefile, lines, tmp) then
    return false
  end
  return vim.fn.rename(tmp, path) == 0
end

local function write_cancel(self)
  if self.persistent then
    write_file_atomic(self.result_path, {})
  end
end

local function valid_tab(t)
  return t and api.nvim_tabpage_is_valid(t)
end

local function wipe_buf(buf)
  if valid_buf(buf) then
    pcall(api.nvim_buf_delete, buf, { force = true })
  end
end

local function teardown(self)
  if not self.active then
    return
  end
  self.active = false
  close_editor(self)
  if valid_win(self.help_win) then
    pcall(api.nvim_win_close, self.help_win, true)
  end
  self.help_win = nil
  pcall(api.nvim_del_augroup_by_name, AUGROUP)

  for buf, maps in pairs(self.mapped) do
    if valid_buf(buf) then
      for _, m in ipairs(maps) do
        pcall(vim.keymap.del, m[1], m[2], { buffer = buf })
      end
    end
  end
  self.mapped = {}

  if valid_tab(self.tab) then
    api.nvim_set_current_tabpage(self.tab)
    pcall(vim.cmd, "diffoff!")
    pcall(vim.cmd, "cclose")
    if #api.nvim_list_tabpages() > 1 then
      pcall(vim.cmd, "tabclose")
    else
      pcall(vim.cmd, "silent! only")
      pcall(vim.cmd, "enew")
    end
  end
  self.tab = nil

  for _, file in ipairs(self.files or {}) do
    wipe_buf(file.bufnr)
    wipe_buf(file.old_bufnr)
    local nb = file.new_bufnr
    if file.scratch_new then
      wipe_buf(nb)
    elseif valid_buf(nb) then
      pcall(api.nvim_buf_clear_namespace, nb, self.ns, 0, -1)
      if not self.preexisting[nb] then
        if api.nvim_get_option_value("modified", { buf = nb }) then
          api.nvim_set_option_value("buflisted", true, { buf = nb })
        elseif #vim.fn.win_findbuf(nb) == 0 then
          pcall(api.nvim_buf_delete, nb, {})
        end
      end
    end
  end
  wipe_buf(self.empty_buf)
  self.empty_buf = nil

  if self.saved_opts then
    vim.o.diffopt = self.saved_opts.diffopt
    vim.o.switchbuf = self.saved_opts.switchbuf
    self.saved_opts = nil
  end
end

-- Leave the review: quit nvim for a dedicated instance, tear down in place for
-- a persistent one.
local function end_review(self)
  if self.persistent then
    teardown(self)
    notify("review closed")
  else
    vim.cmd("qa!")
  end
end

local function write_result(self, approved)
  local paths = {}
  for p in pairs(self.viewed) do
    paths[#paths + 1] = p
  end
  table.sort(paths)
  local result = {
    summary = self.summary or "",
    approved = approved == true,
    viewed = paths,
    comments = {},
  }
  for _, c in ipairs(self.comments) do
    result.comments[#result.comments + 1] = {
      file = c.file,
      side = c.side,
      line = c.line,
      endLine = c.endLine,
      lineContent = c.lineContent,
      body = c.body,
      label = c.label,
      suggestion = c.suggestion,
    }
  end
  return write_file_atomic(self.result_path, { vim.json.encode(result) })
end

local function submit(self, approved)
  if self.mode == "edit" then
    local action = ask_dirty(self, "submitting")
    if action == "cancel" then
      return
    end
    if action == "write" then
      write_bufs(modified_review_bufs(self))
    end
  end
  local ok = write_result(self, approved)
  if not ok then
    notify("failed to write result; press " .. self.prefix .. "q to cancel")
    return
  end
  end_review(self)
end

local function cancel(self)
  if self.mode == "edit" then
    local action = ask_dirty(self, "quitting")
    if action == "cancel" then
      return
    end
    if action == "write" then
      write_bufs(modified_review_bufs(self))
    end
  end
  write_cancel(self)
  end_review(self)
end

-- ---------------------------------------------------------------------------
-- Help.
-- ---------------------------------------------------------------------------

local function help_sections(self)
  local p = self.prefix
  return {
    {
      "Navigation (native vim)",
      {
        { ":copen", "Open the quickfix list of files + hunks" },
        { ":cnext / :cprev", "Jump to the next / previous change" },
        { "]c / [c", "Next / previous hunk within a file (diff mode)" },
        { "]f / [f", "Open the next / previous file" },
        { "<C-w> h/l", "Move between the old and new panes" },
      },
    },
    {
      "Review actions",
      {
        { p .. "c", "Comment the current line / visual selection" },
        { "", "(opens a scratch float: <CR> submits, q cancels)" },
        { p .. "C", "File-level comment on the current file" },
        { p .. "e", "Edit the comment under cursor (empty deletes)" },
        { p .. "x", "Delete the comment under cursor" },
        { p .. "l", "Cycle the conventional label" },
        { p .. "s", "Attach a code suggestion" },
        { p .. "v", "Toggle viewed on the current file" },
      },
    },
    {
      "Text entry float (comment / suggestion / summary)",
      {
        { "<CR>", "Submit the text (normal mode)" },
        { "<C-s>", "Submit the text (normal or insert mode)" },
        { "q / <C-c>", "Cancel without saving the text" },
      },
    },
    {
      "Global",
      {
        { p .. "m", "Edit the overall summary" },
        { p .. "a", "Approve and submit" },
        { "<C-s>", "Submit the review" },
        { p .. "q", "Cancel (prompts if buffers are modified)" },
        { "g?", "Toggle this help" },
      },
    },
  }
end

local function build_help_lines(self)
  local sections = help_sections(self)
  local lines = {}
  local width = 0
  local key_col = 0
  for _, section in ipairs(sections) do
    for _, row in ipairs(section[2]) do
      key_col = math.max(key_col, #row[1])
    end
  end
  for si, section in ipairs(sections) do
    if si > 1 then
      lines[#lines + 1] = ""
    end
    lines[#lines + 1] = section[1]
    for _, row in ipairs(section[2]) do
      lines[#lines + 1] = string.format("  %-" .. key_col .. "s  %s", row[1], row[2])
    end
  end
  for _, l in ipairs(lines) do
    width = math.max(width, #l)
  end
  return lines, width
end

local function show_help(self)
  if valid_win(self.help_win) then
    api.nvim_win_close(self.help_win, true)
    self.help_win = nil
    return
  end
  local lines, width = build_help_lines(self)
  local buf = api.nvim_create_buf(false, true)
  api.nvim_buf_set_lines(buf, 0, -1, false, lines)
  api.nvim_set_option_value("modifiable", false, { buf = buf })
  api.nvim_set_option_value("bufhidden", "wipe", { buf = buf })
  local w = math.min(width + 4, vim.o.columns - 4)
  local h = math.min(#lines, vim.o.lines - 4)
  local win = api.nvim_open_win(buf, true, {
    relative = "editor",
    width = w,
    height = h,
    row = math.floor((vim.o.lines - h) / 2),
    col = math.floor((vim.o.columns - w) / 2),
    style = "minimal",
    border = "rounded",
    title = " annotate-review keys ",
    title_pos = "center",
  })
  self.help_win = win
  api.nvim_set_option_value("cursorline", true, { win = win })
  local function close()
    if valid_win(self.help_win) then
      api.nvim_win_close(self.help_win, true)
    end
    self.help_win = nil
  end
  for _, key in ipairs({ "q", "<Esc>", "g?", "<CR>" }) do
    vim.keymap.set("n", key, close, { buffer = buf, nowait = true, silent = true })
  end
end

-- ---------------------------------------------------------------------------
-- Keymaps.
-- ---------------------------------------------------------------------------

attach_review_keymaps = function(self, buf)
  if not valid_buf(buf) then
    return
  end
  local maps = self.mapped[buf]
  if not maps then
    maps = {}
    self.mapped[buf] = maps
  end
  local p = self.prefix
  local function map(mode, lhs, fn)
    vim.keymap.set(mode, lhs, function()
      fn(self)
    end, { buffer = buf, nowait = true, silent = true })
    maps[#maps + 1] = { mode, lhs }
  end
  map("n", p .. "c", comment_normal)
  map("x", p .. "c", comment_visual)
  map("n", p .. "C", comment_file)
  map("n", p .. "e", edit_comment)
  map("n", p .. "x", delete_comment)
  map("n", p .. "l", cycle_label)
  map("n", p .. "s", edit_suggestion)
  map("n", p .. "v", toggle_viewed_current)
  map("n", p .. "m", edit_summary)
  map("n", p .. "a", function(s)
    submit(s, true)
  end)
  map("n", p .. "q", cancel)
  map("n", "<C-s>", function(s)
    submit(s, false)
  end)
  map("n", "g?", show_help)
  map("n", "]f", function(s)
    goto_file(s, 1)
  end)
  map("n", "[f", function(s)
    goto_file(s, -1)
  end)
end

-- ---------------------------------------------------------------------------
-- Startup.
-- ---------------------------------------------------------------------------

function M.start(spec_path, result_path, opts)
  opts = opts or {}
  local self = M
  if self.active then
    write_cancel(self)
    teardown(self)
  end
  self.result_path = result_path
  self.persistent = opts.persistent == true
  local spec = read_json(spec_path)
  if not spec then
    notify("could not read review spec")
    write_cancel(self)
    return
  end
  self.active = true
  self.editor, self.editor_win, self.editor_buf = nil, nil, nil
  self.help_win, self.old_win, self.edit_win, self.empty_buf = nil, nil, nil, nil
  self.syncing = false
  self.mapped = {}
  self.preexisting = {}
  self.saved_opts = { diffopt = vim.o.diffopt, switchbuf = vim.o.switchbuf }
  local group = api.nvim_create_augroup(AUGROUP, { clear = true })

  if self.persistent then
    vim.cmd("tabnew")
    self.tab = api.nvim_get_current_tabpage()
    api.nvim_set_option_value("bufhidden", "wipe", { buf = api.nvim_get_current_buf() })
    -- Closing the review tab (or nvim) by hand is a cancel.
    api.nvim_create_autocmd("TabClosed", {
      group = group,
      callback = function()
        vim.schedule(function()
          if self.active and not valid_tab(self.tab) then
            write_cancel(self)
            teardown(self)
          end
        end)
      end,
    })
    api.nvim_create_autocmd("VimLeavePre", {
      group = group,
      callback = function()
        if self.active then
          write_cancel(self)
        end
      end,
    })
  else
    self.tab = nil
  end
  self.spec = spec
  self.title = (spec.source and spec.source.title) or "review"
  self.mode = spec.mode == "edit" and "edit" or "unified"
  self.cwd = spec.cwd or ""
  self.ns = api.nvim_create_namespace("annotate_review")
  self.buf_file = {}
  self.comments = {}
  self.viewed = {}
  self.summary = ""
  self.current = 1

  local prefix = vim.env.ANNOTATE_REVIEW_PREFIX
  if not prefix or prefix == "" then
    prefix = "<leader>r"
  end
  self.prefix = prefix

  pcall(function()
    vim.opt.diffopt:append("algorithm:histogram")
  end)

  pcall(setup_diff_highlights)
  -- Re-derive the softened groups if the user switches colorscheme mid-review.
  api.nvim_create_autocmd("ColorScheme", {
    group = group,
    callback = function()
      pcall(setup_diff_highlights)
    end,
  })

  self.files = build_files(self, spec)

  if self.mode == "edit" then
    self.empty_buf = api.nvim_create_buf(false, true)
    api.nvim_set_option_value("modifiable", false, { buf = self.empty_buf })
    api.nvim_set_option_value("buftype", "nofile", { buf = self.empty_buf })
    api.nvim_set_option_value("bufhidden", "hide", { buf = self.empty_buf })
    pcall(api.nvim_buf_set_name, self.empty_buf, "annotate-review://old/(empty)")

    self.edit_win = api.nvim_get_current_win()
    vim.cmd("leftabove vsplit")
    self.old_win = api.nvim_get_current_win()
    api.nvim_set_current_win(self.edit_win)
  else
    self.edit_win = api.nvim_get_current_win()
  end

  -- Jumping through the quickfix list reuses an already-open window when it can.
  pcall(function()
    vim.o.switchbuf = "useopen,uselast"
  end)

  build_qflist(self, false)

  -- Sync the panes whenever a change lands the reviewed buffer in a window
  -- (quickfix jumps, :cnext, :bnext, …). Guarded by `syncing` against our own
  -- window swaps.
  api.nvim_create_autocmd("BufWinEnter", {
    group = group,
    callback = function(args)
      if self.syncing then
        return
      end
      if self.tab and api.nvim_get_current_tabpage() ~= self.tab then
        return
      end
      local i = self.buf_file[args.buf]
      if i and i ~= self.current then
        if self.mode == "edit" then
          sync_diff(self, i)
        else
          self.current = i
        end
      end
    end,
  })

  open_file(self, 1)
  pcall(vim.cmd, "copen 10")
  if valid_win(self.edit_win) then
    api.nvim_set_current_win(self.edit_win)
  end

  notify(
    "Review: "
      .. self.title
      .. "  |  g? for help  |  :copen / :cnext navigate  |  "
      .. self.prefix
      .. "c comment  "
      .. self.prefix
      .. "a approve  <C-s> submit  "
      .. self.prefix
      .. "q cancel"
  )
end

-- ---------------------------------------------------------------------------
-- Test seams (headless integration): drive the flows without interactive
-- prompts. Not used by the normal keymap path.
-- ---------------------------------------------------------------------------

function M.test_open_file(sel)
  local idx = resolve_index(M, sel)
  if idx then
    open_file(M, idx)
  end
end

function M.test_show_help()
  show_help(M)
end

-- Open the real comment editor float on a row of the current file.
function M.test_comment(file_sel, row, file_level)
  local idx = resolve_index(M, file_sel)
  if not idx then
    return
  end
  open_file(M, idx)
  if valid_win(M.edit_win) then
    api.nvim_set_current_win(M.edit_win)
    pcall(api.nvim_win_set_cursor, M.edit_win, { row, 0 })
  end
  if file_level then
    comment_file(M)
  else
    comment_normal(M)
  end
end

function M.test_edit_comment()
  edit_comment(M)
end

function M.test_edit_suggestion()
  edit_suggestion(M)
end

function M.test_edit_summary()
  edit_summary(M)
end

-- Type into the open editor float and press a key in normal mode (e.g. <CR>).
function M.test_editor_type(lines)
  if not M.editor_buf then
    return
  end
  api.nvim_buf_set_lines(M.editor_buf, 0, -1, false, lines)
end

function M.test_editor_feed(key)
  local keys = api.nvim_replace_termcodes(key, true, false, true)
  api.nvim_feedkeys(keys, "x", false)
end

-- Add a comment directly. `first`==0 makes a file-level comment. `side` picks
-- the pane in edit mode ("old"/"new"); it is ignored in unified mode (derived
-- from the diff line metas).
function M.test_add_comment(file_sel, first, last, side, body, label, suggestion)
  local self = M
  local idx = resolve_index(self, file_sel)
  if not idx then
    return
  end
  open_file(self, idx)
  local file = self.files[idx]
  local c
  if first == 0 then
    local buf = self.mode == "edit" and file.new_bufnr or file.bufnr
    c = { file = file.path, side = "new", line = 0, endLine = 0, lineContent = "", row = 1, bufnr = buf }
  elseif self.mode == "edit" then
    side = side or "new"
    local buf = side == "old" and ensure_old_buf(self, file) or file.new_bufnr
    local lines = api.nvim_buf_get_lines(buf, first - 1, last, false)
    c = {
      file = file.path,
      side = side,
      line = first,
      endLine = last,
      lineContent = table.concat(lines, "\n"),
      row = last,
      bufnr = buf,
    }
  else
    local metas = {}
    for row = first, last do
      local m = file.meta and file.meta[row]
      if m then
        metas[#metas + 1] = m
      end
    end
    local a = resolve_anchor(metas)
    c = {
      file = file.path,
      side = a.side,
      line = a.line,
      endLine = a.endLine,
      lineContent = a.lineContent,
      row = last,
      bufnr = file.bufnr,
    }
  end
  c.body = body
  c.label = label
  c.suggestion = suggestion
  self.comments[#self.comments + 1] = c
  set_comment_extmark(self, c)
end

function M.test_mark_viewed(sel)
  local idx = resolve_index(M, sel)
  if idx then
    mark_viewed(M, idx)
  end
end

-- Dump a JSON snapshot of plugin state for headless assertions.
function M.test_dump(path)
  local self = M
  local qf = vim.fn.getqflist({ items = 1, title = 1 })
  local qf_items = {}
  for _, it in ipairs(qf.items or {}) do
    qf_items[#qf_items + 1] = {
      bufname = it.bufnr ~= 0 and api.nvim_buf_get_name(it.bufnr) or "",
      lnum = it.lnum,
      text = it.text,
    }
  end
  local extmarks = {}
  for _, e in ipairs(self.files) do
    local b = self.mode == "edit" and e.new_bufnr or e.bufnr
    if valid_buf(b) then
      extmarks[e.path] = #api.nvim_buf_get_extmarks(b, self.ns, 0, -1, {})
    end
  end
  local edit_diff = valid_win(self.edit_win)
    and api.nvim_get_option_value("diff", { win = self.edit_win })
    or false
  local old_diff = valid_win(self.old_win)
    and api.nvim_get_option_value("diff", { win = self.old_win })
    or false
  local winhl = valid_win(self.edit_win)
    and api.nvim_get_option_value("winhighlight", { win = self.edit_win })
    or ""
  local difftext = api.nvim_get_hl(0, { name = "AnnotateReviewDiffText", link = false })
  local dump = {
    mode = self.mode,
    title = qf.title,
    qf = qf_items,
    current = self.files[self.current] and self.files[self.current].path or nil,
    comment_count = #self.comments,
    extmarks = extmarks,
    edit_diff = edit_diff,
    old_diff = old_diff,
    winhighlight = winhl,
    difftext_fg = difftext.fg or false,
    difftext_underline = difftext.underline or false,
    modified = #modified_review_bufs(self),
  }
  pcall(vim.fn.writefile, { vim.json.encode(dump) }, path)
end

function M.set_force_confirm(v)
  M._force_confirm = v
end

function M.submit(approved)
  submit(M, approved)
end

function M.cancel()
  cancel(M)
end

-- Stop the review without prompting (pi gave up on it, e.g. esc).
function M.abort()
  write_cancel(M)
  teardown(M)
end

_G.AnnotateReview = M

if vim.env.ANNOTATE_REVIEW_SPEC and vim.env.ANNOTATE_REVIEW_SPEC ~= "" then
  M.start(vim.env.ANNOTATE_REVIEW_SPEC, vim.env.ANNOTATE_REVIEW_RESULT)
end

return M
