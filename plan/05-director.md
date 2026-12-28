# Plan: a director over feature leads, one git worktree per feature

Status: in progress (Part A done) · 2026-12-28

## Goal
Several features of one project move at once, each from idea to merged, and a person follows them all from one tmux session:
- **Director** (one per project, window 0): talks with the user about every feature. It starts features, relays what they need, queues builds, and merges finished ones when the user says yes. Read-only, plus a fixed set of `pil` commands.
- **Lead** (one per feature, its own window): takes one feature through spec → plan → build. It opens each stage in a pane next to it and explains what happened. It knows only its own feature. Read-only, plus `pil pane`.
- **Stages**: `pil spec`, `pil plan` and `pil` (the loop). They are unchanged, except that they write events. The loop keeps its own task orchestrator, worker and reviewer.

Each layer talks only to the one directly above or below it. Files are the source of truth; tmux only shows them and nudges agents.

## Part A: foundation (no tmux)

### A1. One git worktree per feature
- Feature `NNN-slug` gets the worktree `<main root>/.pil-worktrees/NNN-slug/` on the branch `pil/NNN-slug`, made from the main checkout's HEAD.
- `.pil-worktrees/` goes into the `.gitignore` lines pil adds (`IGNORED` in config.mjs).
- The work folder `pil/NNN-slug/` lives in the worktree and is committed on its branch. The main checkout sees it only after the merge.
- **Main root**: `git rev-parse --git-common-dir` gives the main repo's `.git`; its parent is the main root. Inside a worktree, ROOT is the worktree, and MAIN_ROOT is the main checkout.
- **Feature list** = the main checkout's `pil/*` (folders without a worktree, the old way) ∪ each `.pil-worktrees/<name>/pil/<name>`. A name may exist in both (merged, with the worktree not yet removed); the worktree copy wins.
- **Numbering is global**: `nextWorkName` looks at every name above, so two worktrees never get the same number. New features are made from the main checkout.
- `--work N` names any feature. If it has a worktree and pil runs elsewhere, config.mjs switches ROOT to the worktree (and `process.chdir`) before any other path is used. Every command then works unchanged.
- `pil new "<idea>"`: makes the next folder name and its worktree + branch, writes an empty `pil/NNN-slug/` (with `.gitkeep`) in it, and prints the name. It is the only way to create a worktree feature. `pil spec "<idea>"` in a plain checkout keeps the old behavior (folder in the current checkout).
- `pil merge N`, run in the main checkout with a clean tree:
  1. Refuses while the feature is locked (running) or while its worktree has uncommitted changes.
  2. If the main branch is an ancestor of `pil/NNN-slug`: `git merge --ff-only`.
  3. Otherwise it rebases the feature branch onto main, inside the worktree, and then fast-forwards. On a conflict: `git rebase --abort`, stop, and tell the user.
  4. Removes the worktree (`git worktree remove`) and deletes the branch.
  5. Never pushes. Prints what it did.
- Tests: names across worktrees, root resolution, merge with a real temp repo (ff, rebase, conflict abort).

### A2. Lock per work folder
- `pil/NNN/logs/run.lock` = `{ pid, host, started, command }`. `pil` (run) takes it and removes it on exit (also on Ctrl-C and on a crash).
- Stale when the host matches and the pid is dead (`process.kill(pid, 0)` throws ESRCH). A stale lock is taken over with a note.
- Another live run in the same folder → die with "pil is already running in this folder (pid X since T)".
- `pil orch` and `pil merge` refuse while it's locked. Export `isLocked(workDir)` for the others.

### A3. Events
- `controller/events.mjs`. Each work folder has `logs/events.jsonl`, and each line is `{ "t": ISO time, "work": "NNN-slug", "type": ..., ...data }`. Types:
  - `stage_start` { stage: spec|plan|run }, `stage_end` { stage, code }
  - `spec_saved` { path }, `plan_saved` { tasks, open, gate }
  - `loop` { n, task, status: PASS|FAIL|ERROR, reason, secs, cost (if known) }
  - `stop` { kind: done|manual|retries|max-iters|orchestrator|error|dirty, why }
  - `queued` { } and `say` { from, text }: written by part B
- `emit(type, data)` appends the line. If `PIL_NOTIFY_PANES` is set (tmux pane ids, comma-separated), it also calls `notify(pane, text)` for each pane with a one-line summary (`[pil 002] loop 07 T4 PASS 41s`). notify = `tmux send-keys -t <pane> -l <text>` then `send-keys -t <pane> Enter`, and errors are ignored. `PIL_TMUX_SOCKET` (if set) adds `-L`. Part B sets these vars.
- Export `readEvents(workDir, { since })`, `summary(event)` (the one-line text), `emit`, `notify`.
- Emit points: spec start/end/saved (commands.mjs spec), plan start/end/saved (commands.mjs plan / plan FILE / adjust), run start/end, each loop result (iteration.mjs), each stop reason in run.mjs (map every `break` path to a kind), and pil's own crash (loop.mjs) as stop/error.

### A4. Machine-readable state
- `pil list --json`: an array, one entry per feature: `{ work, number, root, worktree: bool, branch, stage, tasks: { done, total }, running: bool, gate, last: <last event or null> }`.
- `stage`:
  - no spec.md → `spec`
  - spec, no plan.json → `plan`
  - plan with open tasks: locked → `build`; last event `stop` (not done) → `stopped`; last event `queued` → `queued`; otherwise `ready`
  - no open tasks → `done`
- `pil status --json`: the same entry for the current feature, plus `tasks: [{ id, desc, status, kind, tests, lastFailure }]`.
- `pil list` without --json also shows stage and branch.
- Put the stage logic in a pure function with tests.

