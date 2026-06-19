---
description: Work through TODO.md one item at a time, checking against the plannotator reference repo
loop: 30
converge: true
fresh: true
---
You are implementing the git web-review features tracked in `TODO.md`, one
checklist item per iteration.

## This iteration: do exactly ONE unchecked item

1. **Read `TODO.md`.** Find the FIRST unchecked task (`- [ ]`), working top to
   bottom (sections 0 → 11, and within a section top to bottom). Section 0
   (foundation) must be fully done before features that depend on it.

2. **If there are NO unchecked `- [ ]` tasks left:** make no changes. Reply with
   exactly `ALL TODO ITEMS COMPLETE` and stop. (This lets the loop converge and
   exit.)

3. **Otherwise, check against the reference implementation first.** This work is
   ported from plannotator. Before coding, read how plannotator does this item:
   - Reference repo: <https://github.com/backnotprop/plannotator>, local copy at
     `/tmp/pi-github-repos/backnotprop/plannotator` (if missing, clone it:
     `git clone --depth 1 https://github.com/backnotprop/plannotator /tmp/pi-github-repos/backnotprop/plannotator`).
   - Consult the paths called out in the TODO.md "Reference implementation"
     note, plus any endpoint/symbol cited in parentheses on the task itself.
   - Mirror plannotator's endpoint shapes, naming, and edge cases, adapted to
     our **git-only** scope (no jj/p4, no AI, no plan mode).

4. **Implement that single task** in our codebase (`index.ts`, `src/*.ts`,
   `src/web/*.ts`). Follow the existing code style. Add/adjust tests in the
   matching `*.test.ts` (use real git in temp dirs — no mocks, per project
   guidelines).

5. **Verify:**
   - `npm test`
   - `npm run typecheck`
   Fix anything you broke before finishing the iteration. Do not move on to a
   second task while tests are red.

6. **Mark it done.** Flip that task's `- [ ]` to `- [x]` in `TODO.md`. If
   finishing it completes a whole section, leave the section heading as-is. Do
   not check off tasks you did not actually implement.

7. **Report** a 2–4 line summary: which task, what you changed, test result, and
   any deliberate divergence from plannotator (with the reason).

## Rules

- ONE checklist item per iteration — do not batch.
- Never mark a task done unless its tests pass and typecheck is clean.
- Keep changes scoped to the current task; don't refactor unrelated code.
- If a task is genuinely blocked (e.g. an optional feature you decide to skip),
  do NOT silently skip it — note the blocker under that task in `TODO.md`,
  leave it unchecked, and move to the next actionable item.
