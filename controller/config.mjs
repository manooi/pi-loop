// Settings from env vars (with defaults) + fixed file paths.
// Example: `STEP=1 MAX_ITERS=3 ./loop.mjs`

const env = process.env;

export const MAX_ITERS   = Number(env.MAX_ITERS ?? 12);  // max loops in one run
export const MAX_RETRIES = Number(env.MAX_RETRIES ?? 2); // max attempts on the same task
export const MODEL       = env.MODEL ?? '';              // '' = let pi choose
export const STEP        = env.STEP === '1';             // pause between loops
export const DRY_RUN     = env.DRY_RUN === '1';          // show prompt only

export const LOG_DIR = 'logs';
export const SUMMARY = `${LOG_DIR}/summary.tsv`;
export const TODO    = 'TODO.md';
export const PROMPT  = 'PROMPT.md';
