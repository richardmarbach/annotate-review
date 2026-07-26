-- annotate-review Neovim client plugin.
--
-- Loaded by `annotate-review` via `nvim -c 'lua dofile(vim.env.ANNOTATE_REVIEW_PLUGIN)'`.
-- It reads the diff spec from `$ANNOTATE_REVIEW_SPEC` and renders it as a
-- Diffview-style two-pane layout: a left **file panel** listing every changed
-- file as a collapsible directory tree (status letter + add/del stats), and a
-- right **diff window** showing the selected file. It collects inline comments,
-- an overall summary, and per-file "viewed" flags, and on submit writes a
-- ReviewResult to `$ANNOTATE_REVIEW_RESULT` before quitting. Quitting without
-- submitting leaves the result file absent, which pi reads as a cancel.
--
-- Line anchoring mirrors src/anchor.ts: a selection's side is "new" when any
-- selected line exists on the new side, else "old"; line/endLine are the
-- min/max numbers on that side; a header selection is a file-level comment
-- (line 0). This keeps feedback byte-identical across surfaces.
--
-- Data-oriented model: `state.files[i]` owns one scratch buffer per file
-- (bufhidden = "hide" so hidden buffers keep their lines/extmarks), `state.tree`
-- is a directory tree over those files, and systems (render_panel, open_file,
-- refresh_file, …) mutate the shared state.

local api = vim.api

local LABELS = { "praise", "nitpick", "suggestion", "issue", "question", "todo" }

local M = {
  spec = nil,
  title = "review",
  result_path = nil,
  ns = nil, -- diff comment namespace (per-buffer clears)
  panel_ns = nil, -- panel highlight namespace
  panel_buf = nil,
  panel_win = nil,
  diff_win = nil,
  help_win = nil,
  files = {}, -- entry per file (see build_files)
  tree = nil, -- directory tree over files
  panel_rows = {}, -- panel bufline -> tree node
  comments = {}, -- { file, side, line, endLine, lineContent, body, label, suggestion, row }
  summary = "",
  viewed = {}, -- viewed[path] = true
  current = 1, -- index of the file shown in the diff window
}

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
  return decoded
end

local function notify(msg)
  vim.api.nvim_echo({ { "[annotate-review] " .. msg, "None" } }, false, {})
end

local function valid_win(w)
  return w and api.nvim_win_is_valid(w)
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

-- Resolve a set of line metas into a single comment anchor (see src/anchor.ts).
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

-- Optional nvim-web-devicons glyph; degrades to nil when the plugin is absent.
local devicons_mod = nil
local devicons_checked = false
local function get_devicon(path)
  if not devicons_checked then
    devicons_checked = true
    local ok, mod = pcall(require, "nvim-web-devicons")
    devicons_mod = ok and mod or nil
  end
  if not devicons_mod then
    return nil
  end
  local name = path:match("[^/]+$") or path
  local ext = name:match("%.([^.]+)$")
  local ok, icon, hl = pcall(devicons_mod.get_icon, name, ext, { default = true })
  if ok and icon and icon ~= "" then
    return icon, hl
  end
  return nil
end

