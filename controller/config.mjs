// Command line + per-project config + paths.
// Run from inside any git repo: the repo root is the project, and pil's files live
// in <root>/pil/. The work folders (spec, plan, notes, logs) are pil's own and
// git-ignored (IGNORED); config.json and prompts/ are committed with the project.
// Option value: flag, else pil/config.json, else default.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { AGENTS, readOnlyArgs } from './agents.mjs';
import { loadPlan, savePlan } from './plan.mjs';
import { WORK_RE, nextWorkName, pickWork, slugify, workNumber } from './work.mjs';
import { WORKTREES, listFeatures, mainRoot, untrackWorkFolders, worktreeFeature } from './worktree.mjs';
import { DOC_COMMITS, STYLES } from './ship.mjs';
import { setEventTarget } from './events.mjs';
export { slugify };

export const USAGE = `Usage: pil [command] [options]

Each spec + plan gets its own folder, pil/NNN-name/ (e.g. pil/003-csv-export/): pil's
own notes, git-ignored. What ships is the code, one clean commit per task (pil merge,
pil ship). Commands use the newest folder with open tasks; --work picks another.
A feature made with \`pil new\` gets its own git worktree, .pil-worktrees/NNN-name/ on the
branch pil/NNN-name; --work NUM runs any command there.

Commands:
  run (default)        build the open tasks, one per loop; resumes where it stopped
                       (one run per folder: logs/run.lock)
  new "<idea>"         new feature in its own worktree + branch (from the main checkout's
                       HEAD); prints its name. Then: pil -w NUM spec "<idea>"
  spec "<idea>"        new folder; pi writes its spec.md (interactive; --print: no questions).
                       No idea: improve the current folder's spec
  plan FILE            new folder from your markdown checklist: FILE is copied in as
                       spec.md, its "- [ ]" boxes are the tasks (ticked in FILE itself
                       as tasks pass, so the ticks ship with the code)
  plan                 plan the folder's spec.md with pi, interactively: it shows the
                       tasks, you say what to change, exit pi to save. Run again to
                       refine (done tasks stay done). --replace: start over.
                       --print: no questions (needs --replace if it has a plan)
  plan adjust          change the current plan with pi: add, reorder, split, reword,
                       drop. It sees why the loop is stuck, if it is
  list                 all features (main checkout and worktrees): stage, branch, tasks
                       --json: one object per feature (for scripts)
  status               show the plan and last failures (--json: the feature + its tasks)
  merge NUM            merge a worktree feature into the main checkout's branch: its
                       history rebuilt to one commit per task first (--style), then ff,
                       else rebase it first (stops on a conflict); removes its worktree
                       and branch. Never pushes. Run it in the main checkout, clean
  ship                 the same rebuild for the current branch of a plain checkout
                       (no worktree): one commit per task. Refuses pushed history
  orch                 open the folder's orchestrator session (pi or claude), to ask it
                       things or steer it (not while pil runs in this folder)
  mark ID STATE        STATE: done | open | manual | code | red-ok | green
  up                   the project's tmux session: the director agent (window 0) with
                       the feature table and the event feed; attaches (see README)
  lead NUM             open (or show) the feature's window: its lead agent, resumed
                       --say "<text>": tell the lead something (from the director)
  pane STAGE [ARGS]    run spec|plan|run in the feature's stage pane, right of its lead
                       (pil pane spec "<idea>", pil pane plan [adjust], pil pane run).
                       run waits in a queue while --max-parallel features build
  dash                 the feature table, redrawn every 2s. --events: the event feed
                       of every feature. --status-line: one line for tmux's status bar
  init-config          write pil/config.json (shared by all folders) with every run option
                       (flags given are saved; existing values kept; null = default)

Run options:
  -w, --work NUM|NAME  which work folder (default: the newest with open tasks)
  --max-iters N        max loops in this run            (default 12)
  --max-retries N      attempts per task in this run    (default 2)
  --agent pi|claude    what runs the worker: pi, or Claude Code (claude -p)  (default pi)
  --model PATTERN      model for every agent            (default: the agent's own default)
  --review-agent A     what runs the reviewer           (default: same as --agent)
  --review-model P     model for the reviewer           (default: --model if same agent)
  --no-review          skip the reviewer step
  --no-resume-retries  retry in a fresh worker even after a test failure (default: the first
                       retry after failed tests continues the worker's pi session)
  --orchestrator       one long-lived agent picks tasks and writes briefs
  --orch-agent A       what runs the orchestrator       (default: same as --agent)
  --orch-model P       model for the orchestrator       (default: --model if same agent)
  --orch-session ID    orchestrator session             (default: the last one, else new)
  --orch-compact-pct N orchestrator compacts above N% of its window (default: compactPct in pi settings)
  --compact-ext PATH   load pi-compact-pct from a file  (only if the pi-extensions package isn't installed)
  --orch-max-calls N   fresh orchestrator session after N calls (default: never)
  --allow-dirty        start even with uncommitted changes (they go into the first loop's commit)
  --tmux               watch the agents work: a tmux window with a pane each for the
                       loop, the orchestrator, the worker (and its subagents), the reviewer
  --max-parallel N     features building at once from pil pane run (default 2)
  --step               pause after every loop
  --dry-run            print the next prompt, don't run pi
  -h, --help           show this help

Merge and ship options:
  --style S            tasks: one commit per task, the worker's message (default)
                       squash: one commit for the feature; raw: the loop's commits as is
                       The loop's commits stay in the tag pil/NNN-name-raw (not pushed)
  --doc-commit D       changes after the last task (docs, hand edits): last = in the
                       last task's commit (default), separate = their own commit
  --no-docs            skip the docs step: an agent writes the feature's docs the project's
                       way (only *.md outside pil/), pil shows them, asks, commits
                       "Document <feature>"
  --doc PATH           write the feature doc to this file (also when the project has no
                       docs convention)
  --yes                keep the docs without asking (no terminal: kept too)
  --docs-agent A       what runs the docs writer        (default: same as --agent)
  --docs-model P       model for the docs writer        (default: --model if same agent)

Defaults for run options can go in pil/config.json (pil init-config writes
them all, with comments):
  { "model": "sonnet", "orchestrator": { "enabled": true } }

The test command (the gate) is per work folder, in its plan.json: the planner
picks it, or the first worker finds it and the reviewer checks it.

Each work folder logs what happens (stages, loops, stops) to logs/events.jsonl.`;

