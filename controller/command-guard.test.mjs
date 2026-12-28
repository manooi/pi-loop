// extensions/command-guard.ts, with a fake pi: which tool calls it blocks.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { default: guard, allowedCommand } = await import('../extensions/command-guard.ts');

function load(allowed) {
  const handlers = [];
  const old = process.env.PIL_ALLOWED_COMMANDS;
  if (allowed == null) delete process.env.PIL_ALLOWED_COMMANDS; else process.env.PIL_ALLOWED_COMMANDS = allowed;
  guard({ on: (name, fn) => name === 'tool_call' && handlers.push(fn) });
  if (old == null) delete process.env.PIL_ALLOWED_COMMANDS; else process.env.PIL_ALLOWED_COMMANDS = old;
  return handlers[0];
}

test('command-guard: only the allowed pil commands, one at a time; no writes', async () => {
  const on = load('pil pane, pil status');
  const bash = (command) => on({ toolName: 'bash', input: { command } });
  for (const ok of ['pil pane plan', '  pil pane spec "csv export"  ', 'pil status', 'pil status --json', "pil pane spec 'a b'"])
    assert.equal(await bash(ok), undefined, ok);
  for (const bad of ['pil panel', 'pil merge 2', 'pil', 'rm -rf .', 'echo pil pane', 'pil pane plan; rm x', 'pil pane plan && rm x',
    'pil pane plan || rm x', 'pil status | sh', 'pil pane `rm x`', 'pil pane $(rm x)', 'pil status > out', 'pil pane spec < f',
    'pil pane plan\nrm x', 'pil pane plan & rm x', 'pil pane spec "a;b"', ''])
    assert.equal((await bash(bad))?.block, true, bad);
  assert.equal((await on({ toolName: 'bash', input: {} }))?.block, true);
  assert.equal((await on({ toolName: 'write', input: { path: 'x' } }))?.block, true);
  assert.equal((await on({ toolName: 'edit', input: { path: 'x' } }))?.block, true);
  assert.equal(await on({ toolName: 'read', input: { path: 'x' } }), undefined);
  assert.match((await bash('ls')).reason, /`pil pane …`, `pil status …`/);
  assert.equal(load(null), undefined);   // unset: no handler at all
  assert.equal(load(' , '), undefined);
  assert.equal(allowedCommand('pil lead 2 --say "ok then"', ['pil lead']), true);
});
