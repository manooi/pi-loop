// One loop iteration: run pi → verify (changes + tests + review) → mark done → commit → report.

import { readFileSync } from 'node:fs';
import { LOG_DIR, MODEL, REVIEW, STATE, WORK } from './config.mjs';
import { say } from './say.mjs';
import { gateCommand, git, runPi, runTests } from './shell.mjs';
import { review } from './review.mjs';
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

// The worker's "GATE: <command>" line (asked for while the plan has no gate), or null.
export function parseGateLine(output) {
  const m = [...output.matchAll(/^\s*\**GATE:\**\s*(.+?)\s*$/gm)].at(-1);
  const cmd = m?.[1].replace(/^`+|`+$/g, '').trim();
  return cmd || null;
}

// Never trust the agent's word. Checks run in order; first failure wins.
// On failure, `feedback` is what the next attempt is told.
//   gate: the test command (the plan's, or the one this worker just found)
async function verify({ n, plan, task, piCode, gate, newGate }) {
  if (piCode !== 0) return fail(`pi exit ${piCode}`);
  if (!gate) return fail('no gate', 'You did not end your answer with a `GATE: <command>` line. Find how this project runs its full checks (see "Test gate" in the instructions), and report it.');

  git('add', '-A');
  // pil/ doesn't count: the loop writes plan.json there, and notes alone aren't the task.
  if (!git('diff', '--cached', '--name-only', task.base, '--', '.', `:(exclude)${STATE}`)) return fail('no changes', 'You changed no files. Do the task.');

  if (task.tests === 'red-ok') {
    say.dim(`${task.id} is red-ok: tests may fail, skipping the test gate`);
  } else if (gate === 'none') {
    say.dim('gate is "none": skipping the tests');
  } else {
    const testLog = `${LOG_DIR}/iter-${n}.test.log`;
    if (!runTests(gate, testLog, task.base)) {
      return fail('tests failed', `\`${gateCommand(gate, task.base)}\` failed. Last lines of output:\n\`\`\`\n${tail(testLog)}\n\`\`\``);
    }
  }

  if (REVIEW) {
    const verdict = await review({ n, plan, task, newGate });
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
  // No gate yet: this worker was asked to find it. Kept only if the task passes
  // (tests with it, and the reviewer accepts it); otherwise the next attempt looks again.
  const newGate = plan.gate ? null : parseGateLine(readFileSync(agentLog, 'utf8'));
  if (newGate) say.dim(`worker's test gate: ${newGate}`);
  const result = await verify({ n, plan, task, piCode, gate: plan.gate ?? newGate, newGate });
  const secs = Math.round((Date.now() - start) / 1000);

  if (result.status === 'PASS' && newGate) { plan.gate = newGate; say.ok(`test gate saved: ${newGate} ("gate" in the plan)`); }
  if (result.status === 'PASS') markDone(plan, task);
  else { task.lastFailure = result.feedback; writePlan(plan); }

  const files = checkpoint(n, task, result);
  appendSummary({ n, id: task.id, status: result.status, secs, files });
  report(n, task, result, secs, files);
  return result;
}