const OPTIONS = {
  'max-iters':    { type: 'string' },
  'max-retries':  { type: 'string' },
  agent:          { type: 'string' },
  model:          { type: 'string' },
  'review-agent': { type: 'string' },
  'review-model': { type: 'string' },
  review:         { type: 'boolean' },   // --no-review turns it off
  'resume-retries': { type: 'boolean' }, // --no-resume-retries turns it off
  orchestrator:   { type: 'boolean' },
  'orch-agent':   { type: 'string' },
  'orch-model':   { type: 'string' },
  'orch-session': { type: 'string' },
  'orch-compact-pct': { type: 'string' },
  'compact-ext':  { type: 'string' },
  'orch-max-calls': { type: 'string' },
  'allow-dirty':  { type: 'boolean' },
  step:           { type: 'boolean' },
  tmux:           { type: 'boolean' },   // --no-tmux turns it off
  'dry-run':      { type: 'boolean' },
  print:          { type: 'boolean' },   // spec
  replace:        { type: 'boolean' },   // plan
  json:           { type: 'boolean' },   // list, status
  'max-parallel': { type: 'string' },    // pane run
  say:            { type: 'string' },    // lead
  events:         { type: 'boolean' },   // dash
  'status-line':  { type: 'boolean' },   // dash
  feature:        { type: 'boolean' },   // dash --feature: one feature's status pane
  style:          { type: 'string' },    // merge, ship
  'doc-commit':   { type: 'string' },    // merge, ship
  docs:           { type: 'boolean' },   // merge, ship: --no-docs turns it off
  doc:            { type: 'string' },    // merge, ship: the feature doc's file
  yes:            { type: 'boolean' },   // merge, ship: keep the docs without asking
  'docs-agent':   { type: 'string' },
  'docs-model':   { type: 'string' },
  work:           { type: 'string', short: 'w' },   // which work folder
  help:           { type: 'boolean', short: 'h' },
};
const DEFAULTS = {
  'max-iters': 12, 'max-retries': 2, 'max-parallel': 2, agent: 'pi', model: '', review: true, 'resume-retries': true,
  orchestrator: false,
  'allow-dirty': false, step: false, 'dry-run': false, tmux: false,
  style: 'tasks', 'doc-commit': 'last', docs: true,
};
const COMMANDS = ['run', 'new', 'spec', 'plan', 'list', 'status', 'mark', 'orch', 'merge', 'ship', 'up', 'lead', 'pane', 'dash', 'init-config'];

