// The other commands: new, spec, plan, list, status, mark, orch, merge, ship, init-config.

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { styleText } from 'node:util';
import {
  ARGS, CALLER_CWD, CONFIG_FILE, DOCS, DOCS_AGENT, DOCS_MODEL, DOC_COMMIT, DOC_PATH, HOME, JSON_OUT, LOG_DIR, MAIN_ROOT, ORCH_AGENT, ORCH_COMPACT_ARGS, ORCH_MODEL, PI_MODEL, SAVED_ORCH_SESSION, PLAN_FILE, PLAN_MD, PRINT, PROGRESS, REPLACE, ROOT, ROOT_FEATURE, SPEC_FILE, STATE, STYLE, WORK, WORK_DIR, WORK_FLAG, YES,
  die, configText, ensureState, promptFile, features, gitignoreChangeIsOurs, isWorkPath, listWorks, newWork, requireWork, setWork, slugify, untrackWork,
} from './config.mjs';
import { KINDS, TESTS, draftOf, findTask, importMarkdown, loadPlan, openTasks, renderPlan, tasksFromDraft, tasksFromPlanner } from './plan.mjs';
import { markDone, readPlan, specPath, writePlan } from './store.mjs';
import { fillPrompt } from './prompt.mjs';
import { interactiveCommand, sessionLabel } from './agents.mjs';
import { dirtyFiles, git, runAgent, statusPath } from './shell.mjs';
import { say } from './say.mjs';
import { emit, readEvents, setEventTarget } from './events.mjs';
import { isLocked } from './lock.mjs';
import { featureStage, nextWorkName, pickWork, workNumber } from './work.mjs';
import { branchOf, createWorktree, gitIn, mergeFeature, worktreeFeature } from './worktree.mjs';
import { alreadyRebuilt, rawTag, shipBranch } from './ship.mjs';
import { docPathIn, writeDocs } from './docs.mjs';

// A stage (spec, plan) failed after its stage_start: say so in the events, then stop.
function stageDie(stage, msg) {
  emit('stage_end', { stage, code: 1 });
  die(msg);
}
const planSaved = (plan) => emit('plan_saved', { tasks: plan.tasks.length, open: openTasks(plan).length, gate: plan.gate ?? null });

// ── spec ────────────────────────────────────────────────────────────
// pi writes pil/NNN-<idea>/spec.md. Interactive by default, so it can ask questions.
// An idea starts a new work folder (unless --work names one); no idea = improve the
// current folder's spec. pi can't limit writes to one file, so: check afterwards
// that nothing else changed.
export async function spec() {
  const idea = ARGS.join(' ').trim();
  const created = idea && !WORK_FLAG && !ROOT_FEATURE;   // a feature's worktree: its own folder
  if (created) newWork(slugify(idea));
  else if (!idea) requireWork();
  if (!idea && !existsSync(SPEC_FILE)) die('Usage: pil spec "<what you want to build>"');
  const before = new Set(dirtyFiles());
  const system = fillPrompt('spec-writer.md', null, { spec: SPEC_FILE });
  const message = idea
    ? `Idea: ${idea}${PRINT ? '\n\nDo not ask questions: make sensible choices and list them under "## Assumptions".' : ''}`
    : `Review and improve the existing spec at ${SPEC_FILE}.`;
  const args = ['--append-system-prompt', system, ...writeOnlyArgs(), '--no-session'];
  if (PI_MODEL) args.push('--model', PI_MODEL);
  if (PRINT) args.push('-p');
  args.push(message);

  if (!PRINT) say.dim(`pi opens interactively. Answer its questions; it writes ${SPEC_FILE}. Exit pi when done.`);
  emit('stage_start', { stage: 'spec' });
  const r = spawnSync('pi', args, { stdio: 'inherit', env: writeOnlyEnv(SPEC_FILE) });

  warnOutside(before, 'The spec writer');
  if (!existsSync(SPEC_FILE)) {
    if (created) rmSync(WORK_DIR, { recursive: true, force: true });   // don't leave an empty folder
    else emit('stage_end', { stage: 'spec', code: r.status || 1 });
    die(`No ${SPEC_FILE} was written.`);
  }
  emit('spec_saved', { path: SPEC_FILE });
  emit('stage_end', { stage: 'spec', code: r.status ?? 1 });
  say.ok(`Spec: ${SPEC_FILE}. Read it, edit it, then: pil plan`);
}

