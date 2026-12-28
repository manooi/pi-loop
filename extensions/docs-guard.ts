// pi extension: the docs writer's fence (pil merge / pil ship). pil loads it (pi -e)
// with write and edit on: they may touch only the project's Markdown files outside
// pil/ and .pil-worktrees/, plus the one file --doc named. No shell. The rule is in
// docs-guard-hook.mjs (Claude Code runs that file as a hook). The project comes
// from PIL_DOCS_ROOT (absolute), --doc from PIL_DOCS_EXTRA. Unset = the guard is off.
// Blocked calls get a reason the model reads. Plain JS inside .ts on purpose: no
// imports from pi, so it loads from anywhere.

import { docsToolBlock } from './docs-guard-hook.mjs';

export default function (pi) {
  const root = process.env.PIL_DOCS_ROOT;
  if (!root) return;
  const extra = process.env.PIL_DOCS_EXTRA ?? '';

  pi.on('session_start', async (_event, ctx) => {
    if (ctx?.hasUI) ctx.ui.setStatus('pil-docs-guard', `🔒 pil: writes only *.md in ${root} (not pil/)`);
  });

  pi.on('tool_call', async (event, ctx) => {
    const reason = docsToolBlock(event.toolName, event.input, { root, cwd: ctx?.cwd ?? process.cwd(), extra });
    if (reason) return { block: true, reason };
  });
}
