// The docs step (docs.mjs writeDocs) with a fake pi on PATH, in a temp repo: what
// it commits, the backstop, the prompt, and a failing commit hook.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { docPathIn, docsPrompt, revertOutside, writeDocs } from './docs.mjs';
import { echoAgents } from './shell.mjs';
import { readEvents, setEventTarget } from './events.mjs';
import { gitIn } from './worktree.mjs';

Object.assign(process.env, {
  GIT_AUTHOR_NAME: 'pil test', GIT_AUTHOR_EMAIL: 'pil@test', GIT_COMMITTER_NAME: 'pil test', GIT_COMMITTER_EMAIL: 'pil@test',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
});
echoAgents(false);

const EXT = resolve(import.meta.dirname, '../extensions');
const git = (cwd, ...args) => {
  const r = gitIn(cwd, ...args);
  assert.ok(r.ok, `git ${args.join(' ')}: ${r.err}`);
  return r.out;
};
const tmp = (p) => realpathSync(mkdtempSync(join(tmpdir(), p)));

// A fake pi: writes what FAKE_DOCS says (JSON { path: text }) in its cwd, keeps its
// args and env, and answers like pi --mode json does.
const bin = tmp('pil-docs-bin-');
writeFileSync(join(bin, 'pi'), `#!/usr/bin/env node
const { mkdirSync, writeFileSync } = require('node:fs');
const { dirname } = require('node:path');
writeFileSync(process.env.FAKE_SEEN, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), root: process.env.PIL_DOCS_ROOT }));
const files = JSON.parse(process.env.FAKE_DOCS || '{}');
for (const [p, text] of Object.entries(files)) { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); }
const answer = 'Wrote the docs.\\n\\nDOCS:\\n' + (Object.keys(files).map((p) => '- ' + p).join('\\n') || 'none (no docs convention)');
console.log(JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: answer }], stopReason: 'stop' } }));
console.log(JSON.stringify({ type: 'agent_end' }));
`);
chmodSync(join(bin, 'pi'), 0o755);
process.env.PATH = `${bin}:${process.env.PATH}`;

function feature() {
  const root = tmp('pil-docs-');
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, '.gitignore'), 'pil/*/\n');
  mkdirSync(join(root, 'plans'));
  writeFileSync(join(root, 'plans', 'README.md'), '# Plans\n');
  writeFileSync(join(root, 'app.js'), '1\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'init');
  const dir = join(root, 'pil', '001-csv-export');
  mkdirSync(join(dir, 'logs'), { recursive: true });
  writeFileSync(join(dir, 'spec.md'), '# CSV export\n');
  writeFileSync(join(dir, 'plan.md'), '- [x] T1\n');
  const plan = { source: 'pil/001-csv-export/spec.md', tasks: [{ id: 'T1', desc: 'Add the export', status: 'done', commit: { subject: 'Add CSV export', body: '' } }] };
  return { root, dir, plan };
}
const run = (f, docs, opts = {}) => {
  process.env.FAKE_DOCS = JSON.stringify(docs);
  process.env.FAKE_SEEN = join(f.dir, 'logs', 'seen.json');
  setEventTarget(f.dir, '001-csv-export');
  return writeDocs({ ...f, work: '001-csv-export', title: 'CSV export', template: 'Write the docs.', extensions: EXT, yes: true, ...opts });
};

test('writeDocs: the agent\'s docs are committed as "Document <feature>"; anything else is reverted', async () => {
  const f = feature();
  const r = await run(f, { 'plans/csv-export.md': '# CSV export\n', 'plans/README.md': '# Plans\n- csv-export\n', 'app.js': 'hacked\n', 'src/evil.js': 'x\n' });
  assert.deepEqual(r, { files: ['plans/README.md', 'plans/csv-export.md'] });
  assert.equal(git(f.root, 'log', '-1', '--format=%s'), 'Document CSV export');
  assert.deepEqual(git(f.root, 'show', '--name-only', '--format=', 'HEAD').split('\n'), ['plans/README.md', 'plans/csv-export.md']);
  assert.equal(git(f.root, 'status', '--porcelain'), '');   // the backstop put app.js back, removed src/evil.js
  assert.equal(readFileSync(join(f.root, 'app.js'), 'utf8'), '1\n');
  assert.equal(existsSync(join(f.root, 'src', 'evil.js')), false);
  const seen = JSON.parse(readFileSync(join(f.dir, 'logs', 'seen.json'), 'utf8'));
  assert.equal(seen.cwd, f.root);
  assert.equal(seen.root, f.root);
  assert.ok(seen.args.includes(join(EXT, 'docs-guard.ts')) && seen.args.includes('read,grep,find,ls,write,edit'), seen.args.join(' '));
  assert.ok(seen.args.includes(`@${join(f.dir, 'spec.md')}`) && seen.args.includes(`@${join(f.dir, 'plan.md')}`));   // no progress.md: not attached
  assert.deepEqual(readEvents(f.dir).filter((e) => e.type === 'docs_saved').map((e) => e.files), [['plans/README.md', 'plans/csv-export.md']]);
  assert.ok(existsSync(join(f.dir, 'logs', 'live-docs.log')));
});

