# Plan: orchestrator mode (option A)

Status: done · 2026-12-18 — tested with fake pi only; no real-pi run yet (model usage limit).

## Idea
- One orchestrator agent keeps its memory across loops (`pi --session-id`). It decides what to do next and writes the worker's brief.
- Workers stay fresh (`--no-session`).
- The script still owns the checks (tests + reviewer), commits and hard limits.
- Off by default. Turned on with `--orchestrator`. Without it, the loop works exactly as today.

## New flags
- `--orchestrator`: turn the mode on.
- `--orch-model P`: orchestrator's model (default: same as `--model`).
- `--orch-session ID`: resume an earlier orchestrator session (default: a new `orch-<date-time>` each run).

## New files
- `ORCHESTRATOR.md`: the orchestrator's instructions: its role, what it gets told each loop, and the answer format.
- `controller/orchestrator.mjs`:
  - `askOrchestrator(report)` runs `pi -p --session-id <id>` with `READ_ONLY_PI_ARGS`, logging to `logs/iter-NN.orch.log`.
  - `parseDecision(output)` reads the last line `DECISION: {json}`.

## Decisions it can return
- `{ "action": "work", "task": "T2", "brief": "..." }`: run a worker on T2, adding the brief to the worker's prompt.
- `{ "action": "split", "task": "T2", "into": ["...", "..."] }`: the script replaces T2 in TODO.md with T2a, T2b and so on. No worker runs that loop.
- `{ "action": "stop", "why": "..." }`: stop and print the reason.

## What it's told each loop (kept short)
- First loop: its role, plus the list of open tasks from TODO.md.
- After each loop: the task, PASS/FAIL, the reason, the feedback (capped at about 2,000 characters), files changed, the commit hash, and the open tasks left.

## Safety (the script still decides)
- Unreadable decision, unknown task or an already-checked task: warn, then fall back to the next unchecked task.
- `--max-iters` and `--max-retries` still hard-limit it, so it can't retry forever.
- PASS/FAIL still comes only from the tests and the reviewer.

## Code changes
- `todo.mjs`: allow ids like `T2a`, and add `splitTask(id, parts)` and `openTasks()`.
- `prompt.mjs`: add an "## Orchestrator brief" section.
- `loop.mjs`: choose the task from the decision when the mode is on, and send the report after each loop.

## Testing (fake pi)
- work, then PASS, then the next task. A FAIL gets a new brief on the retry.
- split: TODO.md gets T2a and T2b, then the worker runs T2a.
- stop: the loop ends with the reason. Garbage answer: fallback plus a warning.
- `--orch-session` reuse: the same `--session-id` is passed every loop.
- Without `--orchestrator`: the same output as today.

## Later (not in this change)
- Context growth of the orchestrator session (check whether pi compacts it).
