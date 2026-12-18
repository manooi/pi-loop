// One loop iteration: prompt → run pi → verify → commit → report.

import { readFileSync } from 'node:fs';
import { LOG_DIR, PROMPT } from './config.mjs';
import { say } from './say.mjs';
import { isChecked, uncheck } from './todo.mjs';
import { git, runAgent, runTests } from './shell.mjs';
import { appendSummary } from './summary.mjs';

// Fixed instructions from PROMPT.md + the one assigned task.
export function buildPrompt(task) {
  return `${readFileSync(PROMPT, 'utf8').trimEnd()}\n\n## Assigned task\n${task.id}: ${task.desc}`;
}

export function printBanner({ n, task, attempt, maxAttempts, agentLog }) {
  console.log();
  say.banner(`━━━━━━━━━━ LOOP ${n} ━━ ${task.id} ━━ attempt ${attempt}/${maxAttempts} ━━━━━━━━━━`);
  say.dim(task.desc);
  say.dim(`log: ${agentLog}`);
}

// Never trust the agent's word. Checks run in order; first failure wins.
function verify(task, piCode, testLog) {
  if (piCode !== 0) return { status: 'FAIL', reason: `pi exit ${piCode}` };
  if (!isChecked(task.id)) return { status: 'FAIL', reason: 'task not checked off' };
  if (!runTests(testLog)) {
    uncheck(task.id);   // reject the "done" claim so the task is retried
    return { status: 'FAIL', reason: 'npm test failed' };
  }
  return { status: 'PASS', reason: '' };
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
  console.log(git('--no-pager', 'show', '--stat', '--format=  %h %s', 'HEAD').replace(/^/gm, '  '));
}

export async function runIteration({ n, task, prompt, agentLog }) {
  const testLog = `${LOG_DIR}/iter-${n}.test.log`;

  const start = Date.now();
  const piCode = await runAgent(prompt, agentLog);
  const secs = Math.round((Date.now() - start) / 1000);

  const result = verify(task, piCode, testLog);
  const files = checkpoint(n, task, result);
  appendSummary({ n, id: task.id, status: result.status, secs, files });
  report(n, task, result, secs, files);
}
