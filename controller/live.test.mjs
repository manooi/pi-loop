import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClaudeRenderer, createRenderer, lineSplitter, oneLine, toolSummary } from './live.mjs';

const run = (events) => {
  let out = '';
  const r = createRenderer((s) => { out += s; }, { color: false });
  for (const e of events) r.feed(typeof e === 'string' ? e : JSON.stringify(e));
  return { r, out };
};
const delta = (type, d) => ({ type: 'message_update', assistantMessageEvent: { type, contentIndex: 0, delta: d } });
const answer = (text, extra = {}) => ({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop', ...extra } });

test('streams text, puts each tool call on its own line, keeps the final answer', () => {
  const { r, out } = run([
    { type: 'session', id: 'x' },
    delta('thinking_delta', 'look at tests'),
    delta('text_delta', 'Running the'),
    delta('text_delta', ' tests.'),
    { type: 'tool_execution_start', toolCallId: 'a', toolName: 'bash', args: { command: 'npm test\n  --silent' } },
    { type: 'tool_execution_end', toolCallId: 'a', toolName: 'bash', isError: true, result: { content: [{ type: 'text', text: '1 failing' }] } },
    answer('Done.\nGATE: npm test'),
  ]);
  assert.equal(out, '… look at tests\nRunning the tests.\n▸ bash npm test --silent\n  ✘ bash: 1 failing\n');
  assert.equal(r.final, 'Done.\nGATE: npm test');
  assert.equal(r.tools, 1);
  assert.equal(r.exitCode(0), 0);
});

test('a failed model call gives a nonzero exit code, even though pi exits 0', () => {
  const { r, out } = run([
    { type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 2000, errorMessage: 'ECONNREFUSED' },
    { type: 'message_end', message: { role: 'assistant', content: [], stopReason: 'error', errorMessage: 'ECONNREFUSED' } },
  ]);
  assert.match(out, /⟳ retry 1\/3 in 2s: ECONNREFUSED/);
  assert.match(out, /✘ error: ECONNREFUSED/);
  assert.equal(r.exitCode(0), 1);
  assert.equal(r.error, 'error: ECONNREFUSED');
  assert.equal(run([]).r.exitCode(0), 1);    // no answer at all
  assert.equal(run([]).r.exitCode(2), 2);    // pi's own code wins
  assert.equal(run([answer('x', { stopReason: 'length' })]).r.exitCode(0), 1);
});

test('shows subagent progress once per change', () => {
  const upd = (tool, args) => ({ type: 'tool_execution_update', toolCallId: 's', toolName: 'subagent',
    partialResult: { details: { progress: [{ index: 0, agent: 'scout', currentTool: tool, currentToolArgs: args }] } } });
  const { out } = run([
    { type: 'tool_execution_start', toolCallId: 's', toolName: 'subagent', args: { agent: 'scout', task: 'find the router' } },
    upd('grep', '{"pattern":"router"}'),
    upd('grep', '{"pattern":"router"}'),
    upd('read', { path: 'src/app.js' }),
  ]);
  assert.equal(out, '▸ subagent scout: find the router\n  ↳ scout: grep {"pattern":"router"}\n  ↳ scout: read {"path":"src/app.js"}\n');
});

test('non-JSON lines show as they are', () => {
  assert.equal(run(['plain text', '  ']).out, 'plain text\n');
});

test('tool summaries', () => {
  assert.equal(toolSummary('read', { path: 'a.js', offset: 3 }), 'a.js');
  assert.equal(toolSummary('grep', { pattern: 'foo', path: 'src' }), 'foo in src');
  assert.equal(toolSummary('subagent', { tasks: [{ agent: 'a' }, { agent: 'b' }] }), '2 parallel: a, b');
  assert.equal(toolSummary('x', { n: 1 }), '{"n":1}');
  assert.equal(oneLine('a'.repeat(10), 5), 'aaaa…');
});

test('lines split on LF only, across chunks', () => {
  const got = [];
  const s = lineSplitter((l) => got.push(l));
  s.push('{"a":"x\u2028y"}\n{"b"');
  s.push(':1}\ntail');
  s.end();
  assert.deepEqual(got, ['{"a":"x\u2028y"}', '{"b":1}', 'tail']);
});

// ── Claude Code (claude -p --output-format stream-json) ─────────────
const runClaude = (events) => {
  let out = '';
  const r = createClaudeRenderer((s) => { out += s; }, { color: false });
  for (const e of events) r.feed(typeof e === 'string' ? e : JSON.stringify(e));
  return { r, out };
};
const sev = (event, extra = {}) => ({ type: 'stream_event', event, parent_tool_use_id: null, api_message_id: 'm1', ...extra });
const msg = (id, content, extra = {}) => ({ type: 'assistant', message: { id, role: 'assistant', content }, parent_tool_use_id: null, ...extra });

test('claude: streams text, one line per tool call, subagent calls, final answer from result', () => {
  const { r, out } = runClaude([
    { type: 'system', subtype: 'init', session_id: 'x' },
    sev({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'plan' } }),
    sev({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Running' } }),
    sev({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: ' tests.' } }),
    msg('m1', [{ type: 'text', text: 'Running tests.' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }]),
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: '1 failing' }] }, parent_tool_use_id: null },
    msg('m2', [{ type: 'tool_use', id: 't2', name: 'Agent', input: { subagent_type: 'Explore', description: 'find router' } }]),
    msg('m3', [{ type: 'tool_use', id: 't3', name: 'Grep', input: { pattern: 'router', path: 'src' } }], { parent_tool_use_id: 't2' }),
    sev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'sub text' } }, { parent_tool_use_id: 't2' }),
    msg('m4', [{ type: 'text', text: 'Done.\nGATE: npm test' }]),   // not streamed: shown whole
    { type: 'result', subtype: 'success', is_error: false, result: 'Done.\nGATE: npm test', total_cost_usd: 0.12 },
  ]);
  assert.equal(out, '… plan\nRunning tests.\n▸ Bash npm test\n  ✘ 1 failing\n▸ Agent Explore: find router\n  ↳ Explore: Grep router in src\nDone.\nGATE: npm test\n');
  assert.equal(r.final, 'Done.\nGATE: npm test');
  assert.equal(r.tools, 2);
  assert.equal(r.cost, 0.12);
  assert.equal(r.exitCode(0), 0);
});

test('claude: an error result or no result gives a nonzero exit code', () => {
  const { r, out } = runClaude([{ type: 'result', subtype: 'error_max_turns', is_error: true, result: 'hit the limit' }]);
  assert.match(out, /✘ error_max_turns: hit the limit/);
  assert.equal(r.final, '');
  assert.equal(r.exitCode(0), 1);
  assert.equal(runClaude([]).r.error, 'no answer');
  assert.equal(runClaude([]).r.exitCode(3), 3);
});
