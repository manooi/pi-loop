import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attention, dashTable, eventFeed, eventLine, featurePanel, nowLine, statusLine } from './dash.mjs';

const entry = (work, stage, done, total, last = null) => ({ work, stage, tasks: { done, total }, last });

test('status line: a symbol per feature, progress while it builds', () => {
  const all = [entry('001-mcp', 'done', 4, 4), entry('002-csv', 'build', 4, 6), entry('003-pdf', 'stopped', 1, 5),
    entry('004-x', 'spec', 0, 0), entry('005-y', 'queued', 0, 3), entry('006-z', 'ready', 0, 2), entry('007-w', 'plan', 0, 0)];
  assert.equal(statusLine(all), '001✔ 002▶4/6 003⏸ 004✎ 005· 006✎ 007✎');
  assert.equal(statusLine([]), '');
});

test('event lines: local time, number, summary; the feed merges features, newest last', () => {
  const t = (h, m) => new Date(2026, 11, 28, h, m).toISOString();
  const loop = { t: t(10, 42), work: '002-csv', type: 'loop', n: 7, task: 'T4', status: 'PASS', reason: '', secs: 41 };
  assert.equal(eventLine(loop), '10:42 002 loop 07 T4 PASS 41s');
  const stop = { t: t(10, 40), work: '003-pdf', type: 'stop', kind: 'manual', why: 'T2' };
  const old = { t: t(9, 0), work: '003-pdf', type: 'stage_start', stage: 'run' };
  assert.deepEqual(eventFeed([[loop], [old, stop]], 2), ['10:40 003 stop: manual: T2', '10:42 002 loop 07 T4 PASS 41s']);
});

