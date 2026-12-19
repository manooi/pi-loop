// Prompts: a file from prompts/ with {spec} {plan} {planJson} {progress} {logs} {testCmd} filled in,
// plus the task, the orchestrator's brief and retry feedback.

import { readFileSync } from 'node:fs';
import { LOG_DIR, PLAN_FILE, PLAN_MD, PROGRESS, promptFile } from './config.mjs';
import { specPath } from './store.mjs';

export function fillPrompt(name, plan, extra = {}) {
  const values = { spec: specPath(plan), plan: PLAN_MD, planJson: PLAN_FILE, progress: PROGRESS, logs: LOG_DIR, testCmd: testCmdText(plan), ...extra };
  return readFileSync(promptFile(name), 'utf8').trimEnd()
    .replace(/\{(\w+)\}/g, (m, key) => (key in values ? values[key] : m));
}

// {testCmd} in prompts.
function testCmdText(plan) {
  if (!plan?.gate) return 'not known yet (see "Test gate" below)';
  if (plan.gate === 'none') return 'none (this project has no test gate; the reviewer checks your work)';
  return `\`${plan.gate}\``;
}

// No gate yet: this worker finds it. The loop reads the GATE: line (iteration.mjs).
const FIND_GATE = `## Test gate: not known yet
The loop has no command for this project's full checks. Find out how the project runs them: what CI runs (\`.github/workflows/*\`, \`.gitlab-ci.yml\`, ...), AGENTS.md / CLAUDE.md / README.md, task runners (Makefile, justfile, package.json scripts, pyproject.toml, Cargo.toml, go.mod, ...) and the lockfile's package manager. If there is no way to run the tests yet, set up the usual one for this stack.
Run it yourself and make sure it passes (apart from tests this task says should fail). Then end your answer with one line:
GATE: <command>
It must run from the repo root, non-interactively, and cover the whole test suite (lint / type checks too if the project gates on them). The loop runs it after this and every later task; an independent reviewer checks your choice.`;

// What the task itself asks of the tests and the result (worker + reviewer see it).
export function taskSection(task) {
  const lines = [`${task.id}: ${task.desc}`];
  if (task.phase) lines.push(`Phase: ${task.phase}`);
  if (task.tests === 'red-ok') lines.push('Tests: this task adds tests that are EXPECTED TO FAIL against the current code (RED, before the fix). The loop skips the test gate for it. Do not change production code unless the task says so.');
  if (task.checkpoint) lines.push(`Must hold after this task:\n${task.checkpoint}`);
  return lines.join('\n');
}

// Continuing the last attempt's session after its tests failed: it has the task and
// the instructions already, so just the failure (and the brief, if any).
export function retryPrompt(plan, task, feedback, brief = '') {
  return [
    `## Your change failed the test gate — fix it\nSame task (${task.id}); your code is still on disk. Fix what fails, run the gate yourself, and finish as before${plan.gate ? '' : ' (end with the GATE: line again)'}.`,
    brief && `## Orchestrator brief\n${brief}`,
    feedback,
  ].filter(Boolean).join('\n\n');
}

//   feedback: why the previous attempt at this task failed ('' on first attempt)
//   brief:    extra instructions from the orchestrator ('' without --orchestrator)
export function buildPrompt(plan, task, feedback = '', brief = '') {
  return [
    fillPrompt('worker.md', plan),
    `## Assigned task\n${taskSection(task)}`,
    !plan.gate && FIND_GATE,
    brief && `## Orchestrator brief\n${brief}`,
    feedback && `## Previous attempt failed — fix this\nThe code from that attempt is still on disk. Build on it.\n\n${feedback}`,
  ].filter(Boolean).join('\n\n');
}
