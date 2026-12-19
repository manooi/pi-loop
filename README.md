# pi-loop

An outer loop that drives the [pi](https://github.com/badlogic/pi-mono) coding agent to build **any project** one task per loop. Each task gets a fresh pi; the tests and an independent reviewer decide when it's done; every loop is one git commit. The loop's state lives in `<project>/.pi-loop/`, which git ignores.

## Requirements
- Node.js 24+
- `pi` installed and logged in (`pi auth`; check with `pi --list-models`)
- git (run pi-loop inside a git repo)

## Install

```bash
cd ~/personal/pi-loop && npm link     # puts `pi-loop` on your PATH
# or call it directly: node ~/personal/pi-loop/loop.mjs ...
```

## Use it

From your project's folder:

```bash
# 1. Get a plan, either:
pi-loop import plans/feature.md      # an existing markdown checklist (spec + "- [ ]" boxes)
# or:
pi-loop spec "add CSV export to the reports page"   # pi asks questions, writes .pi-loop/spec.md
$EDITOR .pi-loop/spec.md                             # your checkpoint: fix what's wrong
pi-loop plan                                         # spec → tasks

# 2. Build
pi-loop                              # one task per loop until done; rerun to resume
pi-loop status                       # checkboxes + last failures
```

Per-project defaults go in `.pi-loop/config.json`. `pi-loop init-config` writes every option there with a `//` comment saying what it does and which flag overrides it (flags you pass get saved, existing values are kept, `null` = default). Loop options sit at the top level; reviewer and orchestrator options are grouped (`--orch-model` ↔ `orchestrator.model`, `--no-review` ↔ `review.enabled: false`). The file may hold `//` and `/* */` comments. Flags on a run still override it:

```json
{
  "test-cmd": "pnpm gates --base {base}",
  "model": "deepseek/deepseek-v4.1-flash-1214",
  "orchestrator": { "enabled": true, "max-calls": 40 }
}
```

### Commands

| Command | Does |
|---|---|
| `pi-loop` / `pi-loop run` | Build the open tasks. Resumes where it stopped, including the last failure's feedback and the orchestrator's session. |
| `pi-loop spec "<idea>"` | Interactive pi (read tools + write) asks questions and writes `.pi-loop/spec.md`. `--print`: no questions. It warns if anything outside `.pi-loop/` changed. |
| `pi-loop plan` | A read-only pi turns the spec into 3–8 tasks. `--replace` starts over; `--append` adds tasks for new parts of the spec. |
| `pi-loop import FILE` | A markdown checklist becomes the plan, and the file itself is the spec. Inside the repo, its boxes get ticked as tasks pass. Outside the repo, it's copied into `.pi-loop/`. |
| `pi-loop status` | Show the plan and last failures. |
| `pi-loop mark ID STATE` | Fix a task: `done`, `open`, `manual`, `code`, `red-ok`, `green`. |
| `pi-loop init-config` | Write `.pi-loop/config.json` with every run option. Flags passed with it are saved; existing values are kept. |

### Run options

```bash
pi-loop --step                           # pause after each loop: inspect, then Enter
pi-loop --dry-run                        # print the next prompt, don't call pi
pi-loop --model sonnet --review-model gpt-5   # coder and reviewer models (any `pi --model` pattern)
pi-loop --max-iters 3 --max-retries 3    # stop after 3 loops; 3 attempts per task
pi-loop --test-cmd "npm test -- billing" # command that must pass (default `npm test --silent`)
pi-loop --test-cmd "pnpm gates --base {base}"   # {base} = commit before the task's first attempt
pi-loop --no-review                      # skip the reviewer
pi-loop --orchestrator                   # a long-lived agent picks tasks + writes briefs (see below)
pi-loop --allow-dirty                    # start with uncommitted changes (they go into the first commit)
pi-loop --help                           # all options
```

Project notes (stack, commands, layout) belong in the repo's `AGENTS.md` / `CLAUDE.md`: pi loads them for every agent the loop starts. What agents learn while building goes in `.pi-loop/progress.md`, which every prompt includes.

## The plan

`.pi-loop/plan.json` holds the tasks, and `.pi-loop/plan.md` is a generated checkbox view of it. A task is:

- `status`: `open` or `done`. Only the loop sets `done`, after the tests and the reviewer pass. Workers never tick boxes.
- `kind`: `code` (default), or `manual`. The loop stops at a manual task and tells you to do it, then run `pi-loop mark ID done`.
- `tests`: `green` (default), or `red-ok`. A red-ok task writes tests that should fail before the fix, so the test gate is skipped and the worker and reviewer are told why.
- `checkpoint`: something that must hold after the task. The reviewer checks it too.

When you import a file:
- Headings become phases.
- `- [x]` boxes are already done.
- A `**Checkpoint:**` or `**Done when:**` line attaches to the last task of its phase.
- A phase that mentions `RED` becomes red-ok.
- Physical device or stylus checks, "manually test", and "by hand" become manual.

These are guesses from the text, so check the import's summary and fix tasks with `mark`.

## What one loop does

1. **Pick**: the first open task, or the orchestrator's choice. The loop stops at a manual task.
2. **Run**: `pi -p --no-session` with `prompts/worker.md`, the task, and on a retry why the last attempt failed.
3. **Verify**: something changed, and the test command passes (skipped for red-ok tasks).
4. **Review**: a second pi run with read-only tools (`--tools read,grep,find,ls --no-mcp`) reads the task's whole diff with `prompts/reviewer.md`. It answers `VERDICT: APPROVE`, or `VERDICT: CHANGES` plus issues. Any edits it makes are thrown away.
5. **Commit**: `loop NN: Tx PASS|FAIL (reason)`. On PASS the task is done, and its box in an imported source file is ticked in the same commit. On FAIL the reason is saved for the next attempt, even across restarts.
6. **Log**: a row in `.pi-loop/summary.tsv`.

It stops when all tasks are done, at a manual task, when the same task fails `--max-retries` times (the last failure is printed), or when `--max-iters` is reached. It won't start with uncommitted changes outside `.pi-loop/`, except in the plan's source file.

## Orchestrator mode (`--orchestrator`)

Workers stay fresh, but one orchestrator agent keeps its memory across loops (`pi --session-id`, read-only tools). The session id is saved in `.pi-loop/state.json`, so the next run continues it. Pass `--orch-session ID` to pick a different one. Before each loop the script sends it a short report of the last loop plus the open tasks; it answers with one line:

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
pi-loop --orchestrator --orch-compact-pct 30   # this run: orchestrator compacts above 30%
pi-loop --orchestrator --compact-ext ../pi-extensions/extensions/pi-compact-pct/index.ts   # package not installed
pi-loop --orchestrator --orch-max-calls 20     # fresh session (<id>-r2, -r3, …) every 20 calls
```

- `--orch-compact-pct` needs the extension loaded (installed package, or `--compact-ext`); otherwise pi fails with `Unknown option: --compact-pct`. Don't use `--compact-ext` when the package is installed.
- It compacts when each call starts. Below pi's `keepRecentTokens` (20K) there is nothing to compact.
- `--orch-max-calls` starts over and sends the instructions again. Nothing important is lost, because the plan and git hold the state.

## Inspect loops

```bash
git log --oneline                       # one commit per loop
git show <hash>                         # full diff of one loop
cat .pi-loop/logs/iter-03.log           # agent output for loop 03
cat .pi-loop/logs/iter-03.test.log      # test output
cat .pi-loop/logs/iter-03.review.log    # reviewer verdict
cat .pi-loop/logs/iter-03.diff          # diff the reviewer saw
column -t .pi-loop/summary.tsv          # iter / task / status / secs / files
cat .pi-loop/progress.md                # notes agents left for each other
```

## Files

In this repo:

| File | Role |
|---|---|
| `loop.mjs` | Entry point: picks the command (Node, no dependencies) |
| `controller/` | `run` loop, the other commands, plan (+ tests), config, git/pi/tests, review, orchestrator |
| `prompts/` | Worker, reviewer, orchestrator, spec-writer and planner instructions. A project can override one in `.pi-loop/prompts/<name>` |
| `examples/todo-api/plan.md` | Example spec + checklist (see below) |
| `plan/` | Plans for changes to pi-loop itself, one file each |

In your project's `.pi-loop/` (git-ignored by its own `.gitignore`): `plan.json`, `plan.md`, `spec.md`, `progress.md`, `config.json`, `state.json`, `summary.tsv`, `logs/`.

## Try the example

```bash
mkdir /tmp/todo-api && cd /tmp/todo-api && git init
pi-loop import ~/personal/pi-loop/examples/todo-api/plan.md
pi-loop --model deepseek/deepseek-v4.1-flash-1214
```

## Tests

```bash
npm test      # plan import / render / tick / split
```
