// What `pil dash` draws: the feature table, the event feed and the tmux status line.
// Pure functions of `pil list --json` entries and events, so tests need no tmux.
// No pil imports besides events.mjs (summary).

import { summary } from './events.mjs';

// ✎ needs you (spec, plan, ready to build), ▶ building, ⏸ stopped, ✔ done, · queued.
export const STAGE_SYMBOL = { spec: '✎', plan: '✎', ready: '✎', build: '▶', stopped: '⏸', done: '✔', queued: '·' };
const num = (work) => String(work).split('-')[0];
const slug = (work) => String(work).replace(/^\d+-/, '');

// "001✔ 002▶4/6 003⏸ 004✎ 005·": one feature each, progress while it builds.
export function statusLine(entries) {
  return entries.map((e) => `${num(e.work)}${STAGE_SYMBOL[e.stage] ?? '?'}${e.stage === 'build' ? `${e.tasks.done}/${e.tasks.total}` : ''}`).join(' ');
}

const fit = (s, n) => (s.length > n ? `${s.slice(0, Math.max(0, n - 1))}…` : s.padEnd(n));
const clock = (t) => { const d = new Date(t); return Number.isNaN(d.getTime()) ? '--:--' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

// One event for the feed: "10:42 002 loop 07 T4 PASS 41s".
export const eventLine = (e) => `${clock(e.t)} ${summary(e).replace(/^\[pil (\S+)\] /, '$1 ')}`;

// The feature table, one line per feature, cut to width:
//    #   feature          stage   tasks  last
//    002 csv-export       build   4/6  ▶ loop 07 T4 PASS 41s
export function dashTable(entries, width = 80) {
  const name = Math.min(24, Math.max(7, ...entries.map((e) => slug(e.work).length)));
  const head = ` ${'#'.padEnd(4)}${'feature'.padEnd(name + 1)}${'stage'.padEnd(8)}${'tasks'.padEnd(8)}last`;
  if (!entries.length) return [head.slice(0, width), ' (no features yet: pil new "<idea>")'].join('\n');
  const rows = entries.map((e) => {
    const tasks = e.tasks.total ? `${e.tasks.done}/${e.tasks.total}` : '-';
    const last = e.last ? summary(e.last).replace(/^\[pil \S+\] /, '') : '';
    return ` ${num(e.work).padEnd(4)}${fit(slug(e.work), name)} ${e.stage.padEnd(8)}${tasks.padEnd(5)}${STAGE_SYMBOL[e.stage] ?? '?'}  ${last}`;
  });
  return [head, ...rows].map((l) => (l.length > width ? `${l.slice(0, width - 1)}…` : l)).join('\n');
}

// The feed: every feature's events, oldest first, the last `rows` of them.
export function eventFeed(eventLists, rows = 20) {
  return eventLists.flat().sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0)).slice(-Math.max(1, rows)).map(eventLine);
}
