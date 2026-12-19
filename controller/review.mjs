// Independent review: a second pi run, read-only tools only, judges the task's diff.

import { readFileSync, writeFileSync } from 'node:fs';
import { LOG_DIR, PLAN_FILE, PLAN_MD, READ_ONLY_PI_ARGS, REVIEW_MODEL } from './config.mjs';
import { git, runPi } from './shell.mjs';
import { fillPrompt, taskSection } from './prompt.mjs';
import { say } from './say.mjs';

// Returns { approve: true } or { approve: false, issues: '...' }.
// The diff is from task.base (commit before the FIRST attempt), so the reviewer
// sees the whole task's change, not just the latest retry.
//   newGate: the test command the worker found this task (no gate before), or null
export async function review({ n, plan, task, newGate = null }) {
  git('add', '-A');   // stage everything so the diff includes new files (logs are git-ignored)
  const diffFile = `${LOG_DIR}/iter-${n}.diff`;
  // Leave out the plan: the loop writes it (task state, last failure), not the worker.
  const skip = [PLAN_FILE, PLAN_MD].map((f) => `:(exclude)${f}`);
  writeFileSync(diffFile, git('--no-pager', 'diff', '--cached', task.base, '--', '.', ...skip) + '\n');

  const prompt = [
    fillPrompt('reviewer.md', plan),
    `## Task under review\n${taskSection(task)}`,
    `## The change\nThe attached file ${diffFile} is the full diff for this task.`,
    newGate && `## Test gate chosen by the worker\n\`${newGate}\`\nThe project had no test command; the worker picked this one, and the loop will run it after every later task. It passed just now. Check it against the project (CI config, Makefile, package.json scripts, README, ...): does it run the whole test suite, including the tests this task added? Reject a command that skips tests or always passes (e.g. \`true\`, \`|| true\`, a single file), or that misses checks the project's CI runs.`,
  ].filter(Boolean).join('\n\n');

  const logFile = `${LOG_DIR}/iter-${n}.review.log`;
  say.dim(`review log: ${logFile}`);
  const code = await runPi(prompt, logFile, { model: REVIEW_MODEL, extra: [...READ_ONLY_PI_ARGS, `@${diffFile}`] });

  undoReviewerEdits();

  if (code !== 0) return { approve: false, issues: `reviewer pi exit ${code}` };
  return parseVerdict(readFileSync(logFile, 'utf8'));
}

// Reviewer has no write tools, but as a backstop (e.g. an extension adds one),
// throw away anything it changed: the coder's work is staged, so restoring the
// working tree from the index and removing untracked files only removes the
// reviewer's edits. Logs are git-ignored, so `git clean` leaves them alone.
function undoReviewerEdits() {
  const dirty = git('status', '--porcelain').split('\n').some((l) => l && l[1] !== ' ');
  if (!dirty) return;
  say.fail('reviewer changed files — discarding its edits');
  git('restore', '--worktree', '.');
  git('clean', '-fdq');
}

// Expect a last line "VERDICT: APPROVE" or "VERDICT: CHANGES".
// Everything after "ISSUES:" (if present) is passed to the next attempt.
function parseVerdict(output) {
  const verdicts = [...output.matchAll(/^VERDICT:\s*(APPROVE|CHANGES)\b/gm)];
  if (verdicts.length === 0) return { approve: false, issues: 'reviewer gave no VERDICT line' };
  if (verdicts.at(-1)[1] === 'APPROVE') return { approve: true };
  const issues = output.split(/^ISSUES:\s*$/m).at(-1).replace(/^VERDICT:.*$/gm, '').trim();
  return { approve: false, issues: issues || 'reviewer requested changes (no details)' };
}
