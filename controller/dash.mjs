// What `pil dash` draws: the feature table, the event feed and the tmux status line.
// Pure functions of `pil list --json` entries and events, so tests need no tmux.
// No pil imports besides events.mjs (summary).

import { summary } from './events.mjs';

// ✎ needs you (spec, plan, ready to build), ▶ building, ⏸ stopped, ✔ done, · queued.
export const STAGE_SYMBOL = { spec: '✎', plan: '✎', ready: '✎', build: '▶', stopped: '⏸', done: '✔', queued: '·' };
const num = (work) => String(work).split('-')[0];
const slug = (work) => String(work).replace(/^\d+-/, '');

const lastOf = (events, types) => [...events].reverse().find((e) => types.includes(e.type)) ?? null;

// Does the feature wait for the person, and for what? null while it builds or waits
// its turn. → { short, text }: short for the table and status bar, text for its pane.
//   events: the feature's events (default: the entry's last one)
export function attention(entry, events = entry.last ? [entry.last] : []) {
  if (entry.running || entry.stage === 'build' || entry.stage === 'queued') return null;
  const stage = lastOf(events, ['stage_start', 'stage_end']);
  if (stage?.type === 'stage_start' && stage.stage === 'spec') return { short: 'answer the spec', text: 'Answer the spec writer in the pane on the right →' };
  if (stage?.type === 'stage_start' && stage.stage === 'plan') return { short: 'shape the plan', text: 'Shape the plan with the planner on the right →, then exit it.' };
  switch (entry.stage) {
    case 'spec': return { short: 'say what to build', text: 'Tell the lead what to build (top left).' };
    case 'plan': return { short: 'plan it', text: 'The spec is written: ask the lead to plan it.' };
    case 'ready': return { short: 'say go', text: 'The plan is ready: tell the lead to build it.' };
    case 'stopped': {
      const stop = lastOf(events, ['stop']);
      return { short: `stopped${stop?.kind ? `: ${stop.kind}` : ''}`, text: `Stopped${stop?.kind ? ` (${stop.kind})` : ''}${stop?.why ? `: ${stop.why}` : ''}. Ask the lead how to get past it.` };
    }
    case 'done': return { short: 'merge?', text: 'All tasks done: tell the director to merge it.' };
    default: return null;
  }
}

// ANSI for the panes; tmux styles for the status bar.
const RED = (s) => `\x1b[1;97;41m${s}\x1b[0m`;
const YELLOW = (s) => `\x1b[1;33m${s}\x1b[0m`;
const TMUX_RED = (s) => `#[fg=white,bg=red,bold]${s}#[default]`;

// "001✔ 002▶4/6 003⏸ 004✎ 005·": one feature each, progress while it builds.
//   tmux: features that wait for the person in red, with what they wait for
export function statusLine(entries, { tmux = false } = {}) {
  return entries.map((e) => {
    const item = `${num(e.work)}${STAGE_SYMBOL[e.stage] ?? '?'}${e.stage === 'build' ? `${e.tasks.done}/${e.tasks.total}` : ''}`;
    const need = tmux && attention(e, e.events);
    return need ? TMUX_RED(` ${item} ${need.short} `) : item;
  }).join(' ');
}

const fit = (s, n) => (s.length > n ? `${s.slice(0, Math.max(0, n - 1))}…` : s.padEnd(n));
const clock = (t) => { const d = new Date(t); return Number.isNaN(d.getTime()) ? '--:--' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

// One event for the feed: "10:42 002 loop 07 T4 PASS 41s".
export const eventLine = (e) => `${clock(e.t)} ${summary(e).replace(/^\[pil (\S+)\] /, '$1 ')}`;

// The feature table, one line per feature, cut to width:
//    #   feature          stage   tasks  last
//    002 csv-export       build   4/6  ▶ loop 07 T4 PASS 41s
//   color: rows that wait for the person in bold yellow, "← you: <what>" at the end
export function dashTable(entries, width = 80, { color = false } = {}) {
  const name = Math.min(24, Math.max(7, ...entries.map((e) => slug(e.work).length)));
  const head = ` ${'#'.padEnd(4)}${'feature'.padEnd(name + 1)}${'stage'.padEnd(8)}${'tasks'.padEnd(8)}last`;
  if (!entries.length) return [head.slice(0, width), ' (no features yet: pil new "<idea>")'].join('\n');
  const rows = entries.map((e) => {
    const tasks = e.tasks.total ? `${e.tasks.done}/${e.tasks.total}` : '-';
    const need = attention(e, e.events);
    const last = need ? `← you: ${need.short}` : e.last ? summary(e.last).replace(/^\[pil \S+\] /, '') : '';
    const line = ` ${num(e.work).padEnd(4)}${fit(slug(e.work), name)} ${e.stage.padEnd(8)}${tasks.padEnd(5)}${STAGE_SYMBOL[e.stage] ?? '?'}  ${last}`;
    const cut = line.length > width ? `${line.slice(0, width - 1)}…` : line;
    return need && color ? YELLOW(cut) : cut;
  });
  const waiting = entries.filter((e) => attention(e, e.events)).length;
  const foot = waiting ? `\n ${waiting} waiting for you` : '';
  return [head.slice(0, width), ...rows].join('\n') + (color && waiting ? YELLOW(foot) : foot);
}

// The feed: every feature's events, oldest first, the last `rows` of them.
export function eventFeed(eventLists, rows = 20) {
  return eventLists.flat().sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0)).slice(-Math.max(1, rows)).map(eventLine);
}

