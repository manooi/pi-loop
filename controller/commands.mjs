// The other commands: spec, plan, import, status, mark, init-config.

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, relative, resolve } from 'node:path';
import {
  APPEND, ARGS, CALLER_CWD, CONFIG_FILE, LOG_DIR, MODEL, PLAN_FILE, PLAN_MD, PRINT, READ_ONLY_PI_ARGS, REPLACE, ROOT, SPEC_FILE, STATE, die, configText,
} from './config.mjs';
import { KINDS, TESTS, findTask, importMarkdown, loadPlan, openTasks, renderPlan, tasksFromPlanner } from './plan.mjs';
import { markDone, readPlan, specPath, writePlan } from './store.mjs';
import { fillPrompt } from './prompt.mjs';
import { dirtyFiles, runPi } from './shell.mjs';
import { say } from './say.mjs';

// ── spec ────────────────────────────────────────────────────────────
// pi writes .pi-loop/spec.md. Interactive by default, so it can ask questions.
// pi can't limit writes to one file, so: check afterwards that nothing else changed.
export async function spec() {
  const idea = ARGS.join(' ').trim();
  if (!idea && !existsSync(SPEC_FILE)) die('Usage: pi-loop spec "<what you want to build>"');
  const before = new Set(dirtyFiles());
  const system = fillPrompt('spec-writer.md', null, { spec: SPEC_FILE });
  const message = idea
    ? `Idea: ${idea}${PRINT ? '\n\nDo not ask questions: make sensible choices and list them under "## Assumptions".' : ''}`
    : `Review and improve the existing spec at ${SPEC_FILE}.`;
  const args = ['--append-system-prompt', system, '--tools', 'read,grep,find,ls,write', '--no-session'];
  if (MODEL) args.push('--model', MODEL);
  if (PRINT) args.push('-p');
  args.push(message);

  if (!PRINT) say.dim(`pi opens interactively. Answer its questions; it writes ${SPEC_FILE}. Exit pi when done.`);
  spawnSync('pi', args, { stdio: 'inherit' });

  const changed = dirtyFiles().filter((l) => !before.has(l));
  if (changed.length) {
    say.fail('The spec writer changed files outside .pi-loop/ (it should not have):');
    console.log(changed.map((l) => `  ${l}`).join('\n'));
    console.log('Check with `git status` / `git diff`, and undo what you don\'t want.');
  }
  if (!existsSync(SPEC_FILE)) die(`No ${SPEC_FILE} was written.`);
  say.ok(`Spec: ${SPEC_FILE}. Read it, edit it, then: pi-loop plan`);
}

// ── plan ────────────────────────────────────────────────────────────
// A read-only pi run turns the spec into tasks (a JSON array at the end).
export async function plan() {
  const existing = loadPlan(PLAN_FILE);
  if (existing && !REPLACE && !APPEND) die(`${PLAN_FILE} exists. Use --replace (start over) or --append (add tasks for new parts of the spec).`);
  const specFile = existing?.source ?? SPEC_FILE;
  if (!existsSync(specFile)) die(`No spec at ${specFile}. Write one: pi-loop spec "<idea>" (or by hand).`);

  const current = APPEND && existing
    ? `\n## Existing tasks (keep them; add ONLY tasks for parts of the spec they don't cover — an empty array is fine)\n${existing.tasks.map((t) => `- [${t.status === 'done' ? 'x' : ' '}] ${t.id}: ${t.desc}`).join('\n')}\n`
    : '';
  const prompt = fillPrompt('planner.md', existing, { existing: current, spec: specFile });
  const logFile = `${LOG_DIR}/plan-${Date.now()}.log`;
  say.dim(`planner log: ${logFile}`);
  const code = await runPi(prompt, logFile, { model: MODEL, extra: [...READ_ONLY_PI_ARGS, `@${specFile}`] });
  if (code !== 0) die(`planner: pi exit ${code}`);

  const items = parsePlannerJson(readFileSync(logFile, 'utf8'));
  if (!items) die(`planner gave no JSON task list (see ${logFile})`);
  const keep = APPEND && existing ? existing.tasks : [];
  const tasks = tasksFromPlanner(items, keep);
  if (!tasks.length && !keep.length) die(`planner returned no tasks (see ${logFile})`);

  const next = { source: specFile, tasks: [...keep, ...tasks] };
  writePlan(next);
  console.log(renderPlan(next));
  say.ok(`${tasks.length} task(s) ${APPEND ? 'added' : 'planned'}. Edit with \`pi-loop mark\`, then run: pi-loop`);
}

// Last ```json block holding an array.
function parsePlannerJson(output) {
  const blocks = [...output.matchAll(/```json\s*\n([\s\S]*?)\n\s*```/g)];
  for (const b of blocks.reverse()) {
    try { const v = JSON.parse(b[1]); if (Array.isArray(v)) return v; } catch { /* try the previous one */ }
  }
  return null;
}

// ── import ──────────────────────────────────────────────────────────
// A markdown checklist becomes the plan; the file itself is the spec.
// Inside the repo: referenced (boxes get ticked there). Outside: copied into .pi-loop/.
export function importFile() {
  const [file] = ARGS;
  if (!file) die('Usage: pi-loop import FILE');
  const abs = resolve(CALLER_CWD, file);
  if (!existsSync(abs)) die(`${abs} not found`);
  if (loadPlan(PLAN_FILE) && !REPLACE) die(`${PLAN_FILE} exists. Use --replace to import over it.`);

  let source = relative(ROOT, abs);
  if (source.startsWith('..') || source.startsWith('/')) {
    source = `${STATE}/source-${basename(abs)}`;   // not plan.md: that name is the generated view
    copyFileSync(abs, source);
    say.dim(`${file} is outside this repo: copied to ${source}`);
  }
  const tasks = importMarkdown(readFileSync(source, 'utf8'));
  if (!tasks.length) die(`No "- [ ]" checkboxes found in ${file}.`);

  const plan = { source, tasks };
  writePlan(plan);
  console.log(renderPlan(plan));
  const n = (f) => tasks.filter(f).length;
  say.ok(`Imported ${tasks.length} tasks (${n((t) => t.status === 'done')} already done, ${n((t) => t.tests === 'red-ok')} red-ok, ${n((t) => t.kind === 'manual')} manual).`);
  say.dim('red-ok/manual are guesses from the text — fix any with `pi-loop mark ID STATE`.');
}

// ── status ──────────────────────────────────────────────────────────
export function status() {
  const plan = readPlan();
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
  if (!id || !STATES.includes(state)) die(`Usage: pi-loop mark ID ${STATES.join('|')}`);
  const plan = readPlan();
  const task = findTask(plan, id);
  if (!task) die(`No task ${id}. See: pi-loop status`);

  if (state === 'done') markDone(plan, task);
  else {
    if (state === 'open') task.status = 'open';
    if (KINDS.includes(state)) task.kind = state;
    if (TESTS.includes(state)) task.tests = state;
    writePlan(plan);
  }
  say.ok(`${id}: ${state}`);
  if (state === 'done' && task.raw != null) say.dim(`Ticked in ${plan.source} too; the next loop's commit includes it.`);
}


// ── init-config ─────────────────────────────────────────────────────
// Write every run option to config.json: flags given now, else what's there, else defaults.
export function initConfig() {
  const had = existsSync(CONFIG_FILE);
  writeFileSync(CONFIG_FILE, configText());
  console.log(readFileSync(CONFIG_FILE, 'utf8').trimEnd());
  say.ok(`${had ? 'Updated' : 'Wrote'} ${CONFIG_FILE}. Each option has a comment; flags still override it.`);
}