// Agents that write one file (spec writer: spec.md, planner: its draft): read/search
// tools plus write, no MCP, and extensions/write-guard.ts blocks writes to any other
// file (pi itself can't limit write to a path).
const writeOnlyArgs = () => ['--tools', 'read,grep,find,ls,write', '--no-mcp', '-e', resolve(HOME, 'extensions/write-guard.ts')];
const writeOnlyEnv = (file) => ({ ...process.env, PIL_WRITE_ONLY: resolve(file) });

// An agent that may write only inside pil/ changed something else anyway: say so.
// before: `git status --porcelain` lines from before it ran.
function warnOutside(before, who) {
  const changed = dirtyFiles().filter((l) => !before.has(l) && !statusPath(l).startsWith(`${STATE}/`));
  if (!changed.length) return;
  say.fail(`${who} changed files outside ${STATE}/ (it should not have):`);
  console.log(changed.map((l) => `  ${l}`).join('\n'));
  console.log('Check with `git status` / `git diff`, and undo what you don\'t want.');
}

// ── plan ────────────────────────────────────────────────────────────
// plan FILE: a markdown checklist is the plan (see planFromFile).
// plan: pi plans the work folder's spec.md with you, interactively (planChat).
// plan adjust: the same, but only for a folder that has a plan (say so clearly).
// plan --print: one read-only pi run, no questions (a JSON block at the end).
export async function plan() {
  if (ARGS[0] === 'adjust' && ARGS.length === 1) {
    requireWork();
    if (!loadPlan(PLAN_FILE)) die(`No plan in ${WORK_DIR}/ to adjust. Make one: pil plan`);
    if (PRINT || REPLACE) die('pil plan adjust is interactive and keeps the plan: no --print or --replace.');
    return planChat('adjust');
  }
  if (ARGS.length) return planFromFile();
  requireWork();
  if (!PRINT) return planChat();
  const existing = loadPlan(PLAN_FILE);
  if (existing && !REPLACE) die(`${PLAN_FILE} exists. Use --replace to plan it again from scratch, or drop --print to change it with pi.`);
  const specFile = existing?.source ?? SPEC_FILE;
  if (!existsSync(specFile)) die(`No spec at ${specFile}. Write one: pil spec "<idea>" (or by hand).`);
  say.dim(`work: ${WORK_DIR}/`);

  const prompt = fillPrompt('planner.md', existing, { existing: '', spec: specFile, mode: fillPrompt('planner-print.md', existing) });
  const logFile = `${LOG_DIR}/plan-${Date.now()}.log`;
  say.dim(`planner log: ${logFile}`);
  emit('stage_start', { stage: 'plan', mode: 'print' });
  const code = await runAgent(prompt, logFile, { agent: 'pi', model: PI_MODEL, readOnly: true, attach: [specFile] });
  if (code !== 0) stageDie('plan', `planner: pi exit ${code}`);

  const answer = parsePlannerJson(readFileSync(logFile, 'utf8'));
  if (!answer) stageDie('plan', `planner gave no JSON task list (see ${logFile})`);
  const { tasks: items, gate } = answer;
  const tasks = tasksFromPlanner(items);
  if (!tasks.length) stageDie('plan', `planner returned no tasks (see ${logFile})`);

  const next = { source: specFile, gate: gate || existing?.gate || null, tasks };
  writePlan(next);
  planSaved(next);
  emit('stage_end', { stage: 'plan', code: 0 });
  console.log(renderPlan(next));
  say.ok(`${tasks.length} task(s) planned. Change them with \`pil plan adjust\`, then run: pil`);
  gateNote(next);
}

