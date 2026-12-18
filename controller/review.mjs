// Independent review: a second pi run, read-only tools only, judges the task's diff.

import { readFileSync, writeFileSync } from 'node:fs';
import { LOG_DIR, READ_ONLY_PI_ARGS, REVIEW_MODEL, REVIEW_PROMPT } from './config.mjs';
import { git, runPi } from './shell.mjs';
import { contextSection } from './prompt.mjs';
import { say } from './say.mjs';

// Returns { approve: true } or { approve: false, issues: '...' }.
//   baseRef: commit before this task's FIRST attempt, so the reviewer sees
//            the whole task's change, not just the latest retry.
export async function review({ n, task, baseRef }) {
  // Stage everything so the diff includes new files. Skip logs/ (loop output, not code).
  git('add', '-A');
  const diffFile = `${LOG_DIR}/iter-${n}.diff`;
  writeFileSync(diffFile, git('--no-pager', 'diff', '--cached', baseRef, '--', '.', `:!${LOG_DIR}`) + '\n');

  const prompt = [
    readFileSync(REVIEW_PROMPT, 'utf8').trimEnd(),
    contextSection(),
    `## Task under review\n${task.id}: ${task.desc}`,
    `## The change\nThe attached file ${diffFile} is the full diff for this task.`,
  ].filter(Boolean).join('\n\n');

  const logFile = `${LOG_DIR}/iter-${n}.review.log`;
  say.dim(`review log: ${logFile}`);
  const code = await runPi(prompt, logFile, { model: REVIEW_MODEL, extra: [...READ_ONLY_PI_ARGS, `@${diffFile}`] });

  undoReviewerEdits();

  if (code !== 0) return { approve: false, issues: `reviewer pi exit ${code}` };
  return parseVerdict(readFileSync(logFile, 'utf8'));
}

// Reviewer has no write tools, but as a backstop (e.g. an extension adds one),
// throw away anything it changed:
// the coder's work is staged, so restoring the working tree from the index
// and removing untracked files only removes the reviewer's edits.
// logs/ is skipped: the review log itself is written there.
function undoReviewerEdits() {
  const notLogs = ['--', '.', `:!${LOG_DIR}`];
  const dirty = git('status', '--porcelain', ...notLogs).split('\n').some((l) => l && l[1] !== ' ');
  if (!dirty) return;
  say.fail('reviewer changed files — discarding its edits');
  git('restore', '--worktree', ...notLogs);
  git('clean', '-fdq', ...notLogs);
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