export function die(msg, usage = false) { console.error(usage ? `${msg}\n\n${USAGE}` : msg); process.exit(1); }

function parse() {
  try {
    return parseArgs({ options: OPTIONS, allowNegative: true, allowPositionals: true });
  } catch (err) {
    die(err.message, true);   // e.g. unknown flag
  }
}
const { values: flags, positionals } = parse();
if (flags.help) { console.log(USAGE); process.exit(0); }

export const COMMAND = positionals[0] ?? 'run';
export const ARGS = positionals.slice(1);   // e.g. plan FILE, mark ID STATE
if (!COMMANDS.includes(COMMAND)) die(`unknown command "${COMMAND}"`, true);

// ── Paths ───────────────────────────────────────────────────────────
export const HOME = resolve(import.meta.dirname, '..');   // pi-loop install (prompts ship here)
export const CALLER_CWD = process.cwd();                   // FILE arguments are relative to this

const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' });
if (top.status !== 0) die('pil: not inside a git repo. Run it from your project (git init first if it is new).');
const HERE = realpathSync(top.stdout.trim());   // the checkout pil was started in

export const STATE       = 'pil';                    // pil's folder in the project
// The main checkout. A feature made with `pil new` lives in its own worktree,
// <MAIN_ROOT>/.pil-worktrees/NNN-slug/ (worktree.mjs); ROOT is then that worktree.
export const MAIN_ROOT = mainRoot(HERE) ?? HERE;
export const features = () => listFeatures(MAIN_ROOT, STATE);

// Work folder: --work names any feature (its worktree included); without it, the
// newest open one of this checkout (in a feature's worktree: that feature).
export const WORK_FLAG = flags.work;
const workDirs = (dir) => (existsSync(dir)
  ? readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && WORK_RE.test(d.name)).map((d) => d.name)
  : []);
const isOpen = (dir) => {
  const plan = loadPlan(join(dir, 'plan.json'));
  return !plan || plan.tasks.some((t) => t.status === 'open');
};
function pickFeature() {
  const all = features();
  const own = worktreeFeature(MAIN_ROOT, HERE);
  if (!WORK_FLAG && own) return { name: own, root: HERE };
  const local = HERE === MAIN_ROOT ? all.filter((f) => !f.worktree)
    : workDirs(join(HERE, STATE)).sort((a, b) => workNumber(a) - workNumber(b)).map((name) => ({ name, root: HERE, dir: join(HERE, STATE, name) }));
  const pool = WORK_FLAG ? all : local;
  const picked = pickWork(pool.map((f) => ({ name: f.name, open: isOpen(f.dir) })), WORK_FLAG);
  if (picked.error) die(picked.error);
  return { name: picked.name, root: pool.find((f) => f.name === picked.name)?.root ?? HERE };
}
const PICKED = pickFeature();

// The feature's checkout. Switched before any other path is used, so every command
// works the same in a worktree.
export const ROOT = PICKED.root;
process.chdir(ROOT);   // every path below is relative to the project root
// The feature whose worktree ROOT is, or null. There, spec "<idea>" and plan FILE
// fill that feature's folder instead of starting a new one.
export const ROOT_FEATURE = worktreeFeature(MAIN_ROOT, ROOT);

