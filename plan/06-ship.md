# Plan: clean shipped history; pil's notes become the project's own docs

Status: done · 2026-12-28

## Problem
- Main gets the loop's internal commits (`003 loop 04: T2 FAIL (tests failed)`), and they mean nothing to anyone reading the history.
- `pil/NNN-*/` (spec, plan.json, progress) is committed with the code. A project's checks then trip on it: meysure's gate stopped on `plan.json` with "no gate mapping".
- Projects already keep plans their own way (meysure: `plans/<topic>/*.md` with an index `plans/README.md`, `ROADMAP.md`, `PROBLEMS.md`, and rules in `CLAUDE.md`). pil's spec and plan should end up there, written the project's way, not as pil's files.

## Design

### Part 1: internal work folders, clean commits

**1a. Work folders are git-ignored.**
- `IGNORED` (config.mjs) gets `pil/*/`, which covers every work folder and everything in it. `pil/config.json` and `pil/prompts/` stay tracked. The old lines (`pil/*/logs/` etc.) stay too: they're harmless, and older branches have them.
- Code that excludes pil's files from diffs (iteration.mjs `:(exclude)pil`, review.mjs's PLAN_FILE/PLAN_MD exclude, run.mjs's dirty check) must keep working. With the folders ignored, most of that just has no effect.
- `pil plan FILE` **copies** the file to `spec.md` and no longer moves it (no `git mv`). `plan.source` keeps pointing at the original, repo-relative path, so boxes are ticked in the project's own file, which ships with the code. A file outside the repo: copied, and source = the copy (internal), as now.
- **Migration:** on the first run in a repo where git tracks a work folder (`git ls-files pil/NNN-*`), pil prints one note and runs `git rm -r -q --cached pil/<each>/` (the files stay on disk). The next loop commit or merge then carries the removal. Never in a dry run. Also check any `ensureState` / `gitignoreChangeIsOurs` logic that this affects.
- **Worktrees:**
  - A worktree's work folder is ignored on its branch too.
  - `pil new`'s first commit no longer needs `.gitkeep`. It commits only the `.gitignore` lines (or `--allow-empty` if there's nothing).
  - `pil merge` already copies `logs/`, `summary.tsv` and `state.json` to the main checkout. It now copies the **whole** work folder to `<main>/pil/NNN-slug/` (ignored there) before removing the worktree.
  - `listFeatures` keeps working: the folders still exist on disk.

**1b. The worker writes the commit message.**
- `prompts/worker.md`: at the end of the answer, a block
  ```
  COMMIT: <subject, imperative, ≤ 72 chars, in this repo's style (look at `git log --oneline -15`)>
  <optional body: 1–3 lines on why, wrapped at 72>
  ```
  followed by the GATE line when one is asked for.
- `parseCommitBlock(output)` (iteration.mjs, pure, tested) → `{ subject, body }` or null. It takes the last `COMMIT:` line; the body is the next lines, up to a blank line or a `GATE:` line.
- On PASS, store it in the task: `task.commit = { subject, body }`. On a resumed retry that passes, use the new answer's block.
- Without a block: `task.commit` = `{ subject: <the task's desc as one line, ≤ 72 chars>, body: '' }`.
- The loop's own commit messages (`NNN loop NN: T1 PASS`) don't change: they're internal.
- **PASS snapshot:** the loop's PASS commit for a task is `task.passCommit = <sha>` (record it after the checkpoint commit). Tasks marked done by hand (`pil mark ID done`) have none.

