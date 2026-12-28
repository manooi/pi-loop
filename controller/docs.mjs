// The docs step of pil merge / pil ship: an agent writes what is worth keeping from
// the work folder (spec, plan, progress) into the project's own docs, the project's
// way (prompts/docs-writer.md), and pil commits it on the branch before the history
// is rebuilt (merge.doc-commit folds it into the last task's commit, or not).
// The agent may write only the project's Markdown files outside pil/ (its fence:
// extensions/docs-guard*.{ts,mjs}); as a backstop, pil reverts anything else.
// No config.mjs: the caller passes every option, so tests can drive it.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { styleText } from 'node:util';
import { docsBlock } from '../extensions/docs-guard-hook.mjs';
import { emit } from './events.mjs';
import { runAgent } from './shell.mjs';
import { say } from './say.mjs';
import { taskMessage } from './ship.mjs';
import { gitIn } from './worktree.mjs';

// Where projects keep docs and the rules for them: the agent reads those that exist first.
export const DOC_PLACES = ['CLAUDE.md', 'AGENTS.md', 'CONTRIBUTING.md', 'README.md', 'plans/', 'plan/', 'docs/', 'doc/', 'ROADMAP.md', 'PROBLEMS.md',
  'CHANGELOG.md', 'CHANGES.md', 'HISTORY.md', 'adr/', 'docs/adr/', 'docs/decisions/'];
export const docPlaces = (root) => DOC_PLACES.filter((p) => existsSync(join(root, p)));

// The changes in root as repo-relative paths, one per file (new folders listed file by file).
function changed(root) {
  const r = gitIn(root, 'status', '--porcelain', '-z', '--untracked-files=all', '--no-renames');
  return r.out.split('\0').filter(Boolean).map((l) => ({ path: l.slice(3), untracked: l.startsWith('??') }));
}

// Put path back as HEAD has it (or remove it, if HEAD has none).
function revert(root, { path, untracked }) {
  if (untracked || !gitIn(root, 'cat-file', '-e', `HEAD:${path}`).ok) {
    gitIn(root, 'rm', '-q', '--cached', '--ignore-unmatch', '--', path);
    rmSync(join(root, path), { force: true });
  } else gitIn(root, 'checkout', 'HEAD', '--', path);
}

// The backstop: anything the agent changed that the fence would refuse (it never
// should) goes back, with a warning. before: paths changed before it ran (left alone).
// → the changes that stay: [{ path, untracked }]
export function revertOutside(root, before, extra = '') {
  const mine = changed(root).filter((c) => !before.has(c.path));
  const bad = mine.filter((c) => docsBlock(join(root, c.path), { root, extra }));
  if (bad.length) {
    say.fail(`The docs writer changed files it may not (only *.md outside pil/): reverted ${bad.map((c) => c.path).join(', ')}`);
    for (const c of bad) revert(root, c);
  }
  return mine.filter((c) => !bad.includes(c));
}

// What the agent wrote: git diff --stat, plus the new files.
function show(root, files) {
  const tracked = files.filter((c) => !c.untracked).map((c) => c.path);
  if (tracked.length) console.log(gitIn(root, '--no-pager', 'diff', '--stat', 'HEAD', '--', ...tracked).out);
  for (const c of files.filter((x) => x.untracked)) console.log(` ${c.path} ${styleText('green', '(new)')}`);
}

// The answer, lowercased; null if the person gave none (Ctrl+D, Ctrl+C).
async function ask(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = new Promise((done) => rl.on('close', () => done(null)));   // EOF or Ctrl+C: question() never settles
  try { return await Promise.race([rl.question(question).then((a) => a.trim().toLowerCase(), () => null), answer]); } finally { rl.close(); }
}

// The prompt: the docs-writer instructions, then what this feature is.
export function docsPrompt({ template, root, title, plan, attach, doc }) {
  const tasks = plan.tasks.map((t) => `- ${t.id} (${t.status}${t.kind === 'manual' ? ', manual' : ''}): ${taskMessage(t).subject}\n  ${t.desc.replace(/\s+/g, ' ').trim()}`);
  const source = plan.source && !/^pil\//.test(plan.source) && existsSync(join(root, plan.source)) ? plan.source : null;
  const places = docPlaces(root);
  return [
    template.trimEnd(),
    `## The feature: ${title}`,
    `Attached: ${attach.map((f) => `\`${f}\``).join(', ')} (the loop's spec, task list and progress notes; internal, not shipped).`,
    `### Tasks and their commit subjects\n${tasks.join('\n')}`,
    source
      ? `### The plan's source\n\`${source}\` is the project's own file this feature was planned in (its boxes are ticked already). Update it there; don't write a second doc for this feature.`
      : '### The plan\'s source\nThe spec was written for pil (not a project file): if the project keeps plans or feature docs, write a new one.',
    `### Doc places in this project\n${places.length ? places.map((p) => `- \`${p}\``).join('\n') : 'None of the usual ones (CLAUDE.md, AGENTS.md, README.md, plans/, docs/, ROADMAP.md, PROBLEMS.md, CHANGELOG.md, adr/). Look around once; most likely there is nothing to write.'}`,
    doc && `### The user named a file\nWrite the feature doc in \`${doc}\` (create it, or update it if it exists), plus the entries the project's rules ask for.`,
  ].filter(Boolean).join('\n\n');
}