export const CONFIG_FILE = `${STATE}/config.json`;    // shared by every work folder
// Not committed: the work folders (pil's own notes and run output) and the worktrees.
// pil/*/ would hide pil/prompts/ too: that one stays tracked. The older lines stay:
// harmless, and older branches have them. Kept in the project's .gitignore.
export const IGNORED     = [`${STATE}/*/logs/`, `${STATE}/*/summary.tsv`, `${STATE}/*/state.json`, `${WORKTREES}/`, `${STATE}/*/`, `!${STATE}/prompts/`];
const IGNORE_HEADER      = '# pil: work folders, run logs and local state';
const OLD_HEADERS        = ['# pil: run logs and local state'];
const OLD_STATE          = '.pi-loop';   // where an older version kept everything (git-ignored)

// One folder per spec + plan: pil/NNN-slug/ (see work.mjs). These paths point
// into the current one; setWork() moves them (ES module exports are live).
export let WORK = null;   // folder name, e.g. "003-csv-export"
export let WORK_DIR, LOG_DIR, SUMMARY, PLAN_FILE, PLAN_MD, SPEC_FILE, PROGRESS, STATE_FILE;
// What each agent of the loop is doing, as it does it: one file per role, rendered
// from pi's events and appended run after run (`pil` empties them when it starts).
// `pil --tmux` shows each in a pane; without tmux, `tail -f` one. The docs writer
// (pil merge / ship, not the loop) writes live-docs.log in its feature's folder.
export const LIVE_ROLES = ['orchestrator', 'worker', 'reviewer'];
export const liveFile = (role) => `${LOG_DIR}/live-${role}.log`;
export function setWork(name) {
  WORK = name;
  WORK_DIR = `${STATE}/${name}`;
  LOG_DIR = `${WORK_DIR}/logs`;
  SUMMARY = `${WORK_DIR}/summary.tsv`;
  PLAN_FILE = `${WORK_DIR}/plan.json`;
  PLAN_MD = `${WORK_DIR}/plan.md`;
  SPEC_FILE = `${WORK_DIR}/spec.md`;
  PROGRESS = `${WORK_DIR}/progress.md`;
  STATE_FILE = `${WORK_DIR}/state.json`;
  mkdirSync(LOG_DIR, { recursive: true });
  setEventTarget(join(ROOT, WORK_DIR), name);
}

// Work folder names in number order: every feature (main checkout and worktrees)
// and this checkout's own, so a new number is never taken twice.
export function listWorks() {
  const names = new Set([...features().map((f) => f.name), ...workDirs(STATE)]);
  return [...names].sort((a, b) => workNumber(a) - workNumber(b));
}

// Start a new work folder (pil spec "<idea>", pil plan FILE) and switch to it.
export function newWork(slug) {
  setWork(nextWorkName(listWorks(), slug));
  return WORK;
}

// Commands that need a work folder call this first.
export function requireWork() {
  if (!WORK) die('No work in pil/ yet. Start one:\n  pil plan FILE             (your markdown checklist)\n  pil spec "<idea>"  then  pil plan');
}

// Create pil/ and make sure the project's .gitignore lists IGNORED.
// dir: the checkout (default: ROOT). The note goes to stderr: --json output stays clean.
export function ensureState(dir = '.') {
  mkdirSync(join(dir, STATE), { recursive: true });
  const file = join(dir, '.gitignore');
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const have = new Set(text.split('\n').map((l) => l.trim()));
  const missing = IGNORED.filter((l) => !have.has(l));
  if (!missing.length) return;
  const gap = !text ? '' : text.endsWith('\n') ? '\n' : '\n\n';
  writeFileSync(file, `${text}${gap}${IGNORE_HEADER}\n${missing.join('\n')}\n`);
  if (dir === '.') console.error(`pil: added ${missing.join(', ')} to .gitignore (it goes into the next commit)`);
}

// True if the only uncommitted change to .gitignore is lines ensureState adds,
// so the first loop's commit may take it.
export function gitignoreChangeIsOurs() {
  const head = spawnSync('git', ['show', 'HEAD:.gitignore'], { encoding: 'utf8' });
  const before = (head.status === 0 ? head.stdout : '').trimEnd();
  const now = existsSync('.gitignore') ? readFileSync('.gitignore', 'utf8') : '';
  if (!now.startsWith(before)) return false;
  const ours = new Set([...IGNORED, IGNORE_HEADER, ...OLD_HEADERS, '']);
  return now.slice(before.length).split('\n').every((l) => ours.has(l.trim()));
}