// Interactive: pi talks the plan through with you and keeps it in a draft file
// (git-ignored, in logs/). When you exit pi, the draft becomes plan.json: tasks it
// kept by id keep their progress. --replace starts from an empty draft.
async function planChat(mode = 'chat') {
  const existing = loadPlan(PLAN_FILE);
  const specFile = existing?.source ?? SPEC_FILE;
  if (!existsSync(specFile)) die(`No spec at ${specFile}. Write one: pil spec "<idea>" (or by hand).`);
  say.dim(`work: ${WORK_DIR}/`);

  const draftFile = `${LOG_DIR}/plan-draft.json`;
  const start = REPLACE || !existing ? { gate: existing?.gate ?? '', tasks: [] } : draftOf(existing);
  writeFileSync(draftFile, JSON.stringify(start, null, 2) + '\n');
  const stuck = REPLACE ? [] : openTasks(existing ?? { tasks: [] }).filter((t) => t.lastFailure);
  const current = start.tasks.length
    ? `\n## Current plan\n${draftFile} holds it now (${start.tasks.length} tasks, ${start.tasks.filter((t) => t.status === 'done').length} done). Change it with the user; don't start over unless they ask.\n`
      + (existsSync(PROGRESS) ? `Notes the workers left: ${PROGRESS}.\n` : '')
      + blockers(stuck)
    : '';
  const system = fillPrompt('planner.md', existing, { existing: current, spec: specFile, mode: fillPrompt('planner-chat.md', existing, { draft: draftFile }) });
  const args = ['--append-system-prompt', system, ...writeOnlyArgs(), '--no-session'];
  if (PI_MODEL) args.push('--model', PI_MODEL);
  const ask = stuck.length ? `The loop is stuck on ${stuck.map((t) => t.id).join(', ')}. Show me the plan, why it's stuck, and how you would change the plan to get past it.`
    : start.tasks.length ? 'Show me the current plan and what you would change.' : 'Plan this spec.';
  args.push(`@${specFile}`, ask);

  const before = new Set(dirtyFiles());
  say.dim(`pi opens interactively. Talk the plan through; it keeps it in ${draftFile}. Exit pi to save it.`);
  emit('stage_start', { stage: 'plan', mode });
  const r = spawnSync('pi', args, { stdio: 'inherit', env: writeOnlyEnv(draftFile) });
  warnOutside(before, 'The planner');

  let draft;
  try { draft = JSON.parse(readFileSync(draftFile, 'utf8')); } catch (err) { stageDie('plan', `${draftFile}: ${err.message}. Plan not changed: run pil plan again.`); }
  const items = Array.isArray(draft?.tasks) ? draft.tasks : [];
  const tasks = tasksFromDraft(items, existing?.tasks ?? []);
  if (!tasks.length) stageDie('plan', `No tasks in ${draftFile}. Plan not changed.`);
  const gate = typeof draft.gate === 'string' && draft.gate.trim() ? draft.gate.trim() : null;

  const dropped = (existing?.tasks ?? []).filter((t) => !tasks.some((x) => x.id === t.id));
  const next = { source: specFile, gate, tasks };
  writePlan(next);
  planSaved(next);
  emit('stage_end', { stage: 'plan', code: r.status ?? 1 });
  console.log(renderPlan(next));
  say.ok(`${tasks.length} task(s) saved to ${PLAN_FILE}${dropped.length ? ` (removed: ${dropped.map((t) => t.id).join(', ')})` : ''}. Run: pil`);
  gateNote(next);
}

// Open tasks whose last attempt failed, with the failure (cut short), for the planner.
const MAX_BLOCKER = 1500;
function blockers(tasks) {
  if (!tasks.length) return '';
  const cut = (s) => (s.length > MAX_BLOCKER ? `${s.slice(0, MAX_BLOCKER)}\n[...cut]` : s);
  return `\n## Blocked tasks\nThe loop failed on these. Help the user get past it: a task before it, a split, a rewording, making it manual, or dropping it. Rewording a task clears its failure.\n`
    + tasks.map((t) => `\n### ${t.id}: ${t.desc}\n\`\`\`\n${cut(t.lastFailure)}\n\`\`\`\n`).join('');
}

// Last ```json block holding {"gate": "...", "tasks": [...]} (or just the array,
// from an older prompt override). → { tasks, gate } or null.
function parsePlannerJson(output) {
  const blocks = [...output.matchAll(/```json\s*\n([\s\S]*?)\n\s*```/g)];
  for (const b of blocks.reverse()) {
    try {
      const v = JSON.parse(b[1]);
      if (Array.isArray(v)) return { tasks: v, gate: null };
      if (v && Array.isArray(v.tasks)) return { tasks: v.tasks, gate: typeof v.gate === 'string' ? v.gate.trim() || null : null };
    } catch { /* try the previous one */ }
  }
  return null;
}

