// Command line + per-project config + paths.
// Run from inside any git repo: the repo root is the project, state lives in
// <root>/.pi-loop/ (ignored by git via its own .gitignore).
// Option value: flag, else .pi-loop/config.json, else default.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

export const USAGE = `Usage: pi-loop [command] [options]

Commands:
  run (default)        build the open tasks, one per loop; resumes where it stopped
  spec "<idea>"        write .pi-loop/spec.md with pi (interactive; --print: no questions)
  plan                 turn the spec into tasks (--replace or --append if a plan exists)
  import FILE          use a markdown checklist as spec + plan (boxes get ticked there too)
  status               show the plan and last failures
  mark ID STATE        STATE: done | open | manual | code | red-ok | green
  init-config          write .pi-loop/config.json with every run option (flags given are saved;
                       existing values kept; null = default)

Run options:
  --max-iters N        max loops in this run            (default 12)
  --max-retries N      attempts per task in this run    (default 2)
  --model PATTERN      pi model for every agent         (default: pi's default)
  --review-model P     pi model for the reviewer        (default: same as --model)
  --no-review          skip the reviewer step
  --test-cmd CMD       command that must pass; {base} = commit before the task
                       (default "npm test --silent")
  --orchestrator       one long-lived agent picks tasks and writes briefs
  --orch-model P       pi model for the orchestrator    (default: same as --model)
  --orch-session ID    orchestrator session             (default: the last one, else new)
  --orch-compact-pct N orchestrator compacts above N% of its window (default: compactPct in pi settings)
  --compact-ext PATH   load pi-compact-pct from a file  (only if the pi-extensions package isn't installed)
  --orch-max-calls N   fresh orchestrator session after N calls (default: never)
  --allow-dirty        start even with uncommitted changes (they go into the first loop's commit)
  --step               pause after every loop
  --dry-run            print the next prompt, don't run pi
  -h, --help           show this help

Defaults for run options can go in .pi-loop/config.json (pi-loop init-config writes
them all, with comments):
  { "test-cmd": "pnpm gates --base {base}", "orchestrator": { "enabled": true } }`;

const OPTIONS = {
  'max-iters':    { type: 'string' },
  'max-retries':  { type: 'string' },
  model:          { type: 'string' },
  'review-model': { type: 'string' },
  review:         { type: 'boolean' },   // --no-review turns it off
  'test-cmd':     { type: 'string' },
  orchestrator:   { type: 'boolean' },
  'orch-model':   { type: 'string' },
  'orch-session': { type: 'string' },
  'orch-compact-pct': { type: 'string' },
  'compact-ext':  { type: 'string' },
  'orch-max-calls': { type: 'string' },
  'allow-dirty':  { type: 'boolean' },
  step:           { type: 'boolean' },
  'dry-run':      { type: 'boolean' },
  print:          { type: 'boolean' },   // spec
  replace:        { type: 'boolean' },   // plan
  append:         { type: 'boolean' },   // plan
  help:           { type: 'boolean', short: 'h' },
};
const DEFAULTS = {
  'max-iters': 12, 'max-retries': 2, model: '', review: true,
  'test-cmd': 'npm test --silent', orchestrator: false,
  'allow-dirty': false, step: false, 'dry-run': false,
};
const COMMANDS = ['run', 'spec', 'plan', 'import', 'status', 'mark', 'init-config'];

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
export const ARGS = positionals.slice(1);   // e.g. import FILE, mark ID STATE
if (!COMMANDS.includes(COMMAND)) die(`unknown command "${COMMAND}"`, true);

// ── Paths ───────────────────────────────────────────────────────────
export const HOME = resolve(import.meta.dirname, '..');   // pi-loop install (prompts ship here)
export const CALLER_CWD = process.cwd();                   // FILE arguments are relative to this

const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' });
if (top.status !== 0) die('pi-loop: not inside a git repo. Run it from your project (git init first if it is new).');
export const ROOT = top.stdout.trim();
process.chdir(ROOT);   // every path below is relative to the project root

export const STATE      = '.pi-loop';
export const LOG_DIR    = `${STATE}/logs`;
export const SUMMARY    = `${STATE}/summary.tsv`;
export const PLAN_FILE  = `${STATE}/plan.json`;
export const PLAN_MD    = `${STATE}/plan.md`;
export const SPEC_FILE  = `${STATE}/spec.md`;
export const PROGRESS   = `${STATE}/progress.md`;
const STATE_FILE        = `${STATE}/state.json`;
export const CONFIG_FILE = `${STATE}/config.json`;

// Create .pi-loop/ with a .gitignore of "*": git ignores the whole folder and
// the project's own .gitignore stays untouched.
export function ensureState() {
  mkdirSync(LOG_DIR, { recursive: true });
  if (!existsSync(`${STATE}/.gitignore`)) writeFileSync(`${STATE}/.gitignore`, '# pi-loop state, not part of the project\n*\n');
}