// Older versions committed the work folders. Take them out of git's index, once
// (the files stay on disk, now git-ignored); the next loop commit or merge carries
// the removal. dir: the checkout (default: ROOT).
export function untrackWork(dir = '.', { quiet = false } = {}) {
  const r = untrackWorkFolders(dir, STATE);
  if (r.names.length && !quiet) console.error(`pil: work folders are internal now (git-ignored): took ${r.names.map((n) => `${STATE}/${n}/`).join(', ')} out of git (the files stay; the next commit removes them from the repo)`);
  if (r.error) console.error(`pil: could not untrack the work folders: ${r.error}`);
}

// A status line for a work folder (git-ignored now): only a staged removal from
// untrackWork can show up. Never the user's.
export const isWorkPath = (path) => path.startsWith(`${STATE}/`) && WORK_RE.test(path.split('/')[1] ?? '');

// An older version kept one spec + plan in .pi-loop/ (all git-ignored). Move it,
// once, into pil/001-<name>/; config.json and prompts/ go to pil/.
function migrateOldState() {
  if (!existsSync(OLD_STATE) || existsSync(STATE)) return;
  const plan = loadPlan(`${OLD_STATE}/plan.json`);
  const src = plan?.source ?? '';
  const own = src.startsWith(`${OLD_STATE}/`);   // spec.md, or a copied source-x.md
  const name = basename(src).replace(/^source-/, '').replace(/\.[^.]+$/, '');
  const dir = `${STATE}/001-${slugify(name && name !== 'spec' ? name : 'work')}`;
  mkdirSync(dir, { recursive: true });
  for (const f of readdirSync(OLD_STATE)) {
    if (f === '.gitignore') continue;   // its "*" would hide the spec and plan
    const to = ['config.json', 'prompts'].includes(f) ? `${STATE}/${f}`
      : own && `${OLD_STATE}/${f}` === src ? `${dir}/spec.md`
      : `${dir}/${f}`;
    renameSync(`${OLD_STATE}/${f}`, to);
  }
  rmSync(OLD_STATE, { recursive: true, force: true });
  if (plan) {
    if (own) plan.source = `${dir}/spec.md`;
    savePlan(`${dir}/plan.json`, plan, `${dir}/plan.md`);
  }
  console.log(`pil: moved ${OLD_STATE}/ to ${dir}/ (config.json, prompts/ to ${STATE}/). Commit ${STATE}/config.json and ${STATE}/prompts/ if any; work folders are git-ignored.`);
}
migrateOldState();   // before config.json is read

// pil/prompts/<name> overrides the prompt shipped with pi-loop.
export function promptFile(name) {
  const own = join(STATE, 'prompts', name);
  return existsSync(own) ? own : join(HOME, 'prompts', name);
}

// JSON that may hold // and /* */ comments (config.json does).
export function stripComments(text) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {   // copy a whole string, escapes included
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? text.length : end + 1;
    } else out += c;
  }
  return out;
}

export function readJson(file, fallback) {
  if (!existsSync(file)) return fallback;
  try { return JSON.parse(stripComments(readFileSync(file, 'utf8'))); } catch (err) { die(`${file}: ${err.message}`); }
}

