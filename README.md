# pi-loop

An outer loop that drives the [pi](https://github.com/badlogic/pi-mono) coding agent to build **any project** one task per loop. Each task gets a fresh pi; the tests and an independent reviewer decide when it's done; every loop is one git commit. Each feature gets its own folder, `<project>/pil/NNN-name/`, holding its spec, plan, notes and logs: pil's own, git-ignored. What ships is your code, one clean commit per task with the worker's message (see [What ships](#what-ships)).

## Requirements
- Node.js 24+
- `pi` installed and logged in (`pi auth`; check with `pi --list-models`)
- Optional: [Claude Code](https://claude.com/claude-code) (`claude`, logged in) to run the worker, reviewer or orchestrator on Claude instead (see [Claude Code as the agent](#claude-code-as-the-agent))
- git (run `pil` inside a git repo)

## Install

```bash
cd ~/personal/pi-loop && npm link     # puts the `pil` command on your PATH
# or call it directly: node ~/personal/pi-loop/loop.mjs ...
```

## Use it

From your project's folder:

```bash
# 1. Get a plan. Either A or B; one file is enough.
# A. You already have a markdown file describing the work, with "- [ ]" boxes.
#    Its text is the spec, its boxes are the tasks. No separate spec file needed.
pil plan plans/csv-export.md                        # copies it to pil/001-csv-export/spec.md; ticks boxes in plans/csv-export.md
# B. You only have an idea:
pil spec "add CSV export to the reports page"       # pi asks questions, writes pil/001-add-csv-export-to-the-reports/spec.md
$EDITOR pil/001-*/spec.md                            # your checkpoint: fix what's wrong
pil plan                                             # pi turns the spec into tasks

# 2. Build
pil                                  # one task per loop until done; rerun to resume
pil status                           # checkboxes + last failures
pil list                             # every feature folder and how far it is
pil plan adjust                      # stuck, or changed your mind: add, reorder, split tasks with pi

# 3. Ship: one clean commit per task
pil merge 1                          # a feature from pil new (its own worktree)
pil ship                             # or, in a plain checkout: rebuild the current branch
```

### Work folders

Every `pil plan FILE` or `pil spec "<idea>"` starts a new folder, numbered in the order you start them:

```
pil/
  config.json                 shared defaults (committed)
  prompts/                    optional prompt overrides (committed)
  001-csv-export/             pil's own, git-ignored:
    spec.md                   what to build
    plan.json, plan.md        tasks and their state
    progress.md               notes agents leave for each other
    logs/  summary.tsv  state.json    run output
```

The work folders are internal: pil's working notes, not part of your project, so your project's own checks never see them. The first run adds the git-ignored paths (`pil/*/`, `!pil/prompts/`, `.pil-worktrees/`, and the older `pil/*/logs/` etc.) to your project's `.gitignore`. What's worth keeping from a feature goes into your project's own docs, written the project's way, by the docs step of `pil merge` / `pil ship` (see [The docs step](#the-docs-step)).

A project where an older version committed the work folders: on the first run, pil takes them out of git's index (`git rm -r --cached`; the files stay on disk) and says so, once. The next loop commit or merge carries the removal. Not in a dry run.

Commands work on the newest folder that still has open tasks (or no plan yet). `pil list` marks it with `*`. Pick another one with `--work`: a number (`-w 3`), a name (`-w 003-csv-export`), or the start of one (`-w csv`).

### Features in their own worktree

`pil new "<idea>"` starts a feature on its own branch, so several can move at once without touching each other or your checkout:

```bash
pil new "csv export"          # prints 002-csv-export: worktree .pil-worktrees/002-csv-export/, branch pil/002-csv-export
pil -w 2 spec "csv export"    # any command, with -w, runs in that worktree (or cd into it and leave out -w)
pil -w 2 plan
pil -w 2                      # build it there
pil merge 2                   # back into your branch; removes the worktree and the branch
```

- The worktree is made from the main checkout's HEAD. Its `pil/002-csv-export/` lives in the worktree (git-ignored there too), so the main checkout sees the folder only after the merge. The branch starts with one commit holding pil's `.gitignore` lines (empty if they're there already). Numbers are global: `pil new` looks at every feature, in the main checkout and in all worktrees.
- Inside a feature's worktree, commands default to that feature, and `pil spec "<idea>"` / `pil plan FILE` fill its folder instead of starting a new one. In the main checkout, commands without `-w` use its own folders (the old way: `pil spec "<idea>"` there still makes a folder in the checkout).
- `pil merge N` runs in the main checkout with a clean tree. It refuses while the feature's loop is running or its worktree has uncommitted changes. First, in the worktree, it rebuilds the branch's history to one commit per task (see [What ships](#what-ships)). If your branch hasn't moved, it fast-forwards (`git merge --ff-only`). Otherwise it first rebases the feature onto your branch, inside the worktree. On a conflict it aborts the rebase (the branch stays as it was, already rebuilt) and tells you where to resolve it; `pil merge` again then skips the rebuild. Then it copies the whole work folder to the main checkout's `pil/NNN-name/` (git-ignored there), removes the worktree and deletes the branch. It never pushes.
- `.pil-worktrees/` goes into the `.gitignore` lines pil adds.

`pil list` shows every feature with its stage (`spec`, `plan`, `ready`, `build`, `stopped`, `queued`, `done`) and branch. `pil list --json` and `pil status --json` give the same as JSON, for scripts.

Only one `pil` run works in a folder at a time: it holds `logs/run.lock` (`{ pid, host, started, command }`) and removes it when it ends, on Ctrl-C and on a crash. A lock left by a run that is gone (dead pid on this host) is taken over. `pil orch` and `pil merge` wait for the lock. Each folder also logs what happens to `logs/events.jsonl`, one JSON line per event: stages starting and ending, a saved spec or plan, each loop's result, and why the loop stopped.

A project set up by an older version still has a `.pi-loop/` folder. On the first run, pil moves it to `pil/001-<name>/` (`config.json` and `prompts/` go to `pil/`). Commit `pil/config.json` and `pil/prompts/` if there are any; the work folder is git-ignored.

Per-project defaults go in `pil/config.json`, which every work folder shares. `pil init-config` writes every option there with a `//` comment saying what it does and which flag overrides it (flags you pass get saved, existing values are kept, `null` = default). Loop options sit at the top level; reviewer and orchestrator options are grouped (`--orch-model` ↔ `orchestrator.model`, `--no-review` ↔ `review.enabled: false`). The file may hold `//` and `/* */` comments. Flags on a run still override it:

```json
{
  "model": "deepseek/deepseek-v4.1-flash-1214",
  "orchestrator": { "enabled": true, "max-calls": 40 }
}
```

### Commands

| Command | Does |
|---|---|
| `pil` / `pil run` | Build the open tasks. Resumes where it stopped, including the last failure's feedback and the orchestrator's session. One run per folder (`logs/run.lock`). |
| `pil new "<idea>"` | New feature in its own git worktree and branch (see [Features in their own worktree](#features-in-their-own-worktree)). Prints its name. |
| `pil spec "<idea>"` | New work folder. Interactive pi (read tools + write) asks questions and writes its `spec.md`. `--print`: no questions. Like `pil plan`, it can write only its own file (see below). Without an idea, pi improves the current folder's spec. |
| `pil plan FILE` | New work folder from your markdown file: the file is copied in as `spec.md` and stays where it is. Its text is the spec, each `- [ ]` box is a task, and boxes get ticked in your file as tasks pass (the plan's `source` is its repo-relative path), so the ticks ship with the code. A file outside the repo: the copy is the source. Given a work folder's own `spec.md` with `--replace`, it plans that folder again. |
| `pil plan` | No file: interactive pi plans the current folder's `spec.md` with you. It shows the gate and tasks; you say what to change ("split T3", "T5 is manual", "drop the docs task"); exit pi to save. Run it again any time to refine: it starts from the current plan, and tasks it keeps stay done. `--replace` starts from an empty plan. `--print`: one read-only run, no questions (needs `--replace` if there's a plan). |
| `pil plan adjust` | Change the current plan with pi when you need to step in: add a task between two others, move one up, split, reword, make one manual, drop. It's `pil plan` that refuses to start without a plan. When the loop is stuck, pi sees the failing tasks' last failure and `progress.md`, and suggests how to get past it. Rewording a task clears its old failure, so the next worker starts clean. The loop's stop messages point here. |
| `pil list` | Every feature (main checkout and worktrees): stage, branch, tasks done. `*` = the one commands use. `--json`: one object per feature. |
| `pil status` | Show the current folder's plan and last failures. `--json`: the feature and its tasks. |
| `pil merge N` | Merge a worktree feature into the main checkout's branch: its history rebuilt to one commit per task first, then fast-forward, else rebase first (stops on a conflict); then remove its worktree and branch. Never pushes. `--style`, `--doc-commit`: see [What ships](#what-ships); `--no-docs`, `--doc`, `--yes`: [The docs step](#the-docs-step). |
| `pil ship` | The same rebuild for the current branch of a plain checkout (no worktree). Refuses when the loop's commits are on a remote, on a dirty tree, and while the folder's loop runs. |
| `pil mark ID STATE` | Fix a task: `done`, `open`, `manual`, `code`, `red-ok`, `green`. |
| `pil orch` | Open the folder's orchestrator session in pi (no `/resume` hunting), with its model and read-only tools. Ask why it picked a task, or steer it: it remembers, so the next run follows. Not while `pil` runs in that folder. |
| `pil up` | The project's tmux session: the director agent, the feature table and the event feed (see [Director and leads](#director-and-leads-pil-up)). Attaches. |
| `pil lead N` | Open or show feature N's window with its lead agent. `--say "<text>"`: tell the lead something. |
| `pil pane STAGE [args]` | Run `spec`, `plan` or `run` in the feature's stage pane, right of its lead. `run` waits in a queue at `--max-parallel`. |
| `pil dash` | The feature table, redrawn every 2s. `--events`: every feature's events, live. `--status-line`: one line (`001✔ 002▶4/6`). |
| `pil init-config` | Write `pil/config.json` with every run option. Flags passed with it are saved; existing values are kept. |

`pil spec` and `pil plan` only write the spec and plan; they never build. pi can't limit its write tool to a path, so pil loads `extensions/write-guard.ts` (`pi -e`): each may write one file (the spec writer `spec.md`, the planner its draft in `logs/`; pil writes `plan.json` and `plan.md` from the draft when you exit pi). Other writes and shell commands are blocked, and the model is told to stick to its file. MCP tools are off. Afterwards pil still warns if anything outside `pil/` changed.

### Run options

```bash
pil -w 2                                 # work on pil/002-*/ instead of the default
pil --tmux                               # watch the agents work, a tmux pane each (see below)
pil --step                               # pause after each loop: inspect, then Enter
pil --dry-run                            # print the next prompt, don't call pi
pil --model sonnet --review-model gpt-5       # coder and reviewer models (any `pi --model` pattern)
pil --agent claude                       # run the agents on Claude Code instead of pi (see below)
pil --max-iters 3 --max-retries 3        # stop after 3 loops; 3 attempts per task
pil --no-review                          # skip the reviewer
pil --no-resume-retries                  # every retry in a fresh worker
pil --orchestrator                       # a long-lived agent picks tasks + writes briefs (see below)
pil --allow-dirty                        # start with uncommitted changes (they go into the first commit)
pil pane run --max-parallel 3            # let 3 features build at once (pil up's queue)
pil --help                               # all options
```

### The test command

pil doesn't assume a stack and has no test-command setting. Each work folder has a gate: one command that must pass after every task, kept as `"gate"` in its `plan.json` and shown at the top of `plan.md`. An agent works it out:

- **`pil plan`**: the planner, which reads the repo anyway, picks it from what CI runs, `AGENTS.md` / `README.md`, task runners (`Makefile`, `package.json` scripts, `pyproject.toml`, `Cargo.toml`, ...) and the lockfile. For a new project it picks the command its first task sets up.
- **`pil plan FILE`**, or the planner couldn't tell: the first worker is asked to find it (or set one up), run it, and end with `GATE: <command>`. pil runs that command, and the reviewer checks the choice: it rejects a command that skips tests, always passes, or misses what CI runs. It's saved only when the task passes; otherwise the next attempt looks again.

pil runs the gate itself; the agent that wrote the code never decides whether it passed. `{base}` in it = the commit before the task (`pnpm gates --base {base}`). Edit `"gate"` in `plan.json` to change it; `"none"` turns the test gate off. A `"test-cmd"` left in `pil/config.json` by an older version is ignored with a warning; `pil init-config` removes it.

Project notes (stack, commands, layout) belong in the repo's `AGENTS.md` / `CLAUDE.md`: pi loads them for every agent the loop starts. What agents learn while building goes in the work folder's `progress.md`, which every prompt includes.

## The plan

A work folder's `plan.json` holds its tasks, and `plan.md` is a generated checkbox view of it. A task is:

- `status`: `open` or `done`. Only the loop sets `done`, after the tests and the reviewer pass. Workers never tick boxes.
- `kind`: `code` (default), or `manual`. The loop stops at a manual task and tells you to do it, then run `pil mark ID done`.
- `tests`: `green` (default), or `red-ok`. A red-ok task writes tests that should fail before the fix, so the test gate is skipped and the worker and reviewer are told why.
- `checkpoint`: something that must hold after the task. The reviewer checks it too.

When you plan from a file (`pil plan FILE`):
- Headings become phases.
- `- [x]` boxes are already done.
- A `**Checkpoint:**` or `**Done when:**` line attaches to the last task of its phase.
- A phase that mentions `RED` becomes red-ok.
- Physical device or stylus checks, "manually test", and "by hand" become manual.

These are guesses from the text, so check the summary `plan FILE` prints and fix tasks with `mark`.

## What one loop does

1. **Pick**: the first open task, or the orchestrator's choice. The loop stops at a manual task.
2. **Run**: `pi -p --mode json --session-id w001-l07-<time>` with `prompts/worker.md`, the task, and on a retry why the last attempt failed. Each worker gets its own pi session, so you can open it afterwards (the id is printed under the loop's banner). The first retry after **failed tests** continues that session instead, with only the test output: the worker remembers what it read and tried, which suits small fixes. A reviewer rejection, any later retry, and a restarted run get a fresh worker (a fresh look beats patching a wrong approach). `--no-resume-retries` always starts fresh.
3. **Verify**: something outside `pil/` changed, and the test command passes (skipped for red-ok tasks and `"gate": "none"`). With no gate yet, the worker's `GATE:` line is the command; no line → FAIL.
4. **Review**: a second pi run with read-only tools (`--tools read,grep,find,ls --no-mcp`) reads the task's whole diff with `prompts/reviewer.md`. It answers `VERDICT: APPROVE`, or `VERDICT: CHANGES` plus issues. Any edits it makes are thrown away.
5. **Commit**: `NNN loop NN: Tx PASS|FAIL (reason)` (work folder number, then the loop number within it). These are the loop's own checkpoints; they don't ship as they are (see [What ships](#what-ships)). On PASS the task is done, its box in the plan's source file (from `plan FILE`) is ticked in the same commit, and the plan keeps the worker's `COMMIT:` message (`task.commit`) and that commit's sha (`task.passCommit`). On FAIL the reason is saved for the next attempt, even across restarts. A FAIL commit skips the project's git hooks (`--no-verify`): it saves failing work on purpose, and a pre-commit hook that runs tests would refuse it. PASS commits run the hooks. The work folders are git-ignored, so the only pil files a hook or gate can see are `pil/config.json` and `pil/prompts/`.
6. **Log**: a row in the folder's `summary.tsv`.

It stops when all tasks are done, at a manual task, when the same task fails `--max-retries` times (the last failure is printed), or when `--max-iters` is reached. If pil itself fails during a loop (a git error, a bug), it stops with a short message, keeps the worker's changes in a commit (`loop NN: T3 ERROR`), and writes the details to `logs/iter-NN.error.log`. That's not counted as the task failing: run `pil` again to retry. Other crashes go to `logs/crash-*.log`. It won't start with uncommitted changes outside `pil/` (it allows the `.gitignore` lines it adds).

## What ships

The loop's commits (`003 loop 04: T2 FAIL (tests failed)`) are checkpoints for the loop, not history for people. `pil merge N` (a worktree feature) and `pil ship` (the current branch of a plain checkout) rebuild them into clean commits before they land:

- **The commit message comes from the worker.** Each worker ends its answer with
  ```
  COMMIT: <subject, imperative, ≤ 72 chars, in the repo's style>
  <optional body: 1–3 lines on why>
  ```
  (before the `GATE:` line, when one is asked for). pil keeps the last such block of the answer that passed; without one, the task's description is the subject.
- **`--style tasks`** (default): one commit per done task, in the order they passed. Each commit's tree is the task's PASS snapshot, so there's nothing to resolve, and tasks the orchestrator did out of order are fine. A task that changed nothing is left out. Tasks marked done by hand (`pil mark ID done`) have no snapshot: their changes go into the next commit.
- **`--style squash`**: one commit, the spec's title as subject and one bullet per task.
- **`--style raw`**: the loop's commits as they are.
- **After the last task** (the docs step's commit, a commit you made by hand): `--doc-commit last` (default) puts it in the last task's commit, `separate` gives it its own commit with its message.
- **The raw tag**: before rewriting, the old tip is tagged `pil/NNN-name-raw` (never pushed), so the loop's commits stay reachable: `git log pil/003-csv-export-raw`.
- **The gate runs again** on the new tip (commit-tree runs no hooks). If it fails, the branch goes back to where it was.
- Author and committer are yours (git config), the dates are now. `pil merge` rebuilds in the worktree from the merge base with your branch. `pil ship` rebuilds from the first task's base, and refuses when a loop commit is on a remote branch already (rewriting it would need a force push), on a dirty tree, and while the loop runs.
- In `pil/config.json`: `"merge": { "style": "squash", "doc-commit": "separate" }`.

### The docs step

pil's spec, plan and progress notes stay in the git-ignored work folder. Before the rebuild, `pil merge` and `pil ship` run an agent (`prompts/docs-writer.md`) that puts what is worth keeping into **your project's own docs, the way your project keeps them**:

- It reads the project's rules first (`CLAUDE.md`, `AGENTS.md`, `CONTRIBUTING.md`, README sections on docs), the doc places that exist (`plans/`, `docs/`, `ROADMAP.md`, `PROBLEMS.md`, `CHANGELOG.md`, `adr/`, …, which pil lists for it), their index files and a few files of the kind it would write.
- Then it writes a feature doc where such docs live, in their format (problem, design, what was built, decisions and pitfalls from the progress notes, how to check it, status done), and the entries the rules ask for: an index line, a roadmap tick, a problems entry for a bug fix, a changelog line. When the plan came from a project file (`pil plan plans/x.md`), it updates that file instead of adding another.
- A project with no docs convention gets nothing (only README lines that already describe what the feature changed get fixed). `--doc PATH` names the file for the feature doc, convention or not.
- It gets the spec, `plan.md` and `progress.md`, the tasks with their commit subjects, and the feature's title, and ends with `DOCS: <files>` or `DOCS: none (why)`.

**The fence.** It may write and edit only `*.md` files of the project outside `pil/`, `.pil-worktrees/` and `.git/` (plus the exact `--doc` file), and has no shell. Symlinks are followed, so a `.md` name for a code file doesn't pass. With pi: `--tools read,grep,find,ls,write,edit --no-mcp` and the `extensions/docs-guard.ts` extension. With Claude: `--tools Read,Grep,Glob,Write,Edit --permission-mode acceptEdits --strict-mcp-config`, and a `PreToolUse` hook (given with `--settings`) that runs `extensions/docs-guard-hook.mjs` on every tool call and blocks anything else (exit 2, the reason goes back to the model). As a backstop pil reverts any other change it finds afterwards, with a warning.

**Then pil** shows `git diff --stat` and the new files and asks `Keep these docs? [Y/n/e]`: `e` opens `$EDITOR` on them, then asks again; `n` throws them away and ships without them. No terminal, or `--yes`: kept. Kept docs are committed as `Document <feature>` (the spec's title) with your hooks running; if a hook refuses, pil stops with its message and leaves the docs uncommitted for you. The rebuild then folds the commit into the last task's commit, or keeps it apart (`--doc-commit separate`). Event: `docs_saved { files }`.

Options: `--no-docs` skips the step; `--docs-agent pi|claude` and `--docs-model` (default: the worker's agent, and `--model` if it's the same agent); in `pil/config.json`: `"docs": { "enabled": true, "agent": "claude", "model": "sonnet" }`. Its live view: `logs/live-docs.log` in the work folder.

## Claude Code as the agent

The worker, reviewer and orchestrator can each run on [Claude Code](https://claude.com/claude-code)'s headless mode (`claude -p`) instead of pi:

```bash
pil --agent claude                          # all three on Claude
pil --agent claude --model sonnet           # with a model (claude --model: sonnet, opus, haiku or a full id)
pil --review-agent claude --review-model opus   # pi builds, Claude reviews
pil --orchestrator --orch-agent claude      # pi builds, Claude picks the tasks
```

In `pil/config.json`: `"agent": "claude"`, `"review": { "agent": "claude" }`, `"orchestrator": { "agent": "claude" }`. `--model` carries over only to agents of the same kind: with `--agent pi --model deepseek/... --review-agent claude`, the reviewer uses Claude's default model unless you give `--review-model`.

What changes with Claude:
- **Worker**: `claude -p --permission-mode bypassPermissions`. It edits and runs commands without asking, as pi does. Your Claude Code settings, `CLAUDE.md`, hooks and MCP servers apply, as they would in `claude`.
- **Reviewer and orchestrator**: only `Read,Grep,Glob` (`--tools`), and no MCP servers (`--strict-mcp-config`). The diff goes in with the prompt, on stdin.
- **Docs writer** (`--docs-agent claude`): `Read,Grep,Glob,Write,Edit` with `acceptEdits`, fenced to `*.md` by a `PreToolUse` hook (see [The docs step](#the-docs-step)).
- **Sessions**: Claude wants a UUID, so each pil session name (`w001-l07-…`, `orch-…`) maps to a fixed UUID. The banner shows it: `claude --resume <uuid>` opens the worker's session. Continuing the session after failed tests, the orchestrator's memory across runs, and `pil orch` all work as with pi.
- **Compaction**: Claude compacts on its own; `--orch-compact-pct` and `--compact-ext` are pi-only.
- **Live view**: pil renders Claude's `stream-json` events the same way: text, `▸ tool` lines, `↳` lines for subagents (the Agent tool). Each run's end line shows its cost.
- `pil spec` and `pil plan` still run pi: their write guard is a pi extension. `--model` goes to them only with `--agent pi`.

## Watch the agents (`--tmux`)

Every agent pil runs (orchestrator, worker, reviewer) shows what it does while it works: its text and thinking as they stream, one `▸ tool args` line per tool call, `↳ agent: tool` lines for a worker's subagents (pi-subagents), retries and compaction. pil runs pi in JSON mode (`--mode json`) and renders its events; the agent's final answer still goes to its `iter-NN.log`. Without tmux it all prints in the one terminal.

`pil --tmux` (or `"tmux": true` in `pil/config.json`) gives each agent its own pane instead:

```
┌ pil loop ──────────┬ orchestrator ───────────────────┐
│ ━━ LOOP 07 ━━ T3 … │ DECISION: {"action":"work",…}   │
│ worker: done, 14   ├ worker ─────────────────────────┤
│   tool calls, 92s  │ ▸ bash npm test                 │
│ ✔ LOOP 07 T3 PASS  │ ▸ subagent scout: map the API   │
│                    │   ↳ scout: grep {"pattern":…}   │
│                    ├ reviewer ───────────────────────┤
│                    │ VERDICT: APPROVE                │
└────────────────────┴─────────────────────────────────┘
```

- Outside tmux, pil starts a tmux server of its own (so the loop keeps this shell's environment: PATH, API keys) and attaches. Detach with your prefix + `d`; the loop keeps going. Back to it: `tmux -L pil-<project>-<NNN> attach` (pil prints the line).
- Inside tmux, pil splits the current window and stays in your pane. Panes left from an earlier run in that window are replaced.
- The orchestrator pane shows only with `--orchestrator`, the reviewer pane only with review on. The mouse scrolls a pane (in pil's own server).
- When pil ends, its window stays until you press Enter in the loop pane. Ctrl-C there stops the loop.

The panes only show files: each agent's run is appended to `logs/live-<role>.log` (emptied when `pil` starts). Without tmux, follow one from another terminal: `tail -f pil/001-*/logs/live-worker.log`.

## Director and leads (`pil up`)

Several features of one project can move at once, each from idea to merged, and you follow them all from one tmux session. Three layers, each talking only to the one next to it:

- **Director** (one per project, the first window): you talk with it about every feature. It starts features, passes things on to their leads, starts builds and merges finished features when you say yes.
- **Lead** (one per feature, its own window): takes one feature through spec → plan → build. It opens each stage in a pane next to it and explains what happened. It knows only its feature.
- **Stages**: `pil spec`, `pil plan` and `pil` (the loop), unchanged. The loop keeps its own orchestrator, worker and reviewer.

Files stay the truth (spec, plan, `logs/events.jsonl`); tmux only shows them and nudges the agents.

```
 window 0: director
┌ director ─────────────────────────────────┬ features ─────────────────────────────┐
│ > 002 passed T4, its tests are green.     │  #   feature          stage   tasks   │
│   003 stopped at T2, a manual task.       │  001 mcp-settings  done  4/4 ✔ ← you: merge?│
│   Merge 001 into main now? [y/n]          │  002 csv-export    build 4/6 ▶ loop 07…  │
│ you> yes, and start one for search        │  003 pdf-fill   stopped 1/5 ⏸ ← you: st… │
│                                           │  2 waiting for you                     │
│                                           ├ events ───────────────────────────────┤
│                                           │ 10:42 002 loop 07 T4 PASS 41s         │
│                                           │ 10:40 003 stop: T2 manual             │
└───────────────────────────────────────────┴───────────────────────────────────────┘
 [1:director ⚑] [2:001 ⚑] [3:002] [4:003 ⚑]       [001✔ merge?] 002▶4/6 [003⏸ stopped: manual]
   (⚑ tabs and [..] items are red: they wait for you)

 window 002
┌ lead 002 ──────────────────┬ pil loop ──────────┬ orchestrator ─────────────┐
│ > Loop 07: T4 passed.      │ ━━ LOOP 07 ━━ T4   │ DECISION: work T5         │
│   T5 is next.              │ ✔ T4 PASS 41s      ├ worker ───────────────────┤
│ you> skip the docs task    │ ━━ LOOP 08 ━━ T5   │ ▸ Edit src/export.ts      │
├ status 002 ────────────────┤                    │                           │
│ 002 csv-export ▶ build 4/6 │                    │                           │
│ now: loop 08 · T5 · 1m20s  │                    ├ reviewer ─────────────────┤
│ gate npm test · $0.31      │                    │                           │
│ ─ tasks                    │                    │                           │
│ ✔ T4 export button         │                    │                           │
│ ▶ T5 csv escaping          │                    │                           │
│ ─ events                   │                    │                           │
│ 10:42 loop 07 T4 PASS 41s  │                    │                           │
└────────────────────────────┴────────────────────┴───────────────────────────┘
```

```bash
pil up                     # in the main checkout: make (or attach) the session
# talk to the director: "start a feature for csv export" → it runs pil new + pil lead
pil lead 2                 # or yourself: open (or show) feature 002's window
pil pane run -w 2          # start a stage in its pane (what the lead runs, from its worktree)
```

- **The session**: `pil-<project>` on pil's own tmux server (`tmux -L pil-<project>`), so the panes get the environment of the shell that ran `pil up` (PATH, API keys). The first window, `director`: the director agent on the left, `pil dash` (the feature table, redrawn every 2s) right top, `pil dash --events` (every feature's events, newest last, followed live) below it. The status bar runs `pil dash --status-line` every 5s: `✎` needs you (spec, plan, ready to build), `▶` building (tasks done/total), `⏸` stopped, `✔` done, `·` queued. Each feature gets a window named by its number (at that index when it is free).
- **Attaching**: outside tmux, `pil up` attaches (detach with prefix + `d`; everything keeps running; `pil up` again to come back). Inside pil's own session it switches to the window. Inside another tmux it doesn't nest one: it makes the session and prints `tmux -L pil-<project> attach` to run from a terminal outside tmux. `PIL_NO_ATTACH=1` makes the session without attaching (scripts, tests).
- **`pil lead N`** opens window N with the feature's lead (cwd: its worktree) on the left, or shows it. The lead's session is saved in the feature's `state.json` (`leadSession`, and its pane as `leadPane`), so reopening resumes it; a new session starts with "Start." (it looks at the feature and asks what to build if there's no spec yet). A lead or director that exited is started again (resumed) by `pil lead N` / `pil up`. `pil lead N --say "<text>"` (the director uses it) writes a `say` event and types `[director] <text>` into the lead's pane.
- **The status pane** under each lead (`pil dash --feature -w N`, redrawn every second) shows what the feature is doing now: the loop, task and attempt being built and for how long, or the stage open in its pane, or why it stopped. Below that: the gate, loops run and passed, cost so far, each task (`✔` done, `▶` being built, `✘` failed last time, `✋` manual, `·` open) and the last events. The loop writes a `loop_start` event for it (not typed into any pane).
- **What needs you** stands out: a feature that waits for you shows `⚠ YOU: …` in red at the top of its status pane, a red tab with `⚑` (its window, and the director's while any feature waits), a red item in the status bar (`003⏸ stopped: manual`) and `← you: …` on its row in the feature table, with "N waiting for you" under it. The tab also rings the bell once when a feature starts waiting. Waiting means: no spec yet (tell the lead what to build), the spec writer or planner is open and asks you things, a spec without a plan, a plan not yet built, a stopped build, or all done (merge it). A building or queued feature never waits for you.
- **`pil pane <stage> [args]`** (from a lead, in its worktree; or with `-w N`) runs `pil <stage> -w N [args]` in the stage pane right of the lead: `pil pane spec "<idea>"`, `pil pane plan`, `pil pane plan adjust`, `pil pane run`. One stage at a time: a finished stage pane is replaced, an open one makes it refuse. It takes the window's full height, right of the lead's column (lead and status). `run` gets `--tmux`, so the agents' panes split from the run pane (the lead stays as it is). spec and plan take the focus: you answer them in that pane.
- **Events in the panes**: the stage's events are typed into the lead's pane (`[pil 002] loop 07 T4 PASS 41s`), and the lead says what happened and what's next. The director gets only `stage_end`, `stop`, `plan_saved` and `spec_saved`. (`PIL_NOTIFY_PANES` = the lead's pane, every event; `PIL_NOTIFY_DIRECTOR` = the director's pane, those four; `PIL_TMUX_SOCKET` = the server.)
- **The build queue**: at most `--max-parallel` features (default 2, `"max-parallel"` in `pil/config.json`) build at once. `pil pane run` at the limit writes a `queued` event and says so. When a build ends, the feature queued longest starts in its own window.
- **What the agents may do**: read, and run a few `pil` commands. A lead: `pil pane`, `pil status`. The director: `pil list`, `pil status`, `pil new`, `pil lead`, `pil merge`, `pil pane`. It asks before it merges or starts a build; merging stays `pil merge N`, which never pushes. On pi (`--agent pi`, the default): `--tools read,grep,find,ls,bash --no-mcp -e extensions/command-guard.ts` with `PIL_ALLOWED_COMMANDS`: the guard blocks write and edit, and any shell command that doesn't start with an allowed prefix or chains or redirects (`;`, `&`, `|`, backticks, `$(`, `>`, `<`, line breaks, even in quotes). On Claude (`--agent claude`): `--tools Read,Grep,Glob,Bash --allowedTools "Bash(pil pane:*)" ... --strict-mcp-config`; another shell command asks you first. Their prompts: `prompts/director.md`, `prompts/lead.md` (a project can override them in `pil/prompts/`).
- **Which `pil` the agents run**: their panes put `.pil-worktrees/.bin/` first on PATH, where pil writes a `pil` that runs this pi-loop with the same node. So `pil` works in their shell even when it isn't installed. The director's session name is kept in `.pil-worktrees/director.json` (git-ignored, like the worktrees).
- `--model` (and `--agent`) apply to the director and the leads too.

## Orchestrator mode (`--orchestrator`)

Workers start fresh (apart from the retry above), but one orchestrator agent keeps its memory across loops (`pi --session-id`, read-only tools). The session id is saved in the work folder's `state.json`, so the next run continues it. Each folder has its own orchestrator session. Pass `--orch-session ID` to pick a different one. `pil orch` opens it to talk to it. Before each loop the script sends it a short report of the last loop plus the open tasks; it answers with one line:

```
DECISION: {"action": "work",  "task": "T2", "brief": "..."}   # run a worker on T2 with this brief
DECISION: {"action": "split", "task": "T2", "into": ["...", "..."]}   # replace T2 with T2a, T2b, ...
DECISION: {"action": "stop",  "why": "..."}                    # stop for a human
```

The script still decides PASS/FAIL (tests and reviewer), commits, and enforces `--max-iters` (a split counts as one) and `--max-retries`. An unusable answer falls back to the next open task. Split parts tick the original box once all of them are done.

### Keeping the orchestrator's context small

Pi compacts on its own only near a full window (`window - 16384`), so a 1M-window provider lets the session grow to about 1M tokens. The `pi-compact-pct` extension (from the pi-extensions package) compacts at a set % of the window instead. Set it once in `~/.pi/agent/settings.json` and the orchestrator uses it with no flag:

```json
{ "compactPct": 45 }
```

Overrides and backstop:

```bash
pil --orchestrator --orch-compact-pct 30       # this run: orchestrator compacts above 30%
pil --orchestrator --compact-ext ../pi-extensions/extensions/pi-compact-pct/index.ts       # package not installed
pil --orchestrator --orch-max-calls 20         # fresh session (<id>-r2, -r3, …) every 20 calls
```

- `--orch-compact-pct` needs the extension loaded (installed package, or `--compact-ext`); otherwise pi fails with `Unknown option: --compact-pct`. Don't use `--compact-ext` when the package is installed.
- It compacts when each call starts. Below pi's `keepRecentTokens` (20K) there is nothing to compact.
- `--orch-max-calls` starts over and sends the instructions again. Nothing important is lost, because the plan and git hold the state.

## Inspect loops

Worker sessions are saved by pi for the user pil runs as (`~/.pi/agent/sessions/`), so open them as that user, from the project folder (`/resume` lists them there too).

```bash
git log --oneline                       # one commit per loop (after merge/ship: git log pil/001-csv-export-raw)
git show <hash>                         # full diff of one loop
cd pil/001-csv-export
cat logs/iter-03.log                    # the worker's final answer for loop 03
less -R logs/live-worker.log            # what each worker did this run, as it streamed
pi --session w001-l03-20261219T101500  # the whole worker session: every read, command, edit
cat logs/iter-03.test.log               # test output
cat logs/iter-03.review.log             # reviewer verdict
cat logs/iter-03.diff                   # diff the reviewer saw
column -t summary.tsv                   # iter / task / status / secs / files
cat progress.md                         # notes agents left for each other
```

## Files

In this repo:

| File | Role |
|---|---|
| `loop.mjs` | Entry point: picks the command (Node, no dependencies) |
| `controller/` | `run` loop, the other commands, plan (+ tests), config, git/tests/agents, review, orchestrator, agent command lines (`agents.mjs`: pi or Claude), live view of their events, tmux panes, feature worktrees (`worktree.mjs`), the shipped history (`ship.mjs`; the docs step `docs.mjs`), the run lock (`lock.mjs`), events (`events.mjs`), the director/lead session (`session.mjs`, `director.mjs`, `dash.mjs`) |
| `extensions/` | pi extensions: `write-guard.ts` (spec writer, planner: one file), `command-guard.ts` (director, leads: a few `pil` commands), `docs-guard.ts` (docs writer: `*.md` only; the rule is in `docs-guard-hook.mjs`, also Claude's hook) |
| `prompts/` | Worker, reviewer, orchestrator, spec-writer, planner, docs-writer, lead and director instructions. A project can override one in `pil/prompts/<name>` |
| `examples/todo-api/plan.md` | Example spec + checklist (see below) |
| `plan/` | Plans for changes to pi-loop itself, one file each |

In your project: `pil/` (see [Work folders](#work-folders)).

## Try the example

```bash
mkdir /tmp/todo-api && cd /tmp/todo-api && git init
pil plan ~/personal/pi-loop/examples/todo-api/plan.md
pil --model deepseek/deepseek-v4.1-flash-1214
```

## Tests

```bash
npm test      # plan from file / render / tick / split, work folder names, worktrees + merge, history rebuild + ship, lock, events, stages,
              # tmux command lines, status line + dash, build queue, command guard, docs step + its guard
```
