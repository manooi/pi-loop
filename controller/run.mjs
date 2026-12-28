// `pil run`: build the open tasks, one per loop, until done or stopped.
// Each task: coder → tests → independent reviewer → commit. Failures retry
// with the reason fed back; after --max-retries failures, stop for a human.
// With --orchestrator, a long-lived agent picks each task and writes the brief.

import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { ALLOW_DIRTY, CALLER_CWD, DRY_RUN, LIVE_ROLES, LOG_DIR, MAX_ITERS, MAX_RETRIES, ORCHESTRATOR, RESUME_RETRIES, REVIEW, ROOT, STATE, STEP, TMUX, WORK, WORK_DIR, die, gitignoreChangeIsOurs, liveFile } from './config.mjs';
import { say, waitForEnter } from './say.mjs';
import { workableTasks, openTasks } from './plan.mjs';
import { readPlan, writePlan } from './store.mjs';
import { dirtyFiles, echoAgents, git, hasCommits, statusPath } from './shell.mjs';
import { IN_PANES, haveTmux, openSession, sessionName, splitHere } from './tmux.mjs';
import { initSummary, pastLoopCount, printSummary } from './summary.mjs';
import { buildPrompt, retryPrompt } from './prompt.mjs';
import { printBanner, runIteration } from './iteration.mjs';
import { decide, loopReport, orchestratorMessage } from './orchestrator.mjs';
import { emit } from './events.mjs';
import { takeLock } from './lock.mjs';
import { startNextQueued } from './director.mjs';

// Why the loop can't go on, or null.
function stopReason(plan) {
  const open = openTasks(plan);
  if (open.length === 0) return { done: true, kind: 'done', msg: 'All tasks done.' };
  if (workableTasks(plan).length === 0) {
    const t = open[0];   // first open task is manual
    return { kind: 'manual', why: `${t.id} is a manual task: ${t.desc}`, msg: `${t.id} is a manual task: ${t.desc}\nDo it, then run: pil mark ${t.id} done (or change the plan: pil plan adjust)` };
  }
  return null;
}

// One run per work folder: logs/run.lock, released on exit, Ctrl-C and crash. Then,
// in the project's tmux session (pil up), a queued feature may take its place.
// Ctrl-C / kill also end the run in the events (a stop the loop didn't choose).
function lockRun() {
  const lock = takeLock(WORK_DIR, process.argv.slice(1).join(' '));
  if (lock.held) die(`pil is already running in this folder (pid ${lock.held.pid} since ${lock.held.started}).`);
  if (lock.stale) say.dim(`took over the lock of an earlier run that is gone (pid ${lock.stale.pid ?? '?'}${lock.stale.started ? ` since ${lock.stale.started}` : ''})`);
  process.on('exit', () => { lock.release(); startNextQueued(); });
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
    process.once(signal, () => {
      emit('stop', { kind: 'interrupted', why: signal });
      emit('stage_end', { stage: 'run', code });
      process.exit(code);   // 'exit' releases the lock
    });
  }
}

// A stop the loop chose: in the events too (kind: done|manual|retries|max-iters|orchestrator|error|dirty).
const stopped = (kind, why) => emit('stop', { kind, why: why ?? '' });

