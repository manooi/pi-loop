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
