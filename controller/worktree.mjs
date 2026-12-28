// One git worktree per feature: <main root>/.pil-worktrees/NNN-slug/ on the branch
// pil/NNN-slug. Main root detection, the feature list across the main checkout and
// its worktrees, making a worktree, and merging one back. Only git and fs, no pil
// imports, so tests can use it on a temp repo.

import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { WORK_RE, workNumber } from './work.mjs';

export const WORKTREES = '.pil-worktrees';
export const branchOf = (name) => `pil/${name}`;
export const worktreePath = (mainRoot, name) => join(mainRoot, WORKTREES, name);

// git in a folder → { ok, out, err }. Never throws: callers decide what a failure means.
export function gitIn(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1024 ** 3 });
  return { ok: r.status === 0, out: (r.stdout ?? '').trimEnd(), err: (r.stderr ?? r.error?.message ?? '').trim() };
}

// The real path (macOS: /tmp → /private/tmp), so paths from git and from us compare equal.
const real = (p) => { try { return realpathSync(p); } catch { return p; } };

// The main checkout of the repo `cwd` is in: the parent of the shared .git. Inside a
// worktree that is the main checkout, not the worktree. null outside a repo.
export function mainRoot(cwd) {
  const r = gitIn(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  return r.ok ? real(dirname(r.out)) : null;
}

const workDirs = (dir) => (existsSync(dir)
  ? readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && WORK_RE.test(d.name)).map((d) => d.name)
  : []);

// Every feature, in number order: [{ name, root, dir, worktree }].
//   root: the checkout it lives in (the main one, or its worktree); dir: root/pil/name.
// The main checkout's pil/* (the old way, or merged) ∪ each .pil-worktrees/<name>.
// A name in both is merged with its worktree not yet removed: the worktree copy wins.
export function listFeatures(main, state = 'pil') {
  const byName = new Map();
  for (const name of workDirs(join(main, state))) byName.set(name, { name, root: main, worktree: false });
  for (const name of workDirs(join(main, WORKTREES))) byName.set(name, { name, root: worktreePath(main, name), worktree: true });
  return [...byName.values()]
    .map((f) => ({ ...f, dir: join(f.root, state, f.name) }))
    .sort((a, b) => workNumber(a.name) - workNumber(b.name));
}

// The feature whose worktree `root` is, or null (root is the main checkout, or elsewhere).
export function worktreeFeature(main, root) {
  const name = root.startsWith(join(main, WORKTREES) + '/') ? root.slice(join(main, WORKTREES).length + 1) : null;
  return name && WORK_RE.test(name) && !name.includes('/') ? name : null;
}

