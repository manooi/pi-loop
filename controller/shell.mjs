// External commands: git, the test command, and the pi agent.

import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, writeFileSync } from 'node:fs';

// Run git; return stdout (trailing newline removed). Throws if git fails.
// Big buffer: a task's diff can be large (e.g. copied data files); the default 1 MB
// kills git with ENOBUFS.
export function git(...args) {
  const r = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 1024 ** 3 });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed:\n${r.error?.message ?? r.stderr}`);
  return r.stdout.trimEnd();
}

// Uncommitted changes, as `git status --porcelain` lines (logs are git-ignored).
export function dirtyFiles() {
  return git('status', '--porcelain').split('\n').filter(Boolean);
}

// The path in a `git status --porcelain` line: "XY path", or "XY old -> new" for a rename.
export const statusPath = (line) => line.slice(3).split(' -> ').at(-1).replace(/^"(.*)"$/, '$1');

// True if the repo has at least one commit.
export function hasCommits() {
  return spawnSync('git', ['rev-parse', 'HEAD']).status === 0;
}

// Run the work folder's test command (the plan's gate), saving all output to logFile.
// {base} in it → the commit before this task (e.g. "pnpm gates --base {base}").
// Returns true if it passes.
export const gateCommand = (gate, base) => gate.replaceAll('{base}', base);
export function runTests(gate, logFile, base) {
  const r = spawnSync(gateCommand(gate, base), { shell: true, encoding: 'utf8' });
  writeFileSync(logFile, (r.stdout ?? '') + (r.stderr ?? ''));
  return r.status === 0;
}

// Run pi, streaming output to the terminal AND logFile
// (like `pi ... 2>&1 | tee logFile`). Resolves with pi's exit code.
//   model:   pi --model pattern ('' = pi's default)
//   session: keep memory in this pi session id ('' = fresh, nothing saved)
//   extra:   more pi args before the prompt (e.g. ['--tools', 'read', '@some.diff'])
export function runPi(prompt, logFile, { model = '', session = '', extra = [] } = {}) {
  const args = ['-p', ...(session ? ['--session-id', session] : ['--no-session'])];
  if (model) args.push('--model', model);
  args.push(...extra, prompt);

  // Promise so caller can `await` pi's exit code.
  return new Promise((resolve) => {
    const log = createWriteStream(logFile);

    // stdin from terminal; stdout/stderr piped to us so we can copy them.
    const child = spawn('pi', args, { stdio: ['inherit', 'pipe', 'pipe'] });

    // Each output chunk → terminal + log file (stderr too, like 2>&1).
    const tee = (chunk) => { process.stdout.write(chunk); log.write(chunk); };
    child.stdout.on('data', tee);
    child.stderr.on('data', tee);

    // pi failed to start (e.g. not installed). 'close' still fires after.
    child.on('error', (err) => tee(`${err.message}\n`));

    // pi exited: finish log, then return exit code (null = killed → 1).
    child.on('close', (code) => log.end(() => resolve(code ?? 1)));
  });
}