// Which command will gate the tasks, and how to change it.
function gateNote(plan) {
  if (plan.gate) return say.dim(`test gate: ${plan.gate} (planner's pick, "gate" in ${PLAN_FILE}; edit it there if wrong)`);
  say.dim(`test gate: not known yet. The first worker finds it, the reviewer checks it, and it's saved as "gate" in ${PLAN_FILE}.`);
}

// ── plan FILE ───────────────────────────────────────────────────────
// A markdown checklist becomes the plan, in a new work folder pil/NNN-<file name>/.
// The file is copied there as spec.md (pil's own copy, git-ignored like the folder).
// The plan's source stays the original, repo-relative, so its boxes get ticked in the
// project's own file as tasks pass and ship with the code. A file outside the repo:
// the copy is the source. A work folder's own spec.md is read again in place (needs --replace).
function planFromFile() {
  const [file, ...extra] = ARGS;
  if (extra.length) die('Usage: pil plan [FILE | adjust]');
  const abs = resolve(CALLER_CWD, file);
  if (!existsSync(abs)) die(`${abs} not found`);
  const text = readFileSync(abs, 'utf8');
  const tasks = importMarkdown(text);
  if (!tasks.length) die(`No "- [ ]" checkboxes found in ${file}.`);

  const inRepo = repoPath(abs, text);
  const rel = inRepo ?? relative(ROOT, abs);
  const own = rel.match(new RegExp(`^${STATE}/([^/]+)/spec\\.md$`));
  if (own && listWorks().includes(own[1])) {
    setWork(own[1]);
    if (loadPlan(PLAN_FILE) && !REPLACE) die(`${PLAN_FILE} exists. Use --replace to plan ${WORK} again from its spec.`);
  } else {
    if (ROOT_FEATURE) {   // a feature's worktree: the file becomes its spec
      if (WORK !== ROOT_FEATURE) die(`In ${ROOT_FEATURE}'s worktree, pil plan FILE plans ${ROOT_FEATURE}: leave out --work.`);
      if (existsSync(SPEC_FILE)) die(`${WORK} has a spec already (${SPEC_FILE}). Plan it with: pil plan`);
    } else {
      if (WORK_FLAG) die('pil plan FILE starts a new work folder: leave out --work.');
      newWork(slugify(basename(abs).replace(/\.[^.]+$/, '')));
    }
    copyFileSync(abs, SPEC_FILE);
    say.dim(`${file} copied to ${SPEC_FILE}${inRepo ? ` (its boxes get ticked in ${inRepo})` : ''}`);
  }

  const plan = { source: own ? SPEC_FILE : inRepo ?? SPEC_FILE, gate: loadPlan(PLAN_FILE)?.gate ?? null, tasks };
  emit('stage_start', { stage: 'plan', mode: 'file' });
  writePlan(plan);
  planSaved(plan);
  emit('stage_end', { stage: 'plan', code: 0 });
  console.log(renderPlan(plan));
  const n = (f) => tasks.filter(f).length;
  say.ok(`${WORK}: ${tasks.length} tasks (${n((t) => t.status === 'done')} already done, ${n((t) => t.tests === 'red-ok')} red-ok, ${n((t) => t.kind === 'manual')} manual).`);
  say.dim('red-ok/manual are guesses from the text — fix any with `pil mark ID STATE`.');
  gateNote(plan);
}

// abs as a path in ROOT (repo-relative), or null if it's outside. Run from the main
// checkout for a worktree feature (pil -w N plan FILE), a file of the main checkout
// counts when the worktree has the same file (committed before pil new).
function repoPath(abs, text) {
  const inside = (root) => { const r = relative(root, abs); return r && !r.startsWith('..') && !isAbsolute(r) ? r : null; };
  const here = inside(ROOT);
  if (here || ROOT === MAIN_ROOT) return here;
  const there = inside(MAIN_ROOT);
  const twin = there && join(ROOT, there);
  return twin && existsSync(twin) && readFileSync(twin, 'utf8') === text ? there : null;
}

