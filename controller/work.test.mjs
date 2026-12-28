import { test } from 'node:test';
import assert from 'node:assert/strict';
import { featureStage, nextWorkName, pickWork, slugify, workNumber } from './work.mjs';

test('slugify: lowercase words, at most 6 and 40 chars, fallback', () => {
  assert.equal(slugify('Add CSV export to the reports page!'), 'add-csv-export-to-the-reports');
  assert.equal(slugify('feature_billing.v2'), 'feature-billing-v2');
  assert.equal(slugify('internationalization localization accessibility'), 'internationalization-localization');
  assert.equal(slugify('!!!'), 'work');
});

test('nextWorkName: one past the highest number', () => {
  assert.equal(nextWorkName([], 'a'), '001-a');
  assert.equal(nextWorkName(['001-a', '004-b', 'notes'], 'c'), '005-c');
  assert.equal(workNumber('012-x'), 12);
  assert.ok(Number.isNaN(workNumber('notes')));
});

test('pickWork: default is the newest open one, else the newest', () => {
  const works = [{ name: '001-a', open: true }, { name: '002-b', open: true }, { name: '003-c', open: false }];
  assert.deepEqual(pickWork(works), { name: '002-b' });
  assert.deepEqual(pickWork(works.map((w) => ({ ...w, open: false }))), { name: '003-c' });
  assert.deepEqual(pickWork([]), { name: null });
});

test('pickWork: --work by number, name, slug, slug prefix', () => {
  const works = [{ name: '001-csv-export', open: false }, { name: '002-csv-import', open: true }, { name: '003-login', open: true }];
  assert.deepEqual(pickWork(works, '1'), { name: '001-csv-export' });
  assert.deepEqual(pickWork(works, '003'), { name: '003-login' });
  assert.deepEqual(pickWork(works, '002-csv-import'), { name: '002-csv-import' });
  assert.deepEqual(pickWork(works, 'csv-export'), { name: '001-csv-export' });
  assert.deepEqual(pickWork(works, 'log'), { name: '003-login' });
  assert.match(pickWork(works, 'csv').error, /matches 001-csv-export, 002-csv-import/);
  assert.match(pickWork(works, '9').error, /no such folder/);
});

test('featureStage: spec → plan → ready/build/stopped/queued → done', () => {
  const plan = (...statuses) => ({ tasks: statuses.map((status, i) => ({ id: `T${i + 1}`, status })) });
  const ev = (type, data = {}) => ({ t: '2026-12-28T00:00:00Z', work: '001-a', type, ...data });
  assert.equal(featureStage({ hasSpec: false, plan: null }), 'spec');
  assert.equal(featureStage({ hasSpec: true, plan: null }), 'plan');
  assert.equal(featureStage({ hasSpec: true, plan: plan('done', 'open') }), 'ready');
  assert.equal(featureStage({ hasSpec: true, plan: plan('done', 'done') }), 'done');
  assert.equal(featureStage({ hasSpec: true, plan: plan('open'), locked: true, events: [ev('stop', { kind: 'retries' })] }), 'build');
  // a stop is followed by the run's stage_end: the stop still counts
  assert.equal(featureStage({ hasSpec: true, plan: plan('open'), events: [ev('stop', { kind: 'manual' }), ev('stage_end', { stage: 'run', code: 0 })] }), 'stopped');
  assert.equal(featureStage({ hasSpec: true, plan: plan('open'), events: [ev('stop', { kind: 'done' })] }), 'ready');
  assert.equal(featureStage({ hasSpec: true, plan: plan('open'), events: [ev('stop', { kind: 'retries' }), ev('plan_saved'), ev('stage_end')] }), 'ready');
  assert.equal(featureStage({ hasSpec: true, plan: plan('open'), events: [ev('queued'), ev('say', { from: 'director', text: 'hi' })] }), 'queued');
});
