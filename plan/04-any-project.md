# Plan: run pi-loop in any project, plan kept in `.pi-loop/`

Status: done · 2026-12-19 — tested with fake pi (import, spec, plan, run, orchestrator, red-ok, manual, mark, resume) and a dry run on meysure; no real-model run yet.

## Problem
- `loop.mjs` chdirs into its own folder: TODO.md, SPEC.md, PROGRESS.md, logs/ and prompts all live in pi-loop's repo.
- Can't point it at another project (e.g. meysure), and the worker ticks TODO.md by regex.
- Real plans from other tools (meysure `plans/editor/*.md`) are spec + phased checkboxes, committed in the repo, with RED-test phases and manual browser checks.

## Design
- Run from the project: `cd my-app && pi-loop`. Root = `git rev-parse --show-toplevel`. Prompts ship in `pi-loop/prompts/`; a project can override one in `.pi-loop/prompts/`.
- State in `<root>/.pi-loop/`, self-ignored by `.pi-loop/.gitignore` = `*`:
  - `plan.json`: the tasks (source of truth for the loop)
  - `plan.md`: rendered checkboxes (read-only view)
  - `spec.md`: spec when written by `pi-loop spec`
  - `progress.md`: worker notes between loops
  - `config.json`: per-project defaults, same keys as flags (`{"test-cmd": "pnpm gates --base {base}"}`)
  - `state.json`: orchestrator session id (resumed next run)
  - `logs/`, `summary.tsv`
- `plan.json`: `{ source, tasks: [{ id, desc, phase, status: open|done, kind: code|manual, tests: green|red-ok, checkpoint, line, base, lastFailure }] }`.
- The loop ticks the box (status done) only after tests + reviewer pass. The worker never edits the plan.
- An imported source .md inside the repo gets its box ticked too, so it stays the record people see. That's committed in the loop's commit; gates skip `*.md`.

## Commands
- `pi-loop spec "<idea>"`: interactive pi, tools read,grep,find,ls,write, asks questions, writes `.pi-loop/spec.md`. Warns if anything outside `.pi-loop/` changed.
- `pi-loop plan [--replace|--append]`: read-only pi turns the spec into tasks (JSON), saved to plan.json.
- `pi-loop import FILE`: checkboxes → tasks. `## Phase` headings → phase, `**Checkpoint:**` → last task of phase, `- [x]` → done, `RED` → tests red-ok. The file is the spec. A file outside the repo is copied into `.pi-loop/`.
- `pi-loop status`: checkboxes + last failure.
- `pi-loop mark ID manual|code|red-ok|green|done|open`: fix a task by hand.
- `pi-loop` (run): build the open tasks; resume where it stopped.

## Run rules
- `{base}` in `--test-cmd` = commit before the task's first attempt (stored on the task, so it survives restarts).
- `tests: red-ok` → test gate skipped; the reviewer is told the failing tests are intended.
- `kind: manual` → loop stops: "do it, then `pi-loop mark T14 done`".
- A phase's checkpoint text is added to the reviewer prompt for the phase's last task.
- No changes vs base → FAIL (nothing done).
- Refuse to start on a dirty tree (outside `.pi-loop/`); `--allow-dirty` to override.
- lastFailure saved, so a restart retries with feedback.

## Steps
1. `controller/plan.mjs` + tests (load/save/render/import/split/tick source).
2. config: root, `.pi-loop` paths, config.json, subcommands; drop chdir.
3. prompts/ with placeholders; worker no longer ticks; reviewer gets checkpoint/red-ok.
4. spec/plan/import/status/mark commands; dirty check; `{base}`.
5. Move the todo example to `examples/todo-api/plan.md`; test with fake pi; dry run on meysure.

## Notes from building it
- A copied source is named `.pi-loop/source-<name>`, because a file called `plan.md` collided with the generated view.
- Manual detection was too loose at first ("physical ownership" matched). It now needs physical device/stylus/hardware, "manually test/verify" or "by hand".
- Workers may edit the spec's text when a task asks (meysure T16: "Record verified outcomes here"), but never its checkboxes.
- meysure check: `canvas-pointer-lifecycle.md` → 17 tasks, 4 red-ok (Phase 1), 1 manual (T15). Their `quality-gates.sh --base <sha>` doesn't see `.pi-loop/`, so there's no "No gate mapping" error.
- Not done: the orchestrator is still called once more after a task hits --max-retries (as before).