// ── Option values ───────────────────────────────────────────────────
// config.json layout: [flag, path in the file, what it does]. Grouped by agent;
// a flag maps to one path (--orch-model ↔ orchestrator.model).
const CONFIG = [
  ['agent',            'agent',                    'What runs the worker (and the reviewer and orchestrator, unless set below): "pi", or "claude" for Claude Code (claude -p). pil spec / pil plan always use pi.'],
  ['model',            'model',                    'Model for every agent ("" = the agent\'s default): a pi --model pattern, e.g. "deepseek/deepseek-v4.1-flash-1214", or a claude --model, e.g. "sonnet".'],
  ['max-iters',        'max-iters',                'Max loops in one run.'],
  ['max-retries',      'max-retries',              'Attempts per task in one run before the loop stops.'],
  ['resume-retries',   'resume-retries',           'First retry after failed tests continues the worker\'s pi session (it remembers what it did); false = always a fresh worker.'],
  ['max-parallel',     'max-parallel',             'Features that build at once when the leads start them (pil pane run); more wait in a queue and start as runs end.'],
  ['allow-dirty',      'allow-dirty',              'Start even with uncommitted changes (they go into the first loop\'s commit).'],
  ['step',             'step',                     'Pause after every loop.'],
  ['tmux',             'tmux',                     'Run in tmux with a pane per agent (orchestrator, worker and its subagents, reviewer) to watch them work.'],
  ['dry-run',          'dry-run',                  'Print the next prompt and stop; don\'t run pi.'],
  ['style',            'merge.style',              'What pil merge / pil ship make of the feature\'s history: "tasks" one commit per task with the worker\'s message, "squash" one commit, "raw" the loop\'s own commits.'],
  ['doc-commit',       'merge.doc-commit',         'Changes after the last task (docs, hand edits): "last" goes into the last task\'s commit, "separate" gets its own.'],
  ['docs',             'docs.enabled',             'pil merge / pil ship first run an agent that writes the feature\'s docs the project\'s way (only *.md outside pil/).'],
  ['docs-agent',       'docs.agent',               'What runs the docs writer: "pi" or "claude" (null = same as agent).'],
  ['docs-model',       'docs.model',               'Model for the docs writer (null = model, if it runs on the same agent; else its default).'],
  ['review',           'review.enabled',           'Run the read-only reviewer after the tests pass.'],
  ['review-agent',     'review.agent',             'What runs the reviewer: "pi" or "claude" (null = same as agent).'],
  ['review-model',     'review.model',             'Model for the reviewer (null = model, if the reviewer runs on the same agent; else its default).'],
  ['orchestrator',     'orchestrator.enabled',     'One long-lived agent picks the next task and writes the worker\'s brief.'],
  ['orch-agent',       'orchestrator.agent',       'What runs the orchestrator: "pi" or "claude" (null = same as agent).'],
  ['orch-model',       'orchestrator.model',       'Model for the orchestrator (null = model, if it runs on the same agent; else its default).'],
  ['orch-compact-pct', 'orchestrator.compact-pct', 'pi only: compact above this % of its context window, 1-95 (null = compactPct in pi settings). Claude compacts on its own.'],
  ['compact-ext',      'orchestrator.compact-ext', 'Path to the pi-compact-pct extension file (only if the pi-extensions package isn\'t installed).'],
  ['orch-max-calls',   'orchestrator.max-calls',   'Start a fresh orchestrator session after this many calls, about one per task (null = never).\n'
    + 'Count restarts each pil run. Suggested: null normally (compaction caps context);\n'
    + '10-20 if it drifts on a long plan (repeats old advice, mixes up tasks). 1 = no memory: turn it off instead.'],
];
const GROUPS = { merge: 'pil merge and pil ship: the history that lands.', docs: 'The docs writer (pil merge, pil ship): the feature\'s docs, written the project\'s way.', review: 'The reviewer: checks each task\'s diff, read-only.', orchestrator: 'The orchestrator (see README).' };
const NUMBERS = ['max-iters', 'max-retries', 'max-parallel', 'orch-compact-pct', 'orch-max-calls'];
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// config.json → { flag: value }, refusing unknown keys and wrong types.
function readConfig() {
  const raw = readJson(CONFIG_FILE, {});
  const paths = new Set(CONFIG.map(([, path]) => path));
  if (!isObject(raw)) die(`${CONFIG_FILE}: must be an object`);
  if ('test-cmd' in raw) {   // older versions: the gate is in each work folder's plan.json now
    console.error(`${CONFIG_FILE}: "test-cmd" is no longer used (ignored). Each work folder's plan.json has its "gate". \`pil init-config\` removes the key.`);
    delete raw['test-cmd'];
  }
  for (const [key, value] of Object.entries(raw)) {
    if (key in GROUPS) {
      if (!isObject(value)) die(`${CONFIG_FILE}: "${key}" must be an object`);
      for (const sub of Object.keys(value)) if (!paths.has(`${key}.${sub}`)) die(`${CONFIG_FILE}: unknown option "${key}.${sub}"`);
    } else if (!paths.has(key)) die(`${CONFIG_FILE}: unknown option "${key}"`);
  }
  const values = {};
  for (const [flag, path] of CONFIG) {
    const value = path.split('.').reduce((o, k) => o?.[k], raw);
    if (value === undefined) continue;
    const want = OPTIONS[flag].type === 'boolean' ? ['boolean'] : ['string', 'number'];
    if (value !== null && !want.includes(typeof value)) die(`${CONFIG_FILE}: "${path}" must be ${want.join(' or ')} or null`);
    values[flag] = value;
  }
  return values;
}
const fileConfig = readConfig();
// " (from config.json: path)" when the bad value came from the file.
const where = (f) => (flags[f] === undefined && fileConfig[f] != null ? ` (from ${CONFIG_FILE}: ${CONFIG.find(([x]) => x === f)[1]})` : '');
// null in config.json = use the default.
const opt = (name) => flags[name] ?? fileConfig[name] ?? DEFAULTS[name];

