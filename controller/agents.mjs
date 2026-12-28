// The coding agents pil can drive: pi, or Claude Code (`claude -p`).
// One place for each backend's command line, so the rest of pil asks for
// "read-only", "this session", "attach this file" and not for flags.
// No pil imports: tested on its own (agents.test.mjs).

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const AGENTS = ['pi', 'claude'];

// Read-only tools: no shell, no edits, no MCP tools (pi's --tools keeps MCP otherwise).
const READ_ONLY = {
  pi: ['--tools', 'read,grep,find,ls', '--no-mcp'],
  claude: ['--tools', 'Read,Grep,Glob', '--strict-mcp-config'],
};
export const readOnlyArgs = (agent) => READ_ONLY[agent];

// The docs writer (pil merge / pil ship): read tools plus write and edit, fenced to
// the project's Markdown files outside pil/ (extensions/docs-guard-hook.mjs has the
// rule). No shell, no MCP. Returns { args, env }; env tells the guard the project.
//   extensions: pi-loop's extensions/ folder (absolute)
//   root:       the project's checkout; extra: the exact file --doc named, or ''
// pi: its write/edit tools, fenced by the docs-guard extension.
// Claude: Write and Edit approved without asking (acceptEdits: no one is there to
// approve), and a PreToolUse hook that runs the guard on every tool call (exit 2 blocks).
export function docsTools(agent, { extensions, root, extra = '' }) {
  const env = { PIL_DOCS_ROOT: root, PIL_DOCS_EXTRA: extra };
  if (agent === 'pi') return { args: ['--tools', 'read,grep,find,ls,write,edit', '--no-mcp', '-e', join(extensions, 'docs-guard.ts')], env };
  const hook = `node '${join(extensions, 'docs-guard-hook.mjs').replaceAll("'", "'\\''")}'`;
  const settings = { hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: hook }] }] } };
  return { args: ['--tools', 'Read,Grep,Glob,Write,Edit', '--permission-mode', 'acceptEdits', '--settings', JSON.stringify(settings), '--strict-mcp-config'], env };
}

// pil names sessions (w001-l07-20261219T101500, orch-…-r2). pi takes the name as
// its id; Claude wants a UUID, so the name maps to one, the same every time: the
// loop can continue a session by name, and the UUID is what `claude --resume` takes.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function claudeSessionId(name) {
  if (UUID_RE.test(name)) return name.toLowerCase();
  const h = createHash('sha1').update(`pil:${name}`).digest('hex');
  // version 5 and RFC 4122 variant bits, so it is a valid UUID
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// The id to give the agent's own resume command, for people.
export const sessionLabel = (agent, name) => (agent === 'claude' ? `${name} (claude --resume ${claudeSessionId(name)})` : name);

// Claude keeps sessions as ~/.claude/projects/<project>/<uuid>.jsonl. A new session
// takes --session-id, an existing one --resume (--session-id refuses a used id).
export function claudeSessionExists(uuid, configDir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude')) {
  const projects = join(configDir, 'projects');
  if (!existsSync(projects)) return false;
  return readdirSync(projects, { withFileTypes: true }).some((d) => d.isDirectory() && existsSync(join(projects, d.name, `${uuid}.jsonl`)));
}

