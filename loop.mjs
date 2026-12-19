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

import { COMMAND, ensureState } from './controller/config.mjs';
import { run } from './controller/run.mjs';
import { initConfig, list, mark, plan, spec, status } from './controller/commands.mjs';

ensureState();
await { run, spec, plan, list, status, mark, 'init-config': initConfig }[COMMAND]();
