// Build the coder prompt: PROMPT.md + project context + task + brief + retry feedback.

import { readFileSync } from 'node:fs';
import { CONTEXT, PROMPT, contextExists } from './config.mjs';

// Project notes (--context file) — lets each fresh agent skip re-exploring a big repo.
export function contextSection() {
  if (!contextExists()) return '';
  return `## Project context (from ${CONTEXT})\n${readFileSync(CONTEXT, 'utf8').trimEnd()}`;
}

//   feedback: why the previous attempt at this task failed ('' on first attempt)
//   brief:    extra instructions from the orchestrator ('' without --orchestrator)
export function buildPrompt(task, feedback = '', brief = '') {
  return [
    readFileSync(PROMPT, 'utf8').trimEnd(),
    contextSection(),
    `## Assigned task\n${task.id}: ${task.desc}`,
    brief && `## Orchestrator brief\n${brief}`,
    feedback && `## Previous attempt failed — fix this\nThe code from that attempt is still on disk. Build on it.\n\n${feedback}`,
  ].filter(Boolean).join('\n\n');
}