// Command line for one headless run. Returns { cmd, args, input, env }: input (if
// set) goes to the agent's stdin, env (more variables) to its environment.
//   model:    the agent's --model ('' = its default)
//   session:  a pil session name: created, or continued if it exists ('' = nothing saved)
//   readOnly: only read tools
//   attach:   files whose text goes with the prompt
//   piArgs:   more pi-only args (e.g. compaction); ignored for Claude
//   docs:     { extensions, root, extra }: the docs writer's tools (docsTools)
//   exists:   (claude) does this session exist? Tests pass their own.
export function headlessCommand(agent, prompt, { model = '', session = '', readOnly = false, attach = [], piArgs = [], docs = null, exists = claudeSessionExists } = {}) {
  const fenced = docs && AGENTS.includes(agent) ? docsTools(agent, docs) : null;
  const env = fenced?.env ?? {};
  if (agent === 'pi') {
    const args = ['-p', '--mode', 'json', ...(session ? ['--session-id', session] : ['--no-session'])];
    if (model) args.push('--model', model);
    if (fenced) args.push(...fenced.args);
    else if (readOnly) args.push(...READ_ONLY.pi);
    args.push(...piArgs, ...attach.map((f) => `@${f}`), prompt);
    return { cmd: 'pi', args, input: null, env };
  }
  if (agent === 'claude') {
    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages'];
    if (session) {
      const id = claudeSessionId(session);
      args.push(exists(id) ? '--resume' : '--session-id', id);
    } else args.push('--no-session-persistence');
    if (model) args.push('--model', model);
    // A worker edits and runs commands with no one to approve them, like pi does.
    // Read-only runs have only read tools, which need no approval.
    args.push(...(fenced ? fenced.args : readOnly ? READ_ONLY.claude : ['--permission-mode', 'bypassPermissions']));
    // The prompt (and attached files, as pi's @file would) goes on stdin: no argv size limit.
    const files = attach.map((f) => `<file name="${f}">\n${readFileSync(f, 'utf8')}\n</file>`);
    return { cmd: 'claude', args, input: [...files, prompt].join('\n\n'), env };
  }
  throw new Error(`unknown agent "${agent}" (use ${AGENTS.join(' or ')})`);
}

// The pil commands the director and a lead may run (and nothing else in a shell).
export const ROLE_COMMANDS = {
  lead: ['pil pane', 'pil status'],
  director: ['pil list', 'pil status', 'pil new', 'pil lead', 'pil merge', 'pil pane'],
};

// Read tools plus a shell that runs only these command prefixes. pi: its bash tool,
// fenced by extensions/command-guard.ts (guard = its path) through PIL_ALLOWED_COMMANDS.
// Claude: Bash, with the prefixes pre-approved (anything else asks the person).
function commandTools(agent, commands, guard) {
  if (agent === 'pi') return { args: ['--tools', 'read,grep,find,ls,bash', '--no-mcp', '-e', guard], env: { PIL_ALLOWED_COMMANDS: commands.join(',') } };
  return { args: ['--tools', 'Read,Grep,Glob,Bash', '--allowedTools', ...commands.map((c) => `Bash(${c}:*)`), '--strict-mcp-config'], env: {} };
}

// Command line for an interactive session: `pil orch` (an existing session, read-only),
// the director and the leads (commands: ROLE_COMMANDS[role]). Returns { cmd, args, env }
// or { error }.
//   create:       start the session if it doesn't exist yet (else: an error)
//   systemPrompt: appended to the agent's own (--append-system-prompt)
//   message:      the first user message ('' = wait for the person)
export function interactiveCommand(agent, { model = '', session, readOnly = false, commands = null, guard = '', systemPrompt = '', message = '', create = false, piArgs = [], exists = claudeSessionExists }) {
  const tools = commands ? commandTools(agent, commands, guard) : { args: readOnly ? READ_ONLY[agent] : [], env: {} };
  const tail = [...(model ? ['--model', model] : []), ...(systemPrompt ? ['--append-system-prompt', systemPrompt] : []), ...(message ? [message] : [])];
  if (agent === 'pi') {
    return { cmd: 'pi', args: ['--session-id', session, ...tools.args, ...piArgs, ...tail], env: tools.env };
  }
  if (agent !== 'claude') throw new Error(`unknown agent "${agent}" (use ${AGENTS.join(' or ')})`);
  const id = claudeSessionId(session);
  const have = exists(id);
  if (!have && !create) return { error: `Claude has no session ${id} (pil name ${session}) on this machine.` };
  return { cmd: 'claude', args: [have ? '--resume' : '--session-id', id, ...tools.args, ...tail], env: tools.env };
}
