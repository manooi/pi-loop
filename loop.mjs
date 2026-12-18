#!/usr/bin/env node
// pi-loop v1 — run the pi agent once per task until TODO.md is done.
//
// Env knobs (e.g. `STEP=1 ./loop.mjs`):
//   MAX_ITERS=12     hard cap on iterations in this run
//   MAX_RETRIES=2    attempts per task before the loop gives up
//   MODEL=...        pi --model pattern (empty = pi's default model)
//   STEP=1           pause after every iteration (inspect, then Enter)
//   DRY_RUN=1        print the prompt for the next task, don't run pi
//
// Helpers live in controller/. Zero dependencies: only Node built-ins.

import { DRY_RUN, LOG_DIR, MAX_ITERS, MAX_RETRIES, STEP } from './controller/config.mjs';
import { say, waitForEnter } from './controller/say.mjs';
import { nextTask } from './controller/todo.mjs';
import { git, hasCommits } from './controller/shell.mjs';
import { initSummary, pastLoopCount, printSummary } from './controller/summary.mjs';
import { buildPrompt, printBanner, runIteration } from './controller/iteration.mjs';

// Run from the repo root, so relative paths always work.
process.chdir(import.meta.dirname);

// ── Setup ───────────────────────────────────────────────────────────
initSummary();
if (!hasCommits()) {
  // Baseline commit, so every loop afterwards is its own clean diff.
  git('add', '-A');
  git('commit', '-qm', 'loop 00: scaffold (spec, todo, prompt, controller)');
}

let iter = pastLoopCount();   // continue numbering from earlier runs
let lastId = null;            // task worked on in the previous loop
let retries = 0;              // consecutive attempts at that same task
let runs = 0;                 // loops done in THIS run

// ── Main loop ───────────────────────────────────────────────────────
while (true) {
  const task = nextTask();
  if (!task) { say.ok('All tasks done.'); break; }

  // Same task as last loop → last attempt failed → count a retry.
  retries = task.id === lastId ? retries + 1 : 0;
  lastId = task.id;

  if (retries >= MAX_RETRIES) {
    say.fail(`${task.id} failed ${MAX_RETRIES} times — stopping. See PROGRESS.md and ${LOG_DIR}/.`);
    break;
  }
  if (runs >= MAX_ITERS) {
    say.fail(`MAX_ITERS=${MAX_ITERS} reached — stopping.`);
    break;
  }

  iter++;
  runs++;
  const n = String(iter).padStart(2, '0');   // 1 → "01"
  const agentLog = `${LOG_DIR}/iter-${n}.log`;
  const prompt = buildPrompt(task);

  printBanner({ n, task, attempt: retries + 1, maxAttempts: MAX_RETRIES, agentLog });

  if (DRY_RUN) {
    console.log(`----- prompt -----\n${prompt}\n------------------`);
    break;
  }

  await runIteration({ n, task, prompt, agentLog });

  if (STEP) await waitForEnter();
}

printSummary();
