#!/usr/bin/env node
// The docs writer's fence (pil merge / pil ship, controller/docs.mjs): it may write
// and edit only Markdown files of the project, outside pil's own folders, plus the
// one file the user named with --doc. No shell. Two users:
//   - pi: extensions/docs-guard.ts imports docsBlock from here
//   - Claude Code: a PreToolUse hook (claude --settings) runs this file; the tool
//     call comes as JSON on stdin, exit 2 with the reason on stderr blocks it
// The project root comes from PIL_DOCS_ROOT (absolute), --doc from PIL_DOCS_EXTRA.
// Unset root: everything is blocked (Claude), or the guard is off (pi, see there).
// Plain JS, Node built-ins only: it runs from anywhere, under any loader.

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// Real path of p, or of its nearest existing parent plus the rest (new files).
// Follows symlinks, so docs/link.md → ../src/a.js is src/a.js.
export function realPath(p) {
  let dir = p;
  while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
  return resolve(realpathSync(dir), relative(dir, p));
}

// Folders of the project the docs writer never writes in.
const OFF_LIMITS = ['pil', '.pil-worktrees', '.git'];
// Tools that only read: always fine. pi's and Claude's names.
const READ_TOOLS = new Set(['read', 'grep', 'find', 'ls', 'Read', 'Grep', 'Glob', 'LS']);

// Why writing path is not allowed, or null if it is.
//   root: the project's checkout (absolute); cwd: where a relative path starts
//   extra: the exact file --doc named (absolute, may be any extension), or ''
export function docsBlock(path, { root, cwd = root, extra = '' }) {
  const raw = String(path ?? '');
  if (!raw) return 'Blocked: no file path.';
  const p = raw.startsWith('~/') ? resolve(homedir(), raw.slice(2)) : raw;
  const abs = realPath(isAbsolute(p) ? p : resolve(cwd, p));
  const top = realPath(resolve(root));
  const rel = relative(top, abs);
  const rule = 'You may write only Markdown (*.md) files in this project, outside pil/ and .pil-worktrees/';
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return `Blocked: ${raw} is outside the project (${top}). ${rule}.`;
  if (OFF_LIMITS.includes(rel.split(sep)[0])) return `Blocked: ${rel} is in ${rel.split(sep)[0]}/, which is pil's (or git's), not the project's docs. ${rule}.`;
  if (extra && abs === realPath(resolve(extra))) return null;
  if (!/\.md$/i.test(rel)) return `Blocked: ${rel} is not a Markdown file. ${rule}; never code, config or anything else.`;
  return null;
}

// One tool call → the reason it's blocked, or null. input: the tool's arguments.
export function docsToolBlock(toolName, input, opts) {
  if (READ_TOOLS.has(toolName)) return null;
  if (['write', 'edit', 'Write', 'Edit', 'MultiEdit'].includes(toolName)) return docsBlock(input?.path ?? input?.file_path, opts);
  if (['bash', 'Bash'].includes(toolName)) return 'Blocked: no shell here. Read files with your read tools; write only the docs.';
  return `Blocked: ${toolName} is not allowed here. Use your read tools, and write or edit only the project's Markdown docs.`;
}

// Claude Code's PreToolUse hook: { tool_name, tool_input, cwd, ... } on stdin.
function hook() {
  const root = process.env.PIL_DOCS_ROOT;
  let call = {};
  try { call = JSON.parse(readFileSync(0, 'utf8')); } catch { /* blocked below */ }
  const why = !root ? 'Blocked: pil set no project root for the docs guard (PIL_DOCS_ROOT).'
    : docsToolBlock(call.tool_name, call.tool_input, { root, cwd: call.cwd || root, extra: process.env.PIL_DOCS_EXTRA ?? '' });
  if (!why) process.exit(0);
  process.stderr.write(`${why}\n`);
  process.exit(2);
}

if (process.argv[1] && realPath(resolve(process.argv[1])) === realPath(fileURLToPath(import.meta.url))) hook();
