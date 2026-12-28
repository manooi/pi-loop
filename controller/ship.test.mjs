import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { alreadyRebuilt, parseCommitBlock, rawTag, rebuildHistory, shipBranch, shortLine, taskMessage } from './ship.mjs';
import { gitIn, untrackWorkFolders } from './worktree.mjs';

// Commits work anywhere, and the user's git config (hooks, signing) stays out.
Object.assign(process.env, {
  GIT_AUTHOR_NAME: 'pil test', GIT_AUTHOR_EMAIL: 'pil@test', GIT_COMMITTER_NAME: 'pil test', GIT_COMMITTER_EMAIL: 'pil@test',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
});

const git = (cwd, ...args) => {
  const r = gitIn(cwd, ...args);
  assert.ok(r.ok, `git ${args.join(' ')}: ${r.err}`);
  return r.out;
};
const commit = (cwd, files, msg) => {
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(cwd, f, '..'), { recursive: true });
    writeFileSync(join(cwd, f), text);
    git(cwd, 'add', f);
  }
  git(cwd, 'commit', '-q', '--allow-empty', '-m', msg);
  return git(cwd, 'rev-parse', 'HEAD');
};
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), 'pil-ship-')));
function repo() {
  const dir = tmp();
  git(dir, 'init', '-q', '-b', 'main');
  commit(dir, { 'a.txt': 'zero\n' }, 'init');
  return dir;
}
const subjects = (cwd, range) => git(cwd, 'log', '--reverse', '--format=%s', range).split('\n').filter(Boolean);
const body = (cwd, rev) => git(cwd, 'log', '-1', '--format=%b', rev);
const treeOf = (cwd, rev) => git(cwd, 'rev-parse', `${rev}^{tree}`);

// What a loop leaves: T1 fails once then passes, T2 passes, T3 passes with no change
// of its own. Each task has its commit message and PASS snapshot, as iteration.mjs saves them.
function loopHistory(dir) {
  const base = git(dir, 'rev-parse', 'HEAD');
  const task = (id, desc, extra) => ({ id, desc, status: 'done', base, ...extra });
  commit(dir, { 'a.txt': 'half\n' }, '001 loop 01: T1 FAIL (tests failed)');
  const p1 = commit(dir, { 'a.txt': 'one\n' }, '001 loop 02: T1 PASS');
  const p2 = commit(dir, { 'b.txt': 'two\n' }, '001 loop 03: T2 PASS');
  const p3 = commit(dir, {}, '001 loop 04: T3 PASS');
  const tasks = [
    task('T1', 'Make a one', { commit: { subject: 'Make a.txt say one', body: 'Because one is better.' }, passCommit: p1 }),
    task('T2', 'Add b', { commit: { subject: 'Add b.txt', body: '' }, passCommit: p2 }),
    task('T3', 'Nothing to do really', { commit: { subject: 'Check it', body: '' }, passCommit: p3 }),
  ];
  return { base, tasks, p1, p2, p3 };
}

test('parseCommitBlock: last COMMIT line, body up to a blank or GATE line', () => {
  assert.equal(parseCommitBlock('no block here'), null);
  assert.equal(parseCommitBlock('COMMIT:   \n'), null);
  assert.deepEqual(parseCommitBlock('Done.\n\nCOMMIT: Add CSV export\n'), { subject: 'Add CSV export', body: '' });
  assert.deepEqual(parseCommitBlock('COMMIT: Old one\n\nmore\nCOMMIT: Add CSV export\nUsers asked for it.\nWrapped line.\n\nafter'),
    { subject: 'Add CSV export', body: 'Users asked for it.\nWrapped line.' });
  assert.deepEqual(parseCommitBlock('**COMMIT:** `Fix the parser`\nwhy\nGATE: npm test\n'), { subject: 'Fix the parser', body: 'why' });
  assert.deepEqual(parseCommitBlock('```\nCOMMIT: Fix it\nbody\n```\n'), { subject: 'Fix it', body: 'body' });
});

test('shortLine and taskMessage: the description as a subject when the worker gave none', () => {
  assert.equal(shortLine('short'), 'short');
  const long = 'Add a CSV export button to the reports page, with a header row and the filters applied, as the spec says';
  const cut = shortLine(long);
  assert.ok(cut.length <= 72 && long.startsWith(cut) && !cut.endsWith(','), cut);
  assert.deepEqual(taskMessage({ desc: 'Do x\n  and y' }), { subject: 'Do x and y', body: '' });
  assert.deepEqual(taskMessage({ desc: 'x', commit: { subject: 'S', body: 'B' } }), { subject: 'S', body: 'B' });
});

