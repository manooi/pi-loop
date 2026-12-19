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

test('write-guard: writes only inside the folder; no bash', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wg-')));
  const work = join(root, 'pil', '001-x');
  mkdirSync(work, { recursive: true });
  symlinkSync(root, join(work, 'up'));   // a link out of the folder
  const on = load(work);
  const call = (toolName, input) => on({ toolName, input }, { cwd: root });

  assert.equal(await call('write', { path: 'pil/001-x/logs/plan-draft.json' }), undefined);
  assert.equal(await call('write', { path: join(work, 'spec.md') }), undefined);
  assert.equal(await call('read', { path: 'src/app.js' }), undefined);
  for (const path of ['src/app.js', 'pil/001-x/../../src/app.js', 'pil/002-y/spec.md', 'pil/001-x/up/src/app.js', 'pil/001-x', ''])
    assert.equal((await call('write', { path }))?.block, true, path);
  assert.equal((await call('edit', { path: 'index.html' }))?.block, true);
  assert.equal((await call('bash', { command: 'echo hi > x' }))?.block, true);
  assert.equal(load(null), undefined);   // unset: no handler at all
});
