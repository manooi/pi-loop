// pi extension: file writes only inside one folder. pil loads it (pi -e) for the
// agents that should only write their own files: the spec writer and the planner.
// The folder comes from PIL_WRITE_ONLY (absolute). Unset = the guard is off.
// Blocked calls get a reason the model reads, so it goes back to its job.
// Plain JS inside .ts on purpose: no imports from pi, so it loads from anywhere.

import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, relative, resolve } from 'node:path';

const WRITE_TOOLS = new Set(['write', 'edit']);

// Real path of p, or of its nearest existing parent plus the rest (new files).
function real(p) {
  let dir = p;
  while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
  return resolve(realpathSync(dir), relative(dir, p));
}

export default function (pi) {
  const only = process.env.PIL_WRITE_ONLY;
  if (!only) return;
  const allowed = real(resolve(only));

  pi.on('tool_call', async (event, ctx) => {
    if (event.toolName === 'bash') return { block: true, reason: 'No shell here. You plan; the loop builds.' };
    if (!WRITE_TOOLS.has(event.toolName)) return;
    const raw = String(event.input?.path ?? event.input?.file_path ?? '');
    const p = raw.startsWith('~/') ? resolve(homedir(), raw.slice(2)) : raw;
    const abs = real(isAbsolute(p) ? p : resolve(ctx?.cwd ?? process.cwd(), p));
    const rel = relative(allowed, abs);
    if (raw && rel && !rel.startsWith('..') && !isAbsolute(rel)) return;
    return {
      block: true,
      reason: `Blocked: you may only write inside ${allowed}. Write your own file there; never write the project's code (the loop builds it, task by task).`,
    };
  });
}
