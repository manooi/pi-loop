// Prompts: a file from prompts/ with {spec} {plan} {planJson} {progress} {logs} {testCmd} filled in,
// plus the task, the orchestrator's brief and retry feedback.

import { readFileSync } from 'node:fs';
import { LOG_DIR, PLAN_FILE, PLAN_MD, PROGRESS, TEST_CMD, promptFile } from './config.mjs';
import { specPath } from './store.mjs';

export function fillPrompt(name, plan, extra = {}) {
  const values = { spec: specPath(plan), plan: PLAN_MD, planJson: PLAN_FILE, progress: PROGRESS, logs: LOG_DIR, testCmd: testCmdText(), ...extra };
  return readFileSync(promptFile(name), 'utf8').trimEnd()
    .replace(/\{(\w+)\}/g, (m, key) => (key in values ? values[key] : m));
}

// {testCmd} in prompts.
function testCmdText() {
  if (TEST_CMD === 'none') return 'none (this project has no test gate; the reviewer checks your work)';
  if (!TEST_CMD) return 'not known yet. Afterwards the loop works it out from the project (CI config, Makefile, package.json scripts, AGENTS.md, ...), so make sure the project has a standard way to run its tests';
  return `\`${TEST_CMD}\``;
}

// What the task itself asks of the tests and the result (worker + reviewer see it).
export function taskSection(task) {
  const lines = [`${task.id}: ${task.desc}`];
  if (task.phase) lines.push(`Phase: ${task.phase}`);
  if (task.tests === 'red-ok') lines.push('Tests: this task adds tests that are EXPECTED TO FAIL against the current code (RED, before the fix). The loop skips the test gate for it. Do not change production code unless the task says so.');
  if (task.checkpoint) lines.push(`Must hold after this task:\n${task.checkpoint}`);
  return lines.join('\n');
}

//   feedback: why the previous attempt at this task failed ('' on first attempt)
//   brief:    extra instructions from the orchestrator ('' without --orchestrator)
export function buildPrompt(plan, task, feedback = '', brief = '') {
  return [
    fillPrompt('worker.md', plan),
    `## Assigned task\n${taskSection(task)}`,
    brief && `## Orchestrator brief\n${brief}`,
    feedback && `## Previous attempt failed — fix this\nThe code from that attempt is still on disk. Build on it.\n\n${feedback}`,
  ].filter(Boolean).join('\n\n');
}