// config.json text with every option (flag, else config.json, else default, else null),
// each with a comment saying what it does and which flag overrides it.
export function configText() {
  const value = (f) => (NUMBERS.includes(f) && opt(f) != null ? Number(opt(f)) : opt(f) ?? null);
  const flagName = (f) => (OPTIONS[f].type === 'boolean' && DEFAULTS[f] === true ? `--no-${f}` : `--${f}`);
  const comment = (indent, text) => text.split('\n').map((l) => `${indent}// ${l}`).join('\n');   // help may span lines
  const entry = (indent, [flag, path, help]) => {
    const [first, ...rest] = help.split('\n');
    return `${comment(indent, [`${first} (${flagName(flag)})`, ...rest].join('\n'))}\n${indent}${JSON.stringify(path.split('.').pop())}: ${JSON.stringify(value(flag))}`;
  };
  const top = CONFIG.filter(([, path]) => !path.includes('.')).map((c) => entry('  ', c));
  const groups = Object.entries(GROUPS).map(([group, help]) => {
    const inner = CONFIG.filter(([, path]) => path.startsWith(`${group}.`)).map((c) => entry('    ', c));
    return `  // ${help}\n  ${JSON.stringify(group)}: {\n${inner.join(',\n\n')}\n  }`;
  });
  return `// pil defaults for this project. Flags on the command line override them.\n`
    + `// null = built-in default. Written by \`pil init-config\` (rerun keeps values, rewrites comments).\n`
    + `{\n${[...top, ...groups].join(',\n\n')}\n}\n`;
}

function positiveInt(name) {
  const n = Number(opt(name));
  if (!Number.isInteger(n) || n < 1) die(`--${name} must be a whole number ≥ 1${where(name)}`, flags[name] !== undefined);
  return n;
}

