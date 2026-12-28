// Orchestrator: one agent session (pi or claude) that lives across loops, picks
// the next task and writes the worker's brief. Read-only tools only.
// The script still owns checks, commits and limits — this only advises.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { LOG_DIR, ORCH_AGENT, ORCH_COMPACT_ARGS, ORCH_MAX_CALLS, ORCH_MODEL, ORCH_SESSION, liveFile, saveOrchSession } from './config.mjs';
import { sessionLabel } from './agents.mjs';
import { splitTask, workableTasks } from './plan.mjs';
import { writePlan } from './store.mjs';
import { fillPrompt } from './prompt.mjs';
import { git, runAgent } from './shell.mjs';
import { say } from './say.mjs';

let calls = 0;      // calls to the current session (first one includes the instructions)
let generation = 1; // bumps when --orch-max-calls starts a fresh session
let session = ORCH_SESSION;
// Log numbering continues across runs of the same session (no overwrites).
let totalCalls = LOG_DIR && existsSync(LOG_DIR) ? readdirSync(LOG_DIR).filter((f) => f.startsWith(`${ORCH_SESSION}-`)).length : 0;

const MAX_FEEDBACK = 2000;   // chars of failure detail per report — keeps the session small

// The message sent this call: instructions (first call of this run) + report + open tasks.
// Only tasks before the next manual one are offered: the loop stops at manual tasks.
export function orchestratorMessage(plan, report) {
  const tag = (t) => (t.tests === 'red-ok' ? ' (red-ok: tests expected to fail)' : '');
  const open = workableTasks(plan).map((t) => `- ${t.id}: ${t.desc}${tag(t)}`).join('\n');
  return [
    calls === 0 && fillPrompt('orchestrator.md', plan),
    `## Report\n${report}`,
    `## Open tasks\n${open}`,
    'Answer now. Last line: DECISION: {json}',
  ].filter(Boolean).join('\n\n');
}

// Short summary of a finished loop, sent to the orchestrator next call.
export function loopReport(n, task, result) {
  const files = git('show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean);
  const lines = [
    `Loop ${n}: ${task.id} ${result.status}${result.reason ? ` (${result.reason})` : ''}.`,
    `Commit ${git('rev-parse', '--short', 'HEAD')}. Files: ${files.join(', ') || 'none'}.`,
  ];
  if (result.status === 'FAIL') lines.push(`Failure detail:\n${result.feedback.slice(0, MAX_FEEDBACK)}`);
  return lines.join('\n');
}

// Last "DECISION: {...}" line → object, or null if missing / not valid JSON.
function parseDecision(output) {
  const line = [...output.matchAll(/^DECISION:\s*(\{.*\})\s*$/gm)].at(-1);
  if (!line) return null;
  try { return JSON.parse(line[1]); } catch { return null; }
}

// Ask the orchestrator what to do. Always returns one of:
//   { action: 'work', task, brief }
//   { action: 'split', report }      (plan already changed; ask again)
//   { action: 'stop', why }
// Anything unusable falls back to the next open task.
export async function decide(plan, report) {
  // Backstop for context size: start over in a fresh session. State lives on disk.
  if (ORCH_MAX_CALLS && calls >= ORCH_MAX_CALLS) {
    generation++;
    session = `${ORCH_SESSION}-r${generation}`;
    calls = 0;
    say.dim(`orchestrator: ${ORCH_MAX_CALLS} calls reached, fresh session ${session}`);
    report = `Fresh session (the previous one reached its call limit). The plan and git hold the history.\n${report}`;
  }
  const message = orchestratorMessage(plan, report);
  saveOrchSession(session);   // next run resumes this session
  calls++;
  totalCalls++;
  const logFile = `${LOG_DIR}/${ORCH_SESSION}-${String(totalCalls).padStart(2, '0')}.log`;
  console.log();
  say.dim(`orchestrator (${sessionLabel(ORCH_AGENT, session)}) log: ${logFile}`);

  const code = await runAgent(message, logFile, {
    agent: ORCH_AGENT,
    model: ORCH_MODEL,
    session,
    readOnly: true,
    piArgs: ORCH_COMPACT_ARGS,
    live: { file: liveFile('orchestrator'), title: `orchestrator · call ${totalCalls}` },
  });
  const d = code === 0 ? parseDecision(readFileSync(logFile, 'utf8')) : null;

  const fallback = (why) => {
    say.fail(`orchestrator: ${why} — using next open task`);
    return { action: 'work', task: workableTasks(plan)[0], brief: '' };
  };

  if (code !== 0) return fallback(`${ORCH_AGENT} exit ${code}`);
  if (!d) return fallback('no valid DECISION line');

  if (d.action === 'stop') return { action: 'stop', why: String(d.why ?? 'no reason given') };

  const task = workableTasks(plan).find((t) => t.id === d.task);
  if (!task) return fallback(`"${d.task}" is not an open task`);

  if (d.action === 'split') {
    const parts = Array.isArray(d.into) ? d.into.map(String).filter((p) => p.trim()) : [];
    if (parts.length < 2) return fallback('split needs at least 2 parts');
    const ids = splitTask(plan, task.id, parts);
    writePlan(plan);
    say.dim(`orchestrator split ${task.id} → ${ids.join(', ')}`);
    return { action: 'split', report: `Split ${task.id} into ${ids.join(', ')} in the plan.` };
  }

  if (d.action === 'work') return { action: 'work', task, brief: String(d.brief ?? '') };
  return fallback(`unknown action "${d.action}"`);
}
