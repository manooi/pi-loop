// One loop iteration: run pi → verify (tests + review) → commit → report.

import { readFileSync } from 'node:fs';
import { LOG_DIR, MODEL, REVIEW, TEST_CMD } from './config.mjs';
import { say } from './say.mjs';
import { isChecked, uncheck } from './todo.mjs';
import { git, runPi, runTests } from './shell.mjs';
import { review } from './review.mjs';
import { appendSummary } from './summary.mjs';

export function printBanner({ n, task, attempt, maxAttempts, agentLog }) {
  console.log();
  say.banner(`━━━━━━━━━━ LOOP ${n} ━━ ${task.id} ━━ attempt ${attempt}/${maxAttempts} ━━━━━━━━━━`);
  say.dim(task.desc);
  say.dim(`log: ${agentLog}`);
}

const pass = { status: 'PASS', reason: '', feedback: '' };
const fail = (reason, feedback = reason) => ({ status: 'FAIL', reason, feedback });

// Last lines of a log file, for retry feedback.
const tail = (file, lines = 60) => readFileSync(file, 'utf8').trimEnd().split('\n').slice(-lines).join('\n');

// Never trust the agent's word. Checks run in order; first failure wins.
// On failure, `feedback` is what the next attempt is told.
async function verify({ n, task, piCode, baseRef }) {
  if (piCode !== 0) return fail(`pi exit ${piCode}`);
  if (!isChecked(task.id)) return fail('task not checked off', 'You did not check the task off in TODO.md. Finish it, then check it off.');

  const testLog = `${LOG_DIR}/iter-${n}.test.log`;
  if (!runTests(testLog)) {
    uncheck(task.id);   // reject the "done" claim so the task is retried
    return fail('tests failed', `\`${TEST_CMD}\` failed. Last lines of output:\n\`\`\`\n${tail(testLog)}\n\`\`\``);
  }

  if (REVIEW) {
    const verdict = await review({ n, task, baseRef });
    if (!verdict.approve) {
      uncheck(task.id);
      return fail('review: changes needed', `An independent reviewer rejected the change:\n\n${verdict.issues}`);
    }
  }
  return pass;
}

// Commit everything (even if nothing changed: history stays 1 commit per loop).
// Returns the number of changed files.
function checkpoint(n, task, { status, reason }) {
  git('add', '-A');
  const files = git('diff', '--cached', '--name-only').split('\n').filter(Boolean).length;
  git('commit', '-qm', `loop ${n}: ${task.id} ${status}${reason ? ` (${reason})` : ''}`, '--allow-empty');
  return files;
}

function report(n, task, { status, reason }, secs, files) {
  console.log();
  if (status === 'PASS') say.ok(`LOOP ${n} ${task.id} PASS  ${secs}s, ${files} files`);
  else say.fail(`LOOP ${n} ${task.id} FAIL  (${reason}) ${secs}s`);
  console.log(git('--no-pager', 'show', '--stat', '--format=%h %s', 'HEAD').replace(/^/gm, '  '));
}

// Returns the verify result, so the main loop can pass `feedback` to a retry.
export async function runIteration({ n, task, prompt, agentLog, baseRef }) {
  const start = Date.now();
  const piCode = await runPi(prompt, agentLog, { model: MODEL });
  const result = await verify({ n, task, piCode, baseRef });
  const secs = Math.round((Date.now() - start) / 1000);

  const files = checkpoint(n, task, result);
  appendSummary({ n, id: task.id, status: result.status, secs, files });
  report(n, task, result, secs, files);
  return result;
}
