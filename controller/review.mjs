// Independent review: a second agent run (pi or claude), read-only tools only, judges the task's diff.

import { readFileSync, writeFileSync } from 'node:fs';
import { LOG_DIR, REVIEW_AGENT, STATE, REVIEW_MODEL, liveFile } from './config.mjs';
import { git, runAgent } from './shell.mjs';
import { fillPrompt, taskSection } from './prompt.mjs';
import { say } from './say.mjs';

// A diff too big to attach (copied data, generated files, a lockfile) would fill the
// reviewer's context. Then attach the smallest files' diffs up to the budget and
// list the rest with their size: the reviewer reads those with its tools if needed.
export const MAX_REVIEW_DIFF = 200_000;   // chars
export function fitDiff(diff, diffFile, base, skip) {
  if (diff.length <= MAX_REVIEW_DIFF) return { file: diffFile, note: `The attached file ${diffFile} is the full diff for this task.` };
  // -z: paths unquoted, NUL-ended; --no-renames: one path per entry.
  const files = git('--no-pager', 'diff', '--cached', '--numstat', '-z', '--no-renames', base, '--', '.', ...skip).split('\0').filter(Boolean)
    .map((l) => { const [a, d, ...p] = l.split('\t'); return { path: p.join('\t'), lines: (Number(a) || 0) + (Number(d) || 0), binary: a === '-' }; })
    .sort((x, y) => x.lines - y.lines);
  const pick = (paths) => (paths.length ? git('--no-pager', 'diff', '--cached', '--no-renames', base, '--', ...paths.map((p) => `:(literal)${p}`)) : '');
  let keep = files.filter((f) => !f.binary);
  let part = pick(keep.map((f) => f.path));
  while (part.length > MAX_REVIEW_DIFF && keep.length) {   // drop the biggest until it fits
    keep = keep.slice(0, Math.max(0, Math.floor(keep.length * 0.8)));
    part = pick(keep.map((f) => f.path));
  }
  const kept = new Set(keep.map((f) => f.path));
  const left = files.filter((f) => !kept.has(f.path));
  const partFile = diffFile.replace(/\.diff$/, '.part.diff');
  writeFileSync(partFile, part + '\n');
  const list = left.map((f) => `- ${f.path} (${f.binary ? 'binary' : `${f.lines} lines changed`})`);
  return {
    file: partFile,
    note: `The full diff (${Math.round(diff.length / 1000)} KB, ${diffFile}) is too big to attach. Attached: ${partFile}, the diff of the ${keep.length} smallest files. Not attached (${left.length} files, biggest last):\n`
      + `${list.length > 60 ? [...list.slice(0, 20), `- ... ${list.length - 40} more ...`, ...list.slice(-20)].join('\n') : list.join('\n')}\n`
      + 'Check them with your tools as far as the task needs (e.g. that copied or generated files are what the task asks, and no code hides among them). Read the full diff in parts if you need it.',
  };
}

// Returns { approve: true } or { approve: false, issues: '...' }.
// The diff is from task.base (commit before the FIRST attempt), so the reviewer
// sees the whole task's change, not just the latest retry.
//   newGate: the test command the worker found this task (no gate before), or null
export async function review({ n, plan, task, newGate = null }) {
  git('add', '-A');   // stage everything so the diff includes new files (logs are git-ignored)
  const diffFile = `${LOG_DIR}/iter-${n}.diff`;
  // Leave out the work folders: the loop writes the plan (task state, last failure),
  // not the worker. They're git-ignored; this covers a removal untrackWork staged.
  const skip = [`:(exclude,glob)${STATE}/[0-9]*/**`];
  const diff = git('--no-pager', 'diff', '--cached', task.base, '--', '.', ...skip);
  writeFileSync(diffFile, diff + '\n');
  const { file: attached, note } = fitDiff(diff, diffFile, task.base, skip);

  const prompt = [
    fillPrompt('reviewer.md', plan),
    `## Task under review\n${taskSection(task)}`,
    `## The change\n${note}`,
    newGate && `## Test gate chosen by the worker\n\`${newGate}\`\nThe project had no test command; the worker picked this one, and the loop will run it after every later task. It passed just now. Check it against the project (CI config, Makefile, package.json scripts, README, ...): does it run the whole test suite, including the tests this task added? Reject a command that skips tests or always passes (e.g. \`true\`, \`|| true\`, a single file), or that misses checks the project's CI runs.`,
  ].filter(Boolean).join('\n\n');

  const logFile = `${LOG_DIR}/iter-${n}.review.log`;
  say.dim(`review log: ${logFile}`);
  const code = await runAgent(prompt, logFile, {
    agent: REVIEW_AGENT,
    model: REVIEW_MODEL,
    readOnly: true,
    attach: [attached],
    live: { file: liveFile('reviewer'), title: `loop ${n} · ${task.id} · reviewer` },
  });

  undoReviewerEdits();

  if (code !== 0) return { approve: false, issues: `reviewer ${REVIEW_AGENT} exit ${code}` };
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
