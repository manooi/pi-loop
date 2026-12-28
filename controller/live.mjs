// An agent's JSON event stream (`pi --mode json`, or Claude's `--output-format
// stream-json`) → what a person watching wants to see:
// the agent's text and thinking as they stream, each tool call on its own line,
// subagents' progress, retries and compaction. Also gives back what print mode
// (`pi -p`, `claude -p`) would have: the final answer's text and an exit code.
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
  if (name === 'Agent' || name === 'Task') return oneLine(`${args.subagent_type ?? 'agent'}: ${args.description ?? args.prompt ?? ''}`);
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

// Output shared by both renderers: streamed text and thinking, and whole lines
// that never land mid-sentence.
function createOutput(write, color) {
  const st = (style, s) => (color ? styleText(style, s) : s);
  let atLineStart = true;
  let block = null;         // 'text' | 'thinking': what the last delta was
  const out = (s) => { if (s) { write(s); atLineStart = s.endsWith('\n'); } };
  return {
    st,
    out,
    line(s) { out(`${atLineStart ? '' : '\n'}${s}\n`); block = null; },
    delta(kind, text) {
      if (block !== kind) {
        if (!atLineStart) out('\n');
        if (kind === 'thinking') out(st('dim', '… '));
        block = kind;
      }
      out(kind === 'thinking' ? st(['dim', 'italic'], text) : text);
    },
    endBlock() { if (!atLineStart) out('\n'); block = null; },
    stderr(text) { if (text) out(`${atLineStart ? '' : '\n'}${st('yellow', text)}`); },
  };
}

// Feed it pi's stdout lines; it writes readable text through `write`.
//   color: false → no ANSI codes (tests)
export function createRenderer(write, { color = true } = {}) {
  const o = createOutput(write, color);
  const { st, line, delta } = o;
  let last = null;          // the last assistant message (message_end)
  let tools = 0;
  const sub = new Map();    // subagent row → what it was last shown doing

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
        else o.endBlock();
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
    stderr: o.stderr,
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

// Feed it Claude Code's stdout lines (`claude -p --output-format stream-json
// --verbose --include-partial-messages`). Same interface as createRenderer.
// Text and thinking stream from stream_event deltas; each tool call shows when its
// assistant message is complete; a subagent's calls (parent_tool_use_id set) show
// as "↳" lines; the final answer and errors come from the last "result" event.
export function createClaudeRenderer(write, { color = true } = {}) {
  const o = createOutput(write, color);
  const { st, line, delta } = o;
  let result = null;            // the "result" event
  let tools = 0;
  const streamed = new Set();   // message ids whose text already streamed as deltas
  const agentName = new Map();  // Agent/Task tool call id → subagent type

  function assistant(e) {
    const sub = e.parent_tool_use_id;
    const content = Array.isArray(e.message?.content) ? e.message.content : [];
    for (const c of content) {
      // Text that didn't stream (no partial messages): show it whole.
      if (c?.type === 'text' && !sub && c.text && !streamed.has(e.message.id)) { delta('text', c.text); o.endBlock(); }
      if (c?.type !== 'tool_use') continue;
      if (sub) { line(st('magenta', `  ↳ ${agentName.get(sub) ?? 'subagent'}: ${c.name} ${toolSummary(c.name, c.input)}`)); continue; }
      tools++;
      if (c.name === 'Agent' || c.name === 'Task') agentName.set(c.id, c.input?.subagent_type ?? 'agent');
      line(`${st('cyan', `▸ ${c.name}`)} ${toolSummary(c.name, c.input)}`);
    }
  }

  function toolResults(e) {
    if (e.parent_tool_use_id) return;
    const content = Array.isArray(e.message?.content) ? e.message.content : [];
    for (const c of content) {
      if (c?.type !== 'tool_result' || !c.is_error) continue;
      const text = typeof c.content === 'string' ? c.content : textOf({ content: c.content });
      line(st('red', `  ✘ ${oneLine(text || 'failed', 300)}`));
    }
  }

  function event(e) {
    switch (e.type) {
      case 'stream_event': {
        if (e.parent_tool_use_id) break;
        const ev = e.event ?? {};
        if (ev.type === 'content_block_delta') {
          if (ev.delta?.type === 'text_delta') { delta('text', ev.delta.text ?? ''); if (e.api_message_id) streamed.add(e.api_message_id); }
          else if (ev.delta?.type === 'thinking_delta' && ev.delta.thinking) delta('thinking', ev.delta.thinking);   // often empty (summaries off)
        } else if (ev.type === 'message_delta' && ev.delta?.stop_reason === 'max_tokens') {
          line(st('red', '✘ answer cut off at the output token limit'));
        } else if (ev.type === 'message_stop') o.endBlock();
        break;
      }
      case 'assistant': assistant(e); break;
      case 'user': toolResults(e); break;
      case 'system':
        if (e.subtype === 'api_retry') line(st('yellow', `⟳ retry ${e.attempt ?? '?'}/${e.max_retries ?? '?'}${e.retry_delay_ms ? ` in ${Math.round(e.retry_delay_ms / 1000)}s` : ''}: ${oneLine(e.error ?? e.error_status ?? '', 200)}`));
        else if (e.subtype === 'compact_boundary') line(st('dim', `⋯ compacted context${e.compact_metadata?.pre_tokens ? ` (${e.compact_metadata.pre_tokens} tokens before)` : ''}`));
        break;
      case 'result':
        result = e;
        o.endBlock();
        if (e.is_error) line(st('red', `✘ ${e.subtype}: ${oneLine(e.result ?? (e.errors ?? []).join(' '), 400)}`));
        break;
      default:
    }
  }

  return {
    feed(raw) {
      const text = raw.replace(/\r$/, '');
      if (!text.trim()) return;
      let e;
      try { e = JSON.parse(text); } catch { line(text); return; }
      if (e && typeof e === 'object') event(e); else line(text);
    },
    stderr: o.stderr,
    get final() { return result && !result.is_error ? String(result.result ?? '') : ''; },
    get tools() { return tools; },
    get cost() { return result?.total_cost_usd ?? null; },
    get error() {
      if (!result) return 'no answer';
      if (result.is_error) return `${result.subtype}: ${result.result ?? (result.errors ?? []).join(' ')}`.trim();
      return '';
    },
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
