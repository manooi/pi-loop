import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { loopCommand, sessionName, shq, viewerSteps } from './tmux.mjs';

test('session name: project and work number, tmux-safe', () => {
  assert.equal(sessionName('my.app', '003-csv-export'), 'pil-my_app-003');
});

test('shell quoting survives quotes', () => {
  const r = spawnSync('sh', ['-c', `printf %s ${shq("it's a \"test\" $HOME")}`], { encoding: 'utf8' });
  assert.equal(r.stdout, 'it\'s a "test" $HOME');
});

test('the loop pane runs pil again without --tmux, marked as in the layout', () => {
  const cmd = loopCommand('/bin/node', '/x/loop.mjs', ['run', '--tmux', '-w', '2']);
  assert.match(cmd, /^trap : INT; PIL_TMUX_PANES=1 '\/bin\/node' '\/x\/loop.mjs' 'run' '-w' '2'; code=\$\?;/);
  assert.doesNotMatch(cmd, /--tmux/);
  assert.match(cmd, /tmux kill-window -t "\$TMUX_PANE"$/);
});

test('viewer panes: worker first, then orchestrator above it and reviewer below', () => {
  const steps = viewerSteps(['orchestrator', 'worker', 'reviewer'], (r) => `/p/live-${r}.log`, '/p');
  assert.deepEqual(steps.map((s) => s.role), ['worker', 'orchestrator', 'reviewer']);
  const ids = { loop: '%0', worker: '%1' };
  assert.deepEqual(steps[0].args(ids).slice(0, 5), ['split-window', '-h', '-d', '-t', '%0']);
  assert.deepEqual(steps[1].args(ids).slice(0, 6), ['split-window', '-v', '-b', '-d', '-t', '%1']);
  assert.deepEqual(steps[2].args(ids).slice(-5), ['tail', '-n', '+1', '-F', '/p/live-reviewer.log']);
  assert.deepEqual(viewerSteps(['worker'], String, '/p').map((s) => s.role), ['worker']);
});
