import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dashTable, eventFeed, eventLine, statusLine } from './dash.mjs';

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
