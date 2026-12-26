import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRenderer, lineSplitter, oneLine, toolSummary } from './live.mjs';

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
