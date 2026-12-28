import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { branchOf, createWorktree, gitIn, listFeatures, mainRoot, mergeFeature, worktreeFeature, worktreePath } from './worktree.mjs';
import { nextWorkName } from './work.mjs';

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
const commitFile = (cwd, file, text, msg = `edit ${file}`) => {
  writeFileSync(join(cwd, file), text);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-qm', msg);
};
function repo() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pil-wt-')));
  git(dir, 'init', '-q', '-b', 'main');
  commitFile(dir, 'a.txt', 'one\n', 'init');
  return dir;
}
// A feature with a worktree, like pil new makes it.
function feature(main, name) {
  const { path, error } = createWorktree(main, name);
  assert.equal(error, undefined);
  mkdirSync(join(path, 'pil', name), { recursive: true });
  commitFile(path, `pil/${name}/spec.md`, `# ${name}\n`, `${name} start`);
  return path;
}

test('listFeatures: main pil/* and worktrees, worktree copy wins; numbering is global', () => {
  const main = repo();
  mkdirSync(join(main, 'pil', '001-old-way'), { recursive: true });
  mkdirSync(join(main, 'pil', '003-merged'), { recursive: true });
  feature(main, '002-csv');
  feature(main, '003-merged');   // merged, worktree not removed yet
  mkdirSync(join(main, 'pil', 'notes'), { recursive: true });
  const all = listFeatures(main);
  assert.deepEqual(all.map((f) => [f.name, f.worktree]), [['001-old-way', false], ['002-csv', true], ['003-merged', true]]);
  assert.equal(all[1].root, worktreePath(main, '002-csv'));
  assert.equal(all[1].dir, join(worktreePath(main, '002-csv'), 'pil', '002-csv'));
  assert.equal(nextWorkName(all.map((f) => f.name), 'next'), '004-next');
  // .pil-worktrees/ stays out of the main checkout's git status
  assert.equal(git(main, 'status', '--porcelain'), '');
});

test('mainRoot and worktreeFeature: a worktree knows its main checkout', () => {
  const main = repo();
  const wt = feature(main, '001-a');
  mkdirSync(join(wt, 'sub'));
  assert.equal(mainRoot(main), main);
  assert.equal(mainRoot(join(wt, 'sub')), main);
  assert.equal(worktreeFeature(main, wt), '001-a');
  assert.equal(worktreeFeature(main, main), null);
  assert.equal(worktreeFeature(main, join(wt, 'sub')), null);
  assert.equal(mainRoot(realpathSync(tmpdir())), null);
  assert.match(createWorktree(main, '001-a').error, /already exists/);
});

test('createWorktree: needs a commit to branch from', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pil-wt-')));
  git(dir, 'init', '-q', '-b', 'main');
  assert.match(createWorktree(dir, '001-a').error, /no commits/);
});

test('mergeFeature: fast-forward when main has not moved', () => {
  const main = repo();
  const wt = feature(main, '001-a');
  commitFile(wt, 'b.txt', 'feature\n');
  commitFile(wt, '.gitignore', 'pil/*/logs/\n');
  mkdirSync(join(wt, 'pil', '001-a', 'logs'));
  writeFileSync(join(wt, 'pil', '001-a', 'logs', 'events.jsonl'), '{}\n');   // git-ignored run output
  const r = mergeFeature(main, '001-a');
  assert.ok(r.ok, r.error);
  assert.match(r.did.join('\n'), /fast-forwarded main/);
  assert.doesNotMatch(r.did.join('\n'), /rebased/);
  assert.ok(existsSync(join(main, 'b.txt')));
  assert.ok(existsSync(join(main, 'pil', '001-a', 'logs', 'events.jsonl')), 'run output copied');
  assert.ok(existsSync(join(main, 'pil', '001-a', 'spec.md')), 'the whole work folder copied');
  assert.ok(!existsSync(wt));
  assert.equal(gitIn(main, 'rev-parse', '--verify', '-q', branchOf('001-a')).ok, false);
});

test('mergeFeature: rebases the feature when main moved, then fast-forwards', () => {
  const main = repo();
  const wt = feature(main, '001-a');
  commitFile(wt, 'b.txt', 'feature\n');
  commitFile(main, 'c.txt', 'main moved\n');
  const r = mergeFeature(main, '001-a');
  assert.ok(r.ok, r.error);
  assert.match(r.did[0], /rebased pil\/001-a onto main/);
  assert.equal(git(main, 'log', '--format=%s').split('\n')[0], 'edit b.txt');   // linear: feature on top
  assert.ok(existsSync(join(main, 'b.txt')) && existsSync(join(main, 'c.txt')));
  assert.ok(!existsSync(wt));
});

test('mergeFeature: a conflict aborts the rebase and leaves the branch and main as they were', () => {
  const main = repo();
  const wt = feature(main, '001-a');
  commitFile(wt, 'a.txt', 'feature\n');
  commitFile(main, 'a.txt', 'main\n');
  const branchBefore = git(main, 'rev-parse', branchOf('001-a'));
  const mainBefore = git(main, 'rev-parse', 'HEAD');
  const r = mergeFeature(main, '001-a');
  assert.equal(r.ok, false);
  assert.match(r.error, /conflict in:\n  a\.txt/);
  assert.match(r.error, /Rebase aborted/);
  assert.equal(git(main, 'rev-parse', branchOf('001-a')), branchBefore);
  assert.equal(git(main, 'rev-parse', 'HEAD'), mainBefore);
  assert.equal(git(wt, 'status', '--porcelain'), '');
  assert.ok(existsSync(wt));
});

test('mergeFeature: refuses a worktree with uncommitted changes', () => {
  const main = repo();
  const wt = feature(main, '001-a');
  writeFileSync(join(wt, 'new.txt'), 'x');
  const r = mergeFeature(main, '001-a');
  assert.equal(r.ok, false);
  assert.match(r.error, /uncommitted changes \(.*\):\n  \?\? new\.txt/);
  assert.ok(existsSync(wt));
});

// config.mjs: --work N switches ROOT to the feature's worktree before any path is used.
test('pil -w N from the main checkout works in the feature worktree', () => {
  const main = repo();
  const wt = feature(main, '001-a');
  mkdirSync(join(main, 'pil', '002-plain'), { recursive: true });
  const pil = (cwd, ...args) => spawnSync(process.execPath, [resolve(import.meta.dirname, '..', 'loop.mjs'), ...args], { cwd, encoding: 'utf8' });
  const fromMain = JSON.parse(pil(main, '-w', '1', 'status', '--json').stdout);
  assert.equal(fromMain.root, wt);
  assert.equal(fromMain.worktree, true);
  assert.equal(fromMain.branch, 'pil/001-a');
  assert.equal(fromMain.stage, 'plan');
  // No --work: in the main checkout its own folders, in a worktree its feature.
  assert.equal(JSON.parse(pil(main, 'status', '--json').stdout).work, '002-plain');
  assert.equal(JSON.parse(pil(join(wt, 'pil'), 'status', '--json').stdout).work, '001-a');
  const list = JSON.parse(pil(wt, 'list', '--json').stdout);
  assert.deepEqual(list.map((e) => [e.work, e.worktree, e.branch]), [['001-a', true, 'pil/001-a'], ['002-plain', false, 'main']]);
});
