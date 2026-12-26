// pi's JSON event stream (`pi --mode json`) → what a person watching wants to see:
// the agent's text and thinking as they stream, each tool call on its own line,
// subagents' progress, retries and compaction. Also gives back what print mode
// (`pi -p`) would have: the final answer's text and an exit code.
// No pil imports: tested on its own (live.test.mjs).

import { styleText } from 'node:util';

const MAX = 160;   // chars of a tool call's summary
export const oneLine = (s, max = MAX) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

// The part of a tool call's args worth showing: the command, path or pattern.
export function toolSummary(name, args) {
  if (args == null || typeof args !== 'object') return oneLine(args);
  if (name === 'subagent') return subagentSummary(args);
  const main = args.command ?? args.pattern ?? args.path ?? args.file_path ?? args.query ?? args.url;
  if (main == null) return oneLine(JSON.stringify(args));
  const where = main === args.pattern && args.path ? ` in ${args.path}` : '';   // grep, find
  return oneLine(`${main}${where}`);
}

// pi-subagents: { agent, task } | { tasks: [{ agent, task }] } | { chain: [...] }
function subagentSummary(args) {
  const list = args.tasks ?? args.chain;
  if (Array.isArray(list)) {
    const kind = args.chain ? 'chain' : 'parallel';
    return oneLine(`${list.length} ${kind}: ${list.map((t) => t?.agent ?? '?').join(', ')}`);
  }
  return oneLine(`${args.agent ?? '?'}: ${args.task ?? ''}`);
}

const textOf = (message) => (Array.isArray(message?.content) ? message.content : [])
  .filter((c) => c?.type === 'text').map((c) => c.text ?? '').join('');

// Feed it pi's stdout lines; it writes readable text through `write`.
//   color: false → no ANSI codes (tests)
export function createRenderer(write, { color = true } = {}) {
  const st = (style, s) => (color ? styleText(style, s) : s);
  let atLineStart = true;   // so a tool line never lands mid-sentence
  let block = null;         // 'text' | 'thinking': what the last delta was
  let last = null;          // the last assistant message (message_end)
  let tools = 0;
  const sub = new Map();    // subagent row → what it was last shown doing

  const out = (s) => { if (s) { write(s); atLineStart = s.endsWith('\n'); } };
  const line = (s) => { out(`${atLineStart ? '' : '\n'}${s}\n`); block = null; };

  function delta(kind, text) {
    if (block !== kind) {
      if (!atLineStart) out('\n');
      if (kind === 'thinking') out(st('dim', '… '));
      block = kind;
    }
    out(kind === 'thinking' ? st(['dim', 'italic'], text) : text);
  }

  // pi-subagents reports foreground children as updates to its tool call:
  // details.progress[] rows with the child's agent name and current tool.
  function subagentProgress(callId, details) {
    const rows = Array.isArray(details?.progress) ? details.progress : [];
    rows.forEach((row, i) => {
      if (!row || typeof row !== 'object') return;
      const args = typeof row.currentToolArgs === 'string' ? row.currentToolArgs : JSON.stringify(row.currentToolArgs ?? '');
      const doing = row.currentTool ? `${row.currentTool} ${oneLine(args, 100)}`.trim() : row.activityState ?? '';
      const key = `${callId}#${row.index ?? i}`;
      if (!doing || sub.get(key) === doing) return;
      sub.set(key, doing);
      line(st('magenta', `  ↳ ${row.agent ?? 'subagent'}: ${doing}`));
    });
  }

  function event(e) {
    switch (e.type) {
      case 'message_update': {
        const a = e.assistantMessageEvent ?? {};
        if (a.type === 'text_delta') delta('text', a.delta ?? '');
        else if (a.type === 'thinking_delta') delta('thinking', a.delta ?? '');
        break;
      }
      case 'message_end':
        if (e.message?.role !== 'assistant') break;
        last = e.message;
        if (['error', 'aborted'].includes(last.stopReason)) line(st('red', `✘ ${last.stopReason}: ${oneLine(last.errorMessage ?? '', 400)}`));
        else if (last.stopReason === 'length') line(st('red', '✘ answer cut off at the output token limit'));
        else if (!atLineStart) out('\n');
        block = null;
        break;
      case 'tool_execution_start':
        tools++;
        line(`${st('cyan', `▸ ${e.toolName}`)} ${toolSummary(e.toolName, e.args)}`);
        break;
      case 'tool_execution_update':
        subagentProgress(e.toolCallId, e.partialResult?.details);
        break;
      case 'tool_execution_end':
        if (e.isError) line(st('red', `  ✘ ${e.toolName}: ${oneLine(textOf(e.result) || 'failed', 300)}`));
        break;
      case 'auto_retry_start':
        line(st('yellow', `⟳ retry ${e.attempt}/${e.maxAttempts} in ${Math.round((e.delayMs ?? 0) / 1000)}s: ${oneLine(e.errorMessage, 200)}`));
        break;
      case 'auto_retry_end':
        if (!e.success) line(st('red', `✘ gave up after ${e.attempt} retries: ${oneLine(e.finalError, 200)}`));
        break;
      case 'compaction_start':
        line(st('dim', `⋯ compacting context (${e.reason})`));
        break;
      case 'compaction_end':
        line(st('dim', e.result ? `⋯ compacted: ${e.result.tokensBefore} → ~${e.result.estimatedTokensAfter} tokens` : `⋯ compaction ${e.aborted ? 'aborted' : `failed: ${oneLine(e.errorMessage, 200)}`}`));
        break;
      default:
    }
  }

  return {
    // One line of pi's stdout. Not JSON (an extension printing): shown as is.
    feed(raw) {
      const text = raw.replace(/\r$/, '');
      if (!text.trim()) return;
      let e;
      try { e = JSON.parse(text); } catch { line(text); return; }
      if (e && typeof e === 'object') event(e); else line(text);
    },
    // Anything pi wrote to stderr.
    stderr(text) { if (text) out(`${atLineStart ? '' : '\n'}${st('yellow', text)}`); },
    // Print mode's answer: the last assistant message's text.
    get final() { return textOf(last); },
    get tools() { return tools; },
    get error() {
      if (!last) return 'no answer';
      if (['error', 'aborted'].includes(last.stopReason)) return `${last.stopReason}: ${last.errorMessage ?? ''}`.trim();
      if (last.stopReason === 'length') return 'cut off at the output token limit';
      return '';
    },
    // Exit code like print mode's: JSON mode exits 0 even when the model call failed.
    exitCode(processCode) {
      if (processCode !== 0) return processCode ?? 1;
      return this.error ? 1 : 0;
    },
  };
}

// Splits a stream's chunks into lines (LF only: JSONL may hold U+2028 inside strings,
// which readline would also split on).
export function lineSplitter(onLine) {
  let buf = '';
  return {
    push(chunk) {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) !== -1) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); }
    },
    end() { if (buf) onLine(buf); buf = ''; },
  };
}
