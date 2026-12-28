// `pil --tmux`: watch the agents work. One tmux window: the loop on the left, and on
// the right a pane per agent (orchestrator, worker, reviewer), each showing that
// agent's live file (config.mjs liveFile) with `tail -F`. The panes only show;
// pil runs every agent itself, the same as without tmux. A worker's subagents
// show in the worker's pane (live.mjs).
//
// Outside tmux: pil starts a tmux server of its own (`tmux -L <session>`), so the
// loop runs with this shell's whole environment (PATH, API keys), runs itself in
// it, and attaches. Detach (prefix d) and the loop keeps going.
// Inside tmux: the current window is split, and this process stays the loop.

import { spawnSync } from 'node:child_process';

export const IN_PANES = process.env.PIL_TMUX_PANES === '1';   // this pil is the loop of a --tmux layout
const TAG = '@pil_viewer';   // pane option on pil's viewer panes, to find them again

export const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// pil-<project>-<work number>, in the characters tmux takes in a name.
export const sessionName = (project, work) => `pil-${project}-${work.slice(0, work.indexOf('-'))}`.replace(/[^A-Za-z0-9_-]/g, '_');

// The loop's pane: this pil again (minus --tmux, plus PIL_TMUX_PANES=1). When it
// ends, the window stays until Enter, so the last output can be read. `trap : INT`:
// Ctrl-C stops pil (and its pi) but not this shell, which then closes the window.
export function loopCommand(node, script, args) {
  const pil = [node, script, ...args.filter((a) => a !== '--tmux')].map(shq).join(' ');
  return `trap : INT; PIL_TMUX_PANES=1 ${pil}; code=$?; `
    + `printf '\\n\\033[2mpil exited (%s). Press Enter to close this window.\\033[0m' "$code"; read _; `
    + 'tmux kill-window -t "$TMUX_PANE"';
}

// The splits, as tmux argument lists, for panes made one at a time: each step gets the
// pane ids made so far (ids.loop, ids.<role>) and returns its args. Right column: the
// orchestrator on top (small), the worker in the middle (big), the reviewer below.
export function viewerSteps(roles, fileOf, cwd) {
  const view = (role) => ['-c', cwd, '-P', '-F', '#{pane_id}', 'tail', '-n', '+1', '-F', fileOf(role)];
  const steps = [];
  if (roles.includes('worker')) steps.push({ role: 'worker', args: (ids) => ['split-window', '-h', '-d', '-t', ids.loop, '-l', '62%', ...view('worker')] });
  if (roles.includes('orchestrator')) steps.push({ role: 'orchestrator', args: (ids) => ['split-window', '-v', '-b', '-d', '-t', ids.worker, '-l', '28%', ...view('orchestrator')] });
  if (roles.includes('reviewer')) steps.push({ role: 'reviewer', args: (ids) => ['split-window', '-v', '-d', '-t', ids.worker, '-l', '35%', ...view('reviewer')] });
  return steps;
}

export function tmux(args, socket) {
  return spawnSync('tmux', [...(socket ? ['-L', socket] : []), ...args], { encoding: 'utf8' });
}
export function must(args, socket) {
  const r = tmux(args, socket);
  if (r.status !== 0) throw new Error(`tmux ${args.join(' ')} failed: ${r.error?.message ?? r.stderr.trim()}`);
  return r.stdout.trim();
}

export function haveTmux() {
  return spawnSync('tmux', ['-V'], { encoding: 'utf8' }).status === 0;
}

// Add the viewer panes next to the loop's pane; titles on the pane borders.
function addViewers({ loopPane, roles, fileOf, cwd, socket, tag }) {
  const ids = { loop: loopPane };
  for (const step of viewerSteps(roles, fileOf, cwd)) {
    ids[step.role] = must(step.args(ids), socket);
    must(['select-pane', '-t', ids[step.role], '-T', step.role], socket);
    must(['set-option', '-p', '-t', ids[step.role], TAG, tag], socket);
  }
  must(['select-pane', '-t', loopPane, '-T', 'pil loop'], socket);
  must(['set-option', '-w', '-t', loopPane, 'pane-border-status', 'top'], socket);
  must(['set-option', '-w', '-t', loopPane, 'pane-border-format', ' #{pane_title} '], socket);
  return ids;
}

// Outside tmux: new server + session running the loop, then attach. Returns when
// the user detaches or the session ends.
export function openSession({ name, roles, fileOf, cwd, node, script, args, log }) {
  if (tmux(['has-session', '-t', `=${name}`], name).status === 0) {
    log(`tmux session ${name} is already open (a pil run, or one waiting for Enter): attaching.`);
  } else {
    const cols = process.stdout.columns || 200;
    const rows = process.stdout.rows || 50;
    const loopPane = must(['new-session', '-d', '-s', name, '-n', 'pil', '-c', cwd, '-x', String(cols), '-y', String(rows),
      '-P', '-F', '#{pane_id}', 'sh', '-c', loopCommand(node, script, args)], name);
    must(['set-option', '-t', name, 'mouse', 'on'], name);   // scroll a pane with the wheel
    addViewers({ loopPane, roles, fileOf, cwd, socket: name, tag: name });
    must(['select-pane', '-t', loopPane], name);
  }
  spawnSync('tmux', ['-L', name, 'attach-session', '-t', `=${name}`], { stdio: 'inherit' });
  if (tmux(['has-session', '-t', `=${name}`], name).status === 0) {
    log(`Detached: pil keeps running. Back to it: tmux -L ${name} attach`);
  }
}

// Inside tmux: split this pane's window; pil's viewer panes from an earlier run there go first.
export function splitHere({ name, roles, fileOf, cwd }) {
  const here = process.env.TMUX_PANE;
  const panes = must(['list-panes', '-t', here, '-F', `#{pane_id} #{${TAG}}`]).split('\n');
  for (const p of panes) {
    const [id, tag] = p.split(' ');
    if (tag && id !== here) tmux(['kill-pane', '-t', id]);
  }
  addViewers({ loopPane: here, roles, fileOf, cwd, tag: name });
}