// ── One feature: the status pane under its lead ─────────────────────
const ago = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
};
const STAGE_NOTE = { spec: 'no spec yet', plan: 'spec written, no plan yet', ready: 'planned, not building' };

// The task being built: a loop_start with no loop result after it, while the run is on.
const currentLoop = (entry, events) => {
  const e = lastOf(events, ['loop_start', 'loop']);
  return entry.running && e?.type === 'loop_start' ? e : null;
};

// What the feature is doing right now, from its events: the loop being worked, a
// stage open in its pane, or why it stopped.
export function nowLine(entry, events, now = Date.now()) {
  const loop = currentLoop(entry, events);
  if (loop) return `loop ${String(loop.n).padStart(2, '0')} · ${loop.task}${loop.attempt ? ` · attempt ${loop.attempt}` : ''} · ${ago(now - new Date(loop.t))}`;
  if (entry.running) return 'building';
  const stage = lastOf(events, ['stage_start', 'stage_end']);
  if (stage?.type === 'stage_start' && stage.stage !== 'run') return `${stage.stage} open in the pane on the right`;
  if (entry.stage === 'stopped') {
    const stop = lastOf(events, ['stop']);
    return `stopped: ${stop?.kind ?? '?'}${stop?.why ? `: ${stop.why}` : ''}`;
  }
  if (entry.stage === 'queued') return 'waiting for a free build slot';
  if (entry.stage === 'done') return 'all tasks done: ready to merge';
  return STAGE_NOTE[entry.stage] ?? entry.stage;
}

// Each task, one line: ✔ done, ▶ being built, ✋ manual, ✘ failed last time, · open.
export function taskLines(tasks, current = null) {
  return tasks.map((t) => {
    const mark = t.status === 'done' ? '✔' : t.id === current ? '▶' : t.kind === 'manual' ? '✋' : t.lastFailure ? '✘' : '·';
    return `${mark} ${t.id} ${String(t.desc ?? '').replace(/\s+/g, ' ')}`;
  });
}

// Keep `room` lines of the task list, with the task at `at` in view.
function windowed(lines, at, room) {
  if (lines.length <= room) return lines;
  const from = Math.min(Math.max(0, at - 1), lines.length - (room - 1));
  const body = lines.slice(from, from + room - 1);
  const after = lines.length - from - body.length;
  return [...(from ? [`  … ${from} above`] : []), ...body.slice(from ? 1 : 0), ...(after ? [`  … ${after} more`] : [])];
}

// The status pane: header, now, tasks, then the last events; cut to the pane's size.
//   entry: featureEntry; tasks: the plan's tasks; events: the feature's events
//   color: the "needs you" banner in red (ANSI)
export function featurePanel(entry, tasks, events, { width = 60, rows = 20, now = Date.now(), color = false } = {}) {
  const cutTo = (l) => (l.length > width ? `${l.slice(0, Math.max(0, width - 1))}…` : l);
  const loop = currentLoop(entry, events);
  const loops = events.filter((e) => e.type === 'loop');
  const passed = loops.filter((e) => e.status === 'PASS').length;
  const cost = loops.filter((e) => e.cost != null).reduce((sum, e) => sum + Number(e.cost), 0);
  const need = attention(entry, events);
  const head = [
    ...(need ? [`⚠ YOU: ${need.text}`] : []),
    `${num(entry.work)} ${slug(entry.work)}  ${STAGE_SYMBOL[entry.stage] ?? '?'} ${entry.stage}${entry.tasks.total ? `  ${entry.tasks.done}/${entry.tasks.total} tasks` : ''}`,
    `now: ${nowLine(entry, events, now)}`,
    `gate ${entry.gate ?? 'not known yet'}${loops.length ? `  ·  loops ${loops.length} (${passed} pass)` : ''}${cost ? `  ·  $${cost.toFixed(2)}` : ''}`,
  ];
  // The number is in the header: "10:42 loop 07 T4 PASS 41s".
  const recent = events.filter((e) => e.type !== 'loop_start').map((e) => eventLine(e).replace(/^(\S+) \S+ /, '$1 '));
  const at = Math.max(0, tasks.findIndex((t) => (loop ? t.id === loop.task : t.status !== 'done')));
  const taskRoom = Math.max(1, rows - head.length - 2 - Math.min(3, Math.max(1, recent.length)));
  const list = tasks.length ? windowed(taskLines(tasks, loop?.task), at, taskRoom) : ['(no plan yet)'];
  const eventRoom = Math.max(1, rows - head.length - 2 - list.length);
  const lines = [...head, '─ tasks', ...list, '─ events', ...(recent.length ? recent.slice(-eventRoom) : ['(none yet)'])];
  return lines.slice(0, rows).map(cutTo).map((l, i) => (need && color && i === 0 ? RED(l.padEnd(width)) : l)).join('\n');
}
