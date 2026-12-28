#!/usr/bin/env node
// pi-loop — drive the pi agent to build a project one task per loop.
// Run it from inside your project (any git repo). Each spec + plan gets a folder
// pil/NNN-name/, committed with the project; logs in it are git-ignored.
//
//   pil plan plans/feature.md       # or: pil spec "<idea>" && pil plan
//   pil                             # build, one task per loop (resumes)
//   pil status
//
// Options: pil --help. Helpers live in controller/. Only Node built-ins.

import { appendFileSync } from 'node:fs';
import { COMMAND, LOG_DIR, ensureState } from './controller/config.mjs';
import { run } from './controller/run.mjs';
import { initConfig, list, mark, merge, newFeature, orch, plan, spec, status } from './controller/commands.mjs';
import { emit } from './controller/events.mjs';
import { dash, lead, pane, up } from './controller/director.mjs';

try {
  ensureState();
  await { run, new: newFeature, spec, plan, list, status, mark, orch, merge, up, lead, pane, dash, 'init-config': initConfig }[COMMAND]();
} catch (err) {
  // A bug or a failed command in pil itself: short message, full stack in a log.
  const first = String(err?.message ?? err).split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 2).join(' ') || 'unknown error';
  let where = '';
  try {
    if (LOG_DIR) {
      const file = `${LOG_DIR}/crash-${new Date().toISOString().replace(/[:.]/g, '-')}.log`;
      appendFileSync(file, `pil ${process.argv.slice(2).join(' ')}\n${err?.stack ?? err}\n`);
      where = `\nDetails: ${file}`;
    }
  } catch { /* no log folder: print the stack instead */ }
  emit('stop', { kind: 'error', why: `pil ${COMMAND} failed: ${first}` });   // no work folder: writes nothing
  console.error(`\x1b[31m✘ pil ${COMMAND} failed: ${first}\x1b[0m${where || `\n${err?.stack ?? err}`}`);
  process.exitCode = 1;
}
