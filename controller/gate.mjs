// The test gate's command. --test-cmd / config.json name it; when neither does, a
// read-only pi run reads the repo (CI config, task runners, docs) and picks one.
// The loop still runs the command itself: agents never judge their own work.
// A found command is saved to config.json, so later runs don't ask again and
// people can read and fix it there.

import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CONFIG_FILE, LOG_DIR, MODEL, READ_ONLY_PI_ARGS, TEST_CMD, saveConfigValue, setTestCmd } from './config.mjs';
import { runPi } from './shell.mjs';
import { fillPrompt } from './prompt.mjs';
import { say } from './say.mjs';

// TEST_CMD after this: a command, 'none', or still null (nothing to test yet; ask
// again later). Returns it.
export async function findTestCmd() {
  if (TEST_CMD) return TEST_CMD;
  const logFile = join(LOG_DIR ?? tmpdir(), `gate-${Date.now()}.log`);
  say.dim(`No test command set: asking pi to find the project's (log: ${logFile})`);
  const code = await runPi(fillPrompt('gate-finder.md', null), logFile, { model: MODEL, extra: READ_ONLY_PI_ARGS });
  const found = code === 0 ? parseGate(readFileSync(logFile, 'utf8')) : null;
  if (!found) {
    say.fail(`gate finder: ${code === 0 ? 'no usable answer' : `pi exit ${code}`} (see ${logFile}). Set one: --test-cmd CMD, or "test-cmd" in ${CONFIG_FILE}`);
    return null;
  }
  if (!found.cmd) {
    say.dim(`gate finder: no tests in the project yet${found.why ? ` (${found.why})` : ''}. Asking again after the next task.`);
    return null;
  }
  setTestCmd(found.cmd);
  say.ok(`test command: ${found.cmd}`);
  if (found.why) say.dim(`  why: ${found.why}`);
  if (saveConfigValue('test-cmd', found.cmd)) say.dim(`  saved to ${CONFIG_FILE} (edit it there; it goes into the next commit)`);
  else say.dim(`  not saved: ${CONFIG_FILE} couldn't be updated safely. Add "test-cmd" there yourself.`);
  return found.cmd;
}

// Last ```json block holding {"cmd": "..."}.
export function parseGate(output) {
  const blocks = [...output.matchAll(/```json\s*\n([\s\S]*?)\n\s*```/g)];
  for (const b of blocks.reverse()) {
    try {
      const v = JSON.parse(b[1]);
      if (v && typeof v.cmd === 'string') return { cmd: v.cmd.trim(), why: typeof v.why === 'string' ? v.why : '' };
    } catch { /* try the previous one */ }
  }
  return null;
}