test('table: a row per feature, cut to the width', () => {
  const text = dashTable([entry('001-mcp-settings', 'done', 4, 4), entry('002-csv-export', 'build', 4, 6, { work: '002-csv-export', type: 'loop', n: 7, task: 'T4', status: 'PASS', secs: 41 })], 80);
  const lines = text.split('\n');
  assert.match(lines[0], /^ #\s+feature\s+stage\s+tasks\s+last$/);
  assert.match(lines[1], /^ 001 mcp-settings\s+done\s+4\/4  ✔/);
  assert.match(lines[2], /^ 002 csv-export\s+build\s+4\/6  ▶  loop 07 T4 PASS 41s$/);
  assert.ok(dashTable([entry('001-a', 'spec', 0, 0)], 20).split('\n').every((l) => l.length <= 20));
  assert.match(dashTable([]), /no features yet/);
});

// ── the feature's status pane ───────────────────────────────────────
const T0 = '2026-12-28T10:00:00.000Z';
const at = (min, sec = 0) => new Date(Date.parse(T0) + (min * 60 + sec) * 1000).toISOString();
const feat = (stage, running, done, total) => ({ work: '002-csv-export', stage, running, tasks: { done, total }, gate: 'npm test' });
const tasks = [
  { id: 'T1', desc: 'scaffold', status: 'done' },
  { id: 'T2', desc: 'export   button', status: 'open', lastFailure: 'tests failed' },
  { id: 'T3', desc: 'check on device', status: 'open', kind: 'manual' },
  { id: 'T4', desc: 'docs', status: 'open' },
];

test('feature panel: what is building now, each task, cost, last events', () => {
  const events = [
    { t: at(0), work: '002-csv-export', type: 'stage_start', stage: 'run' },
    { t: at(0, 5), work: '002-csv-export', type: 'loop_start', n: 1, task: 'T1', attempt: '1/2' },
    { t: at(1), work: '002-csv-export', type: 'loop', n: 1, task: 'T1', status: 'PASS', secs: 55, cost: 0.05 },
    { t: at(1, 1), work: '002-csv-export', type: 'loop_start', n: 2, task: 'T2', attempt: '2/2' },
  ];
  const out = featurePanel(feat('build', true, 1, 4), tasks, events, { width: 80, rows: 20, now: Date.parse(at(2, 31)) });
  const lines = out.split('\n');
  assert.equal(lines[0], '002 csv-export  ▶ build  1/4 tasks');
  assert.equal(lines[1], 'now: loop 02 · T2 · attempt 2/2 · 1m30s');
  assert.equal(lines[2], 'gate npm test  ·  loops 1 (1 pass)  ·  $0.05');
  assert.deepEqual(lines.slice(3, 8), ['─ tasks', '✔ T1 scaffold', '▶ T2 export button', '✋ T3 check on device', '· T4 docs']);
  assert.equal(lines[8], '─ events');
  assert.ok(lines.some((l) => /loop 01 T1 PASS 55s \$0\.05$/.test(l)), out);
  assert.ok(!lines.some((l) => /started \(attempt/.test(l)), 'loop_start stays out of the event list');
});

test('feature panel: stopped, stage open, small pane keeps the current task in view', () => {
  const stop = [{ t: at(0), work: '002-csv-export', type: 'stop', kind: 'retries', why: 'T2 failed 2 times' }];
  assert.equal(nowLine(feat('stopped', false, 1, 4), stop), 'stopped: retries: T2 failed 2 times');
  const spec = [{ t: at(0), work: '002-csv-export', type: 'stage_start', stage: 'spec' }];
  assert.equal(nowLine(feat('spec', false, 0, 0), spec), 'spec open in the pane on the right');
  assert.equal(nowLine(feat('done', false, 4, 4), []), 'all tasks done: ready to merge');
  assert.match(featurePanel(feat('spec', false, 0, 0), [], []), /\(no plan yet\)[\s\S]*\(none yet\)/);

  const many = Array.from({ length: 30 }, (_, i) => ({ id: `T${i + 1}`, desc: 'x', status: i < 20 ? 'done' : 'open' }));
  const lines = featurePanel(feat('ready', false, 20, 30), many, [], { rows: 12, width: 40 }).split('\n');
  assert.equal(lines.length, 12);
  assert.ok(lines.includes('· T21 x'), lines.join('\n'));   // the first open task stays in view
  assert.ok(lines.some((l) => /… \d+ above/.test(l)) && lines.some((l) => /… \d+ more/.test(l)));
});

test('attention: what each feature waits for, nothing while it builds or is queued', () => {
  const ev = (type, extra = {}) => ({ t: T0, work: '002-x', type, ...extra });
  const a = (stage, events = [], running = false) => attention({ ...feat(stage, running, 0, 2), last: events.at(-1) ?? null }, events);
  assert.equal(a('build', [], true), null);
  assert.equal(a('queued'), null);
  assert.equal(a('spec').short, 'say what to build');
  assert.equal(a('spec', [ev('stage_start', { stage: 'spec' })]).short, 'answer the spec');
  assert.equal(a('plan', [ev('stage_start', { stage: 'plan' })]).short, 'shape the plan');
  assert.equal(a('plan', [ev('stage_start', { stage: 'spec' }), ev('stage_end', { stage: 'spec' })]).short, 'plan it');
  assert.equal(a('ready').short, 'say go');
  const stopped = a('stopped', [ev('stop', { kind: 'manual', why: 'T3 is a manual task' }), ev('stage_end', { stage: 'run' })]);
  assert.equal(stopped.short, 'stopped: manual');
  assert.match(stopped.text, /T3 is a manual task/);
  assert.equal(a('done').short, 'merge?');
});

test('attention shows: panel banner first, table row "← you", red status-bar item', () => {
  const stop = [{ t: T0, work: '002-csv-export', type: 'stop', kind: 'retries', why: 'T2 failed 2 times' }];
  const panel = featurePanel(feat('stopped', false, 1, 4), tasks, stop, { width: 80 }).split('\n');
  assert.match(panel[0], /^⚠ YOU: Stopped \(retries\): T2 failed 2 times/);
  assert.match(featurePanel(feat('stopped', false, 1, 4), tasks, stop, { width: 80, color: true }), /^\x1b\[1;97;41m⚠ YOU/);

  const entries = [{ ...entry('001-a', 'build', 1, 3), running: true }, { ...entry('002-csv-export', 'stopped', 1, 4), events: stop }];
  const table = dashTable(entries, 100);
  assert.match(table, /002 .*← you: stopped: retries/);
  assert.match(table, /1 waiting for you$/);
  assert.equal(statusLine(entries, { tmux: true }), '001▶1/3 #[fg=white,bg=red,bold] 002⏸ stopped: retries #[default]');
  assert.equal(statusLine(entries), '001▶1/3 002⏸');   // plain: as before
});
