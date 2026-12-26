// External commands: git, the test command, and the pi agent.

import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, writeFileSync } from 'node:fs';
import { styleText } from 'node:util';
import { createRenderer, lineSplitter, oneLine } from './live.mjs';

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

// In `pil --tmux` the agents' output goes to their own panes (tmux.mjs), not to
// the loop's pane, which gets one line per agent run.
let ECHO = process.env.PIL_TMUX_PANES !== '1';
export const echoAgents = (on) => { ECHO = on; };

// Run pi in JSON mode so what it does shows while it works: its text, thinking,
// tool calls and subagents, rendered by live.mjs to the terminal and appended to
// live.file (what a tmux pane, or `tail -f`, shows). logFile gets what print mode
// gave: the final answer (the loop reads GATE / VERDICT / DECISION lines from it)
// and pi's stderr. Resolves with an exit code like print mode's.
//   model:   pi --model pattern ('' = pi's default)
//   session: keep memory in this pi session id ('' = fresh, nothing saved)
//   extra:   more pi args before the prompt (e.g. ['--tools', 'read', '@some.diff'])
//   live:    { file, title, detail }: append the rendered run, under a title line
export function runPi(prompt, logFile, { model = '', session = '', extra = [], live = null } = {}) {
  const args = ['-p', '--mode', 'json', ...(session ? ['--session-id', session] : ['--no-session'])];
  if (model) args.push('--model', model);
  args.push(...extra, prompt);

  // Promise so caller can `await` pi's exit code.
  return new Promise((resolve) => {
    const liveLog = live?.file ? createWriteStream(live.file, { flags: 'a' }) : null;
    const show = (s) => { if (ECHO) process.stdout.write(s); liveLog?.write(s); };
    const started = Date.now();
    if (live?.title) liveLog?.write(`\n${styleText(['cyan', 'bold'], `━━ ${live.title} ━━`)}${session ? styleText('dim', `  session ${session}`) : ''}\n${live.detail ? `${styleText('dim', oneLine(live.detail, 300))}\n` : ''}`);

    const view = createRenderer(show);
    const lines = lineSplitter((l) => view.feed(l));
    let stderr = '';

    // stdin from terminal; stdout (JSONL) and stderr piped to us.
    const child = spawn('pi', args, { stdio: ['inherit', 'pipe', 'pipe'] });
    child.stdout.setEncoding('utf8');   // decodes characters split across chunks
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => lines.push(chunk));
    child.stderr.on('data', (chunk) => { stderr += chunk; view.stderr(chunk); });

    // pi failed to start (e.g. not installed). 'close' still fires after.
    child.on('error', (err) => { stderr += `${err.message}\n`; view.stderr(`${err.message}\n`); });

    // pi exited: write the answer to the log, then return the exit code (null = killed → 1).
    child.on('close', (processCode) => {
      lines.end();
      const code = view.exitCode(processCode ?? 1);
      const secs = Math.round((Date.now() - started) / 1000);
      const status = `${live?.title ?? 'pi'}: ${code === 0 ? 'done' : `failed (${processCode ? `exit ${processCode}` : view.error})`}, ${view.tools} tool calls, ${secs}s`;
      const styled = styleText(code === 0 ? 'dim' : 'red', status);
      show(`${styled}\n`);
      if (!ECHO && live) console.log(styled);   // the loop's pane: one line per agent run
      const answer = view.final + (view.error && view.error !== 'no answer' ? `\n\npi error: ${view.error}` : '');
      writeFileSync(logFile, `${answer.trimEnd()}\n${stderr ? `\n${stderr}` : ''}`);
      if (liveLog) liveLog.end(() => resolve(code)); else resolve(code);
    });
  });
}
