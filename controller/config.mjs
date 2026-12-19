// Command line + per-project config + paths.
// Run from inside any git repo: the repo root is the project, state lives in
// <root>/.pi-loop/ (ignored by git via its own .gitignore).
// Option value: flag, else .pi-loop/config.json (same names as the flags), else default.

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

Run options:
  --max-iters N        max loops in this run            (default 12)
  --max-retries N      attempts per task in this run    (default 2)
  --model PATTERN      pi model for every agent         (default: pi's default)
  --review-model P     pi model for the reviewer        (default: same as --model)
  --no-review          skip the reviewer step
  --test-cmd CMD       command that must pass; {base} = commit before the task
                       (default "npm test --silent")
  --context FILE       project notes added to every prompt (default CONTEXT.md, if it exists)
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

Defaults for run options can go in .pi-loop/config.json, same names as the flags:
  { "test-cmd": "pnpm gates --base {base}", "orchestrator": true }`;

const OPTIONS = {
  'max-iters':    { type: 'string' },
  'max-retries':  { type: 'string' },
  model:          { type: 'string' },
  'review-model': { type: 'string' },
  review:         { type: 'boolean' },   // --no-review turns it off
  'test-cmd':     { type: 'string' },
  context:        { type: 'string' },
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
  'max-iters': '12', 'max-retries': '2', model: '', review: true,
  'test-cmd': 'npm test --silent', context: 'CONTEXT.md', orchestrator: false,
  'allow-dirty': false, step: false, 'dry-run': false,
};
const NOT_IN_CONFIG = ['help', 'print', 'replace', 'append', 'orch-session'];
const COMMANDS = ['run', 'spec', 'plan', 'import', 'status', 'mark'];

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
const CONFIG_FILE       = `${STATE}/config.json`;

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

function readJson(file, fallback) {
  if (!existsSync(file)) return fallback;
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch (err) { die(`${file}: ${err.message}`); }
}

// ── Option values ───────────────────────────────────────────────────
const fileConfig = readJson(CONFIG_FILE, {});
for (const key of Object.keys(fileConfig)) {
  if (!(key in OPTIONS) || NOT_IN_CONFIG.includes(key)) die(`${CONFIG_FILE}: unknown option "${key}"`);
}
const opt = (name) => flags[name] ?? fileConfig[name] ?? DEFAULTS[name];

function positiveInt(name) {
  const n = Number(opt(name));
  if (!Number.isInteger(n) || n < 1) die(`--${name} must be a whole number ≥ 1`, true);
  return n;
}

export const MAX_ITERS    = positiveInt('max-iters');
export const MAX_RETRIES  = positiveInt('max-retries');
export const MODEL        = opt('model');
export const REVIEW_MODEL = opt('review-model') ?? MODEL;
export const REVIEW       = opt('review');
export const TEST_CMD     = opt('test-cmd');
export const CONTEXT      = opt('context');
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

export const ORCH_MAX_CALLS = opt('orch-max-calls') === undefined ? 0 : positiveInt('orch-max-calls');   // 0 = never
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
  if (pct !== undefined) {
    const n = Number(pct);
    if (!(n >= 1 && n <= 95)) die('--orch-compact-pct must be 1-95', true);
    args.push('--compact-pct', String(n));
  }
  return args;
}

// pi flags for a read-only agent (reviewer, orchestrator, planner):
//   --tools  only these built-in tools → no bash, edit, write
//   --no-mcp MCP tools too (--tools keeps them otherwise)
export const READ_ONLY_PI_ARGS = ['--tools', 'read,grep,find,ls', '--no-mcp'];

export const contextExists = () => existsSync(CONTEXT);
