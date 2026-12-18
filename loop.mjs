#!/usr/bin/env node
// pi-loop — run the pi agent once per task until TODO.md is done.
// Each task: coder → tests → independent reviewer → commit. Failures retry
// with the reason fed back; after --max-retries failures, stop for a human.
// With --orchestrator, a long-lived agent picks each task and writes the brief.
//
// Options: ./loop.mjs --help
// Helpers live in controller/. Zero dependencies: only Node built-ins.

import { DRY_RUN, LOG_DIR, MAX_ITERS, MAX_RETRIES, ORCHESTRATOR, STEP } from './controller/config.mjs';
import { say, waitForEnter } from './controller/say.mjs';
import { nextTask } from './controller/todo.mjs';
import { git, hasCommits } from './controller/shell.mjs';
import { initSummary, pastLoopCount, printSummary } from './controller/summary.mjs';
import { buildPrompt } from './controller/prompt.mjs';
import { printBanner, runIteration } from './controller/iteration.mjs';
import { decide, loopReport, orchestratorMessage } from './controller/orchestrator.mjs';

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
let baseRef = null;           // commit before this task's first attempt (reviewer diffs from here)
let feedback = '';            // why the last attempt failed → told to the next attempt
let report = 'Start of run. No loops yet in this run.';   // what the orchestrator hears next

// ── Main loop ───────────────────────────────────────────────────────
while (true) {
  if (!nextTask()) { say.ok('All tasks done.'); break; }

  if (runs >= MAX_ITERS) {
    say.fail(`--max-iters ${MAX_ITERS} reached — stopping.`);
    break;
  }

  // Pick the task: orchestrator decides, or simply the first unchecked one.
  let task = nextTask();
  let brief = '';
  if (ORCHESTRATOR) {
    if (DRY_RUN) {
      console.log(`----- orchestrator message -----\n${orchestratorMessage(report)}\n--------------------------------`);
      break;
    }
    const d = await decide(report);
    if (d.action === 'stop') { say.fail(`orchestrator stopped the loop: ${d.why}`); break; }
    if (d.action === 'split') { runs++; report = d.report; continue; }   // a split counts toward --max-iters
    ({ task, brief } = d);
  }

  if (task.id === lastId) {
    retries++;                // same task again → last attempt failed
  } else {
    retries = 0;              // new task → fresh start
    lastId = task.id;
    baseRef = git('rev-parse', 'HEAD');
    feedback = '';
  }

  if (retries >= MAX_RETRIES) {
    say.fail(`${task.id} failed ${MAX_RETRIES} times — stopping. See ${LOG_DIR}/ (last failure below).`);
    console.log(feedback);
    break;
  }

  iter++;
  runs++;
  const n = String(iter).padStart(2, '0');   // 1 → "01"
  const agentLog = `${LOG_DIR}/iter-${n}.log`;
  const prompt = buildPrompt(task, feedback, brief);

  printBanner({ n, task, attempt: retries + 1, maxAttempts: MAX_RETRIES, agentLog });

  if (DRY_RUN) {
    console.log(`----- prompt -----\n${prompt}\n------------------`);
    break;
  }

  const result = await runIteration({ n, task, prompt, agentLog, baseRef });
  feedback = result.feedback;
  if (ORCHESTRATOR) report = loopReport(n, task, result);

  if (STEP) await waitForEnter();
}

printSummary();
