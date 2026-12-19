// `pil run`: build the open tasks, one per loop, until done or stopped.
// Each task: coder → tests → independent reviewer → commit. Failures retry
// with the reason fed back; after --max-retries failures, stop for a human.
// With --orchestrator, a long-lived agent picks each task and writes the brief.

import { ALLOW_DIRTY, DRY_RUN, LOG_DIR, MAX_ITERS, MAX_RETRIES, ORCHESTRATOR, STATE, STEP, WORK_DIR, gitignoreChangeIsOurs } from './config.mjs';
import { say, waitForEnter } from './say.mjs';
import { workableTasks, openTasks } from './plan.mjs';
import { readPlan, writePlan } from './store.mjs';
import { dirtyFiles, git, hasCommits, statusPath } from './shell.mjs';
import { initSummary, pastLoopCount, printSummary } from './summary.mjs';
import { buildPrompt } from './prompt.mjs';
import { printBanner, runIteration } from './iteration.mjs';
import { decide, loopReport, orchestratorMessage } from './orchestrator.mjs';

// Why the loop can't go on, or null.
function stopReason(plan) {
  const open = openTasks(plan);
  if (open.length === 0) return { done: true, msg: 'All tasks done.' };
  if (workableTasks(plan).length === 0) {
    const t = open[0];   // first open task is manual
    return { msg: `${t.id} is a manual task: ${t.desc}\nDo it, then run: pil mark ${t.id} done (or change the plan: pil plan adjust)` };
  }
  return null;
}

export async function run() {
  const plan = readPlan();
  initSummary();

  // The first loop commits with `git add -A`: don't sweep the user's own edits into it.
  // pil's own files are fine (spec, plan, notes: they belong in that commit), and so is
  // the plan's source file and the .gitignore lines pil adds.
  const ours = (path) => path.startsWith(`${STATE}/`) || path === plan.source
    || (path === '.gitignore' && gitignoreChangeIsOurs());
  const dirty = dirtyFiles().filter((l) => !ours(statusPath(l)));
  if (dirty.length && !ALLOW_DIRTY && !DRY_RUN) {
    say.fail('Uncommitted changes — commit or stash them first (or pass --allow-dirty):');
    console.log(dirty.map((l) => `  ${l}`).join('\n'));
    process.exitCode = 1;
    return;
  }
  if (!hasCommits()) git('commit', '-q', '--allow-empty', '-m', 'loop 00: start');   // something to diff against

  say.dim(`work: ${WORK_DIR}/`);
  say.dim(plan.gate ? `test gate: ${plan.gate}` : 'test gate: not known yet; the next worker finds it, the reviewer checks it');
  let iter = pastLoopCount();   // continue numbering from earlier runs (of this work folder)
  let lastId = null;            // task worked on in the previous loop
  let retries = 0;              // consecutive attempts at that same task (this run)
  let runs = 0;                 // loops done in THIS run
  let feedback = '';            // why the last attempt failed → told to the next attempt
  let report = 'Start of run. No loops yet in this run.';   // what the orchestrator hears next

  while (true) {
    const stop = stopReason(plan);
    if (stop) { (stop.done ? say.ok : say.fail)(stop.msg); break; }

    if (runs >= MAX_ITERS) { say.fail(`--max-iters ${MAX_ITERS} reached — stopping.`); break; }

    // Pick the task: orchestrator decides, or simply the first open one.
    let task = workableTasks(plan)[0];
    let brief = '';
    if (ORCHESTRATOR) {
      if (DRY_RUN) {
        console.log(`----- orchestrator message -----\n${orchestratorMessage(plan, report)}\n--------------------------------`);
        break;
      }
      const d = await decide(plan, report);
      if (d.action === 'stop') { say.fail(`orchestrator stopped the loop: ${d.why}`); say.dim('To change the plan: pil plan adjust'); break; }
      if (d.action === 'split') { runs++; report = d.report; continue; }   // a split counts toward --max-iters
      ({ task, brief } = d);
    }

    if (task.id === lastId) {
      retries++;                       // same task again → last attempt failed
    } else {
      retries = 0;                     // new task (or a restart) → fresh count
      lastId = task.id;
      feedback = task.lastFailure ?? '';   // a restart still gets the last failure
      if (!task.base && !DRY_RUN) { task.base = git('rev-parse', 'HEAD'); writePlan(plan); }
    }

    if (retries >= MAX_RETRIES) {
      say.fail(`${task.id} failed ${MAX_RETRIES} times — stopping. See ${LOG_DIR}/ (last failure below).`);
      console.log(feedback);
      say.dim('Fix it by hand and run pil again, or change the plan: pil plan adjust');
      break;
    }

    iter++;
    runs++;
    const n = String(iter).padStart(2, '0');   // 1 → "01"
    const agentLog = `${LOG_DIR}/iter-${n}.log`;
    const prompt = buildPrompt(plan, task, feedback, brief);

    printBanner({ n, task, attempt: retries + 1, maxAttempts: MAX_RETRIES, agentLog });

    if (DRY_RUN) { console.log(`----- prompt -----\n${prompt}\n------------------`); break; }

    const result = await runIteration({ n, plan, task, prompt, agentLog });
    if (result.status === 'ERROR') { process.exitCode = 1; break; }   // pil's own failure: it printed what to do
    feedback = result.feedback;
    if (ORCHESTRATOR) report = loopReport(n, task, result);

    if (STEP) await waitForEnter();
  }

  printSummary();
}
