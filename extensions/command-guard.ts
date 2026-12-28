// pi extension: a shell that runs only some commands. pil loads it (pi -e) for the
// director and the leads: they read files and run a fixed set of pil commands
// (PIL_ALLOWED_COMMANDS, comma-separated prefixes, e.g. "pil pane,pil status"),
// and never write or edit. Unset = the guard is off.
// A command passes if it starts with an allowed prefix (then a space, or nothing)
// and has nothing that chains or redirects: ; & | ` $( > < or a line break. Quotes
// don't help: "a;b" is refused too, which keeps the check simple and sure.
// Blocked calls get a reason the model reads. Plain JS inside .ts on purpose: no
// imports from pi, so it loads from anywhere.

const WRITE_TOOLS = new Set(['write', 'edit']);
const CHAINS = /[;&|`<>\n\r]|\$\(/;

export function allowedCommand(command, prefixes) {
  const cmd = String(command ?? '').trim();
  if (!cmd || CHAINS.test(cmd)) return false;
  return prefixes.some((p) => cmd === p || cmd.startsWith(`${p} `));
}

export default function (pi) {
  const prefixes = (process.env.PIL_ALLOWED_COMMANDS ?? '').split(',').map((p) => p.trim()).filter(Boolean);
  if (!prefixes.length) return;
  const list = prefixes.map((p) => `\`${p} …\``).join(', ');

  pi.on('session_start', async (_event, ctx) => {
    if (ctx?.hasUI) ctx.ui.setStatus('pil-command-guard', `🔒 pil: read-only, shell runs only ${prefixes.join(', ')}`);
  });

  pi.on('tool_call', async (event) => {
    if (WRITE_TOOLS.has(event.toolName)) return { block: true, reason: 'Blocked: you never write or edit files. Suggest the change; the stages (spec, plan, the loop) make it.' };
    if (event.toolName !== 'bash') return;
    if (allowedCommand(event.input?.command, prefixes)) return;
    return {
      block: true,
      reason: `Blocked: the shell runs only ${list}, one command at a time, with no ; & | \` $( > < or line breaks (not even inside quotes). Read files with your read tools.`,
    };
  });
}