test('rebuildHistory tasks: one commit per changed task, its message, the tip tree, the raw tag', () => {
  const dir = repo();
  const { base, tasks, p1, p3 } = loopHistory(dir);
  const r = rebuildHistory(dir, { base, tasks, style: 'tasks', tag: rawTag('001-x'), trailer: 'Built-with: pil' });
  assert.equal(r.error, undefined);
  assert.deepEqual(r.commits.map((c) => c.subject), ['Make a.txt say one', 'Add b.txt']);
  assert.deepEqual(r.skipped, ['T3']);
  assert.deepEqual(subjects(dir, `${base}..${r.head}`), ['Make a.txt say one', 'Add b.txt']);
  assert.equal(body(dir, r.commits[0].sha), 'Because one is better.\n\nBuilt-with: pil');
  assert.equal(treeOf(dir, r.commits[0].sha), treeOf(dir, p1));
  assert.equal(treeOf(dir, r.head), treeOf(dir, 'HEAD'));
  assert.equal(git(dir, 'rev-parse', 'pil/001-x-raw'), p3, 'the old tip is tagged');
  assert.equal(git(dir, 'rev-parse', 'HEAD'), p3, 'no branch moved');
});

test('rebuildHistory squash: one commit, the feature title and a bullet per task', () => {
  const dir = repo();
  const { base, tasks } = loopHistory(dir);
  const r = rebuildHistory(dir, { base, tasks, style: 'squash', title: 'CSV export' });
  assert.deepEqual(subjects(dir, `${base}..${r.head}`), ['CSV export']);
  assert.equal(body(dir, r.head), '- Make a.txt say one\n- Add b.txt\n- Check it');
  assert.equal(treeOf(dir, r.head), treeOf(dir, 'HEAD'));
});

test('rebuildHistory raw: no change', () => {
  const dir = repo();
  const { base, tasks } = loopHistory(dir);
  const r = rebuildHistory(dir, { base, tasks, style: 'raw', tag: 'pil/001-x-raw' });
  assert.equal(r.head, git(dir, 'rev-parse', 'HEAD'));
  assert.equal(gitIn(dir, 'rev-parse', '-q', '--verify', 'refs/tags/pil/001-x-raw').ok, false);
});

test('rebuildHistory: a doc after the last PASS goes into the last commit, or its own', () => {
  const dir = repo();
  const { base, tasks, p2 } = loopHistory(dir);
  commit(dir, { 'docs/x.md': '# x\n' }, 'Document the x feature\n\nWhere it is and why.');
  const last = rebuildHistory(dir, { base, tasks, doc: 'last' });
  assert.deepEqual(subjects(dir, `${base}..${last.head}`), ['Make a.txt say one', 'Add b.txt']);
  assert.equal(treeOf(dir, last.head), treeOf(dir, 'HEAD'));
  assert.notEqual(treeOf(dir, last.head), treeOf(dir, p2));

  const separate = rebuildHistory(dir, { base, tasks, doc: 'separate' });
  assert.deepEqual(subjects(dir, `${base}..${separate.head}`), ['Make a.txt say one', 'Add b.txt', 'Document the x feature']);
  assert.equal(body(dir, separate.head), 'Where it is and why.');
  assert.equal(treeOf(dir, `${separate.head}~1`), treeOf(dir, p2));
  assert.equal(treeOf(dir, separate.head), treeOf(dir, 'HEAD'));
});

