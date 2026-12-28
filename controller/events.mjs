// What happened in a work folder, one JSON line each: logs/events.jsonl.
//   { "t": ISO time, "work": "NNN-slug", "type": ..., ...data }
// Types: stage_start { stage }, stage_end { stage, code }, spec_saved { path },
// plan_saved { tasks, open, gate }, loop_start { n, task, attempt }, loop { n, task, status, reason, secs, cost },
// stop { kind: done|manual|retries|max-iters|orchestrator|error|dirty|interrupted, why },
// queued {}, say { from, text }, docs_saved { files }, shipped { style, commits, tag } (pil merge / pil ship).
// With PIL_NOTIFY_PANES (tmux pane ids, comma-separated) each event is also typed
// into those panes as one line (summary). PIL_NOTIFY_DIRECTOR panes get only the
// events a director acts on (DIRECTOR_TYPES): the lead hears every loop, the
// director only that a stage ended or something was saved. Writing events never fails pil: errors
// are ignored. No pil imports: config.mjs points emit() at the current folder.

import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const eventsFile = (workDir) => join(workDir, 'logs', 'events.jsonl');

let target = null;   // { workDir, work }: where emit() writes
export function setEventTarget(workDir, work) { target = workDir ? { workDir, work } : null; }

// Append an event to the current work folder (and notify panes). Returns the event, or null.
export function emit(type, data = {}, to = target) {
  if (!to?.workDir) return null;
  const event = { t: new Date().toISOString(), work: to.work, type, ...data };
  try {
    mkdirSync(join(to.workDir, 'logs'), { recursive: true });
    appendFileSync(eventsFile(to.workDir), JSON.stringify(event) + '\n');
  } catch { /* events are a view: never stop pil for them */ }
  for (const pane of notifyTargets(event)) notify(pane, summary(event));
  return event;
}

export const DIRECTOR_TYPES = ['stage_end', 'stop', 'plan_saved', 'spec_saved', 'docs_saved'];
// Only for the files and the status pane: typed into no one (a lead would answer every loop twice).
export const QUIET_TYPES = ['loop_start'];
const paneList = (v) => (v ?? '').split(',').map((p) => p.trim()).filter(Boolean);

// The panes an event is typed into: PIL_NOTIFY_PANES all, PIL_NOTIFY_DIRECTOR only DIRECTOR_TYPES.
export function notifyTargets(event, env = process.env) {
  if (QUIET_TYPES.includes(event.type)) return [];
  const panes = paneList(env.PIL_NOTIFY_PANES);
  if (DIRECTOR_TYPES.includes(event.type)) panes.push(...paneList(env.PIL_NOTIFY_DIRECTOR));
  return [...new Set(panes)];
}

// Type text into a tmux pane, then Enter. PIL_TMUX_SOCKET picks the server. Errors ignored.
export function notify(pane, text) {
  const socket = process.env.PIL_TMUX_SOCKET ? ['-L', process.env.PIL_TMUX_SOCKET] : [];
  try {
    spawnSync('tmux', [...socket, 'send-keys', '-t', pane, '-l', text], { stdio: 'ignore', timeout: 5000 });
    spawnSync('tmux', [...socket, 'send-keys', '-t', pane, 'Enter'], { stdio: 'ignore', timeout: 5000 });
  } catch { /* no tmux, or the pane is gone */ }
}

// Events of a work folder, oldest first. since: only those after it (ISO time or Date).
export function readEvents(workDir, { since } = {}) {
  const file = eventsFile(workDir);
  if (!existsSync(file)) return [];
  const after = since ? new Date(since).toISOString() : null;
  const events = [];
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { return []; }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (!after || e.t > after) events.push(e);
    } catch { /* a torn line: skip it */ }
  }
  return events;
}

const cut = (s, n = 120) => { const one = String(s ?? '').replace(/\s+/g, ' ').trim(); return one.length > n ? `${one.slice(0, n - 1)}…` : one; };

// One line for a person or an agent: "[pil 002] loop 07 T4 PASS 41s".
export function summary(e) {
  const num = String(e.work ?? '').split('-')[0] || '?';
  const head = `[pil ${num}]`;
  switch (e.type) {
    case 'stage_start': return `${head} ${e.stage} started`;
    case 'stage_end': return `${head} ${e.stage} ended${e.code ? ` (exit ${e.code})` : ''}`;
    case 'spec_saved': return `${head} spec saved: ${e.path}`;
    case 'plan_saved': return `${head} plan saved: ${e.tasks} tasks, ${e.open} open, gate: ${e.gate ?? 'not known yet'}`;
    case 'loop_start': return `${head} loop ${String(e.n).padStart(2, '0')} ${e.task} started${e.attempt ? ` (attempt ${e.attempt})` : ''}`;
    case 'loop': {
      const n = String(e.n).padStart(2, '0');
      const cost = e.cost != null ? ` $${Number(e.cost).toFixed(2)}` : '';
      return `${head} loop ${n} ${e.task} ${e.status}${e.status !== 'PASS' && e.reason ? ` (${cut(e.reason, 60)})` : ''} ${e.secs}s${cost}`;
    }
    case 'stop': return `${head} stop: ${e.kind}${e.why ? `: ${cut(e.why)}` : ''}`;
    case 'queued': return `${head} queued`;
    case 'say': return `${head} ${e.from}: ${cut(e.text)}`;
    case 'docs_saved': return `${head} docs saved: ${(e.files ?? []).join(', ') || 'none'}`;
    case 'shipped': return `${head} shipped: ${e.style}${e.style === 'raw' ? '' : `, ${e.commits} commit(s), loop commits in ${e.tag}`}`;
    default: return `${head} ${e.type}`;
  }
}
