import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  completeTask, draftOf, importMarkdown, renderPlan, splitTask, tasksFromDraft, tasksFromPlanner, tickSource, workableTasks,
} from './plan.mjs';

const DOC = `# Feature

Intro text with a [link](x.md).

## Phase 1 — Reproduce

- [ ] Write a test for the bug.
- [ ] Establish focused RED for both
  regressions, continued here.

**Checkpoint:** Tests fail. No production code changed.

## Phase 2 — Fix

- [x] Already done thing.
- [ ] Fix the bug.
- [ ] Record physical stylus/device checks separately.

**Done when:** All green.
`;

test('import: tasks, phases, done boxes, continuation lines', () => {
  const t = importMarkdown(DOC);
  assert.deepEqual(t.map((x) => [x.id, x.status, x.phase]), [
    ['T1', 'open', 'Phase 1 — Reproduce'],
    ['T2', 'open', 'Phase 1 — Reproduce'],
    ['T3', 'done', 'Phase 2 — Fix'],
    ['T4', 'open', 'Phase 2 — Fix'],
    ['T5', 'open', 'Phase 2 — Fix'],
  ]);
  assert.equal(t[1].desc, 'Establish focused RED for both regressions, continued here.');
});

test('import: RED phase → red-ok, physical → manual, checkpoints on last task of phase', () => {
  const t = importMarkdown(DOC);
  assert.deepEqual(t.map((x) => x.tests), ['red-ok', 'red-ok', 'green', 'green', 'green']);
  assert.deepEqual(t.map((x) => x.kind), ['code', 'code', 'code', 'code', 'manual']);
  assert.equal(t[1].checkpoint, 'Checkpoint: Tests fail. No production code changed.');
  assert.equal(t[4].checkpoint, 'Done when: All green.');
  assert.equal(t[0].checkpoint, null);
});

test('import: keeps own T ids and numbers the rest around them', () => {
  const t = importMarkdown('- [ ] T2: second\n- [ ] no id\n- [x] T1: first\n- [ ] another');
  assert.deepEqual(t.map((x) => x.id), ['T2', 'T3', 'T1', 'T4']);
  assert.equal(t[0].desc, 'second');
});

test('manual: only hardware checks or explicit manual steps', () => {
  const kinds = importMarkdown([
    '- [ ] Track physical ownership separately from permission.',
    '- [ ] Record physical stylus/device checks separately.',
    '- [ ] Manually verify the dialog in Safari.',
    '- [ ] Do it by hand.',
    '- [ ] Write a manual page.',
  ].join('\n')).map((t) => t.kind);
  assert.deepEqual(kinds, ['code', 'manual', 'manual', 'manual', 'code']);
});

test('workable tasks stop at the first open manual task', () => {
  const plan = { tasks: importMarkdown(DOC) };
  assert.deepEqual(workableTasks(plan).map((x) => x.id), ['T1', 'T2', 'T4']);
  plan.tasks[3].status = 'done';
  plan.tasks[0].status = 'done';
  plan.tasks[1].status = 'done';
  assert.deepEqual(workableTasks(plan).map((x) => x.id), []);
});

test('tickSource ticks the right line, follows a moved line, refuses ambiguity', () => {
  const plan = { tasks: importMarkdown(DOC) };
  const out = tickSource(DOC, plan.tasks[0]);
  assert.match(out, /^- \[x\] Write a test for the bug\.$/m);
  assert.equal(out.split('\n').filter((l) => l.startsWith('- [x]')).length, 2);

  const moved = 'new line on top\n' + DOC;
  assert.match(tickSource(moved, plan.tasks[0]), /^- \[x\] Write a test/m);

  assert.equal(tickSource(moved + '\n- [ ] Write a test for the bug.', plan.tasks[0]), null);   // moved + twice
  assert.equal(tickSource(DOC, { raw: null }), null);
});