test('rebuildHistory: tasks in the order they passed; undone and hand-marked tasks make no commit', () => {
  const dir = repo();
  const base = git(dir, 'rev-parse', 'HEAD');
  const p2 = commit(dir, { 'b.txt': 'two\n' }, '001 loop 01: T2 PASS');
  const p1 = commit(dir, { 'a.txt': 'one\n' }, '001 loop 02: T1 PASS');
  const tasks = [
    { id: 'T1', desc: 'one', status: 'done', commit: { subject: 'One' }, passCommit: p1 },
    { id: 'T2', desc: 'two', status: 'done', commit: { subject: 'Two' }, passCommit: p2.slice(0, 10) },   // short sha works too
    { id: 'T3', desc: 'by hand', status: 'done' },
    { id: 'T4', desc: 'open', status: 'open' },
  ];
  const r = rebuildHistory(dir, { base, tasks });
  assert.deepEqual(subjects(dir, `${base}..${r.head}`), ['Two', 'One']);
  assert.equal(treeOf(dir, r.head), treeOf(dir, 'HEAD'));
  // A PASS commit that isn't in the history any more: refuse, don't guess.
  git(dir, 'reset', '-q', '--hard', r.head);
  assert.match(rebuildHistory(dir, { base, tasks }).error, /not in .*Use --style squash/);
  assert.equal(alreadyRebuilt(dir, base, tasks), true);
  assert.equal(alreadyRebuilt(dir, base, [{ ...tasks[0], passCommit: r.head }]), false);
});

test('shipBranch: moves the branch, and puts it back when the gate fails on the new tip', () => {
  const dir = repo();
  const { base, tasks, p3 } = loopHistory(dir);
  const bad = shipBranch(dir, { base, tasks, style: 'tasks', gate: 'test -f nope.txt' });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /gate failed/);
  assert.equal(git(dir, 'rev-parse', 'HEAD'), p3);
  const good = shipBranch(dir, { base, tasks, style: 'tasks', gate: 'test -f b.txt', tag: 'pil/001-x-raw' });
  assert.ok(good.ok, good.error);
  assert.equal(git(dir, 'rev-parse', 'HEAD'), good.head);
  assert.deepEqual(subjects(dir, 'main'), ['init', 'Make a.txt say one', 'Add b.txt']);
  assert.equal(git(dir, 'status', '--porcelain'), '');
});

test('untrackWorkFolders: work folders leave the index, files stay, config and prompts stay tracked', () => {
  const dir = repo();
  commit(dir, { 'pil/001-a/spec.md': 'a\n', 'pil/002-b/plan.json': '{}\n', 'pil/config.json': '{}\n', 'pil/prompts/worker.md': 'x\n' }, 'old pil');
  assert.deepEqual(untrackWorkFolders(dir).names, ['001-a', '002-b']);
  assert.deepEqual(git(dir, 'ls-files', 'pil').split('\n'), ['pil/config.json', 'pil/prompts/worker.md']);
  assert.ok(existsSync(join(dir, 'pil/001-a/spec.md')));
  assert.deepEqual(untrackWorkFolders(dir).names, [], 'once');
});

// ── The commands, end to end (pil runs in the temp repo, with fake agents) ──
// The docs step's agent: a fake pi that writes the files FAKE_DOCS names (JSON
// { path: text }) and answers like pi --mode json. No files: "DOCS: none". A fake
// claude that fails, so no test ever reaches a real model.
const fakeBin = tmp();
writeFileSync(join(fakeBin, 'pi'), `#!/usr/bin/env node
const { mkdirSync, writeFileSync } = require('node:fs');
const { dirname } = require('node:path');
const files = JSON.parse(process.env.FAKE_DOCS || '{}');
for (const [p, text] of Object.entries(files)) { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); }
const answer = 'DOCS:\\n' + (Object.keys(files).map((p) => '- ' + p).join('\\n') || 'none (no docs convention)');
console.log(JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: answer }], stopReason: 'stop' } }));
`);
writeFileSync(join(fakeBin, 'claude'), '#!/bin/sh\necho "no real agents in tests" >&2\nexit 1\n');
for (const f of ['pi', 'claude']) chmodSync(join(fakeBin, f), 0o755);
const pil = (cwd, ...args) => {
  const docs = typeof args[0] === 'object' ? args.shift() : {};
  const env = { ...process.env, PATH: `${fakeBin}:${process.env.PATH}`, FAKE_DOCS: JSON.stringify(docs) };
  return spawnSync(process.execPath, [resolve(import.meta.dirname, '..', 'loop.mjs'), ...args], { cwd, encoding: 'utf8', env });
};