**1c. Rebuild the history: `controller/ship.mjs`** (pure git plumbing, no pil imports beyond worktree.mjs `gitIn`).
- `rebuildHistory(cwd, { base, tasks, style, trailer, doc })` → `{ head, commits: [{ sha, subject }] }` or `{ error }`.
  - `base`: the commit the feature started from (merge: the merge-base of the branch and main; ship: the first task's base).
  - `style: 'tasks'`: for each task in plan order with `passCommit`, a new commit whose tree is `passCommit^{tree}` and whose parent is the previous new commit (`git commit-tree <tree> -p <parent> -F <msgfile>`). Its message is the task's subject and body, plus the trailer if given.
    - A task whose tree equals the previous tree (nothing changed) is skipped.
    - The last commit's tree is the **branch tip's** tree, so anything after the last PASS (a doc, a manual edit committed by hand) goes in it.
    - If the tip's tree differs from the last PASS tree and `doc` is `'separate'`, those changes become their own commit instead (subject from `doc`'s message).
  - `style: 'squash'`: one commit, tip tree on base. The message: a feature subject (from the spec's title, or the folder slug) plus one bullet per task subject.
  - `style: 'raw'`: no change.
  - The tree comes straight from the snapshots, so the result has no conflicts. Tasks done out of order by the orchestrator are fine: each snapshot already holds everything done before it.
  - Author and committer: git's defaults (the user's config). Dates: now.
- Hooks don't run under commit-tree. After the rebuild, run the plan's gate on the new tip (in the worktree, checked out) when the plan has one. If the gate fails, put the branch back and report it.
- **The raw tag:** before rewriting, `git tag -f pil/NNN-slug-raw <old tip>`. Never pushed.

**1d. Where the rebuild runs.**
- `pil merge N`: in the feature's worktree, after the docs step (Part 2), **before** the rebase/ff.
  - It moves the branch to the new head (`git reset --hard <head>`; the worktree is clean, the lock is checked), then rebases/ff's as today.
  - Flags: `--style tasks|squash|raw` (config `merge.style`, default `tasks`), `--no-docs`, `--doc-commit last|separate` (config `merge.doc-commit`, default `last`).
- `pil ship` (new, for a plain checkout without worktrees) on the current branch:
  - Base = the earliest `base` among the plan's tasks.
  - It refuses if any loop commit since base is on a remote branch (`git branch -r --contains <first loop commit>`): rewriting pushed history needs `--force`, which the user must ask for.
  - It refuses on a dirty tree, and while the folder is locked.
  - Same flags as merge. It runs the docs step, then the rebuild, then resets the current branch to the new head.

### Part 1: as built
- Order of the rebuilt commits: the order the PASS commits appear in the history (same as plan order unless the orchestrator went out of order), since each snapshot holds everything before it.
- A done task whose `passCommit` isn't in base..tip refuses the rebuild (use squash/raw). If none of them is there, the branch was rebuilt already (`alreadyRebuilt`): merge/ship skip the rebuild, so `pil merge` works again after a rebase conflict.
- `parseCommitBlock` lives in ship.mjs (pure, so the test needs no config) and is re-exported from iteration.mjs.
- `.gitignore` gets `pil/*/` plus `!pil/prompts/` (else `pil/*/` would hide the prompts).
- `pil merge` sets aside work folders that main's HEAD still has but its index doesn't (the migration), while the ff runs: git would delete them from disk.
- The docs hook: `writeDocs({ root, work, dir, plan })` in `controller/docs.mjs`, called from `shipFeature` (commands.mjs) before the rebuild unless `--no-docs`. It must return `{ files }` and commit what it writes on the branch checked out in `root`.

### Part 2: the docs agent

- `prompts/docs-writer.md`: a headless agent, read tools plus a write guard. pi uses an extension; Claude uses hooks or `--allowedTools` for Write/Edit on paths. It gets the spec, plan.md, progress.md and the task list with each task's commit subject, plus:
  1. Read the project's documentation rules first: `CLAUDE.md` / `AGENTS.md` and README sections about plans/docs; `plans/`, `docs/`, `ROADMAP.md`, `PROBLEMS.md`, `CHANGELOG.md` if they exist; their index files; 2–3 existing files of the same kind, for the format.
  2. Write what is worth keeping where this project keeps such things, in its format:
     - a plan/feature doc (problem, design, what was built, decisions and pitfalls from progress.md, how to verify, status done)
     - the entries the project's rules ask for: an index line, a roadmap tick, a problems entry for a bug fix, a changelog line
     - edit an existing doc instead of adding one when the feature continues it (e.g. `plan.source` is already a project doc: update its status there)
  3. No convention at all → write nothing and say so (unless the user passed `--doc PATH`).
  4. End with `DOCS: <one line per file changed>` or `DOCS: none`.
