import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { leadWindowArgs, paneCommand, parsePanes, pickQueued, projectSession, sessionOptions, stageArgs, stagePaneArgs, statusPaneArgs, upSteps } from './session.mjs';

test('project session: pil-<project>, tmux-safe', () => {
  assert.equal(projectSession('my.app'), 'pil-my_app');
});

test('pane command: env, PATH first, then exec the quoted command', () => {
  const cmd = paneCommand({ cmd: 'pi', args: ['--append-system-prompt', "it's"], env: { PIL_ALLOWED_COMMANDS: 'pil pane,pil status', EMPTY: '' }, path: '/p/.bin' });
  assert.equal(cmd, `PATH='/p/.bin':"$PATH" PIL_ALLOWED_COMMANDS='pil pane,pil status' exec 'pi' '--append-system-prompt' 'it'\\''s'`);
  const r = spawnSync('sh', ['-c', paneCommand({ cmd: 'sh', args: ['-c', 'printf "%s|%s" "$X" "${PATH%%:*}"'], env: { X: 'a b' }, path: '/p' })], { encoding: 'utf8' });
  assert.equal(r.stdout, 'a b|/p');
});

test('window 0: director left, the table right top, the events below it', () => {
  const steps = upSteps({ session: 'pil-x', cwd: '/x', cols: 100, rows: 40, director: 'D', dash: 'T', events: 'E' });
  assert.deepEqual(steps.map((s) => s.role), ['director', 'dash', 'events']);
  const ids = { director: '%0', dash: '%1' };
  assert.deepEqual(steps[0].args(ids), ['new-session', '-d', '-s', 'pil-x', '-n', 'director', '-c', '/x', '-x', '100', '-y', '40', '-P', '-F', '#{pane_id}', 'D']);
  assert.deepEqual(steps[1].args(ids).slice(0, 7), ['split-window', '-h', '-d', '-t', '%0', '-l', '45%']);
  assert.deepEqual(steps[2].args(ids).slice(0, 5), ['split-window', '-v', '-d', '-t', '%1']);
  assert.equal(steps[2].args(ids).at(-1), 'E');
  const opts = sessionOptions('pil-x', 'pil dash --status-line');
  assert.deepEqual(opts.find((o) => o.includes('status-right')), ['set-option', '-t', 'pil-x', 'status-right', '#(pil dash --status-line) ']);
  assert.ok(opts.some((o) => o.join(' ') === 'set-option -g -w remain-on-exit on'));
});

test('feature window: index = its number when free; stage pane split from the lead or respawned', () => {
  assert.deepEqual(leadWindowArgs({ session: 'pil-x', number: 2, name: '002', cwd: '/w', command: 'L' }),
    ['new-window', '-d', '-t', '=pil-x:2', '-n', '002', '-c', '/w', '-P', '-F', '#{pane_id}', 'L']);
  assert.equal(leadWindowArgs({ session: 'pil-x', number: 2, name: '002', cwd: '/w', command: 'L', indexFree: false })[3], '=pil-x:');
  // -f: full height, so the lead's column (lead over its status pane) stays whole
  assert.deepEqual(stagePaneArgs({ leadPane: '%4', cwd: '/w', command: 'S' }), ['split-window', '-h', '-f', '-d', '-t', '%4', '-l', '60%', '-c', '/w', '-P', '-F', '#{pane_id}', 'S']);
  assert.deepEqual(statusPaneArgs({ leadPane: '%4', cwd: '/w', command: 'D' }), ['split-window', '-v', '-d', '-t', '%4', '-l', '35%', '-c', '/w', '-P', '-F', '#{pane_id}', 'D']);
  assert.deepEqual(stagePaneArgs({ leadPane: '%4', stagePane: '%5', cwd: '/w', command: 'S' }), ['respawn-pane', '-k', '-t', '%5', '-c', '/w', 'S']);
  assert.deepEqual(parsePanes('%4\t0\tlead\t\t\n%5\t1\tstage\tplan\t\n%6\t0\t\t\tpil-x-002\n'), [
    { id: '%4', dead: false, role: 'lead', stage: '', viewer: false },
    { id: '%5', dead: true, role: 'stage', stage: 'plan', viewer: false },
    { id: '%6', dead: false, role: '', stage: '', viewer: true },
  ]);
});

test('stage args: pil pane STAGE args → pil STAGE args -w N; run watches with --tmux', () => {
  assert.deepEqual(stageArgs(['pane', 'spec', 'csv export'], 2), ['spec', 'csv export', '-w', '2']);
  assert.deepEqual(stageArgs(['-w', '3', 'pane', 'plan', 'adjust'], 3), ['plan', 'adjust', '-w', '3']);
  assert.deepEqual(stageArgs(['pane', 'run', '--work=3', '--orchestrator', '-w3'], 3), ['run', '--orchestrator', '--tmux', '-w', '3']);
  assert.deepEqual(stageArgs(['pane', 'run', '--tmux'], 1), ['run', '--tmux', '-w', '1']);
  assert.deepEqual(stageArgs(['pane', 'spec', 'pane'], 1), ['spec', 'pane', '-w', '1']);   // only the first "pane" is pil's
});

test('queue: the feature queued longest starts, if fewer than max build', () => {
  const e = (work, stage, queuedAt = null, running = false) => ({ work, stage, queuedAt, running });
  const all = [e('001-a', 'build', null, true), e('002-b', 'queued', '2026-12-28T10:05:00Z'), e('003-c', 'queued', '2026-12-28T10:01:00Z'), e('004-d', 'ready', '2026-12-28T09:00:00Z')];
  assert.equal(pickQueued(all, 2).work, '003-c');
  assert.equal(pickQueued(all, 1), null);   // full
  assert.equal(pickQueued([e('001-a', 'ready', '2026-12-28T09:00:00Z')], 2), null);   // queued once, then run: not waiting
  assert.equal(pickQueued([], 2), null);
});
