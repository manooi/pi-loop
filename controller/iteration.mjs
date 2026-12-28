// One loop iteration: run the worker (pi or claude) → verify (changes + tests + review) → mark done → commit → report.

import { readFileSync, writeFileSync } from 'node:fs';
import { AGENT, LOG_DIR, MODEL, REVIEW, STATE, WORK, liveFile } from './config.mjs';
import { sessionLabel } from './agents.mjs';
import { say } from './say.mjs';
import { gateCommand, git, lastCost, runAgent, runTests } from './shell.mjs';
import { emit } from './events.mjs';
import { review } from './review.mjs';
import { markDone, writePlan } from './store.mjs';
import { appendSummary } from './summary.mjs';
import { parseCommitBlock, shortLine } from './ship.mjs';
export { parseCommitBlock };   // pure, in ship.mjs so tests need no config

export function printBanner({ n, task, attempt, maxAttempts, agentLog, session, resumed }) {
  console.log();
  say.banner(`━━━━━━━━━━ LOOP ${n} ━━ ${task.id} ━━ attempt ${attempt}/${maxAttempts} ━━━━━━━━━━`);
  say.dim(task.desc);
  say.dim(`log: ${agentLog}`);
  say.dim(`session: ${sessionLabel(AGENT, session)}${resumed ? ' (continues the last attempt)' : ''}`);
}

const pass = { status: 'PASS', reason: '', feedback: '' };
// kind 'tests': the gate failed. A retry may continue the worker's session (run.mjs).
const fail = (reason, feedback = reason, kind = 'other') => ({ status: 'FAIL', reason, feedback, kind });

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
  if (piCode !== 0) return fail(`${AGENT} exit ${piCode}`);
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
      return fail('tests failed', `\`${gateCommand(gate, task.base)}\` failed. Last lines of output:\n\`\`\`\n${tail(testLog)}\n\`\`\``, 'tests');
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
// A FAIL or ERROR commit skips the project's git hooks (--no-verify): it saves work
// that failed the checks on purpose, so the next attempt starts from it, and a
// pre-commit hook that runs the tests or lint would refuse it. PASS commits run them.
function checkpoint(n, task, { status, reason }) {
  git('add', '-A');
  const files = git('diff', '--cached', '--name-only').split('\n').filter(Boolean).length;
  git('commit', '-qm', `${WORK.slice(0, WORK.indexOf('-'))} loop ${n}: ${task.id} ${status}${reason ? ` (${reason})` : ''}`, '--allow-empty',
    ...(status === 'PASS' ? [] : ['--no-verify']));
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
//   session: the worker's session name (new, or the last attempt's to continue it)
export async function runIteration({ n, plan, task, prompt, agentLog, session, attempt }) {
  const start = Date.now();
  const title = `loop ${n} · ${task.id} · worker${attempt ? ` · attempt ${attempt}` : ''}`;
  const piCode = await runAgent(prompt, agentLog, { agent: AGENT, model: MODEL, session, live: { file: liveFile('worker'), title, detail: task.desc } });
  const cost = lastCost();   // the worker's (the reviewer runs after)
  try {
    const result = await afterWorker({ n, plan, task, agentLog, piCode, start });
    emit('loop', { n: Number(n), task: task.id, status: result.status, reason: result.reason, secs: Math.round((Date.now() - start) / 1000), ...(cost != null && { cost }) });
    return result;
  } catch (err) {
    return crashed({ n, task, err, start });
  }
}

// pil itself failed after the worker ran (a git error, a bug): not the worker's
// fault, so no lastFailure and no retry. Keep the work in a commit, log the error,
// and tell the loop to stop. → { status: 'ERROR', feedback: '' }
function crashed({ n, task, err, start }) {
  const errorLog = `${LOG_DIR}/iter-${n}.error.log`;
  writeFileSync(errorLog, `${new Date().toISOString()} loop ${n} ${task.id}\n${err?.stack ?? err}\n`);
  const first = String(err?.message ?? err).split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 2).join(' ') || 'unknown error';
  let saved = '';
  try {
    checkpoint(n, task, { status: 'ERROR', reason: 'pil error, see logs' });
    saved = `The worker's changes are kept in commit ${git('rev-parse', '--short', 'HEAD')}.`;
  } catch (e) {
    saved = `Could not commit the worker's changes (${String(e?.message ?? e).split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 2).join(' ')}); they are left in the working tree.`;
  }
  try { appendSummary({ n, id: task.id, status: 'ERROR', secs: Math.round((Date.now() - start) / 1000), files: '' }); } catch { /* the error log is enough */ }
  emit('loop', { n: Number(n), task: task.id, status: 'ERROR', reason: first, secs: Math.round((Date.now() - start) / 1000) });
  console.log();
  say.fail(`LOOP ${n} ${task.id} ERROR: pil itself failed after the worker ran (not the worker's fault).`);
  console.log(`  ${first}`);
  console.log(`  Details: ${errorLog}\n  ${saved}\n  Run pil again to retry ${task.id}; if it keeps happening, it's a pil bug.`);
  return { status: 'ERROR', feedback: '' };
}

async function afterWorker({ n, plan, task, agentLog, piCode, start }) {
  // No gate yet: this worker was asked to find it. Kept only if the task passes
  // (tests with it, and the reviewer accepts it); otherwise the next attempt looks again.
  const newGate = plan.gate ? null : parseGateLine(readFileSync(agentLog, 'utf8'));
  if (newGate) say.dim(`worker's test gate: ${newGate}`);
  const result = await verify({ n, plan, task, piCode, gate: plan.gate ?? newGate, newGate });
  const secs = Math.round((Date.now() - start) / 1000);

  if (result.status === 'PASS' && newGate) { plan.gate = newGate; say.ok(`test gate saved: ${newGate} ("gate" in the plan)`); }
  if (result.status === 'PASS') {
    // What ships for this task (ship.mjs): the worker's message, else its description.
    task.commit = parseCommitBlock(readFileSync(agentLog, 'utf8')) ?? { subject: shortLine(task.desc), body: '' };
    markDone(plan, task);
  } else { task.lastFailure = result.feedback; writePlan(plan); }

  const files = checkpoint(n, task, result);
  // The PASS snapshot: its tree is the task's commit when the history is rebuilt.
  // plan.json is git-ignored, so saving it now leaves the tree clean.
  if (result.status === 'PASS') { task.passCommit = git('rev-parse', 'HEAD'); writePlan(plan); }
  appendSummary({ n, id: task.id, status: result.status, secs, files });
  report(n, task, result, secs, files);
  return result;
}
