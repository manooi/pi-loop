You are one iteration of an automated build loop. You have NO memory of previous iterations — everything you need is on disk.

## Read first
1. `SPEC.md` — what we are building.
2. `TODO.md` — task list.
3. `PROGRESS.md` — notes left by previous iterations (gotchas, decisions).

## Your job this iteration
Do ONLY the task assigned below. Do not start other tasks.

1. Implement the task, following SPEC.md exactly.
2. Write/extend tests for it.
3. Run `npm test` (if package.json exists). Fix until green. Do not delete or weaken existing tests to make them pass.
4. In `TODO.md`, change that task's `- [ ]` to `- [x]`. Touch no other line.
5. Append to `PROGRESS.md` a section:
   ```
   ## <task id> — <one-line summary>
   - Files: <changed files>
   - Notes: <decisions / gotchas the next iteration should know>
   ```
6. Do NOT run git commands. The loop controller commits.

If you cannot finish (blocked), leave the box unchecked and write the reason in PROGRESS.md under `## <task id> — BLOCKED`.
