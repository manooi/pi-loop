// External commands: git, npm test, and the pi agent.

import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, writeFileSync } from 'node:fs';
import { MODEL } from './config.mjs';

// Run git; return trimmed stdout. Throws if git fails.
export function git(...args) {
  const r = spawnSync('git', args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed:\n${r.stderr}`);
  return r.stdout.trim();
}

// True if the repo has at least one commit.
export function hasCommits() {
  return spawnSync('git', ['rev-parse', 'HEAD']).status === 0;
}

// Run npm test, saving all output to logFile. Returns true if tests pass.
// Before T1 creates package.json there are no tests → count as pass.
export function runTests(logFile) {
  if (!existsSync('package.json')) return true;
  const r = spawnSync('npm', ['test', '--silent'], { encoding: 'utf8' });
  writeFileSync(logFile, (r.stdout ?? '') + (r.stderr ?? ''));
  return r.status === 0;
}

// Run pi on the prompt, streaming output to the terminal AND logFile
// (like `pi ... 2>&1 | tee logFile`). Resolves with pi's exit code.
export function runAgent(prompt, logFile) {
  const args = ['-p', '--no-session'];          // non-interactive, fresh context every loop
  if (MODEL) args.push('--model', MODEL);
  args.push(prompt);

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