// ── list ────────────────────────────────────────────────────────────
// One feature's state, for list --json and status --json (and the text list).
//   f: { name, root, dir, worktree } (worktree.mjs listFeatures)
const branches = new Map();   // root → its branch
const branchAt = (root) => {
  if (!branches.has(root)) branches.set(root, gitIn(root, 'symbolic-ref', '--short', '-q', 'HEAD').out || 'HEAD');
  return branches.get(root);
};
export function featureEntry(f) {
  const plan = loadPlan(join(f.dir, 'plan.json'));
  const events = readEvents(f.dir);
  const running = Boolean(isLocked(f.dir));
  const done = plan ? plan.tasks.filter((t) => t.status === 'done').length : 0;
  return {
    work: f.name, number: workNumber(f.name), root: f.root, worktree: f.worktree, branch: branchAt(f.root),
    stage: featureStage({ hasSpec: existsSync(join(f.dir, 'spec.md')), plan, locked: running, events }),
    tasks: { done, total: plan?.tasks.length ?? 0 }, running, gate: plan?.gate ?? null, last: events.at(-1) ?? null,
  };
}

// Every feature (main checkout and worktrees), with its stage and progress.
// "*" = the one other commands use.
export function list() {
  const all = features().map(featureEntry);
  if (JSON_OUT) return console.log(JSON.stringify(all, null, 2));
  if (!all.length) return say.dim('No work in pil/ yet. Start one: pil new "<idea>", pil plan FILE, or pil spec "<idea>"');
  const wide = Math.max(...all.map((e) => e.branch.length));
  for (const e of all) {
    const p = e.tasks;
    const state = !p.total ? 'no plan yet' : p.done === p.total ? `done (${p.done})` : `${p.done}/${p.total} done`;
    const here = e.work === WORK && e.root === ROOT;
    console.log(`${here ? '*' : ' '} ${e.work.padEnd(40)} ${e.stage.padEnd(8)} ${e.branch.padEnd(wide)}  ${state}`);
  }
  say.dim('* = used by run/status/mark/plan. Pick another with --work NUM.');
}

// ── status ──────────────────────────────────────────────────────────
export function status() {
  if (JSON_OUT) {
    requireWork();
    const f = { name: WORK, root: ROOT, dir: join(ROOT, WORK_DIR), worktree: worktreeFeature(MAIN_ROOT, ROOT) === WORK };
    const tasks = (loadPlan(PLAN_FILE)?.tasks ?? []).map(({ id, desc, status: s, kind, tests, lastFailure }) => ({ id, desc, status: s, kind, tests, lastFailure }));
    const entry = featureEntry(f);
    return console.log(JSON.stringify({ ...entry, progress: entry.tasks, tasks }, null, 2));   // tasks: the list; progress: its counts
  }
  const plan = readPlan();
  say.dim(`work: ${WORK_DIR}/  (all: pil list)`);
  console.log(renderPlan(plan));
  for (const t of openTasks(plan).filter((x) => x.lastFailure)) {
    say.fail(`${t.id} last failure:`);
    console.log(t.lastFailure.split('\n').slice(0, 8).map((l) => `  ${l}`).join('\n'));
  }
  const open = openTasks(plan);
  say.dim(open.length ? `${open.length} open · next: ${open[0].id}${open[0].kind === 'manual' ? ' (manual)' : ''} · view: ${PLAN_MD} · spec: ${specPath(plan)}` : 'All tasks done.');
}

// ── mark ────────────────────────────────────────────────────────────
export function mark() {
  const [id, state] = ARGS;
  const STATES = ['done', 'open', ...KINDS, ...TESTS];
  if (!id || !STATES.includes(state)) die(`Usage: pil mark ID ${STATES.join('|')}`);
  const plan = readPlan();
  const task = findTask(plan, id);
  if (!task) die(`No task ${id}. See: pil status`);

  if (state === 'done') markDone(plan, task);
  else {
    if (state === 'open') { task.status = 'open'; delete task.passCommit; delete task.commit; }   // not shipped as done
    if (KINDS.includes(state)) task.kind = state;
    if (TESTS.includes(state)) task.tests = state;
    writePlan(plan);
  }
  say.ok(`${id}: ${state}`);
  if (state === 'done' && task.raw != null) say.dim(`Ticked in ${plan.source} too; the next loop's commit includes it.`);
}


