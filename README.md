# pi-loop

An outer loop that drives the [pi](https://github.com/badlogic/pi-mono) coding agent to build a project **one task per iteration**. Each pass starts pi with a fresh context; all state lives on disk (`TODO.md`, `PROGRESS.md`, git).

Current target: a zero-dependency **todo web app** (see `SPEC.md`).

## Requirements
- Node.js 24+
- `pi` installed and logged in (`pi auth` — check with `pi --list-models`)
- git

## Run the loop

```bash
./loop.mjs                # run until all tasks are done
STEP=1 ./loop.mjs         # pause after each loop — inspect, then Enter (recommended)
DRY_RUN=1 ./loop.mjs      # print the prompt for the next task, don't call pi
MODEL=sonnet ./loop.mjs   # pick a pi model (any `pi --model` pattern)
MAX_ITERS=3 ./loop.mjs    # stop after 3 loops
MAX_RETRIES=3 ./loop.mjs  # attempts per task before giving up (default 2)
```

Rerunning `./loop.mjs` resumes from the first unchecked task in `TODO.md`.

## What one loop does

1. **Pick** — first `- [ ]` task in `TODO.md` (chosen by the script, not the agent).
2. **Run** — `pi -p --no-session` with `PROMPT.md` + that task.
3. **Verify** — PASS only if the agent checked the box **and** `npm test` passes. Tests fail → box is unchecked again.
4. **Commit** — `loop NN: Tx PASS|FAIL`.
5. **Log** — row in `logs/summary.tsv`.

Stops when: all tasks done · same task fails `MAX_RETRIES` times · `MAX_ITERS` reached.

## Inspect loops

```bash
git log --oneline              # one commit per loop
git show <hash>                # full diff of one loop
cat logs/iter-03.log           # agent output for loop 03
cat logs/iter-03.test.log      # test output for loop 03
column -t logs/summary.tsv     # iter / task / status / secs / files
cat PROGRESS.md                # notes agents left for each other
```

## Files

| File | Role |
|---|---|
| `loop.mjs` | Controller entry: setup + main loop (Node, no dependencies) |
| `controller/` | Controller helpers: config, TODO.md, git/pi/npm, summary, one iteration |
| `PROMPT.md` | Fixed instructions sent every loop |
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
npm start                 # http://localhost:3000
```