// Run the docs writer in root, check and show what it wrote, ask, commit.
//   root: the feature's checkout (its worktree, or the plain checkout for pil ship)
//   work: the folder name (NNN-slug); dir: its absolute path
//   plan: the feature's plan (tasks with their commit subjects)
//   title: the feature's title (commit "Document <title>")
//   agent, model: what runs it; template: the prompt's text (prompts/docs-writer.md)
//   extensions: pi-loop's extensions/ folder; doc: a file --doc named (repo-relative), or ''
//   yes: keep the docs without asking (also when there is no terminal)
// → { files: [paths committed, repo-relative] }, or { files: [], error } to stop the merge.
export async function writeDocs({ root, work, dir, plan, title, agent = 'pi', model = '', template, extensions, doc = '', yes = false }) {
  const extra = doc ? resolve(root, doc) : '';
  if (extra && docsBlock(extra, { root, extra })) return { files: [], error: `--doc ${doc}: ${docsBlock(extra, { root, extra })}` };
  const before = new Set(changed(root).map((c) => c.path));
  const attach = ['spec.md', 'plan.md', 'progress.md'].map((f) => join(dir, f)).filter(existsSync);
  const prompt = docsPrompt({ template, root, title, plan, attach, doc });
  mkdirSync(join(dir, 'logs'), { recursive: true });
  const logFile = join(dir, 'logs', `docs-${Date.now()}.log`);
  say.dim(`docs writer (${agent}${model ? ` ${model}` : ''}): only *.md outside pil/. log: ${logFile}`);
  const code = await runAgent(prompt, logFile, {
    agent, model, cwd: root, attach, docs: { extensions, root, extra },
    // the same file liveFile('docs') names, in this feature's folder (pil merge runs from the main checkout)
    live: { file: join(dir, 'logs', 'live-docs.log'), title: `${work} · docs` },
  });
  let files = revertOutside(root, before, extra);
  const discard = () => { for (const c of files) revert(root, c); };
  if (code !== 0) {
    discard();
    return { files: [], error: `the docs writer failed (exit ${code}, see ${logFile}); nothing kept. Try again, or ship without docs: --no-docs` };
  }
  const said = readFileSync(logFile, 'utf8').match(/^DOCS:.*(?:\n(?!\s*$).*)*/m)?.[0];
  if (!files.length) {
    say.dim(`docs: nothing written${said ? ` (${said.replace(/\s+/g, ' ').replace(/^DOCS:\s*/, '')})` : ''}`);
    return { files: [] };
  }

  show(root, files);
  for (let interactive = !yes && process.stdin.isTTY && process.stdout.isTTY; interactive;) {
    const a = await ask('Keep these docs? [Y/n/e] ');
    if (a === null) { console.log(); discard(); return { files: [], error: 'no answer to "Keep these docs?": the docs are discarded and nothing was shipped. Run it again (--yes keeps them without asking).' }; }
    if (a === 'n' || a === 'no') { discard(); say.dim('docs discarded'); return { files: [] }; }
    if (a !== 'e' && a !== 'edit') break;
    const editor = process.env.VISUAL || process.env.EDITOR || 'vi';
    spawnSync(`${editor} ${files.map((c) => `'${join(root, c.path).replaceAll("'", "'\\''")}'`).join(' ')}`, { stdio: 'inherit', shell: true });
    files = changed(root).filter((c) => !before.has(c.path));   // the person's edits are theirs: no fence
    if (!files.length) { say.dim('docs: nothing left to keep'); return { files: [] }; }
    show(root, files);
  }

  const paths = files.map((c) => c.path);
  const add = gitIn(root, 'add', '-A', '--', ...paths);
  // The project's hooks run (no --no-verify): docs that fail its checks don't ship.
  const commit = add.ok ? gitIn(root, 'commit', '-q', '-m', `Document ${title}`, '--', ...paths) : add;
  if (!commit.ok) {
    return { files: [], error: `committing the docs failed (a git hook?):\n${[commit.out, commit.err].filter(Boolean).join('\n')}\nThe docs are still in ${root}, uncommitted: fix and commit them (or drop them), then run it again; --no-docs skips this step.` };
  }
  emit('docs_saved', { files: paths });
  return { files: paths };
}

// The --doc path as the feature's root sees it: relative to where pil was started,
// and a main-checkout path maps to the same path in the worktree.
export function docPathIn(doc, { callerCwd, root, mainRoot }) {
  if (!doc) return '';
  const abs = resolve(callerCwd, doc);
  const inside = (top) => { const r = relative(top, abs); return r && !r.startsWith('..') ? r : null; };
  return inside(root) ?? inside(mainRoot) ?? abs;
}
