// The project's tmux session (plan/05-director.md, part B): window 0 "director"
// (the director agent, `pil dash`, `pil dash --events`), and one window per feature,
// named by its number, with the lead agent on the left and a stage pane (spec, plan
// or the loop) on its right. Its own server: `tmux -L pil-<project>`.
// The tmux argument lists and the queue choice are pure functions (session.test.mjs);
// director.mjs runs them. No pil imports besides tmux.mjs.

import { shq } from './tmux.mjs';

export const ROLE = '@pil_role';     // pane option: director, dash, events, lead, stage
export const STAGE = '@pil_stage';   // pane option on a stage pane: spec, plan or run
export const STAGES = ['spec', 'plan', 'run'];

// pil-<project>: the session and its socket, in the characters tmux takes in a name.
export const projectSession = (project) => `pil-${project}`.replace(/[^A-Za-z0-9_-]/g, '_');

// A pane's shell command: env vars, then the command. path: a folder put first on PATH.
export function paneCommand({ cmd, args = [], env = {}, path = '' }) {
  const vars = Object.entries(env).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k}=${shq(v)}`);
  const pre = path ? [`PATH=${shq(path)}:"$PATH"`] : [];
  return [...pre, ...vars, 'exec', ...[cmd, ...args].map(shq)].join(' ');
}

// Window 0, as steps run one at a time (each gets the pane ids made so far): the
// director on the left (55%), the feature table right top, the event feed below it.
export function upSteps({ session, cwd, cols = 200, rows = 50, director, dash, events }) {
  return [
    { role: 'director', title: 'director', args: () => ['new-session', '-d', '-s', session, '-n', 'director', '-c', cwd, '-x', String(cols), '-y', String(rows), '-P', '-F', '#{pane_id}', director] },
    { role: 'dash', title: 'features', args: (ids) => ['split-window', '-h', '-d', '-t', ids.director, '-l', '45%', '-c', cwd, '-P', '-F', '#{pane_id}', dash] },
    { role: 'events', title: 'events', args: (ids) => ['split-window', '-v', '-d', '-t', ids.dash, '-l', '50%', '-c', cwd, '-P', '-F', '#{pane_id}', events] },
  ];
}

// Options of the session's server (pil's own). remain-on-exit: an agent or a stage
// that ends leaves its pane (and its last output) until pil replaces it.
// tmux format: red tab with ⚑ when @pil_attn is set, else the usual "1:name*".
// Commas inside #{?...} are escaped as #,.
export const ATTN_FORMAT = '#{?@pil_attn,#[fg=white#,bg=red#,bold] #I:#W ⚑ #[default],#I:#W#{?window_flags,#{window_flags}, }}';

export function sessionOptions(session, statusCommand) {
  return [
    ['set-option', '-t', session, 'mouse', 'on'],
    ['set-option', '-t', session, 'status-interval', '5'],
    ['set-option', '-t', session, 'status-right-length', '120'],
    ['set-option', '-t', session, 'status-right', `#(${statusCommand}) `],
    ['set-option', '-g', '-w', 'remain-on-exit', 'on'],
    ['set-option', '-g', '-w', 'pane-border-status', 'top'],
    ['set-option', '-g', '-w', 'pane-border-format', ' #{pane_title} '],
    // A window that waits for the person (@pil_attn, set by its status pane or the
    // director's table) shows red in the tab list, with a ⚑. -g: pil's own server.
    ['set-option', '-g', '-w', 'window-status-format', ATTN_FORMAT],
    ['set-option', '-g', '-w', 'window-status-current-format', ATTN_FORMAT],
  ];
}

// A feature's window: at index = its number when that is free, named NNN, the lead in it.
export function leadWindowArgs({ session, number, name, cwd, command, indexFree = true }) {
  return ['new-window', '-d', '-t', indexFree ? `=${session}:${number}` : `=${session}:`, '-n', name, '-c', cwd, '-P', '-F', '#{pane_id}', command];
}

// The stage pane right of the lead (60%), or the finished one given, run again in place.
// -f: the full height of the window, so the lead's column (lead + status) stays whole.
export function stagePaneArgs({ leadPane, stagePane = null, cwd, command }) {
  if (stagePane) return ['respawn-pane', '-k', '-t', stagePane, '-c', cwd, command];
  return ['split-window', '-h', '-f', '-d', '-t', leadPane, '-l', '60%', '-c', cwd, '-P', '-F', '#{pane_id}', command];
}

// The feature's status pane, under its lead (35% of the lead's column).
export const statusPaneArgs = ({ leadPane, cwd, command }) => ['split-window', '-v', '-d', '-t', leadPane, '-l', '35%', '-c', cwd, '-P', '-F', '#{pane_id}', command];

// Panes as `list-panes -F PANE_FORMAT` prints them → [{ id, dead, role, stage, viewer }].
export const PANE_FORMAT = `#{pane_id}\t#{pane_dead}\t#{${ROLE}}\t#{${STAGE}}\t#{@pil_viewer}`;
export function parsePanes(text) {
  return text.split('\n').filter(Boolean).map((l) => {
    const [id, dead, role, stage, viewer] = l.split('\t');
    return { id, dead: dead === '1', role: role || '', stage: stage || '', viewer: Boolean(viewer) };
  });
}

// `pil <stage> args` for a stage pane, forwarded from `pil pane <stage> args`: the
// command line minus pil's "pane" and any --work (the pane names its feature itself).
// run gets --tmux, so the agents' viewer panes split from the run pane.
export function stageArgs(argv, number) {
  const out = [];
  let paneSeen = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-w' || a === '--work') { i++; continue; }
    if (a.startsWith('--work=') || (a.startsWith('-w') && a.length > 2)) continue;
    if (a === 'pane' && !paneSeen) { paneSeen = true; continue; }
    out.push(a);
  }
  if (out[0] === 'run' && !out.includes('--tmux')) out.push('--tmux');
  return [...out, '-w', String(number)];
}

// Which queued feature starts when a run ends: the one queued longest, if fewer
// than max run. entries: [{ work, stage, running, queuedAt }] (queuedAt: ISO time).
export function pickQueued(entries, max) {
  if (entries.filter((e) => e.running).length >= max) return null;
  const waiting = entries.filter((e) => e.stage === 'queued' && !e.running && e.queuedAt);
  return waiting.sort((a, b) => (a.queuedAt < b.queuedAt ? -1 : a.queuedAt > b.queuedAt ? 1 : 0))[0] ?? null;
}