// ── init-config ─────────────────────────────────────────────────────
// Write every run option to config.json: flags given now, else what's there, else defaults.
// ── orch ────────────────────────────────────────────────────────────
// Open the work folder's orchestrator session interactively, in pi or claude (no
// /resume hunting): same session, model and read-only tools as in the loop. What you
// tell it stays in its memory, so it steers the next run's choices.
export function orch() {
  requireWork();
  if (ARGS.length) die('Usage: pil orch (pick another session with --orch-session ID)');
  if (!SAVED_ORCH_SESSION) die(`No orchestrator session in ${WORK_DIR} yet: it starts with the first loop of pil --orchestrator.`);
  const lock = isLocked(WORK_DIR);
  if (lock) die(`pil is running in ${WORK_DIR} (pid ${lock.pid} since ${lock.started}): both would write to the orchestrator session. Try again when it stops.`);
  const { cmd, args, error } = interactiveCommand(ORCH_AGENT, { model: ORCH_MODEL, session: SAVED_ORCH_SESSION, readOnly: true, piArgs: ORCH_COMPACT_ARGS });
  if (error) die(`${error} Is the orchestrator agent the one the run used (--orch-agent)?`);
  say.dim(`orchestrator session ${sessionLabel(ORCH_AGENT, SAVED_ORCH_SESSION)} (read-only tools). Exit ${cmd} to return.`);
  say.dim('Not while pil runs in this folder: both would write to the session.');
  const r = spawnSync(cmd, args, { stdio: 'inherit' });
  if (r.error) die(`could not start ${cmd}: ${r.error.message}`);
  process.exitCode = r.status ?? 1;
}

export function initConfig() {
  const had = existsSync(CONFIG_FILE);
  writeFileSync(CONFIG_FILE, configText());
  console.log(readFileSync(CONFIG_FILE, 'utf8').trimEnd());
  say.ok(`${had ? 'Updated' : 'Wrote'} ${CONFIG_FILE}. Each option has a comment; flags still override it.`);
}

// ── new ─────────────────────────────────────────────────────────────
// A feature in its own worktree: .pil-worktrees/NNN-slug/ on the branch pil/NNN-slug,
// made from the main checkout's HEAD. Its pil/NNN-slug/ is git-ignored; the branch's
// first commit holds pil's .gitignore lines (or nothing), so the worktree starts
// clean and the branch has its own start. Prints the name
// alone on stdout (scripts read it); the hints go to stderr.
export function newFeature() {
  const idea = ARGS.join(' ').trim();
  if (!idea) die('Usage: pil new "<idea>"');
  const name = nextWorkName(listWorks(), slugify(idea));
  const made = createWorktree(MAIN_ROOT, name);
  if (made.error) die(`pil new: ${made.error}`);
  mkdirSync(join(made.path, STATE, name), { recursive: true });
  ensureState(made.path);
  untrackWork(made.path, { quiet: true });   // folders an older version committed: removed in this commit
  gitIn(made.path, 'add', '--', '.gitignore');
  // --no-verify: only pil's own lines; a hook that runs the tests has nothing to check yet.
  const commit = gitIn(made.path, 'commit', '-q', '--no-verify', '--allow-empty', '-m', `${name.slice(0, name.indexOf('-'))} start: ${idea}`);
  console.log(name);
  const hint = (m) => console.error(styleText('dim', m));
  if (!commit.ok) hint(`(could not make the start commit on its branch: ${commit.err.split('\n')[0]})`);
  hint(`worktree: ${made.path}  branch: pil/${name}`);
  hint(`next: pil -w ${workNumber(name)} spec "${idea.replace(/"/g, '\\"')}"`);
}

