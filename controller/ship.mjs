// What ships: the feature's history rebuilt from the loop's PASS snapshots, one
// commit per task with the worker's message, instead of every loop's FAIL/PASS
// commit. Pure git plumbing (commit-tree), no pil imports beyond worktree.mjs,
// so tests can use it on a temp repo.

import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { gitIn } from './worktree.mjs';

export const STYLES = ['tasks', 'squash', 'raw'];
export const DOC_COMMITS = ['last', 'separate'];

// The tag that keeps the loop's own commits after a rebuild (never pushed).
export const rawTag = (name) => `pil/${name}-raw`;

// The loop's own commits ("003 loop 04: T2 FAIL (tests failed)", "003 start: idea").
export const LOOP_SUBJECT = /^\d{3,} (loop \d+: |start: )|^loop 00: start$/;

const tree = (cwd, rev) => gitIn(cwd, 'rev-parse', `${rev}^{tree}`).out;

// A commit with this tree and parent, the message from stdin. → sha or null.
function commitTree(cwd, treeSha, parent, message) {
  const r = spawnSync('git', ['commit-tree', treeSha, '-p', parent, '-F', '-'], { cwd, input: message, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

const message = (subject, body, trailer) => [subject, body, trailer].filter((s) => s && s.trim()).join('\n\n') + '\n';

// The task's commit subject and body: the worker's COMMIT block, else its description.
export function taskMessage(task) {
  if (task.commit?.subject) return { subject: task.commit.subject, body: task.commit.body ?? '' };
  return { subject: shortLine(task.desc), body: '' };
}

// The worker's commit message: the last "COMMIT: <subject>" line, and the lines
// after it up to a blank line or a GATE: line as the body. → { subject, body } or null.
export function parseCommitBlock(output) {
  const lines = output.split('\n');
  const at = lines.findLastIndex((l) => /^\s*\**COMMIT:\**\s*\S/.test(l));
  if (at === -1) return null;
  const subject = lines[at].replace(/^\s*\**COMMIT:\**\s*/, '').replace(/^`+|`+$/g, '').trim();
  if (!subject) return null;
  const body = [];
  for (const l of lines.slice(at + 1)) {
    if (!l.trim() || /^\s*\**GATE:/.test(l) || /^\s*```/.test(l)) break;
    body.push(l.trimEnd());
  }
  return { subject, body: body.join('\n') };
}

// One line of at most `max` chars, cut at a word.
export function shortLine(text, max = 72) {
  const one = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (one.length <= max) return one;
  const cut = one.slice(0, max + 1);
  const space = cut.lastIndexOf(' ');
  return (space > 20 ? cut.slice(0, space) : one.slice(0, max)).replace(/[\s,;:.-]+$/, '');
}

// Rebuild the history base..tip on top of base. Moves no branch: the caller
// resets to the new head (shipBranch).
//   base:    the commit the feature started from
//   tasks:   the plan's tasks; those done with a passCommit become commits
//   style:   'tasks' one commit per task | 'squash' one commit | 'raw' no change
//   trailer: text added to each message (or null)
//   doc:     what changed after the last PASS (docs, a hand edit): 'last' goes into
//            the last task's commit, 'separate' gets its own (docMessage, else the
//            newest such commit's message that isn't a loop commit)
//   title:   squash's subject (the spec's title, or the folder's slug)
//   tag:     tag the old tip with this name first (rawTag)
//   tip:     what to rebuild (default HEAD)
// → { head, commits: [{ sha, subject }], skipped: [task ids] } or { error }.
export function rebuildHistory(cwd, { base, tasks = [], style = 'tasks', trailer = null, doc = 'last', docMessage = null, title = 'Feature', tag = null, tip = 'HEAD' } = {}) {
  if (!STYLES.includes(style)) return { error: `unknown style "${style}" (${STYLES.join(', ')})` };
  if (!DOC_COMMITS.includes(doc)) return { error: `unknown doc-commit "${doc}" (${DOC_COMMITS.join(', ')})` };
  const tipSha = gitIn(cwd, 'rev-parse', '--verify', '-q', `${tip}^{commit}`).out;
  const baseSha = gitIn(cwd, 'rev-parse', '--verify', '-q', `${base}^{commit}`).out;
  if (!tipSha) return { error: `no commit ${tip}` };
  if (!baseSha) return { error: `no commit ${base} (the feature's base)` };
  if (!gitIn(cwd, 'merge-base', '--is-ancestor', baseSha, tipSha).ok) return { error: `${base.slice(0, 12)} is not in the history of ${tip}` };
  if (style === 'raw') return { head: tipSha, commits: [], skipped: [] };

  // Each snapshot holds everything done before it, so order by the history, not the
  // plan: a task the orchestrator did early comes first.
  const order = new Map(gitIn(cwd, 'rev-list', '--reverse', `${baseSha}..${tipSha}`).out.split('\n').filter(Boolean).map((sha, i) => [sha, i]));
  const done = tasks.filter((t) => t.status === 'done' && t.passCommit);
  const full = (sha) => gitIn(cwd, 'rev-parse', '--verify', '-q', `${sha}^{commit}`).out;
  const passed = done.map((t) => ({ task: t, sha: full(t.passCommit) }));
  const lost = passed.filter((p) => !order.has(p.sha));
  if (lost.length) return { error: `the PASS commit of ${lost.map((p) => p.task.id).join(', ')} is not in ${base.slice(0, 12)}..${tip} (history rewritten since?). Use --style squash, or raw.` };
  passed.sort((a, b) => order.get(a.sha) - order.get(b.sha));

  const tipTree = tree(cwd, tipSha);
  const steps = [];   // { tree, subject, body }
  const skipped = [];
  if (style === 'squash') {
    const bullets = passed.map((p) => `- ${taskMessage(p.task).subject}`).join('\n');
    steps.push({ tree: tipTree, subject: shortLine(title), body: bullets });
  } else {
    let prev = tree(cwd, baseSha);
    for (const { task, sha } of passed) {
      const t = tree(cwd, sha);
      if (t === prev) { skipped.push(task.id); continue; }   // nothing changed: no empty commit
      steps.push({ tree: t, ...taskMessage(task) });
      prev = t;
    }
    if (tipTree !== prev) {
      if (doc === 'separate' || !steps.length) {
        const lastPass = passed.at(-1)?.sha ?? baseSha;
        steps.push({ tree: tipTree, ...splitMessage(docMessage ?? afterMessage(cwd, lastPass, tipSha) ?? `Finish ${title}`) });
      } else steps.at(-1).tree = tipTree;
    }
  }
  if (!steps.length) return { error: 'nothing to ship: no changes since the base' };

  if (tag) {
    const t = gitIn(cwd, 'tag', '-f', tag, tipSha);
    if (!t.ok) return { error: `git tag ${tag} failed: ${t.err}` };
  }
  let parent = baseSha;
  const commits = [];
  for (const s of steps) {
    const sha = commitTree(cwd, s.tree, parent, message(s.subject, s.body, trailer));
    if (!sha) return { error: `git commit-tree failed for "${s.subject}"` };
    commits.push({ sha, subject: s.subject });
    parent = sha;
  }
  return { head: parent, commits, skipped };
}

// "Subject\n\nbody" → { subject, body }.
function splitMessage(text) {
  const [subject, ...rest] = text.trim().split('\n');
  return { subject: subject.trim(), body: rest.join('\n').trim() };
}

// The newest commit in from..to that isn't one of the loop's own (e.g. the docs
// commit, or one made by hand): its whole message, or null.
function afterMessage(cwd, from, to) {
  const log = gitIn(cwd, 'log', '--format=%H %s', `${from}..${to}`).out.split('\n').filter(Boolean);
  const own = log.map((l) => [l.slice(0, l.indexOf(' ')), l.slice(l.indexOf(' ') + 1)]).find(([, s]) => !LOOP_SUBJECT.test(s));
  return own ? gitIn(cwd, 'log', '-1', '--format=%B', own[0]).out : null;
}

// True if none of the done tasks' PASS commits is in base..tip any more: the branch
// was rebuilt already (e.g. pil merge stopped at a rebase conflict and runs again).
export function alreadyRebuilt(cwd, base, tasks, tip = 'HEAD') {
  const shas = tasks.filter((t) => t.status === 'done' && t.passCommit).map((t) => t.passCommit);
  if (!shas.length) return false;
  const inRange = new Set(gitIn(cwd, 'rev-list', `${base}..${tip}`).out.split('\n').filter(Boolean));
  return shas.every((s) => ![...inRange].some((sha) => sha.startsWith(s)));
}

// Rebuild the checked-out branch in cwd (a clean checkout) and move it to the new
// head. Hooks don't run under commit-tree, so the gate runs on the new tip; if it
// fails, the branch goes back to where it was.
//   gate: the plan's test command (null / 'none': not run); logFile: its output
// → { ok, head, old, commits, skipped, tag } or { ok: false, error }.
export function shipBranch(cwd, { gate = null, logFile = null, ...opts }) {
  const old = gitIn(cwd, 'rev-parse', 'HEAD').out;
  const r = rebuildHistory(cwd, { ...opts, tip: old });
  if (r.error) return { ok: false, error: r.error };
  const done = { ok: true, old, tag: opts.style === 'raw' ? null : opts.tag ?? null, ...r };
  if (r.head === old) return done;
  const reset = gitIn(cwd, 'reset', '-q', '--hard', r.head);
  if (!reset.ok) return { ok: false, error: `git reset --hard failed: ${reset.err}` };
  if (gate && gate !== 'none') {
    const cmd = gate.replaceAll('{base}', gitIn(cwd, 'rev-parse', opts.base).out);
    const t = spawnSync(cmd, { cwd, shell: true, encoding: 'utf8' });
    if (logFile) writeFileSync(logFile, (t.stdout ?? '') + (t.stderr ?? ''));
    if (t.status !== 0) {
      gitIn(cwd, 'reset', '-q', '--hard', old);
      return { ok: false, error: `the gate failed on the rebuilt history (\`${cmd}\`${logFile ? `, see ${logFile}` : ''}). The branch is back at ${old.slice(0, 12)}.` };
    }
  }
  return done;
}
