import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROLE_COMMANDS, claudeSessionExists, claudeSessionId, docsTools, headlessCommand, interactiveCommand } from './agents.mjs';

test('claude session ids: a valid UUID, the same for the same pil name', () => {
  const id = claudeSessionId('w001-l07-20261219T101500');
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(claudeSessionId('w001-l07-20261219T101500'), id);
  assert.notEqual(claudeSessionId('orch-x-r2'), claudeSessionId('orch-x'));
  const uuid = 'E6CC2B85-9A3A-4259-8CB4-921E123444E1';
  assert.equal(claudeSessionId(uuid), uuid.toLowerCase());   // already a UUID: kept
});

test('pi: same command line as before', () => {
  const c = headlessCommand('pi', 'do it', { model: 'm', session: 's1', readOnly: true, attach: ['x.diff'], piArgs: ['--compact-pct', '70'] });
  assert.deepEqual(c, { cmd: 'pi', args: ['-p', '--mode', 'json', '--session-id', 's1', '--model', 'm', '--tools', 'read,grep,find,ls', '--no-mcp', '--compact-pct', '70', '@x.diff', 'do it'], input: null, env: {} });
  assert.deepEqual(headlessCommand('pi', 'p').args, ['-p', '--mode', 'json', '--no-session', 'p']);
});

test('claude: new session, then resume; worker skips approvals; reviewer read-only; prompt on stdin', () => {
  const id = claudeSessionId('s1');
  const fresh = headlessCommand('claude', 'do it', { session: 's1', exists: () => false });
  assert.deepEqual(fresh.args, ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--session-id', id, '--permission-mode', 'bypassPermissions']);
  assert.equal(fresh.input, 'do it');
  const again = headlessCommand('claude', 'more', { session: 's1', model: 'sonnet', piArgs: ['--compact-pct', '70'], exists: () => true });
  assert.deepEqual(again.args.slice(5), ['--resume', id, '--model', 'sonnet', '--permission-mode', 'bypassPermissions']);

  const dir = mkdtempSync(join(tmpdir(), 'pil-agents-'));
  const diff = join(dir, 'a.diff');
  writeFileSync(diff, '+x\n');
  const rev = headlessCommand('claude', 'review', { readOnly: true, attach: [diff] });
  assert.deepEqual(rev.args.slice(5), ['--no-session-persistence', '--tools', 'Read,Grep,Glob', '--strict-mcp-config']);
  assert.equal(rev.input, `<file name="${diff}">\n+x\n\n</file>\n\nreview`);
  assert.throws(() => headlessCommand('codex', 'x'), /unknown agent/);
});

test('claude: session lookup and pil orch', () => {
  const home = mkdtempSync(join(tmpdir(), 'pil-claude-'));
  const id = claudeSessionId('orch-1');
  assert.equal(claudeSessionExists(id, home), false);
  mkdirSync(join(home, 'projects', '-Users-me-app'), { recursive: true });
  writeFileSync(join(home, 'projects', '-Users-me-app', `${id}.jsonl`), '');
  assert.equal(claudeSessionExists(id, home), true);

  assert.deepEqual(interactiveCommand('claude', { session: 'orch-1', readOnly: true, exists: () => true }),
    { cmd: 'claude', args: ['--resume', id, '--tools', 'Read,Grep,Glob', '--strict-mcp-config'], env: {} });
  assert.match(interactiveCommand('claude', { session: 'orch-1', exists: () => false }).error, /no session/);
  assert.deepEqual(interactiveCommand('pi', { session: 'orch-1', readOnly: true, model: 'm' }).args, ['--session-id', 'orch-1', '--tools', 'read,grep,find,ls', '--no-mcp', '--model', 'm']);
});

test('director and leads: read tools plus their pil commands, a first message only for a new session', () => {
  const opts = { session: 'lead-002', commands: ROLE_COMMANDS.lead, guard: '/pl/extensions/command-guard.ts', systemPrompt: 'SYS', message: 'Start.' };
  assert.deepEqual(interactiveCommand('pi', { ...opts, model: 'm' }), {
    cmd: 'pi',
    args: ['--session-id', 'lead-002', '--tools', 'read,grep,find,ls,bash', '--no-mcp', '-e', '/pl/extensions/command-guard.ts', '--model', 'm', '--append-system-prompt', 'SYS', 'Start.'],
    env: { PIL_ALLOWED_COMMANDS: 'pil pane,pil status' },
  });
  const id = claudeSessionId('lead-002');
  const fresh = interactiveCommand('claude', { ...opts, create: true, exists: () => false });
  assert.deepEqual(fresh.args, ['--session-id', id, '--tools', 'Read,Grep,Glob,Bash', '--allowedTools', 'Bash(pil pane:*)', 'Bash(pil status:*)', '--strict-mcp-config', '--append-system-prompt', 'SYS', 'Start.']);
  assert.deepEqual(fresh.env, {});
  const again = interactiveCommand('claude', { ...opts, message: '', create: true, exists: () => true });
  assert.deepEqual(again.args.slice(0, 2), ['--resume', id]);
  assert.equal(again.args.at(-1), 'SYS');   // nothing after the prompt: no new first message
  assert.match(interactiveCommand('claude', { ...opts, exists: () => false }).error, /no session/);   // create not set
  const dir = interactiveCommand('claude', { session: 'director', commands: ROLE_COMMANDS.director, create: true, exists: () => false });
  assert.deepEqual(dir.args.filter((a) => a.startsWith('Bash(')), ['Bash(pil list:*)', 'Bash(pil status:*)', 'Bash(pil new:*)', 'Bash(pil lead:*)', 'Bash(pil merge:*)', 'Bash(pil pane:*)']);
});

test('docs writer: write/edit fenced to Markdown, no shell; pi by extension, Claude by a PreToolUse hook', () => {
  const docs = { extensions: "/pl/it's", root: '/proj', extra: '/proj/NOTES.txt' };
  const env = { PIL_DOCS_ROOT: '/proj', PIL_DOCS_EXTRA: '/proj/NOTES.txt' };
  const pi = headlessCommand('pi', 'write docs', { model: 'm', attach: ['/w/spec.md'], docs });
  assert.deepEqual(pi, { cmd: 'pi', args: ['-p', '--mode', 'json', '--no-session', '--model', 'm', '--tools', 'read,grep,find,ls,write,edit', '--no-mcp', '-e', "/pl/it's/docs-guard.ts", '@/w/spec.md', 'write docs'], input: null, env });

  const claude = headlessCommand('claude', 'write docs', { model: 'haiku', docs });
  assert.deepEqual(claude.args.slice(5, 14), ['--no-session-persistence', '--model', 'haiku', '--tools', 'Read,Grep,Glob,Write,Edit', '--permission-mode', 'acceptEdits', '--settings', claude.args[13]]);
  assert.equal(claude.args.at(-1), '--strict-mcp-config');
  assert.ok(!claude.args.includes('bypassPermissions'));
  const hook = JSON.parse(claude.args[13]).hooks.PreToolUse;
  assert.deepEqual(hook, [{ matcher: '*', hooks: [{ type: 'command', command: "node '/pl/it'\\''s/docs-guard-hook.mjs'" }] }]);
  assert.deepEqual(claude.env, env);
  assert.deepEqual(docsTools('pi', { extensions: '/x', root: '/p' }).env, { PIL_DOCS_ROOT: '/p', PIL_DOCS_EXTRA: '' });
});
