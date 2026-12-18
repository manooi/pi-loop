# pi-loop

An outer loop that drives the [pi](https://github.com/badlogic/pi-mono) coding agent to build a project **one task per iteration**. Each pass starts pi with a fresh context; all state lives on disk (`TODO.md`, `PROGRESS.md`, git).

Current target: a zero-dependency **todo JSON API** (see `SPEC.md`).

## Requirements
- Node.js 24+
- `pi` installed and logged in (`pi auth` — check with `pi --list-models`)
- git

## Run the loop

```bash
./loop.mjs                                  # run until all tasks are done
./loop.mjs --step                           # pause after each loop — inspect, then Enter
./loop.mjs --dry-run                        # print the next prompt, don't call pi
./loop.mjs --model sonnet --review-model gpt-5   # coder and reviewer models (any `pi --model` pattern)
./loop.mjs --max-iters 3 --max-retries 3    # stop after 3 loops; 3 attempts per task
./loop.mjs --test-cmd "npm test -- billing" # command that must pass (default `npm test --silent`)
./loop.mjs --context docs/AGENT.md          # project notes for every prompt (default CONTEXT.md, if present)
./loop.mjs --no-review                      # skip the reviewer
./loop.mjs --orchestrator                   # a long-lived agent picks tasks + writes briefs (see below)
./loop.mjs --orchestrator --orch-session orch-20261218T155922   # resume that orchestrator's memory
./loop.mjs --help                           # all options
```

Rerunning `./loop.mjs` resumes from the first unchecked task in `TODO.md`.

## What one loop does

1. **Pick** — first `- [ ]` task in `TODO.md` (chosen by the script, not the agent).
2. **Run** — `pi -p --no-session` with `PROMPT.md` + project context + that task (+ why the last attempt failed, on a retry).
3. **Verify** — the agent checked the box **and** the test command passes.
4. **Review** — a second pi run with read-only tools (`--tools read,grep,find,ls --no-mcp`) reads the task's whole diff with `REVIEW.md` and answers `VERDICT: APPROVE` or `VERDICT: CHANGES` + issues. Any edits it makes are thrown away.
5. **Commit** — `loop NN: Tx PASS|FAIL (reason)`. On FAIL the box is unchecked and the next attempt gets the test output or review issues.
6. **Log** — row in `logs/summary.tsv`.

Stops when: all tasks done · same task fails `--max-retries` times (last failure printed) · `--max-iters` reached.

## Orchestrator mode (`--orchestrator`)

Workers stay fresh, but one orchestrator agent keeps its memory across loops (`pi --session-id`, read-only tools). Before each loop the script sends it a short report of the last loop plus the open tasks; it answers with one line:

```
DECISION: {"action": "work",  "task": "T2", "brief": "..."}   # run a worker on T2 with this brief
DECISION: {"action": "split", "task": "T2", "into": ["...", "..."]}   # replace T2 with T2a, T2b, ... in TODO.md
DECISION: {"action": "stop",  "why": "..."}                    # stop for a human
```

The script still decides PASS/FAIL (tests + reviewer), commits, and enforces `--max-iters` (a split counts as one) and `--max-retries`. An unusable answer falls back to the next unchecked task. Instructions live in `ORCHESTRATOR.md`; each call is logged to `logs/<session>-NN.log`.

### Keeping the orchestrator's context small

Pi compacts on its own only near a full window (`window - 16384`), so a 1M-window provider lets the session grow to about 1M tokens. The `pi-compact-pct` extension (from the pi-extensions package) compacts at a set % of the window instead. Set it once in `~/.pi/agent/settings.json` and the orchestrator uses it with no flag:

```json
{ "compactPct": 45 }
```

Overrides and backstop:

```bash
./loop.mjs --orchestrator --orch-compact-pct 30   # this run: orchestrator compacts above 30%
./loop.mjs --orchestrator --compact-ext ../pi-extensions/extensions/pi-compact-pct/index.ts   # package not installed
./loop.mjs --orchestrator --orch-max-calls 20     # fresh session (<id>-r2, -r3, …) every 20 calls
```

- `--orch-compact-pct` needs the extension loaded (installed package, or `--compact-ext`); otherwise pi fails with `Unknown option: --compact-pct`. Don't use `--compact-ext` when the package is installed.
- It compacts when each call starts. Below pi's `keepRecentTokens` (20K) there is nothing to compact.
- `--orch-max-calls` starts over and sends `ORCHESTRATOR.md` again. Nothing important is lost, because TODO.md and git hold the state.

## Inspect loops

```bash
git log --oneline              # one commit per loop
git show <hash>                # full diff of one loop
cat logs/iter-03.log           # agent output for loop 03
cat logs/iter-03.test.log      # test output for loop 03
cat logs/iter-03.review.log    # reviewer verdict for loop 03
cat logs/iter-03.diff          # diff the reviewer saw
column -t logs/summary.tsv     # iter / task / status / secs / files
cat PROGRESS.md                # notes agents left for each other
```

## Files

| File | Role |
|---|---|
| `loop.mjs` | Controller entry: setup + main loop (Node, no dependencies) |
| `controller/` | Controller helpers: options, prompts, TODO.md, git/pi/tests, review, summary, one iteration |
| `PROMPT.md` | Coder instructions sent every loop |
| `REVIEW.md` | Reviewer instructions and verdict format |
| `ORCHESTRATOR.md` | Orchestrator instructions and decision format (`--orchestrator`) |
| `plan/` | Plans for changes to the loop itself, one file each |
| `CONTEXT.md` | Optional: project notes (architecture, conventions) added to every prompt |
| `SPEC.md` | What is being built |
| `TODO.md` | Task list, one per loop |
| `PROGRESS.md` | Append-only notes written by each loop |
| `logs/` | Per-loop agent + test logs, `summary.tsv` |

## Start over

```bash
git reset --hard $(git rev-list --max-parents=0 HEAD) && git clean -fd
```
Resets to the `loop 00` scaffold commit and deletes everything the loops created. **Destructive** — loop commits are lost.

## Run the app (after the loop finishes)

```bash
npm test
npm start                 # API on http://localhost:3000/api/todos
```