test('pil: the first run takes committed work folders out of git, once, with a note', () => {
  const dir = repo();
  commit(dir, { 'pil/001-a/spec.md': 'a\n', 'pil/config.json': '{}\n' }, 'old pil');
  const r = pil(dir, 'list');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /work folders are internal now.*pil\/001-a\//);
  assert.deepEqual(git(dir, 'ls-files', 'pil').split('\n'), ['pil/config.json']);
  assert.match(readFileSync(join(dir, '.gitignore'), 'utf8'), /^pil\/\*\/$/m);
  assert.doesNotMatch(pil(dir, 'list').stderr, /internal now/);
  // Dry runs change nothing.
  const dry = repo();
  commit(dry, { 'pil/001-a/spec.md': 'a\n' }, 'old pil');
  pil(dry, '--dry-run', 'status');
  assert.equal(git(dry, 'ls-files', 'pil'), 'pil/001-a/spec.md');
});

test('pil plan FILE copies the file; its boxes are ticked in the original', () => {
  const dir = repo();
  commit(dir, { 'plans/csv.md': '# CSV export\n\n- [ ] Add the button\n- [ ] Write the file\n' }, 'plan');
  const r = pil(dir, 'plan', 'plans/csv.md');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(join(dir, 'plans/csv.md')), 'not moved');
  assert.equal(readFileSync(join(dir, 'pil/001-csv/spec.md'), 'utf8'), readFileSync(join(dir, 'plans/csv.md'), 'utf8'));
  const plan = JSON.parse(readFileSync(join(dir, 'pil/001-csv/plan.json'), 'utf8'));
  assert.equal(plan.source, 'plans/csv.md');
  assert.equal(pil(dir, 'mark', 'T1', 'done').status, 0);
  assert.match(readFileSync(join(dir, 'plans/csv.md'), 'utf8'), /- \[x\] Add the button\n- \[ \] Write the file/);
  // The work folder is git-ignored: only the project's file shows as changed.
  assert.deepEqual(git(dir, 'status', '--porcelain').split('\n').filter((l) => !l.endsWith('.gitignore')), [' M plans/csv.md']);
});

// A plain checkout with a loop's history and the plan that records it.
function shipRepo() {
  const dir = repo();
  pil(dir, 'list');   // pil's .gitignore lines
  commit(dir, { '.gitignore': readFileSync(join(dir, '.gitignore'), 'utf8') }, 'ignore pil');
  const h = loopHistory(dir);
  mkdirSync(join(dir, 'pil/001-x'), { recursive: true });
  writeFileSync(join(dir, 'pil/001-x/plan.json'), JSON.stringify({ source: 'pil/001-x/spec.md', gate: 'test -f b.txt', tasks: h.tasks }));
  writeFileSync(join(dir, 'pil/001-x/spec.md'), '# The x feature\n');
  return { dir, ...h };
}

test('pil ship: one commit per task on the current branch, the loop commits in the raw tag', () => {
  const { dir, base, p3 } = shipRepo();
  const r = pil(dir, 'ship');
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(subjects(dir, `${base}..HEAD`), ['Make a.txt say one', 'Add b.txt']);
  assert.equal(git(dir, 'rev-parse', 'pil/001-x-raw'), p3);
  assert.equal(git(dir, 'status', '--porcelain'), '');
  assert.match(pil(dir, 'ship').stdout, /rebuilt already/);
  // squash, on a fresh copy
  const s = shipRepo();
  assert.equal(pil(s.dir, 'ship', '--style', 'squash').status, 0);
  assert.deepEqual(subjects(s.dir, `${s.base}..HEAD`), ['The x feature']);
  assert.match(pil(s.dir, 'ship', '--style', 'nope').stderr, /--style must be tasks, squash, raw/);
});

test('pil ship refuses pushed history and a dirty tree', () => {
  const { dir, p3 } = shipRepo();
  writeFileSync(join(dir, 'a.txt'), 'dirty\n');
  assert.match(pil(dir, 'ship').stderr, /Uncommitted changes/);
  git(dir, 'checkout', '--', 'a.txt');
  const remote = tmp();
  git(remote, 'init', '-q', '--bare');
  git(dir, 'remote', 'add', 'origin', remote);
  git(dir, 'push', '-q', 'origin', 'main');
  const r = pil(dir, 'ship');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /on a remote already \(origin\/main\)/);
  assert.equal(git(dir, 'rev-parse', 'HEAD'), p3);
});