// ── merge ───────────────────────────────────────────────────────────
// Merge a worktree feature into the main checkout's branch, then remove its worktree
// and branch (worktree.mjs mergeFeature). Never pushes. In the worktree first: the
// docs step, then the history rebuilt to clean commits (shipFeature). Its work folder
// (git-ignored) is copied to the main checkout's pil/NNN-slug/.
export async function merge() {
  const [arg, ...extra] = ARGS;
  if (!arg || extra.length) die('Usage: pil merge NUM [--style tasks|squash|raw] [--doc-commit last|separate] [--no-docs | --doc PATH] [--yes]');
  if (ROOT !== MAIN_ROOT) die(`pil merge runs in the main checkout (${MAIN_ROOT}), not in a worktree.`);
  const wts = features().filter((f) => f.worktree);
  const picked = pickWork(wts.map((f) => ({ name: f.name, open: false })), arg);
  if (picked.error) die(`${picked.error.replace(/^--work /, 'pil merge ').replace('no such folder in pil/', 'no feature with a worktree')}`);
  const f = wts.find((x) => x.name === picked.name);
  const lock = isLocked(f.dir);
  if (lock) die(`${f.name} is running (pid ${lock.pid} since ${lock.started}). Merge it when the run stops.`);
  const ourIgnore = (l) => statusPath(l) === '.gitignore' && gitignoreChangeIsOurs();
  const dirty = dirtyFiles();
  const others = dirty.filter((l) => !ourIgnore(l) && !isWorkPath(statusPath(l)));
  if (others.length) die(`The main checkout has uncommitted changes (commit or stash them first):\n${others.map((l) => `  ${l}`).join('\n')}`);
  const wtDirty = gitIn(f.root, 'status', '--porcelain').out.split('\n').filter(Boolean);
  if (wtDirty.length) die(`${f.name}'s worktree has uncommitted changes (commit or drop them first):\n${wtDirty.map((l) => `  ${l}`).join('\n')}`);
  // pil's own uncommitted .gitignore lines: set aside, since the branch may change
  // .gitignore too (git would refuse to merge over them). ensureState adds them back.
  if (dirty.some(ourIgnore)) {
    if (gitIn(ROOT, 'ls-files', '--error-unmatch', '.gitignore').ok) git('checkout', '--', '.gitignore');
    else rmSync('.gitignore');
  }
  const into = gitIn(MAIN_ROOT, 'symbolic-ref', '--short', '-q', 'HEAD').out;
  const base = into && gitIn(MAIN_ROOT, 'merge-base', into, branchOf(f.name)).out;
  if (!base) die(`pil merge: ${branchOf(f.name)} has no common commit with ${into || 'the main checkout (detached HEAD)'}.`);

  setEventTarget(f.dir, f.name);   // the feature's events, copied over with its folder
  const shipped = await shipFeature({ root: f.root, name: f.name, dir: f.dir, base });
  if (!shipped.ok) { ensureState(); die(`✘ pil merge ${f.name}: ${shipped.error}`); }
  const r = mergeFeature(MAIN_ROOT, f.name, { state: STATE });
  ensureState();
  for (const line of r.did) say.ok(line);
  if (!r.ok) die(`✘ pil merge ${f.name}: ${r.error}`);
  say.dim('Nothing was pushed.');
}

// ── ship ────────────────────────────────────────────────────────────
// pil merge's rebuild for a plain checkout (no worktree): the current branch's
// history since the feature's first task becomes one commit per task. Refuses when
// that history is on a remote (rewriting it would need a force push), on a dirty
// tree, and while the folder's loop runs.
export async function ship() {
  if (ARGS.length) die('Usage: pil ship [--style tasks|squash|raw] [--doc-commit last|separate] [--no-docs | --doc PATH] [--yes]');
  if (ROOT_FEATURE) die(`${ROOT_FEATURE} has its own worktree: ship it with pil merge ${workNumber(ROOT_FEATURE)}, from the main checkout.`);
  const plan = readPlan();
  const lock = isLocked(WORK_DIR);
  if (lock) die(`${WORK} is running (pid ${lock.pid} since ${lock.started}). Ship it when the run stops.`);
  if (!gitIn(ROOT, 'symbolic-ref', '-q', 'HEAD').ok) die('pil ship: detached HEAD. Check out the feature\'s branch first.');
  const dirty = dirtyFiles().filter((l) => !isWorkPath(statusPath(l)));
  if (dirty.length) die(`Uncommitted changes (commit or stash them first):\n${dirty.map((l) => `  ${l}`).join('\n')}`);
  const base = earliestBase(plan.tasks.map((t) => t.base).filter(Boolean));
  if (!base) die(`${WORK} has no loop history to ship yet (no task has started).`);
  const first = gitIn(ROOT, 'rev-list', '--reverse', `${base}..HEAD`).out.split('\n')[0];
  const pushed = STYLE !== 'raw' && first && gitIn(ROOT, 'branch', '-r', '--contains', first).out.trim();
  if (pushed) die(`pil ship: the loop's commits are on a remote already (${pushed.split('\n').map((b) => b.trim()).join(', ')}). Rewriting them would need a force push, so pil leaves them as they are (--style raw ships them unchanged).`);
  const r = await shipFeature({ root: ROOT, name: WORK, dir: join(ROOT, WORK_DIR), base, plan });
  if (!r.ok) die(`✘ pil ship ${WORK}: ${r.error}`);
  say.dim('Nothing was pushed.');
}