test('writeDocs: nothing written → no commit; a failing hook stops with the docs left uncommitted', async () => {
  const f = feature();
  const head = git(f.root, 'rev-parse', 'HEAD');
  assert.deepEqual(await run(f, {}), { files: [] });
  assert.equal(git(f.root, 'rev-parse', 'HEAD'), head);

  writeFileSync(join(f.root, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\necho "docs lint: bad heading" >&2\nexit 1\n');
  chmodSync(join(f.root, '.git', 'hooks', 'pre-commit'), 0o755);
  const r = await run(f, { 'plans/csv-export.md': '# x\n' });
  assert.deepEqual(r.files, []);
  assert.match(r.error, /committing the docs failed[\s\S]*docs lint: bad heading[\s\S]*uncommitted/);
  assert.equal(git(f.root, 'rev-parse', 'HEAD'), head);
  assert.match(git(f.root, 'status', '--porcelain'), /plans\/csv-export\.md/);
});

test('writeDocs: --doc names one file, any extension, never in pil/', async () => {
  const f = feature();
  const r = await run(f, { 'NOTES.txt': 'notes\n', 'other.txt': 'no\n' }, { doc: 'NOTES.txt' });
  assert.deepEqual(r, { files: ['NOTES.txt'] });
  assert.match((await run(f, {}, { doc: 'pil/001-csv-export/x.md' })).error, /--doc pil\/001-csv-export\/x\.md: Blocked/);
  assert.equal(docPathIn('plans/x.md', { callerCwd: '/m/sub', root: '/m/.pil-worktrees/001-x', mainRoot: '/m' }), 'sub/plans/x.md');
  assert.equal(docPathIn('/m/.pil-worktrees/001-x/a.md', { callerCwd: '/m', root: '/m/.pil-worktrees/001-x', mainRoot: '/m' }), 'a.md');
  assert.equal(docPathIn('', { callerCwd: '/m', root: '/m', mainRoot: '/m' }), '');
});

test('revertOutside: only *.md outside pil/ stays; changes from before are left alone', () => {
  const f = feature();
  writeFileSync(join(f.root, 'app.js'), 'mine\n');   // the user's, before the agent ran
  const before = new Set(['app.js']);
  writeFileSync(join(f.root, 'plans', 'README.md'), 'changed\n');
  writeFileSync(join(f.root, 'new.md'), 'new\n');
  writeFileSync(join(f.root, 'package.json'), '{}\n');
  const kept = revertOutside(f.root, before);
  assert.deepEqual(kept.map((c) => c.path).sort(), ['new.md', 'plans/README.md']);
  assert.equal(existsSync(join(f.root, 'package.json')), false);
  assert.equal(readFileSync(join(f.root, 'app.js'), 'utf8'), 'mine\n');
});

test('docsPrompt: tasks with their subjects, the plan\'s source, the doc places that exist', () => {
  const f = feature();
  writeFileSync(join(f.root, 'CLAUDE.md'), '# rules\n');
  const own = docsPrompt({ template: 'T', root: f.root, title: 'CSV export', plan: f.plan, attach: ['/w/spec.md'], doc: '' });
  assert.match(own, /^T\n\n## The feature: CSV export/);
  assert.match(own, /- T1 \(done\): Add CSV export\n {2}Add the export/);
  assert.match(own, /written for pil/);
  assert.match(own, /- `CLAUDE.md`\n- `plans\/`/);
  assert.doesNotMatch(own, /ROADMAP/);
  const theirs = docsPrompt({ template: 'T', root: f.root, title: 'x', plan: { ...f.plan, source: 'plans/README.md' }, attach: [], doc: 'docs/x.md' });
  assert.match(theirs, /`plans\/README.md` is the project's own file[\s\S]*Update it there/);
  assert.match(theirs, /Write the feature doc in `docs\/x.md`/);
  const empty = tmp('pil-docs-none-');
  assert.match(docsPrompt({ template: 'T', root: empty, title: 'x', plan: f.plan, attach: [], doc: '' }), /None of the usual ones/);
});
