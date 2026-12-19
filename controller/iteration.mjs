// One loop iteration: run pi → verify (changes + tests + review) → mark done → commit → report.

import { readFileSync } from 'node:fs';
import { LOG_DIR, MODEL, REVIEW, STATE, TEST_CMD, WORK } from './config.mjs';
import { say } from './say.mjs';
import { git, runPi, runTests } from './shell.mjs';
import { review } from './review.mjs';
import { findTestCmd } from './gate.mjs';
import { markDone, writePlan } from './store.mjs';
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
async function verify({ n, plan, task, piCode }) {
  if (piCode !== 0) return fail(`pi exit ${piCode}`);

  git('add', '-A');
  // pil/ doesn't count: the loop writes plan.json there, and notes alone aren't the task.
  if (!git('diff', '--cached', '--name-only', task.base, '--', '.', `:(exclude)${STATE}`)) return fail('no changes', 'You changed no files. Do the task.');

  if (task.tests === 'red-ok') {
    say.dim(`${task.id} is red-ok: tests may fail, skipping the test gate`);
  } else if (TEST_CMD === 'none' || !(await findTestCmd())) {
    say.dim(TEST_CMD === 'none' ? 'test-cmd is "none": no test gate' : 'no test command yet: skipping the test gate this loop');
  } else {
    const testLog = `${LOG_DIR}/iter-${n}.test.log`;
    if (!runTests(testLog, task.base)) {
      return fail('tests failed', `\`${TEST_CMD.replaceAll('{base}', task.base)}\` failed. Last lines of output:\n\`\`\`\n${tail(testLog)}\n\`\`\``);
    }
  }

  if (REVIEW) {
    const verdict = await review({ n, plan, task });
    if (!verdict.approve) return fail('review: changes needed', `An independent reviewer rejected the change:\n\n${verdict.issues}`);
  }
  return pass;
}

// Commit everything (even if nothing changed: history stays 1 commit per loop).
// Returns the number of changed files.
function checkpoint(n, task, { status, reason }) {
  git('add', '-A');
  const files = git('diff', '--cached', '--name-only').split('\n').filter(Boolean).length;
  git('commit', '-qm', `${WORK.slice(0, WORK.indexOf('-'))} loop ${n}: ${task.id} ${status}${reason ? ` (${reason})` : ''}`, '--allow-empty');
  return files;
}

function report(n, task, { status, reason }, secs, files) {
  console.log();
  if (status === 'PASS') say.ok(`LOOP ${n} ${task.id} PASS  ${secs}s, ${files} files`);
  else say.fail(`LOOP ${n} ${task.id} FAIL  (${reason}) ${secs}s`);
  console.log(git('--no-pager', 'show', '--stat', '--format=%h %s', 'HEAD').replace(/^/gm, '  '));
}

// Returns the verify result, so the main loop can pass `feedback` to a retry.
// PASS → task done (and its box ticked in the source file, in the same commit).
// FAIL → lastFailure saved, so even a restarted run retries with the reason.
export async function runIteration({ n, plan, task, prompt, agentLog }) {
  const start = Date.now();
  const piCode = await runPi(prompt, agentLog, { model: MODEL });
  const result = await verify({ n, plan, task, piCode });
  const secs = Math.round((Date.now() - start) / 1000);

  if (result.status === 'PASS') markDone(plan, task);
  else { task.lastFailure = result.feedback; writePlan(plan); }

  const files = checkpoint(n, task, result);
  appendSummary({ n, id: task.id, status: result.status, secs, files });
  report(n, task, result, secs, files);
  return result;
}