export const MAX_ITERS    = positiveInt('max-iters');
export const MAX_RETRIES  = positiveInt('max-retries');
export const MAX_PARALLEL = positiveInt('max-parallel');
function agentOpt(name) {
  const a = opt(name);
  if (!AGENTS.includes(a)) die(`--${name} must be ${AGENTS.join(' or ')}${where(name)}`, flags[name] !== undefined);
  return a;
}
export const AGENT        = agentOpt('agent');
export const REVIEW_AGENT = opt('review-agent') == null ? AGENT : agentOpt('review-agent');
export const ORCH_AGENT   = opt('orch-agent') == null ? AGENT : agentOpt('orch-agent');
export const MODEL        = opt('model');
// --model is a pi pattern or a claude model: it only carries over to an agent of the same kind.
const modelFor = (agent, own) => opt(own) ?? (agent === AGENT ? MODEL : '');
export const REVIEW_MODEL = modelFor(REVIEW_AGENT, 'review-model');
export const REVIEW       = opt('review');
export const ORCHESTRATOR = opt('orchestrator');
export const ORCH_MODEL   = modelFor(ORCH_AGENT, 'orch-model');
// pil spec / pil plan run pi (its write guard is a pi extension): --model only if it's a pi one.
export const PI_MODEL     = AGENT === 'pi' ? MODEL : '';
export const ALLOW_DIRTY  = opt('allow-dirty');
export const RESUME_RETRIES = opt('resume-retries');
export const STEP         = opt('step');
export const TMUX         = opt('tmux');
export const DRY_RUN      = opt('dry-run');
export const PRINT        = flags.print ?? false;
export const REPLACE      = flags.replace ?? false;
export const JSON_OUT     = flags.json ?? false;
export const SAY          = flags.say ?? null;          // lead --say
export const DASH_EVENTS  = flags.events ?? false;      // dash --events
export const STATUS_LINE  = flags['status-line'] ?? false;   // dash --status-line
export const DASH_FEATURE = flags.feature ?? false;          // dash --feature (with -w N)
function choiceOpt(name, choices) {
  const v = opt(name);
  if (!choices.includes(v)) die(`--${name} must be ${choices.join(', ')}${where(name)}`, flags[name] !== undefined);
  return v;
}
export const STYLE        = choiceOpt('style', STYLES);             // merge, ship
export const DOC_COMMIT   = choiceOpt('doc-commit', DOC_COMMITS);   // merge, ship
export const DOCS         = opt('docs');                            // merge, ship: --no-docs
export const DOCS_AGENT   = opt('docs-agent') == null ? AGENT : agentOpt('docs-agent');
export const DOCS_MODEL   = modelFor(DOCS_AGENT, 'docs-model');
export const DOC_PATH     = flags.doc ?? '';                        // merge, ship: --doc PATH
export const YES          = flags.yes ?? false;                     // merge, ship: --yes

if (PICKED.name) setWork(PICKED.name);   // picked above, before ROOT

// Orchestrator session: flag, else the one the last run saved (in the work folder), else new.
// The session a run used (or --orch-session), else null: `pil orch` opens it.
export const SAVED_ORCH_SESSION = flags['orch-session'] ?? (STATE_FILE && readJson(STATE_FILE, {}).orchSession) ?? null;
export const ORCH_SESSION = SAVED_ORCH_SESSION
  ?? `orch-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}`;
if (!/^[A-Za-z0-9._-]+$/.test(ORCH_SESSION)) die('--orch-session may only use letters, numbers, ".", "_" and "-"');
export function saveOrchSession(id) {
  writeFileSync(STATE_FILE, JSON.stringify({ ...readJson(STATE_FILE, {}), orchSession: id }, null, 2) + '\n');
}

export const ORCH_MAX_CALLS = opt('orch-max-calls') == null ? 0 : positiveInt('orch-max-calls');   // 0 = never
// Extra pi args for the orchestrator. Compaction normally comes from the installed
// pi-extensions package + "compactPct" in ~/.pi/agent/settings.json (no flags needed).
// --orch-compact-pct overrides the %; --compact-ext loads the extension file when
// the package isn't installed (don't use both, or its flags register twice).
export const ORCH_COMPACT_ARGS = compactArgs();
function compactArgs() {
  const args = [];
  const ext = opt('compact-ext');
  if (ext) {
    const file = resolve(CALLER_CWD, ext);
    if (!existsSync(file)) die(`--compact-ext: ${file} not found`);
    args.push('-e', file);
  }
  const pct = opt('orch-compact-pct');
  if (pct != null) {
    const n = Number(pct);
    if (!(n >= 1 && n <= 95)) die(`--orch-compact-pct must be 1-95${where('orch-compact-pct')}`, flags['orch-compact-pct'] !== undefined);
    args.push('--compact-pct', String(n));
  }
  return args;
}

// pi flags for a read-only agent (planner; agents.mjs has each backend's):
//   --tools  only these built-in tools → no bash, edit, write
//   --no-mcp MCP tools too (--tools keeps them otherwise)
export const READ_ONLY_PI_ARGS = readOnlyArgs('pi');