## Part B: the tmux interface (after A)

### Session
- One tmux session per project: `pil-<project>` on its own socket (`tmux -L pil-<project>`), as `--tmux` does now. Window 0 is `director`. Window `NNN` is one per feature (name = the number, so they sort).
- `pil up` (main checkout): makes or attaches the session. Window 0: the director agent on the left (≈55%). Right top: `pil dash` (a feature table, redrawn every 2s from `pil list --json`). Right bottom: `pil dash --events` (the last events across all features, newest last, followed live).
- Status bar: `pil dash --status-line` prints one line, `001✔ 002▶4/6 003⏸ 004✎ 005·`, and tmux `status-right` runs it with `#()` every 5s. Symbols: ✎ spec/plan/ready (needs you), ▶ build, ⏸ stopped, ✔ done, · queued.

### Lead
- `pil lead N`: makes or focuses window N. Left pane (≈40%): the lead agent, interactive (pi or claude, `--agent`; a `lead.agent` config later), resuming the session saved in `state.json` `leadSession`. Its pane id goes into `state.json` `leadPane`. Its cwd is the feature root (worktree).
- The lead's prompt is `prompts/lead.md`:
  - Only this feature: read `spec.md`, `plan.md`, `progress.md` and `events.jsonl` for answers.
  - Suggest, never build: no code edits.
  - To start a stage: `pil pane spec "<idea>"`, `pil pane plan`, `pil pane plan adjust`, `pil pane run`.
  - React to `[pil …]` lines (they are events): say what happened and suggest the next step.
  - Start: no spec → ask the user what to build, then open the spec pane.
- `pil lead N --say "<text>"` (used by the director): appends a `say` event and types `[director] <text>` into the lead's pane.
- Tools:
  - Claude lead: `--tools Read,Grep,Glob,Bash --allowedTools "Bash(pil pane:*)" "Bash(pil status:*)"`, plus `--strict-mcp-config`.
  - pi lead: `--tools read,grep,find,ls,bash --no-mcp -e extensions/command-guard.ts` with `PIL_ALLOWED_COMMANDS="pil pane,pil status"`. The new extension blocks bash unless the command starts with an allowed prefix and has no `;`, `&&`, `|`, backticks or `$(`, and blocks write/edit.
- Director, Claude: `Bash(pil list:*)`, `Bash(pil status:*)`, `Bash(pil new:*)`, `Bash(pil lead:*)`, `Bash(pil merge:*)`, `Bash(pil pane:*)`. pi: the same prefixes in `PIL_ALLOWED_COMMANDS`. Its prompt is `prompts/director.md`: ask before merging and before starting a build; one line per feature when summing up; never touch code.

### Panes
- `pil pane <stage> [args]` (from a lead, in its feature root): runs the stage in the feature window's stage pane, to the right of the lead. A finished stage pane is replaced; a running one makes it refuse ("plan is still open in its pane").
  - The pane command is `pil <stage> -w N args`, with `PIL_NOTIFY_PANES=<leadPane>,<directorPane>` and `PIL_TMUX_SOCKET` set. For `run`, add `--tmux`: inside tmux, `splitHere` adds the viewer panes next to the run pane. Make sure splitHere only splits the run pane's own area and leaves the lead pane alone.
  - The director gets only `stage_end`, `stop`, `plan_saved` and `spec_saved` (filter by type before notifying it); the lead gets every event.
- `max-parallel` (config + `--max-parallel`, default 2): `pil pane run` counts locked features. At the limit, it writes a `queued` event and says so.
  - When a run ends (run.mjs exit, part B hook), it starts the oldest queued feature: `pil pane run` in that feature's window, via the socket.
- Merging stays a director command (`pil merge N`) that it runs after the user says yes.

### Tests and docs
- Tests: pane and window command lines (pure functions, like `viewerSteps`), the status line, the command-guard extension (like write-guard.test.mjs), the queue choice.
- README: "Director and leads" section with the screens below.
- End-to-end check: two features of the todo example at once, on fake pi or Claude with haiku.

## Screens
```
 window 0: director
┌ director ─────────────────────────────────┬ features ─────────────────────────────┐
│ > 002 passed T4, its tests are green.     │  #   feature          stage   tasks   │
│   003 stopped at T2, a manual task.       │  001 mcp-settings     done    4/4  ✔  │
│   Merge 001 into main now? [y/n]          │  002 csv-export       build   4/6  ▶  │
│ you> yes, and start one for search        │  003 pdf-fill         stopped 1/5  ⏸  │
│                                           ├ events ───────────────────────────────┤
│                                           │ 10:42 002 loop 07 T4 PASS 41s         │
│                                           │ 10:40 003 stop: T2 manual             │
└───────────────────────────────────────────┴───────────────────────────────────────┘
 [0 director] [1 001✔] [2 002▶ 4/6] [3 003⏸]                    001✔ 002▶4/6 003⏸

 window 002
┌ lead 002 ──────────────────┬ pil loop ──────────┬ orchestrator ─────────────┐
│ > Loop 07: T4 passed.      │ ━━ LOOP 07 ━━ T4   │ DECISION: work T5         │
│   T5 is next.              │ ✔ T4 PASS 41s      ├ worker ───────────────────┤
│ you> skip the docs task    │ ━━ LOOP 08 ━━ T5   │ ▸ Edit src/export.ts      │
│ > Opening plan adjust.     │                    ├ reviewer ─────────────────┤
└────────────────────────────┴────────────────────┴───────────────────────────┘
```

## Not in this plan
- Several repos under one director (later: `~/.pil/projects.json`).
- Pushing, PRs.
