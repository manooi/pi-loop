// Command-line options (with defaults) + fixed file paths.
// Example: `./loop.mjs --step --model sonnet --review-model gpt-5`

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

export const USAGE = `Usage: ./loop.mjs [options]

  --max-iters N        max loops in this run            (default 12)
  --max-retries N      attempts per task before stopping (default 2)
  --model PATTERN      pi model for the coder           (default: pi's default)
  --review-model P     pi model for the reviewer        (default: same as --model)
  --no-review          skip the reviewer step
  --test-cmd CMD       command that must pass           (default "npm test --silent")
  --context FILE       project notes added to every prompt (default CONTEXT.md, if it exists)
  --orchestrator       one long-lived agent picks tasks and writes briefs
  --orch-model P       pi model for the orchestrator    (default: same as --model)
  --orch-session ID    resume an orchestrator session   (default: new orch-<date-time>)
  --orch-compact-pct N orchestrator compacts above N% of its window (default: compactPct in pi settings)
  --compact-ext PATH   load pi-compact-pct from a file  (only if the pi-extensions package isn't installed)
  --orch-max-calls N   fresh orchestrator session after N calls (default: never)
  --step               pause after every loop
  --dry-run            print the next prompt, don't run pi
  -h, --help           show this help`;

const OPTIONS = {
  'max-iters':    { type: 'string', default: '12' },
  'max-retries':  { type: 'string', default: '2' },
  model:          { type: 'string', default: '' },
  'review-model': { type: 'string' },
  review:         { type: 'boolean', default: true },   // --no-review turns it off
  'test-cmd':     { type: 'string', default: 'npm test --silent' },
  context:        { type: 'string', default: 'CONTEXT.md' },
  orchestrator:   { type: 'boolean', default: false },
  'orch-model':   { type: 'string' },
  'orch-session': { type: 'string' },
  'orch-compact-pct': { type: 'string' },
  'compact-ext':  { type: 'string' },
  'orch-max-calls': { type: 'string' },
  step:           { type: 'boolean', default: false },
  'dry-run':      { type: 'boolean', default: false },
  help:           { type: 'boolean', short: 'h', default: false },
};

function parse() {
  try {
    return parseArgs({ options: OPTIONS, allowNegative: true }).values;
  } catch (err) {
    console.error(`${err.message}\n\n${USAGE}`);   // e.g. unknown flag
    process.exit(1);
  }
}
const opt = parse();

if (opt.help) { console.log(USAGE); process.exit(0); }

function positiveInt(name) {
  const n = Number(opt[name]);
  if (!Number.isInteger(n) || n < 1) { console.error(`--${name} must be a whole number ≥ 1\n\n${USAGE}`); process.exit(1); }
  return n;
}

export const MAX_ITERS    = positiveInt('max-iters');
export const MAX_RETRIES  = positiveInt('max-retries');
export const MODEL        = opt.model;
export const REVIEW_MODEL = opt['review-model'] ?? opt.model;
export const REVIEW       = opt.review;
export const TEST_CMD     = opt['test-cmd'];
export const CONTEXT      = opt.context;   // checked for existence at use time (after chdir)
export const ORCHESTRATOR = opt.orchestrator;
export const ORCH_MODEL   = opt['orch-model'] ?? opt.model;
export const ORCH_SESSION = opt['orch-session'] ?? `orch-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}`;
if (!/^[A-Za-z0-9._-]+$/.test(ORCH_SESSION)) {
  console.error('--orch-session may only use letters, numbers, ".", "_" and "-"'); process.exit(1);
}
export const ORCH_MAX_CALLS = opt['orch-max-calls'] === undefined ? 0 : positiveInt('orch-max-calls');   // 0 = never
// Extra pi args for the orchestrator. Compaction normally comes from the installed
// pi-extensions package + "compactPct" in ~/.pi/agent/settings.json (no flags needed).
// --orch-compact-pct overrides the %; --compact-ext loads the extension file when
// the package isn't installed (don't use both, or its flags register twice).
export const ORCH_COMPACT_ARGS = compactArgs();
function compactArgs() {
  const args = [];
  if (opt['compact-ext']) {
    const ext = resolve(opt['compact-ext']);   // relative to where you ran the loop
    if (!existsSync(ext)) { console.error(`--compact-ext: ${ext} not found`); process.exit(1); }
    args.push('-e', ext);
  }
  const pct = opt['orch-compact-pct'];
  if (pct !== undefined) {
    const n = Number(pct);
    if (!(n >= 1 && n <= 95)) { console.error(`--orch-compact-pct must be 1-95\n\n${USAGE}`); process.exit(1); }
    args.push('--compact-pct', String(n));
  }
  return args;
}
export const STEP         = opt.step;
export const DRY_RUN      = opt['dry-run'];

export const LOG_DIR = 'logs';
export const SUMMARY = `${LOG_DIR}/summary.tsv`;
export const TODO    = 'TODO.md';
export const PROMPT  = 'PROMPT.md';         // coder instructions
export const REVIEW_PROMPT = 'REVIEW.md';   // reviewer instructions
export const ORCH_PROMPT   = 'ORCHESTRATOR.md';   // orchestrator instructions

// pi flags for a read-only agent (reviewer, orchestrator):
//   --tools  only these built-in tools → no bash, edit, write
//   --no-mcp MCP tools too (--tools keeps them otherwise)
export const READ_ONLY_PI_ARGS = ['--tools', 'read,grep,find,ls', '--no-mcp'];

export const contextExists = () => existsSync(CONTEXT);