// .pi-loop/prompts/<name> overrides the prompt shipped with pi-loop.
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

function readJson(file, fallback) {
  if (!existsSync(file)) return fallback;
  try { return JSON.parse(stripComments(readFileSync(file, 'utf8'))); } catch (err) { die(`${file}: ${err.message}`); }
}

// ── Option values ───────────────────────────────────────────────────
// config.json layout: [flag, path in the file, what it does]. Grouped by agent;
// a flag maps to one path (--orch-model ↔ orchestrator.model).
const CONFIG = [
  ['model',            'model',                    'pi model for every agent ("" = pi\'s default), e.g. "deepseek/deepseek-v4.1-flash-1214".'],
  ['test-cmd',         'test-cmd',                 'Command that must pass for a task to be done. {base} = commit before the task.'],
  ['max-iters',        'max-iters',                'Max loops in one run.'],
  ['max-retries',      'max-retries',              'Attempts per task in one run before the loop stops.'],
  ['allow-dirty',      'allow-dirty',              'Start even with uncommitted changes (they go into the first loop\'s commit).'],
  ['step',             'step',                     'Pause after every loop.'],
  ['dry-run',          'dry-run',                  'Print the next prompt and stop; don\'t run pi.'],
  ['review',           'review.enabled',           'Run the read-only reviewer after the tests pass.'],
  ['review-model',     'review.model',             'pi model for the reviewer (null = same as model).'],
  ['orchestrator',     'orchestrator.enabled',     'One long-lived agent picks the next task and writes the worker\'s brief.'],
  ['orch-model',       'orchestrator.model',       'pi model for the orchestrator (null = same as model).'],
  ['orch-compact-pct', 'orchestrator.compact-pct', 'Compact above this % of its context window, 1-95 (null = compactPct in pi settings).'],
  ['compact-ext',      'orchestrator.compact-ext', 'Path to the pi-compact-pct extension file (only if the pi-extensions package isn\'t installed).'],
  ['orch-max-calls',   'orchestrator.max-calls',   'Start a fresh orchestrator session after this many calls, about one per task (null = never).\n'
    + 'Count restarts each pi-loop run. Suggested: null normally (compaction caps context);\n'
    + '10-20 if it drifts on a long plan (repeats old advice, mixes up tasks). 1 = no memory: turn it off instead.'],
];
const GROUPS = { review: 'The reviewer: checks each task\'s diff, read-only.', orchestrator: 'The orchestrator (see README).' };
const NUMBERS = ['max-iters', 'max-retries', 'orch-compact-pct', 'orch-max-calls'];
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// config.json → { flag: value }, refusing unknown keys and wrong types.
function readConfig() {
  const raw = readJson(CONFIG_FILE, {});
  const paths = new Set(CONFIG.map(([, path]) => path));
  if (!isObject(raw)) die(`${CONFIG_FILE}: must be an object`);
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
  return `// pi-loop defaults for this project. Flags on the command line override them.\n`
    + `// null = built-in default. Written by \`pi-loop init-config\` (rerun keeps values, rewrites comments).\n`
    + `{\n${[...top, ...groups].join(',\n\n')}\n}\n`;
}

function positiveInt(name) {
  const n = Number(opt(name));
  if (!Number.isInteger(n) || n < 1) die(`--${name} must be a whole number ≥ 1${where(name)}`, flags[name] !== undefined);
  return n;
}

export const MAX_ITERS    = positiveInt('max-iters');
export const MAX_RETRIES  = positiveInt('max-retries');
export const MODEL        = opt('model');
export const REVIEW_MODEL = opt('review-model') ?? MODEL;
export const REVIEW       = opt('review');
export const TEST_CMD     = opt('test-cmd');
export const ORCHESTRATOR = opt('orchestrator');
export const ORCH_MODEL   = opt('orch-model') ?? MODEL;
export const ALLOW_DIRTY  = opt('allow-dirty');
export const STEP         = opt('step');
export const DRY_RUN      = opt('dry-run');
export const PRINT        = flags.print ?? false;
export const REPLACE      = flags.replace ?? false;
export const APPEND       = flags.append ?? false;

// Orchestrator session: flag, else the one the last run saved, else new.
export const ORCH_SESSION = flags['orch-session'] ?? readJson(STATE_FILE, {}).orchSession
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

// pi flags for a read-only agent (reviewer, orchestrator, planner):
//   --tools  only these built-in tools → no bash, edit, write
//   --no-mcp MCP tools too (--tools keeps them otherwise)
export const READ_ONLY_PI_ARGS = ['--tools', 'read,grep,find,ls', '--no-mcp'];
