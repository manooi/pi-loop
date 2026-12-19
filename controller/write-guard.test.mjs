// extensions/write-guard.ts, with a fake pi: which tool calls it blocks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { default: guard } = await import('../extensions/write-guard.ts');

function load(only) {
  const handlers = [];
  const old = process.env.PIL_WRITE_ONLY;
  if (only == null) delete process.env.PIL_WRITE_ONLY; else process.env.PIL_WRITE_ONLY = only;
  guard({ on: (name, fn) => name === 'tool_call' && handlers.push(fn) });
  if (old == null) delete process.env.PIL_WRITE_ONLY; else process.env.PIL_WRITE_ONLY = old;
  return handlers[0];
}

test('write-guard: writes only to the one file; no bash', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wg-')));
  const work = join(root, 'pil', '001-x');
  mkdirSync(join(work, 'logs'), { recursive: true });
  symlinkSync(join(work, 'logs'), join(work, 'link'));   // another way to the same file
  const on = load(join(work, 'logs', 'plan-draft.json'));
  const call = (toolName, input) => on({ toolName, input }, { cwd: root });

  for (const path of ['pil/001-x/logs/plan-draft.json', join(work, 'logs', 'plan-draft.json'), 'pil/001-x/x/../logs/plan-draft.json', 'pil/001-x/link/plan-draft.json'])
    assert.equal(await call('write', { path }), undefined, path);
  assert.equal(await call('read', { path: 'src/app.js' }), undefined);
  for (const path of ['src/app.js', 'pil/001-x/plan.json', 'pil/001-x/spec.md', 'pil/001-x/logs', 'pil/001-x/logs/other.json', ''])
    assert.equal((await call('write', { path }))?.block, true, path);
  assert.equal((await call('edit', { path: 'index.html' }))?.block, true);
  assert.equal((await call('bash', { command: 'echo hi > x' }))?.block, true);
  assert.equal(load(null), undefined);   // unset: no handler at all
});