test('pil new + pil merge: the branch lands as one commit per task, the work folder on disk only', () => {
  const main = repo();
  const made = pil(main, 'new', 'the x feature');
  assert.equal(made.status, 0, made.stderr);
  const name = made.stdout.trim();
  assert.equal(name, '001-the-x-feature');
  const wt = join(main, '.pil-worktrees', name);
  assert.deepEqual(git(wt, 'ls-files', 'pil'), '', 'no .gitkeep: the folder is ignored');
  const { tasks } = loopHistory(wt);
  writeFileSync(join(wt, 'pil', name, 'plan.json'), JSON.stringify({ source: `pil/${name}/spec.md`, gate: 'test -f b.txt', tasks }));
  writeFileSync(join(wt, 'pil', name, 'progress.md'), 'notes\n');
  commit(main, { 'c.txt': 'main moved\n' }, 'Unrelated change on main');
  const r = pil(main, 'merge', '1', '--no-docs');
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(subjects(main, 'main'), ['init', 'Unrelated change on main', 'Make a.txt say one', 'Add b.txt']);
  assert.equal(git(main, 'ls-files', 'pil'), '');
  assert.ok(existsSync(join(main, 'pil', name, 'progress.md')), 'the work folder is copied to the main checkout');
  assert.match(git(main, 'log', '--format=%s', `${rawTag(name)}`), /001 loop 04: T3 PASS/);
  const shipped = readFileSync(join(main, 'pil', name, 'logs', 'events.jsonl'), 'utf8');
  assert.match(shipped, /"type":"shipped","style":"tasks","commits":2/);
});

test('pil merge after the migration: a work folder main still has in HEAD stays on disk', () => {
  const main = repo();
  commit(main, { 'pil/001-old/spec.md': 'old\n' }, 'old pil');
  const name = pil(main, 'new', 'next').stdout.trim();
  const wt = join(main, '.pil-worktrees', name);
  const { tasks } = loopHistory(wt);
  writeFileSync(join(wt, 'pil', name, 'plan.json'), JSON.stringify({ source: null, gate: null, tasks }));
  const r = pil(main, 'merge', '2', '--no-docs');
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(git(main, 'ls-files', 'pil'), '');
  assert.equal(readFileSync(join(main, 'pil/001-old/spec.md'), 'utf8'), 'old\n');
  assert.equal(git(main, 'status', '--porcelain'), '');
});

test('pil merge with the docs step: the doc lands in the last task\'s commit (--doc-commit last)', () => {
  const main = repo();
  const name = pil(main, 'new', 'the x feature').stdout.trim();
  const wt = join(main, '.pil-worktrees', name);
  const { tasks } = loopHistory(wt);
  writeFileSync(join(wt, 'pil', name, 'plan.json'), JSON.stringify({ source: `pil/${name}/spec.md`, gate: 'test -f b.txt', tasks }));
  writeFileSync(join(wt, 'pil', name, 'spec.md'), '# The x feature\n');
  const r = pil(main, { 'plans/x.md': '# The x feature\n', 'src/no.js': 'x\n' }, 'merge', '1');   // no terminal: kept without asking
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /reverted src\/no\.js/);
  assert.deepEqual(subjects(main, 'main'), ['init', 'Make a.txt say one', 'Add b.txt']);
  assert.equal(readFileSync(join(main, 'plans', 'x.md'), 'utf8'), '# The x feature\n');
  assert.match(git(main, 'show', '--name-only', '--format=', 'main'), /plans\/x\.md/);
  assert.equal(existsSync(join(main, 'src', 'no.js')), false);
  assert.match(git(main, 'log', '--format=%s', rawTag(name)), /^Document The x feature$/m);   // the docs commit, before the rebuild
  assert.match(readFileSync(join(main, 'pil', name, 'logs', 'events.jsonl'), 'utf8'), /"type":"docs_saved","files":\["plans\/x\.md"\]/);
});

test('pil ship with the docs step: --doc-commit separate keeps "Document <feature>" on its own; --doc and --no-docs clash', () => {
  const { dir, base } = shipRepo();
  assert.match(pil(dir, 'ship', '--no-docs', '--doc', 'x.md').stderr, /--doc and --no-docs/);
  const r = pil(dir, { 'docs/x.md': '# x\n' }, 'ship', '--doc-commit', 'separate', '--yes');
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(subjects(dir, `${base}..HEAD`), ['Make a.txt say one', 'Add b.txt', 'Document The x feature']);
  assert.equal(git(dir, 'status', '--porcelain'), '');
});
