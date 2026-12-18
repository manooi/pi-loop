// Orchestrator: one pi session that lives across loops (--session-id), picks
// the next task and writes the worker's brief. Read-only tools only.
// The script still owns checks, commits and limits — this only advises.

import { readFileSync } from 'node:fs';
import { LOG_DIR, ORCH_COMPACT_ARGS, ORCH_MAX_CALLS, ORCH_MODEL, ORCH_PROMPT, ORCH_SESSION, READ_ONLY_PI_ARGS } from './config.mjs';
import { findOpenTask, nextTask, openTasks, splitTask } from './todo.mjs';
import { git, runPi } from './shell.mjs';
import { say } from './say.mjs';

let calls = 0;      // calls to the current session (first one includes the instructions)
let generation = 1; // bumps when --orch-max-calls starts a fresh session
let session = ORCH_SESSION;
let totalCalls = 0;

const MAX_FEEDBACK = 2000;   // chars of failure detail per report — keeps the session small

// The message sent this call: instructions (first call only) + report + open tasks.
export function orchestratorMessage(report) {
  const open = openTasks().map((t) => `- ${t.id}: ${t.desc}`).join('\n');
  return [
    calls === 0 && readFileSync(ORCH_PROMPT, 'utf8').trimEnd(),
    `## Report\n${report}`,
    `## Open tasks\n${open}`,
    'Answer now. Last line: DECISION: {json}',
  ].filter(Boolean).join('\n\n');
}

// Short summary of a finished loop, sent to the orchestrator next call.
export function loopReport(n, task, result) {
  const files = git('show', '--name-only', '--format=', 'HEAD').split('\n')
    .filter((f) => f && !f.startsWith(`${LOG_DIR}/`));   // code files only, not loop logs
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
//   { action: 'split', report }      (TODO.md already changed; ask again)
//   { action: 'stop', why }
// Anything unusable falls back to the next unchecked task.
export async function decide(report) {
  // Backstop for context size: start over in a fresh session. State lives on disk.
  if (ORCH_MAX_CALLS && calls >= ORCH_MAX_CALLS) {
    generation++;
    session = `${ORCH_SESSION}-r${generation}`;
    calls = 0;
    say.dim(`orchestrator: ${ORCH_MAX_CALLS} calls reached, fresh session ${session}`);
    report = `Fresh session (the previous one reached its call limit). TODO.md and git hold the history.\n${report}`;
  }
  const message = orchestratorMessage(report);
  calls++;
  totalCalls++;
  const logFile = `${LOG_DIR}/${ORCH_SESSION}-${String(totalCalls).padStart(2, '0')}.log`;
  console.log();
  say.dim(`orchestrator (${session}) log: ${logFile}`);

  const code = await runPi(message, logFile, {
    model: ORCH_MODEL,
    session,
    extra: [...READ_ONLY_PI_ARGS, ...ORCH_COMPACT_ARGS],
  });
  const d = code === 0 ? parseDecision(readFileSync(logFile, 'utf8')) : null;

  const fallback = (why) => {
    say.fail(`orchestrator: ${why} — using next unchecked task`);
    return { action: 'work', task: nextTask(), brief: '' };
  };

  if (code !== 0) return fallback(`pi exit ${code}`);
  if (!d) return fallback('no valid DECISION line');

  if (d.action === 'stop') return { action: 'stop', why: String(d.why ?? 'no reason given') };

  const task = findOpenTask(d.task);
  if (!task) return fallback(`"${d.task}" is not an open task`);

  if (d.action === 'split') {
    const parts = Array.isArray(d.into) ? d.into.map(String).filter((p) => p.trim()) : [];
    if (parts.length < 2) return fallback('split needs at least 2 parts');
    const ids = splitTask(task.id, parts);
    say.dim(`orchestrator split ${task.id} → ${ids.join(', ')}`);
    return { action: 'split', report: `Split ${task.id} into ${ids.join(', ')} in TODO.md.` };
  }

  if (d.action === 'work') return { action: 'work', task, brief: String(d.brief ?? '') };
  return fallback(`unknown action "${d.action}"`);
}
