import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emit, eventsFile, notifyTargets, readEvents, setEventTarget, summary } from './events.mjs';

test('summary: one line per event type', () => {
  const w = { work: '002-csv-export' };
  assert.equal(summary({ ...w, type: 'loop', n: 7, task: 'T4', status: 'PASS', reason: '', secs: 41 }), '[pil 002] loop 07 T4 PASS 41s');
  assert.equal(summary({ ...w, type: 'loop', n: 8, task: 'T5', status: 'FAIL', reason: 'tests failed', secs: 30, cost: 0.123 }), '[pil 002] loop 08 T5 FAIL (tests failed) 30s $0.12');
  assert.equal(summary({ ...w, type: 'stop', kind: 'manual', why: 'T2 is a manual task: flash it' }), '[pil 002] stop: manual: T2 is a manual task: flash it');
  assert.equal(summary({ ...w, type: 'stop', kind: 'done', why: '' }), '[pil 002] stop: done');
  assert.equal(summary({ ...w, type: 'stage_start', stage: 'plan' }), '[pil 002] plan started');
  assert.equal(summary({ ...w, type: 'stage_end', stage: 'run', code: 0 }), '[pil 002] run ended');
  assert.equal(summary({ ...w, type: 'stage_end', stage: 'spec', code: 1 }), '[pil 002] spec ended (exit 1)');
  assert.equal(summary({ ...w, type: 'plan_saved', tasks: 6, open: 4, gate: null }), '[pil 002] plan saved: 6 tasks, 4 open, gate: not known yet');
  assert.equal(summary({ ...w, type: 'spec_saved', path: 'pil/002-csv-export/spec.md' }), '[pil 002] spec saved: pil/002-csv-export/spec.md');
  assert.equal(summary({ ...w, type: 'say', from: 'director', text: 'skip\nthe docs' }), '[pil 002] director: skip the docs');
  assert.equal(summary({ ...w, type: 'queued' }), '[pil 002] queued');
});

test('emit + readEvents: appended as JSON lines, since filters, bad lines skipped', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pil-ev-'));
  delete process.env.PIL_NOTIFY_PANES;
  assert.equal(emit('queued'), null);   // no target yet: nothing written
  setEventTarget(dir, '001-a');
  const first = emit('stage_start', { stage: 'run' });
  assert.equal(first.work, '001-a');
  await new Promise((r) => setTimeout(r, 5));
  appendFileSync(eventsFile(dir), '{"torn\n');
  emit('stop', { kind: 'done', why: '' });
  const all = readEvents(dir);
  assert.deepEqual(all.map((e) => e.type), ['stage_start', 'stop']);
  assert.deepEqual(readEvents(dir, { since: first.t }).map((e) => e.type), ['stop']);
  assert.deepEqual(readEvents(join(dir, 'none')), []);
  // A folder that went away: emit still doesn't throw.
  rmSync(dir, { recursive: true, force: true });
  setEventTarget('/dev/null/nope', '001-a');
  assert.doesNotThrow(() => emit('queued'));
  setEventTarget(null);
});

test('notify targets: the lead hears every event, the director only a few kinds', () => {
  const env = { PIL_NOTIFY_PANES: '%3', PIL_NOTIFY_DIRECTOR: '%1' };
  assert.deepEqual(notifyTargets({ type: 'loop' }, env), ['%3']);
  assert.deepEqual(notifyTargets({ type: 'stage_start' }, env), ['%3']);
  assert.deepEqual(notifyTargets({ type: 'loop_start' }, env), []);   // only for the status pane
  assert.equal(summary({ work: '002-x', type: 'loop_start', n: 7, task: 'T4', attempt: '1/2' }), '[pil 002] loop 07 T4 started (attempt 1/2)');
  for (const type of ['stage_end', 'stop', 'plan_saved', 'spec_saved', 'docs_saved']) assert.deepEqual(notifyTargets({ type }, env), ['%3', '%1'], type);
  assert.deepEqual(notifyTargets({ type: 'stop' }, { PIL_NOTIFY_DIRECTOR: '%1' }), ['%1']);
  assert.deepEqual(notifyTargets({ type: 'stop' }, { PIL_NOTIFY_PANES: '%1, %2', PIL_NOTIFY_DIRECTOR: '%1' }), ['%1', '%2']);   // once each
  assert.deepEqual(notifyTargets({ type: 'stop' }, {}), []);
  assert.equal(summary({ work: '002-x', type: 'docs_saved', files: ['plans/x.md', 'plans/README.md'] }), '[pil 002] docs saved: plans/x.md, plans/README.md');
});