-- Render one file's diff into buffer lines + per-line metadata, and count
-- adds/dels from its hunks. Header rows carry a nil meta (file-level anchor).
local function render_file_diff(file)
  local lines = {}
  local meta = {}
  local adds, dels = 0, 0
  local path = file.path or file.newPath or file.oldPath or "?"
  local function push(text, m)
    lines[#lines + 1] = text
    meta[#lines] = m
  end
  push("diff --git a/" .. (file.oldPath or path) .. " b/" .. (file.newPath or path), nil)
  push("--- a/" .. (file.oldPath or path), nil)
  push("+++ b/" .. (file.newPath or path), nil)
  if file.binary then
    push("Binary file (no line-level review)", nil)
  end
  for _, hunk in ipairs(file.hunks or {}) do
    push(hunk.header or "@@", nil)
    for _, dl in ipairs(hunk.lines or {}) do
      local prefix = " "
      if dl.kind == "add" then
        prefix = "+"
        adds = adds + 1
      elseif dl.kind == "del" then
        prefix = "-"
        dels = dels + 1
      end
      push(prefix .. (dl.content or ""), {
        file = path,
        old = dl.oldLine,
        new = dl.newLine,
        content = dl.content or "",
      })
    end
  end
  if #lines == 0 then
    push("No changes to review.", nil)
  end
  return lines, meta, adds, dels
end

local function make_diff_buffer(path, lines)
  local bufnr = api.nvim_create_buf(false, true)
  api.nvim_buf_set_lines(bufnr, 0, -1, false, lines)
  api.nvim_set_option_value("modifiable", false, { buf = bufnr })
  api.nvim_set_option_value("buftype", "nofile", { buf = bufnr })
  api.nvim_set_option_value("bufhidden", "hide", { buf = bufnr })
  -- Prefer the tree-sitter `diff` parser for highlighting; fall back to the
  -- regex `diff` syntax when the parser isn't installed. Setting filetype
  -- first gives ftplugin/regex syntax; treesitter.start then overrides it with
  -- tree-sitter highlighting (and disables the regex syntax) when available.
  api.nvim_set_option_value("filetype", "diff", { buf = bufnr })
  if vim.treesitter and vim.treesitter.start then
    pcall(vim.treesitter.start, bufnr, "diff")
  end
  pcall(api.nvim_buf_set_name, bufnr, "annotate-review://" .. path)
  return bufnr
end

-- Build one entry (and one scratch buffer) per file in the spec.
local function build_files(spec)
  local files = {}
  for _, file in ipairs(spec.files or {}) do
    local path = file.path or file.newPath or file.oldPath or "?"
    local lines, meta, adds, dels = render_file_diff(file)
    files[#files + 1] = {
      path = path,
      oldPath = file.oldPath,
      newPath = file.newPath,
      status = file.status or "modified",
      binary = file.binary or false,
      adds = adds,
      dels = dels,
      bufnr = make_diff_buffer(path, lines),
      lines = lines,
      meta = meta,
    }
  end
  if #files == 0 then
    local lines = { "No changes to review." }
    files[1] = {
      path = "(no changes)",
      status = "modified",
      binary = false,
      adds = 0,
      dels = 0,
      bufnr = make_diff_buffer("(no changes)", lines),
      lines = lines,
      meta = {},
    }
  end
  return files
end

-- Group files into a directory tree. Within each directory, files sort first
-- (alphabetically) then subdirectories (alphabetically) — the folder browser's
-- ordering convention.
local function build_tree(files)
  local root = { kind = "dir", name = "", children = {}, index = {} }
  for i, entry in ipairs(files) do
    local parts = vim.split(entry.path, "/", { plain = true })
    local node = root
    for p = 1, #parts - 1 do
      local dirname = parts[p]
      local child = node.index["d:" .. dirname]
      if not child then
        child = { kind = "dir", name = dirname, children = {}, index = {} }
        node.index["d:" .. dirname] = child
        node.children[#node.children + 1] = child
      end
      node = child
    end
    node.children[#node.children + 1] = { kind = "file", name = parts[#parts], file_index = i }
  end
  local function sort_node(n)
    table.sort(n.children, function(a, b)
      if a.kind ~= b.kind then
        return a.kind == "file"
      end
      return a.name < b.name
    end)
    for _, c in ipairs(n.children) do
      if c.kind == "dir" then
        sort_node(c)
      end
    end
  end
  sort_node(root)
  return root
end

local function current_entry(self)
  return self.files[self.current]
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

-- Highlight groups drawn from the active colorscheme (no hardcoded colors) so
-- the sidebar matches the user's theme.
local STATUS_HL = {
  added = "Added",
  deleted = "Removed",
  modified = "Changed",
  renamed = "Special",
}

-- Rebuild the panel buffer from the tree + state. Header carries the title,
-- file count, total stats, and the summary text; each visible node is one line.
-- Every element is colored with a standard highlight group via extmarks so the
-- panel tracks the configured colorscheme.
local function render_panel(self)
  local lines = {}
  local spans = {} -- { line_index (1-based), start_col, end_col, hl }
  self.panel_rows = {}

  -- Append `text` to line `li`'s buffer, recording a highlight span for it.
  local function seg(parts, text, hl)
    local start_col = #parts.text
    parts.text = parts.text .. text
    if hl then
      parts.spans[#parts.spans + 1] = { start_col, #parts.text, hl }
    end
  end
  local function commit(parts)
    lines[#lines + 1] = parts.text
    for _, s in ipairs(parts.spans) do
      spans[#spans + 1] = { #lines, s[1], s[2], s[3] }
    end
    return #lines
  end

  local total_adds, total_dels = 0, 0
  for _, e in ipairs(self.files) do
    total_adds = total_adds + e.adds
    total_dels = total_dels + e.dels
  end
  local nfiles = #self.files
  local header = { text = "", spans = {} }
  seg(header, string.format("%s   %d file%s  ", self.title, nfiles, nfiles == 1 and "" or "s"), "Title")
  seg(header, "+" .. total_adds, "Added")
  seg(header, "  ", nil)
  seg(header, "-" .. total_dels, "Removed")
  commit(header)

  if self.summary and self.summary ~= "" then
    for _, part in ipairs(vim.split(self.summary, "\n", { plain = true })) do
      local s = { text = "", spans = {} }
      seg(s, "\u{2261} " .. part, "Comment")
      commit(s)
    end
  end
  lines[#lines + 1] = ""

  local current_row = nil
  local function walk(node, depth)
    for _, child in ipairs(node.children) do
      local indent = string.rep("  ", depth)
      if child.kind == "dir" then
        local marker = child.collapsed and "\u{25b8}" or "\u{25be}" -- ▸ / ▾
        local parts = { text = "", spans = {} }
        seg(parts, indent, nil)
        seg(parts, marker .. " " .. child.name .. "/", "Directory")
        self.panel_rows[commit(parts)] = child
        if not child.collapsed then
          walk(child, depth + 1)
        end
      else
        local e = self.files[child.file_index]
        local glyph, glyph_hl = get_devicon(e.path)
        local parts = { text = "", spans = {} }
        seg(parts, indent, nil)
        seg(parts, status_letter(e.status), STATUS_HL[e.status] or "Changed")
        seg(parts, " ", nil)
        if glyph then
          seg(parts, glyph, glyph_hl)
          seg(parts, " ", nil)
        end
        seg(parts, child.name, nil)
        seg(parts, "   ", nil)
        seg(parts, "+" .. e.adds, "Added")
        seg(parts, " ", nil)
        seg(parts, "-" .. e.dels, "Removed")
        if self.viewed[e.path] then
          seg(parts, "  ", nil)
          seg(parts, "\u{2713}", "DiagnosticOk")
        end
        local row = commit(parts)
        self.panel_rows[row] = child
        if child.file_index == self.current then
          current_row = row
        end
      end
    end
  end
  walk(self.tree, 0)

  api.nvim_set_option_value("modifiable", true, { buf = self.panel_buf })
  api.nvim_buf_set_lines(self.panel_buf, 0, -1, false, lines)
  api.nvim_set_option_value("modifiable", false, { buf = self.panel_buf })

  api.nvim_buf_clear_namespace(self.panel_buf, self.panel_ns, 0, -1)
  for _, s in ipairs(spans) do
    pcall(api.nvim_buf_set_extmark, self.panel_buf, self.panel_ns, s[1] - 1, s[2], {
      end_col = s[3],
      hl_group = s[4],
    })
  end
  if current_row then
    api.nvim_buf_set_extmark(self.panel_buf, self.panel_ns, current_row - 1, 0, {
      line_hl_group = "Visual",
    })
  end
end

local function apply_panel_win_opts(self)
  if not valid_win(self.panel_win) then
    return
  end
  local w = self.panel_win
  api.nvim_set_option_value("number", false, { win = w })
  api.nvim_set_option_value("relativenumber", false, { win = w })
  api.nvim_set_option_value("signcolumn", "no", { win = w })
  api.nvim_set_option_value("wrap", false, { win = w })
  api.nvim_set_option_value("winfixwidth", true, { win = w })
  api.nvim_set_option_value("cursorline", true, { win = w })
end

local function apply_diff_win_opts(self)
  if not valid_win(self.diff_win) then
    return
  end
  local w = self.diff_win
  api.nvim_set_option_value("number", true, { win = w })
  api.nvim_set_option_value("signcolumn", "yes", { win = w })
  api.nvim_set_option_value("wrap", false, { win = w })
end

-- Recreate whichever review window the user may have closed. Closing the last
-- window quits nvim (the normal cancel path), so at least one is always valid.
local function ensure_windows(self)
  local panel_ok = valid_win(self.panel_win)
  local diff_ok = valid_win(self.diff_win)
  if panel_ok and diff_ok then
    return
  end
  if not panel_ok and not diff_ok then
    self.diff_win = api.nvim_get_current_win()
    api.nvim_win_set_buf(self.diff_win, current_entry(self).bufnr)
    vim.cmd("topleft vsplit")
    self.panel_win = api.nvim_get_current_win()
    api.nvim_win_set_buf(self.panel_win, self.panel_buf)
  elseif not panel_ok then
    api.nvim_set_current_win(self.diff_win)
    vim.cmd("topleft vsplit")
    self.panel_win = api.nvim_get_current_win()
    api.nvim_win_set_buf(self.panel_win, self.panel_buf)
  else
    api.nvim_set_current_win(self.panel_win)
    vim.cmd("rightbelow vsplit")
    self.diff_win = api.nvim_get_current_win()
    api.nvim_win_set_buf(self.diff_win, current_entry(self).bufnr)
  end
  api.nvim_win_set_width(self.panel_win, 40)
  apply_panel_win_opts(self)
  apply_diff_win_opts(self)
end

-- First real diff line (skip diff --git / --- / +++ headers) so `c` works
-- immediately after opening a file.
local function first_diff_line(entry)
  for i = 1, #entry.lines do
    if entry.meta[i] then
      return i
    end
  end
  return 1
end

local function open_file(self, i)
  if i < 1 or i > #self.files then
    return
  end
  self.current = i
  ensure_windows(self)
  local entry = self.files[i]
  api.nvim_win_set_buf(self.diff_win, entry.bufnr)
  apply_diff_win_opts(self)
  pcall(api.nvim_win_set_cursor, self.diff_win, { first_diff_line(entry), 0 })
  render_panel(self)
end

local function toggle_fold(self, node)
  if node.kind == "dir" then
    node.collapsed = not node.collapsed
    render_panel(self)
  end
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
  render_panel(self)
end

-- Repaint comment markers (signs + inline virtual text) for a single file's
-- buffer. Comments on other files persist untouched in their own buffers.
local function refresh_file(self, i)
  local entry = self.files[i]
  if not entry then
    return
  end
  local buf = entry.bufnr
  api.nvim_buf_clear_namespace(buf, self.ns, 0, -1)
  for _, c in ipairs(self.comments) do
    if c.file == entry.path then
      local row0 = c.row - 1
      if row0 >= 0 and row0 < api.nvim_buf_line_count(buf) then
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
        api.nvim_buf_set_extmark(buf, self.ns, row0, 0, {
          virt_lines = virt,
          sign_text = "\u{2503}",
          sign_hl_group = "DiagnosticInfo",
        })
      end
    end
  end
end

-- Collect line metas for a row range in the current file's buffer. `file` is
-- always the current file (buffer == file); header rows yield an empty metas
-- list, which resolve_anchor turns into a file-level comment.
local function metas_for_range(self, first, last)
  local entry = current_entry(self)
  local metas = {}
  for row = first, last do
    local m = entry.meta[row]
    if m then
      metas[#metas + 1] = m
    end
  end
  return metas, entry.path
end

local function find_comment_at(self, row)
  local path = current_entry(self).path
  for i, c in ipairs(self.comments) do
    if c.file == path and c.row == row then
      return i, c
    end
  end
  return nil, nil
end

local function add_comment(self, first, last)
  local metas, file = metas_for_range(self, first, last)
  local anchor = resolve_anchor(metas)
  vim.ui.input({ prompt = "Comment: " }, function(input)
    if not input or input == "" then
      return
    end
    self.comments[#self.comments + 1] = {
      file = file,
      side = anchor.side,
      line = anchor.line,
      endLine = anchor.endLine,
      lineContent = anchor.lineContent,
      body = input,
      label = nil,
      suggestion = nil,
      row = last,
    }
    refresh_file(self, self.current)
  end)
end

local function edit_comment(self)
  local row = api.nvim_win_get_cursor(0)[1]
  local _, c = find_comment_at(self, row)
  if not c then
    notify("no comment on this line")
    return
  end
  vim.ui.input({ prompt = "Comment: ", default = c.body }, function(input)
    if input == nil then
      return
    end
    if input == "" then
      local idx = find_comment_at(self, row)
      if idx then
        table.remove(self.comments, idx)
      end
    else
      c.body = input
    end
    refresh_file(self, self.current)
  end)
end

local function delete_comment(self)
  local row = api.nvim_win_get_cursor(0)[1]
  local idx = find_comment_at(self, row)
  if not idx then
    notify("no comment on this line")
    return
  end
  table.remove(self.comments, idx)
  refresh_file(self, self.current)
end

local function cycle_label(self)
  local row = api.nvim_win_get_cursor(0)[1]
  local _, c = find_comment_at(self, row)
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
  refresh_file(self, self.current)
end

local function edit_suggestion(self)
  local row = api.nvim_win_get_cursor(0)[1]
  local _, c = find_comment_at(self, row)
  if not c then
    notify("place the cursor on a commented line to attach a suggestion")
    return
  end
  vim.ui.input({ prompt = "Suggested change: ", default = c.suggestion or "" }, function(input)
    if input == nil then
      return
    end
    c.suggestion = input ~= "" and input or nil
    refresh_file(self, self.current)
  end)
end

local function edit_summary(self)
  vim.ui.input({ prompt = "Overall summary: ", default = self.summary }, function(input)
    if input == nil then
      return
    end
    self.summary = input
    render_panel(self)
  end)
end

local function comment_normal(self)
  local row = api.nvim_win_get_cursor(0)[1]
  add_comment(self, row, row)
end

local function comment_visual(self)
  local a = vim.fn.getpos("v")[2]
  local b = vim.fn.getpos(".")[2]
  local first = math.min(a, b)
  local last = math.max(a, b)
  api.nvim_feedkeys(api.nvim_replace_termcodes("<Esc>", true, false, true), "n", false)
  add_comment(self, first, last)
end

local function submit(self, approved)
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
  local ok = pcall(vim.fn.writefile, { vim.json.encode(result) }, self.result_path)
  if not ok then
    notify("failed to write result; press q to cancel")
    return
  end
  vim.cmd("qa!")
end

-- Flat list of file indices in tree order, for <Tab>/[f/]f cycling.
local function ordered_file_indices(self)
  local order = {}
  local function walk(n)
    for _, c in ipairs(n.children) do
      if c.kind == "dir" then
        walk(c)
      else
        order[#order + 1] = c.file_index
      end
    end
  end
  walk(self.tree)
  return order
end

local function goto_file(self, delta)
  local order = ordered_file_indices(self)
  local n = #order
  if n == 0 then
    return
  end
  local pos = 1
  for k, idx in ipairs(order) do
    if idx == self.current then
      pos = k
      break
    end
  end
  local nextpos = ((pos - 1 + delta) % n) + 1
  open_file(self, order[nextpos])
end

local function panel_move_to_current(self)
  if not valid_win(self.panel_win) then
    return
  end
  for row, node in pairs(self.panel_rows) do
    if node.kind == "file" and node.file_index == self.current then
      pcall(api.nvim_win_set_cursor, self.panel_win, { row, 0 })
      return
    end
  end
end

local function panel_node_under_cursor(self)
  if not valid_win(self.panel_win) then
    return nil
  end
  local row = api.nvim_win_get_cursor(self.panel_win)[1]
  return self.panel_rows[row]
end

local function panel_activate(self)
  local node = panel_node_under_cursor(self)
  if not node then
    return
  end
  if node.kind == "dir" then
    toggle_fold(self, node)
  else
    open_file(self, node.file_index)
  end
end

local function panel_toggle_viewed(self)
  local node = panel_node_under_cursor(self)
  if node and node.kind == "file" then
    mark_viewed(self, node.file_index)
  end
end

local function panel_fold(self, action)
  local node = panel_node_under_cursor(self)
  if not node or node.kind ~= "dir" then
    return
  end
  if action == "toggle" then
    node.collapsed = not node.collapsed
  elseif action == "open" then
    node.collapsed = false
  elseif action == "close" then
    node.collapsed = true
  end
  render_panel(self)
end

-- Keybinding reference, rendered by `g?` in a floating help window.
local HELP_SECTIONS = {
  {
    "File panel",
    {
      { "j / k", "Move between panel rows" },
      { "<CR> / o", "Open file, or toggle a directory fold" },
      { "<Tab> / <S-Tab>", "Open next / previous file (skips dirs)" },
      { "za / zo / zc", "Toggle / open / close the fold under cursor" },
      { "<Space> / v", "Toggle viewed on the file under cursor" },
      { "<C-w>l", "Focus the diff window" },
    },
  },
  {
    "Diff window",
    {
      { "c", "Comment the current line" },
      { "v/V then c", "Comment the visual selection" },
      { "e", "Edit the comment under cursor (empty deletes)" },
      { "x", "Delete the comment under cursor" },
      { "l", "Cycle the conventional label" },
      { "s", "Attach a code suggestion" },
      { "]f / [f", "Jump to next / previous file" },
      { "<C-w>h", "Focus the file panel" },
    },
  },
  {
    "Global",
    {
      { "m", "Edit the overall summary" },
      { "a", "Approve and submit" },
      { "<C-s>", "Submit the review" },
      { "q", "Cancel (sends nothing)" },
      { "g?", "Toggle this help" },
    },
  },
}

local function build_help_lines()
  local lines = {}
  local width = 0
  local key_col = 0
  for _, section in ipairs(HELP_SECTIONS) do
    for _, row in ipairs(section[2]) do
      key_col = math.max(key_col, #row[1])
    end
  end
  for si, section in ipairs(HELP_SECTIONS) do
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
  local lines, width = build_help_lines()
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

local function bmap(self, buf, mode, lhs, fn)
  vim.keymap.set(mode, lhs, function()
    fn(self)
  end, { buffer = buf, nowait = true, silent = true })
end

-- Global controls, mapped in the panel and every diff buffer so submit /
-- approve / cancel never depend on which window has focus.
local function attach_globals(self, buf)
  bmap(self, buf, "n", "m", edit_summary)
  bmap(self, buf, "n", "a", function(s)
    submit(s, true)
  end)
  bmap(self, buf, "n", "<C-s>", function(s)
    submit(s, false)
  end)
  bmap(self, buf, "n", "q", function()
    vim.cmd("qa!")
  end)
  bmap(self, buf, "n", "g?", show_help)
end

local function attach_diff_keymaps(self, buf)
  bmap(self, buf, "n", "c", comment_normal)
  bmap(self, buf, "x", "c", comment_visual)
  bmap(self, buf, "n", "e", edit_comment)
  bmap(self, buf, "n", "x", delete_comment)
  bmap(self, buf, "n", "l", cycle_label)
  bmap(self, buf, "n", "s", edit_suggestion)
  bmap(self, buf, "n", "]f", function(s)
    goto_file(s, 1)
  end)
  bmap(self, buf, "n", "[f", function(s)
    goto_file(s, -1)
  end)
  attach_globals(self, buf)
end

local function attach_panel_keymaps(self, buf)
  bmap(self, buf, "n", "<CR>", panel_activate)
  bmap(self, buf, "n", "o", panel_activate)
  bmap(self, buf, "n", "<Tab>", function(s)
    goto_file(s, 1)
    panel_move_to_current(s)
  end)
  bmap(self, buf, "n", "<S-Tab>", function(s)
    goto_file(s, -1)
    panel_move_to_current(s)
  end)
  bmap(self, buf, "n", "za", function(s)
    panel_fold(s, "toggle")
  end)
  bmap(self, buf, "n", "zo", function(s)
    panel_fold(s, "open")
  end)
  bmap(self, buf, "n", "zc", function(s)
    panel_fold(s, "close")
  end)
  bmap(self, buf, "n", "<Space>", panel_toggle_viewed)
  bmap(self, buf, "n", "v", panel_toggle_viewed)
  attach_globals(self, buf)
end

function M.start(spec_path, result_path)
  local self = M
  self.result_path = result_path
  local spec = read_json(spec_path)
  if not spec then
    notify("could not read review spec")
    return
  end
  self.spec = spec
  self.title = (spec.source and spec.source.title) or "review"
  self.ns = api.nvim_create_namespace("annotate_review")
  self.panel_ns = api.nvim_create_namespace("annotate_review_panel")

  self.files = build_files(spec)
  self.tree = build_tree(self.files)
  self.comments = {}
  self.viewed = {}
  self.summary = ""
  self.current = 1

  self.panel_buf = api.nvim_create_buf(false, true)
  api.nvim_set_option_value("buftype", "nofile", { buf = self.panel_buf })
  api.nvim_set_option_value("bufhidden", "hide", { buf = self.panel_buf })
  pcall(api.nvim_buf_set_name, self.panel_buf, "annotate-review://files")

  -- Layout: current window becomes the diff window; split the panel to its left.
  self.diff_win = api.nvim_get_current_win()
  api.nvim_win_set_buf(self.diff_win, self.files[self.current].bufnr)
  vim.cmd("topleft vsplit")
  self.panel_win = api.nvim_get_current_win()
  api.nvim_win_set_buf(self.panel_win, self.panel_buf)
  api.nvim_win_set_width(self.panel_win, 40)
  apply_panel_win_opts(self)
  apply_diff_win_opts(self)

  for _, e in ipairs(self.files) do
    attach_diff_keymaps(self, e.bufnr)
  end
  attach_panel_keymaps(self, self.panel_buf)

  open_file(self, 1)
  if valid_win(self.panel_win) then
    api.nvim_set_current_win(self.panel_win)
  end
  panel_move_to_current(self)

  notify(
    "Review: "
      .. self.title
      .. "  |  g? for help  |  panel: <CR>/o open/fold  <Tab> next file  <Space>/v viewed  |  diff: c comment  l label  s suggest  ]f/[f file  |  m summary  a approve  <C-s> submit  q cancel"
  )
end

-- Test seams (headless integration): drive the flows without interactive
-- prompts. Not used by the normal keymap path.

function M.test_open_file(sel)
  local idx = resolve_index(M, sel)
  if idx then
    open_file(M, idx)
  end
end

function M.test_show_help()
  show_help(M)
end

function M.test_add_comment(file_sel, first, last, body, label, suggestion)
  local self = M
  local idx = resolve_index(self, file_sel)
  if not idx then
    return
  end
  open_file(self, idx)
  local entry = self.files[idx]
  local metas = {}
  for row = first, last do
    local m = entry.meta[row]
    if m then
      metas[#metas + 1] = m
    end
  end
  local anchor = resolve_anchor(metas)
  self.comments[#self.comments + 1] = {
    file = entry.path,
    side = anchor.side,
    line = anchor.line,
    endLine = anchor.endLine,
    lineContent = anchor.lineContent,
    body = body,
    label = label,
    suggestion = suggestion,
    row = last,
  }
  refresh_file(self, idx)
end

function M.test_mark_viewed(sel)
  local idx = resolve_index(M, sel)
  if idx then
    mark_viewed(M, idx)
  end
end

function M.test_toggle_fold(dirname)
  local function find(n)
    for _, c in ipairs(n.children) do
      if c.kind == "dir" then
        if c.name == dirname then
          return c
        end
        local r = find(c)
        if r then
          return r
        end
      end
    end
  end
  local node = find(M.tree)
  if node then
    toggle_fold(M, node)
  end
end

-- Dump a JSON snapshot of the plugin state for headless assertions.
function M.test_dump(path)
  local self = M
  local panel_lines = api.nvim_buf_get_lines(self.panel_buf, 0, -1, false)
  local rows = {}
  for row, node in pairs(self.panel_rows) do
    rows[tostring(row)] = {
      kind = node.kind,
      name = node.name,
      file = node.kind == "file" and self.files[node.file_index].path or nil,
    }
  end
  local extmarks = {}
  for _, e in ipairs(self.files) do
    extmarks[e.path] = #api.nvim_buf_get_extmarks(e.bufnr, self.ns, 0, -1, {})
  end
  local panel_hl = #api.nvim_buf_get_extmarks(self.panel_buf, self.panel_ns, 0, -1, {})
  local ts_active = false
  local ok_ts = pcall(function()
    ts_active = vim.treesitter.highlighter.active[current_entry(self).bufnr] ~= nil
  end)
  local dump = {
    panel_lines = panel_lines,
    panel_rows = rows,
    current = self.files[self.current].path,
    extmarks = extmarks,
    comment_count = #self.comments,
    panel_hl = panel_hl,
    ts_active = ok_ts and ts_active or false,
  }
  pcall(vim.fn.writefile, { vim.json.encode(dump) }, path)
end

function M.submit(approved)
  submit(M, approved)
end

_G.AnnotateReview = M

M.start(vim.env.ANNOTATE_REVIEW_SPEC, vim.env.ANNOTATE_REVIEW_RESULT)

return M