// Of the tasks' bases, the one the others descend from (the first task's).
function earliestBase(bases) {
  const shas = [...new Set(bases)].filter((b) => gitIn(ROOT, 'merge-base', '--is-ancestor', b, 'HEAD').ok);
  return shas.find((b) => shas.every((o) => gitIn(ROOT, 'merge-base', '--is-ancestor', b, o).ok)) ?? null;
}

// The docs step, then the history base..HEAD of the branch checked out in root
// rebuilt (--style) and the branch moved to it; the gate runs on the new tip.
// → { ok } or { ok: false, error }.
async function shipFeature({ root, name, dir, base, plan = loadPlan(join(dir, 'plan.json')) }) {
  if (!plan) return { ok: false, error: `no plan in ${dir}` };
  // Open tasks: their failed attempts are on the branch, and would ship inside the
  // last task's commit. Finish them, or take them out of the plan, first.
  const open = openTasks(plan);
  if (open.length) {
    return { ok: false, error: `${open.length} task${open.length > 1 ? 's are' : ' is'} still open (${open.map((t) => `${t.id}${t.kind === 'manual' ? ' manual' : ''}`).join(', ')}). `
      + `Finish ${open.length > 1 ? 'them' : 'it'} (pil -w ${workNumber(name)}; pil mark ID done for manual ones) or drop ${open.length > 1 ? 'them' : 'it'} (pil -w ${workNumber(name)} plan adjust), then ship.` };
  }
  const title = featureTitle(plan, dir, name);
  if (DOCS) {   // commits the docs on the branch; the rebuild folds them in (--doc-commit)
    const docs = await writeDocs({
      root, work: name, dir, plan, title, agent: DOCS_AGENT, model: DOCS_MODEL, yes: YES,
      template: readFileSync(promptFile('docs-writer.md'), 'utf8'), extensions: resolve(HOME, 'extensions'),
      doc: docPathIn(DOC_PATH, { callerCwd: CALLER_CWD, root, mainRoot: MAIN_ROOT }),
    });
    if (docs.error) return { ok: false, error: `docs: ${docs.error}` };
    if (docs.files.length) say.ok(`Document ${title}: ${docs.files.join(', ')}`);
  } else if (DOC_PATH) return { ok: false, error: '--doc and --no-docs: pick one' };
  if (STYLE !== 'raw' && alreadyRebuilt(root, base, plan.tasks)) {
    say.dim(`${branchOf(name)} has no loop commits since ${base.slice(0, 7)}: rebuilt already, kept as it is`);
    return { ok: true };
  }
  const tag = rawTag(name);
  mkdirSync(join(dir, 'logs'), { recursive: true });
  const r = shipBranch(root, {
    base, tasks: plan.tasks, style: STYLE, doc: DOC_COMMIT, tag, title,
    gate: plan.gate, logFile: join(dir, 'logs', 'ship.test.log'),
  });
  if (!r.ok) return r;
  if (STYLE === 'raw') say.dim('--style raw: the loop\'s commits ship as they are');
  else {
    for (const c of r.commits) say.ok(`${c.sha.slice(0, 7)} ${c.subject}`);
    if (r.skipped.length) say.dim(`no change of their own, no commit: ${r.skipped.join(', ')}`);
    say.dim(`the loop's commits: tag ${tag} (${r.old.slice(0, 7)}), not pushed`);
  }
  emit('shipped', { style: STYLE, commits: r.commits.length, tag: r.tag });
  return { ok: true };
}

// The feature's name (squash's subject, the docs commit "Document <title>"): the
// spec's first heading, else the folder's slug in words.
export function featureTitle(plan, dir, name) {
  const spec = [plan.source && join(dir, '..', '..', plan.source), join(dir, 'spec.md')].find((p) => p && existsSync(p));
  const heading = spec && readFileSync(spec, 'utf8').match(/^#\s+(.+?)\s*$/m)?.[1];
  const slug = name.replace(/^\d+-/, '').replace(/-/g, ' ');
  return (heading ?? slug).replace(/^(Plan|Spec|Feature):\s*/i, '').replace(/^./, (c) => c.toUpperCase());
}