// git checks out .pil-worktrees/ inside the main checkout: keep it out of `git status`
// there even before the .gitignore line is committed (info/exclude is never committed).
function excludeWorktrees(main) {
  const r = gitIn(main, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  if (!r.ok) return;
  const file = join(r.out, 'info', 'exclude');
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (text.split('\n').some((l) => l.trim() === `${WORKTREES}/`)) return;
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${text && !text.endsWith('\n') ? '\n' : ''}${WORKTREES}/\n`);
}

// New worktree + branch for `name`, from the main checkout's HEAD. → { path } or { error }.
export function createWorktree(main, name) {
  if (!gitIn(main, 'rev-parse', '--verify', '-q', 'HEAD').ok) return { error: 'the repo has no commits yet: commit something first (git commit --allow-empty -m start)' };
  const path = worktreePath(main, name);
  if (existsSync(path)) return { error: `${path} already exists` };
  if (gitIn(main, 'rev-parse', '--verify', '-q', `refs/heads/${branchOf(name)}`).ok) return { error: `branch ${branchOf(name)} already exists` };
  excludeWorktrees(main);
  const r = gitIn(main, 'worktree', 'add', '-q', '-b', branchOf(name), path, 'HEAD');
  return r.ok ? { path } : { error: `git worktree add failed: ${r.err}` };
}

// Work folders git still tracks (older versions committed them): out of the index,
// the files stay on disk. → { names: [folder names], error? }.
export function untrackWorkFolders(cwd, state = 'pil') {
  const r = gitIn(cwd, 'ls-files', '-z', '--', `${state}/`);
  if (!r.ok) return { names: [] };
  const names = [...new Set(r.out.split('\0').map((p) => p.split('/')[1]).filter((n) => n && WORK_RE.test(n)))];
  if (!names.length) return { names };
  const rm = gitIn(cwd, 'rm', '-r', '-q', '--cached', '--', ...names.map((n) => `${state}/${n}/`));
  return rm.ok ? { names } : { names: [], error: rm.err };
}

// Work folders the main checkout's HEAD still has but its index doesn't (untracked
// by untrackWorkFolders, not committed yet). A merge whose commits remove them would
// delete them from disk: git treats them as untracked or ignored files. Move them
// aside while it runs. → a function that puts them back.
function holdWorkFolders(main, state) {
  const names = (rev) => new Set(gitIn(main, 'ls-tree', '-r', '-z', '--name-only', rev, '--', `${state}/`).out.split('\0').map((p) => p.split('/')[1]).filter((n) => n && WORK_RE.test(n)));
  const indexed = new Set(gitIn(main, 'ls-files', '-z', '--', `${state}/`).out.split('\0').map((p) => p.split('/')[1]));
  const held = [...names('HEAD')].filter((n) => !indexed.has(n) && existsSync(join(main, state, n))).map((n) => {
    const aside = join(main, WORKTREES, `.held-${n}`);
    rmSync(aside, { recursive: true, force: true });
    renameSync(join(main, state, n), aside);
    return [aside, join(main, state, n)];
  });
  return () => {
    for (const [aside, home] of held) {
      if (existsSync(home)) { cpSync(aside, home, { recursive: true }); rmSync(aside, { recursive: true, force: true }); } else renameSync(aside, home);
    }
  };
}

const dirty = (cwd) => gitIn(cwd, 'status', '--porcelain').out.split('\n').filter(Boolean);

// Merge feature `name` into the main checkout's current branch, then remove its
// worktree and branch. Never pushes. The caller checks the lock and that the main
// checkout is clean. ff-only when main hasn't moved; otherwise the feature is rebased
// onto main inside its worktree first (a conflict aborts the rebase: nothing changed).
// The feature's work folder (git-ignored: spec, plan, notes, logs) is copied to the
// main checkout's pil/<name>/ before the worktree goes.
// → { ok: true, did: [lines] } or { ok: false, error, did }.
export function mergeFeature(main, name, { state = 'pil' } = {}) {
  const wt = worktreePath(main, name);
  const branch = branchOf(name);
  const did = [];
  const fail = (error) => ({ ok: false, error, did });
  if (!existsSync(wt)) return fail(`${name} has no worktree (${wt})`);
  const changes = dirty(wt);
  if (changes.length) return fail(`${name}'s worktree has uncommitted changes (commit or drop them first):\n${changes.map((l) => `  ${l}`).join('\n')}`);
  const target = gitIn(main, 'symbolic-ref', '--short', '-q', 'HEAD');
  if (!target.ok) return fail('the main checkout is not on a branch (detached HEAD): check out the branch to merge into');
  const into = target.out;

  if (!gitIn(main, 'merge-base', '--is-ancestor', into, branch).ok) {
    const rebase = gitIn(wt, 'rebase', '-q', into);
    if (!rebase.ok) {
      const conflicts = gitIn(wt, 'diff', '--name-only', '--diff-filter=U').out;
      gitIn(wt, 'rebase', '--abort');
      return fail(`rebasing ${branch} onto ${into} hit a conflict${conflicts ? ` in:\n${conflicts.split('\n').map((f) => `  ${f}`).join('\n')}` : `: ${rebase.err}`}\n`
        + `Rebase aborted; ${branch} is as it was. Resolve it in ${wt} (git rebase ${into}), commit, then pil merge again.`);
    }
    did.push(`rebased ${branch} onto ${into}`);
  }
  const putBack = holdWorkFolders(main, state);
  const ff = gitIn(main, 'merge', '-q', '--ff-only', branch);
  putBack();
  if (!ff.ok) return fail(`git merge --ff-only ${branch} failed: ${ff.err}`);
  did.push(`fast-forwarded ${into} to ${branch} (${gitIn(main, 'rev-parse', '--short', 'HEAD').out})`);

  const from = join(wt, state, name);
  if (existsSync(from)) cpSync(from, join(main, state, name), { recursive: true });
  // --force: the git-ignored work folder would stop a plain remove; it was copied above.
  const rm = gitIn(main, 'worktree', 'remove', '--force', wt);
  if (!rm.ok) return fail(`merged, but git worktree remove failed: ${rm.err}`);
  did.push(`removed worktree ${wt}`);
  const del = gitIn(main, 'branch', '-d', branch);
  if (!del.ok) return fail(`merged, but git branch -d ${branch} failed: ${del.err}`);
  did.push(`deleted branch ${branch}`);
  return { ok: true, did };
}