// Worker session id, e.g. w001-l07-20261219T101500: pi keeps it (the user pil runs
// as, under ~/.pi/agent/sessions/), so you can open it to see what the worker did.
const workerSession = (n) => `w${WORK.slice(0, WORK.indexOf('-'))}-l${n}-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}`;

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
    stopped('dirty', `uncommitted changes: ${dirty.map(statusPath).slice(0, 5).join(', ')}${dirty.length > 5 ? ', …' : ''}`);
    process.exitCode = 1;
    return;
  }
  if (!hasCommits()) git('commit', '-q', '--allow-empty', '-m', 'loop 00: start');   // something to diff against

  // Each run starts the agents' live files empty (the pil in a --tmux layout is
  // the same run: its panes already show them).
  if (!IN_PANES && !DRY_RUN) {
    mkdirSync(LOG_DIR, { recursive: true });
    for (const role of LIVE_ROLES) writeFileSync(liveFile(role), '');
  }
  if (TMUX && !IN_PANES && !DRY_RUN) {
    if (!haveTmux()) die('--tmux needs tmux on the PATH (macOS: brew install tmux).');
    const roles = LIVE_ROLES.filter((r) => (r === 'orchestrator' ? ORCHESTRATOR : r === 'reviewer' ? REVIEW : true));
    const layout = { name: sessionName(basename(ROOT), WORK), roles, fileOf: (r) => join(ROOT, liveFile(r)), cwd: ROOT };
    if (!process.env.TMUX) {
      // pil runs again inside tmux, from the folder it was started in.
      openSession({ ...layout, cwd: CALLER_CWD, node: process.execPath, script: process.argv[1], args: process.argv.slice(2), log: say.dim });
      return;
    }
    splitHere(layout);
    echoAgents(false);
    say.dim(`agents: in the panes on the right (${roles.join(', ')})`);
  }
  // After the tmux hand-off: the pil inside tmux is the run. A dry run changes nothing.
  if (!DRY_RUN) { lockRun(); emit('stage_start', { stage: 'run' }); }

  say.dim(`work: ${WORK_DIR}/`);
  say.dim(plan.gate ? `test gate: ${plan.gate}` : 'test gate: not known yet; the next worker finds it, the reviewer checks it');
  let iter = pastLoopCount();   // continue numbering from earlier runs (of this work folder)
  let lastId = null;            // task worked on in the previous loop
  let retries = 0;              // consecutive attempts at that same task (this run)
  let runs = 0;                 // loops done in THIS run
  let feedback = '';            // why the last attempt failed → told to the next attempt
  let last = null;              // the last attempt's { session, kind }, to maybe continue it
  let report = 'Start of run. No loops yet in this run.';   // what the orchestrator hears next

  while (true) {
    const stop = stopReason(plan);
    if (stop) { (stop.done ? say.ok : say.fail)(stop.msg); stopped(stop.kind, stop.why); break; }

    if (runs >= MAX_ITERS) { say.fail(`--max-iters ${MAX_ITERS} reached — stopping.`); stopped('max-iters', `${MAX_ITERS} loops this run`); break; }

    // Pick the task: orchestrator decides, or simply the first open one.
    let task = workableTasks(plan)[0];
    let brief = '';
    if (ORCHESTRATOR) {
      if (DRY_RUN) {
        console.log(`----- orchestrator message -----\n${orchestratorMessage(plan, report)}\n--------------------------------`);
        break;   // dry run: no events
      }
      const d = await decide(plan, report);
      if (d.action === 'stop') { say.fail(`orchestrator stopped the loop: ${d.why}`); say.dim('To change the plan: pil plan adjust'); stopped('orchestrator', d.why); break; }
      if (d.action === 'split') { runs++; report = d.report; continue; }   // a split counts toward --max-iters
      ({ task, brief } = d);
    }

    if (task.id === lastId) {
      retries++;                       // same task again → last attempt failed
    } else {
      retries = 0;                     // new task (or a restart) → fresh count
      lastId = task.id;
      feedback = task.lastFailure ?? '';   // a restart still gets the last failure
      last = null;
      if (!task.base && !DRY_RUN) { task.base = git('rev-parse', 'HEAD'); writePlan(plan); }
    }

    if (retries >= MAX_RETRIES) {
      say.fail(`${task.id} failed ${MAX_RETRIES} times — stopping. See ${LOG_DIR}/ (last failure below).`);
      console.log(feedback);
      say.dim('Fix it by hand and run pil again, or change the plan: pil plan adjust');
      stopped('retries', `${task.id} failed ${MAX_RETRIES} times`);
      break;
    }

    iter++;
    runs++;
    const n = String(iter).padStart(2, '0');   // 1 → "01"
    const agentLog = `${LOG_DIR}/iter-${n}.log`;
    // First retry after failed tests: continue that worker's session (it knows what it
    // read and tried). Review rejections and later retries get a fresh worker.
    const resumed = Boolean(RESUME_RETRIES && retries === 1 && last?.kind === 'tests');
    const session = resumed ? last.session : workerSession(n);
    const prompt = resumed ? retryPrompt(plan, task, feedback, brief) : buildPrompt(plan, task, feedback, brief);

    printBanner({ n, task, attempt: retries + 1, maxAttempts: MAX_RETRIES, agentLog, session, resumed });

    if (DRY_RUN) { console.log(`----- prompt -----\n${prompt}\n------------------`); break; }   // dry run: no events
    emit('loop_start', { n: iter, task: task.id, attempt: `${retries + 1}/${MAX_RETRIES}` });   // the status pane's "now"

    const result = await runIteration({ n, plan, task, prompt, agentLog, session, attempt: `${retries + 1}/${MAX_RETRIES}` });
    if (result.status === 'ERROR') { process.exitCode = 1; stopped('error', `pil failed after the worker ran on ${task.id}`); break; }   // pil's own failure: it printed what to do
    feedback = result.feedback;
    last = { session, kind: result.kind };
    if (ORCHESTRATOR) report = loopReport(n, task, result);

    if (STEP) await waitForEnter();
  }

  if (!DRY_RUN) emit('stage_end', { stage: 'run', code: process.exitCode ?? 0 });
  printSummary();
}