- **Write guard:** writes and edits only to `*.md` files outside `pil/` and `.pil-worktrees/` (plus the exact `--doc PATH`). No shell.
  - pi: a new extension (`extensions/docs-guard.ts`), or a mode of write-guard via env.
  - Claude: `--tools Read,Grep,Glob,Write,Edit` and a PreToolUse hook passed with `--settings` that runs a small node script checking the path, or `--permission-mode acceptEdits` plus `--allowedTools "Write(**/*.md)" "Edit(**/*.md)"`, if Claude's path rules hold. Pick the sure one, test it, and say which.
- It runs in the feature's root (worktree, or the plain checkout for `pil ship`) through `runAgent` (agents.mjs/shell.mjs; `--agent` / a new `docs.agent` + `docs.model`, default the worker's agent). Live view: `liveFile('docs')`.
- Afterwards pil:
  - shows `git diff --stat` and the new files
  - on a terminal, asks "Keep these docs? [Y/n/e(dit)]"; non-interactive (no TTY) or `--yes` keeps them
  - commits them as `Document <feature>` on the branch, which the rebuild then folds in per `doc-commit`
  - anything the agent changed outside the allowed paths (the backstop check, like warnOutside) is reverted with a warning
- Events: `docs_saved { files }`, and `shipped { style, commits, tag }` at the end of merge/ship.

### Part 2: as built
- The rule is one function, `docsBlock` in `extensions/docs-guard-hook.mjs`: inside the checkout (real paths, so symlinks don't get around it), not in `pil/`, `.pil-worktrees/` or `.git/`, and `*.md`, or exactly the `--doc` file. `extensions/docs-guard.ts` (pi) imports it; Claude Code runs the same file as a hook.
- Claude: `--tools Read,Grep,Glob,Write,Edit --permission-mode acceptEdits --strict-mcp-config` plus a `PreToolUse` hook (matcher `*`) in `--settings`. Path rules in `--allowedTools` weren't needed. Checked with one real haiku run: `plans/x.md` was written, and `src/a.js` was refused with the hook's reason (shown under `permission_denials`). The hook gets `{ cwd, tool_name, tool_input: { file_path } }` on stdin.
- `agents.mjs` `docsTools(agent, { extensions, root, extra })` gives the args and env (`PIL_DOCS_ROOT`, `PIL_DOCS_EXTRA`); `headlessCommand` takes it as `docs`, and `runAgent` takes `cwd` and passes the env.
- `writeDocs` takes all its options from the caller (no config.mjs), so it is tested with a fake pi. The live view is `logs/live-docs.log` in the feature's own folder: `liveFile('docs')` would point at the main checkout's current folder when `pil merge` runs, and 'docs' is not one of the run's tmux panes (`LIVE_ROLES`).
- Stops the merge/ship (`{ error }`): the agent failed (its changes are thrown away), no answer to the question (Ctrl+D), a commit hook refused the docs (left uncommitted), `--doc` outside the fence, `--doc` with `--no-docs`.
- Options: `docs.enabled` (`--no-docs`), `docs.agent`, `docs.model` in the `docs` group; `--doc`, `--yes` are flags only. `docs_saved` reaches the director.

## Tests
- A temp repo with a fake loop history (commits that look like FAIL/PASS loops, with passCommit recorded) → `rebuildHistory`:
  - `tasks`: N commits, the right subjects/bodies, final tree = the old tip's tree
  - `squash`: 1 commit
  - an unchanged task is skipped
  - a doc after the last PASS goes into the last commit (`last`) or its own commit (`separate`)
  - the raw tag is set
- `parseCommitBlock` cases.
- Migration of tracked work folders. `plan FILE` copies and ticks the original.
- The docs-guard allows `plans/x.md` and denies `src/a.ts`, `pil/001/spec.md` and `.pil-worktrees/…`.
- `pil ship` refuses pushed history.
- End to end with a fake agent: `pil merge` gives a clean main log with the doc in it.

## Not in this plan
- Pushing or opening PRs. Rewriting pushed branches.