test('completeTask ticks the source; split parts tick it only when all are done', () => {
  const plan = { tasks: importMarkdown(DOC) };
  assert.match(completeTask(plan, plan.tasks[0], DOC), /^- \[x\] Write a test/m);
  assert.equal(plan.tasks[0].status, 'done');

  const ids = splitTask(plan, 'T4', ['part one', 'part two']);
  assert.deepEqual(ids, ['T4a', 'T4b']);
  const [a, b] = ids.map((id) => plan.tasks.find((t) => t.id === id));
  assert.equal(a.checkpoint, null);
  assert.equal(b.checkpoint, null);   // T4 had none; T5 keeps "Done when"
  assert.equal(completeTask(plan, a, DOC), null);         // b still open
  assert.match(completeTask(plan, b, DOC), /^- \[x\] Fix the bug\.$/m);
});

test('split keeps the checkpoint on the last part', () => {
  const plan = { tasks: importMarkdown(DOC) };
  splitTask(plan, 'T2', ['a', 'b', 'c']);
  assert.deepEqual(plan.tasks.map((t) => t.id), ['T1', 'T2a', 'T2b', 'T2c', 'T3', 'T4', 'T5']);
  assert.equal(plan.tasks[3].checkpoint, 'Checkpoint: Tests fail. No production code changed.');
  assert.equal(plan.tasks[1].tests, 'red-ok');
});

test('render: phases, boxes, tags, checkpoints', () => {
  const md = renderPlan({ source: 'plans/x.md', tasks: importMarkdown(DOC) });
  assert.match(md, /Spec: `plans\/x\.md`/);
  assert.match(md, /## Phase 1 — Reproduce\n\n- \[ \] T1: Write a test for the bug\. _\(red-ok\)_/);
  assert.match(md, /- \[x\] T3: Already done thing\./);
  assert.match(md, /- \[ \] T5: Record physical .* _\(manual\)_\n  - \*\*Done when:\*\* All green\./);
  assert.match(md, /  - \*\*Checkpoint:\*\* Tests fail\./);
  assert.doesNotMatch(md, /\n\n\n/);
});

test('tasksFromPlanner: numbering continues, bad items dropped, unknown kinds default', () => {
  const t = tasksFromPlanner([{ desc: ' a ' }, { desc: '' }, null, { desc: 'b', kind: 'weird', tests: 'red-ok' }], [{ id: 'T7' }, { id: 'T2a' }]);
  assert.deepEqual(t.map((x) => [x.id, x.desc, x.kind, x.tests]), [['T8', 'a', 'code', 'green'], ['T9', 'b', 'code', 'red-ok']]);
});

test('tasksFromDraft: known ids keep state, edits apply, new ones numbered, order from draft', () => {
  const old = [
    { id: 'T1', desc: 'a', phase: null, status: 'done', kind: 'code', tests: 'green', checkpoint: null, line: 3, raw: '- [x] a', base: 'abc', lastFailure: null },
    { id: 'T2', desc: 'b', phase: null, status: 'open', kind: 'code', tests: 'green', checkpoint: null, line: null, raw: null, base: null, lastFailure: 'boom' },
    { id: 'T3', desc: 'c', phase: null, status: 'open', kind: 'code', tests: 'green', checkpoint: null, line: null, raw: null, base: null, lastFailure: null },
  ];
  const draft = draftOf({ gate: 'make', tasks: old });
  assert.equal(draft.gate, 'make');
  assert.equal(draft.tasks[0].base, undefined);   // loop state stays out of the draft
  const items = [
    { id: 'T2', desc: ' b, smaller ', kind: 'manual', status: 'done' },   // status can't be changed here
    { desc: 'new one' },
    { id: 'T1', desc: 'a' },
    { id: 'T9', desc: 'unknown id → new' },
    { desc: '' },
  ];   // T3 dropped
  const t = tasksFromDraft(items, old);
  assert.deepEqual(t.map((x) => [x.id, x.desc, x.status, x.kind]), [
    ['T2', 'b, smaller', 'open', 'manual'], ['T4', 'new one', 'open', 'code'], ['T1', 'a', 'done', 'code'], ['T5', 'unknown id → new', 'open', 'code'],
  ]);
  assert.equal(t[0].lastFailure, null);   // reworded → the old failure no longer applies
  assert.equal(tasksFromDraft([{ id: 'T2', desc: 'b', kind: 'manual' }], old)[0].lastFailure, 'boom');   // same text → kept
  assert.equal(t[2].base, 'abc');
  assert.equal(t[2].raw, '- [x] a');
});
