// The project's plan on disk: .pi-loop/plan.json (+ plan.md view), and ticking
// boxes in an imported source file.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { PLAN_FILE, PLAN_MD, SPEC_FILE, die } from './config.mjs';
import { completeTask, loadPlan, savePlan } from './plan.mjs';
import { say } from './say.mjs';

export function readPlan() {
  const plan = loadPlan(PLAN_FILE);
  if (!plan) die('No plan yet. Make one first:\n  pi-loop import FILE           (a markdown checklist)\n  pi-loop spec "<idea>"  then  pi-loop plan');
  return plan;
}

export const writePlan = (plan) => savePlan(PLAN_FILE, plan, PLAN_MD);

// The spec agents read: the imported file, else .pi-loop/spec.md.
export const specPath = (plan) => plan?.source ?? SPEC_FILE;

// Mark the task done, tick its box in the source file, save.
// Returns false if the box could not be found in the source (warns).
export function markDone(plan, task) {
  const src = task.raw != null && plan.source && existsSync(plan.source) ? readFileSync(plan.source, 'utf8') : null;
  const ticked = completeTask(plan, task, src);
  writePlan(plan);
  if (ticked) writeFileSync(plan.source, ticked);
  else if (src != null && !plan.tasks.some((t) => t.status === 'open' && t.raw === task.raw)) {
    say.dim(`could not find ${task.id}'s box in ${plan.source} (edited since import?) — tick it by hand`);
  }
}
