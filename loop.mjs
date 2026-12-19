#!/usr/bin/env node
// pi-loop — drive the pi agent to build a project one task per loop.
// Run it from inside your project (any git repo); state lives in .pi-loop/.
//
//   pi-loop import plans/feature.md     # or: pi-loop spec "<idea>" && pi-loop plan
//   pi-loop                             # build, one task per loop (resumes)
//   pi-loop status
//
// Options: pi-loop --help. Helpers live in controller/. Only Node built-ins.

import { COMMAND, ensureState } from './controller/config.mjs';
import { run } from './controller/run.mjs';
import { importFile, initConfig, mark, plan, spec, status } from './controller/commands.mjs';

ensureState();
await { run, spec, plan, import: importFile, status, mark, 'init-config': initConfig }[COMMAND]();
