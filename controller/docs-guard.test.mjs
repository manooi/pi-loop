// The docs writer's fence: extensions/docs-guard-hook.mjs (the rule, and Claude's
// PreToolUse hook) and extensions/docs-guard.ts (pi), with a fake pi.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { docsBlock, docsToolBlock } from '../extensions/docs-guard-hook.mjs';

const { default: guard } = await import('../extensions/docs-guard.ts');
const HOOK = resolve(import.meta.dirname, '../extensions/docs-guard-hook.mjs');

function project() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dg-')));
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 'docs'));
  mkdirSync(join(root, 'pil', '001-x'), { recursive: true });
  writeFileSync(join(root, 'src', 'a.js'), '1\n');
  symlinkSync(join(root, 'src', 'a.js'), join(root, 'docs', 'sneaky.md'));   // a .md name for a code file
  symlinkSync(join(root, 'pil'), join(root, 'docs', 'pil-link'));           // a way into pil/
  return root;
}

test('docs guard: only *.md in the project, outside pil/ and .pil-worktrees/; --doc exactly', () => {
  const root = project();
  const opts = { root };
  for (const p of ['plans/x.md', 'README.md', 'docs/a/b.md', join(root, 'ROADMAP.md'), 'plans/../CHANGELOG.md', 'docs/Notes.MD'])
    assert.equal(docsBlock(p, opts), null, p);
  for (const p of ['src/a.ts', 'pil/001-x/spec.md', '.pil-worktrees/001/x.md', '../outside.md', '/etc/x.md', 'docs/sneaky.md',
    'docs/pil-link/001-x/spec.md', '.git/x.md', 'package.json', '', 'docs'])
    assert.match(docsBlock(p, opts) ?? '', /^Blocked/, p);
  assert.match(docsBlock('src/a.ts', opts), /not a Markdown file/);
  // --doc: that file, even if it isn't .md, but nothing next to it, and never pil/
  const extra = join(root, 'docs', 'notes.txt');
  assert.equal(docsBlock('docs/notes.txt', { root, extra }), null);
  assert.match(docsBlock('docs/other.txt', { root, extra }), /^Blocked/);
  assert.match(docsBlock('pil/001-x/x.txt', { root, extra: join(root, 'pil/001-x/x.txt') }), /^Blocked/);
  // a relative path starts at cwd
  assert.equal(docsBlock('x.md', { root, cwd: join(root, 'docs') }), null);
});

test('docs guard: tools', () => {
  const root = project();
  assert.equal(docsToolBlock('read', { path: 'src/a.js' }, { root }), null);
  assert.equal(docsToolBlock('Grep', { pattern: 'x' }, { root }), null);
  assert.equal(docsToolBlock('Edit', { file_path: join(root, 'README.md') }, { root }), null);
  assert.match(docsToolBlock('bash', { command: 'echo > x.md' }, { root }), /no shell/);
  assert.match(docsToolBlock('Bash', { command: 'ls' }, { root }), /no shell/);
  assert.match(docsToolBlock('NotebookEdit', { notebook_path: 'a.ipynb' }, { root }), /not allowed/);
  assert.match(docsToolBlock('MultiEdit', { file_path: 'src/a.js' }, { root }), /not a Markdown/);
});

test('docs guard: as Claude Code\'s PreToolUse hook (stdin JSON, exit 2 blocks)', () => {
  const root = project();
  const run = (call, env = { PIL_DOCS_ROOT: root }) => spawnSync('node', [HOOK], { input: JSON.stringify(call), encoding: 'utf8', env: { ...process.env, PIL_DOCS_EXTRA: '', ...env } });
  // the shape Claude Code sends (checked with a real run)
  const write = (file_path) => ({ hook_event_name: 'PreToolUse', cwd: root, tool_name: 'Write', tool_input: { file_path, content: 'x' } });
  assert.equal(run(write(join(root, 'plans', 'x.md'))).status, 0);
  const no = run(write(join(root, 'src', 'a.js')));
  assert.equal(no.status, 2);
  assert.match(no.stderr, /src\/a\.js is not a Markdown file/);
  assert.equal(run({ cwd: root, tool_name: 'Bash', tool_input: { command: 'ls' } }).status, 2);
  assert.equal(run({ cwd: root, tool_name: 'Read', tool_input: { file_path: join(root, 'src', 'a.js') } }).status, 0);
  assert.equal(run(write(join(root, 'plans', 'x.md')), { PIL_DOCS_ROOT: '' }).status, 2);   // no root: nothing passes
  assert.equal(spawnSync('node', [HOOK], { input: 'not json', env: { ...process.env, PIL_DOCS_ROOT: root } }).status, 2);
});

function load(root) {
  const handlers = [];
  const old = process.env.PIL_DOCS_ROOT;
  if (root == null) delete process.env.PIL_DOCS_ROOT; else process.env.PIL_DOCS_ROOT = root;
  guard({ on: (name, fn) => name === 'tool_call' && handlers.push(fn) });
  if (old == null) delete process.env.PIL_DOCS_ROOT; else process.env.PIL_DOCS_ROOT = old;
  return handlers[0];
}

test('docs guard: as a pi extension', async () => {
  const root = project();
  const on = load(root);
  const call = (toolName, input) => on({ toolName, input }, { cwd: root });
  assert.equal(await call('write', { path: 'plans/x.md' }), undefined);
  assert.equal(await call('edit', { path: 'README.md' }), undefined);
  assert.equal(await call('read', { path: 'src/a.js' }), undefined);
  for (const [tool, input] of [['write', { path: 'src/a.ts' }], ['edit', { path: 'pil/001-x/spec.md' }], ['write', { path: '../outside.md' }], ['bash', { command: 'ls' }]])
    assert.equal((await call(tool, input))?.block, true, `${tool} ${JSON.stringify(input)}`);
  assert.equal(load(null), undefined);   // unset: no handler at all
});
