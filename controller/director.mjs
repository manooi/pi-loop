// The tmux interface (plan/05-director.md, part B): pil up, pil lead, pil pane, pil dash,
// and starting the next queued build when a run ends. Layout and argument lists:
// session.mjs; drawing: dash.mjs. Everything runs on the project's own tmux server
// (`tmux -L pil-<project>`), named explicitly, so it works from any pane or shell.
//
// The director and the leads call pil. Their panes put .pil-worktrees/.bin first on
// PATH: a `pil` there runs this pil (same node, same loop.mjs), whatever the shell has.

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import {
  AGENT, ARGS, DASH_EVENTS, DASH_FEATURE, HOME, MAIN_ROOT, MAX_PARALLEL, MODEL, ROOT, SAY, STATE, STATUS_LINE, WORK, WORK_DIR,
  die, features, readJson, requireWork,
} from './config.mjs';
import { ROLE_COMMANDS, claudeSessionExists, claudeSessionId, interactiveCommand } from './agents.mjs';
import { featureEntry } from './commands.mjs';
import { attention, dashTable, eventFeed, featurePanel, statusLine } from './dash.mjs';
import { loadPlan } from './plan.mjs';
import { emit, notify, readEvents } from './events.mjs';
import { isLocked } from './lock.mjs';
import { fillPrompt } from './prompt.mjs';
import { say } from './say.mjs';
import {
  PANE_FORMAT, ROLE, STAGE, STAGES, leadWindowArgs, paneCommand, statusPaneArgs, parsePanes, pickQueued, projectSession, sessionOptions, stageArgs, stagePaneArgs, upSteps,
} from './session.mjs';
import { haveTmux, must as mustOn, shq, tmux as tmuxOn } from './tmux.mjs';
import { pickWork, workNumber } from './work.mjs';
import { WORKTREES } from './worktree.mjs';

const PROJECT = basename(MAIN_ROOT);
export const SESSION = projectSession(PROJECT);   // the session, and its server's socket
const tmux = (args) => tmuxOn(args, SESSION);
const must = (args) => mustOn(args, SESSION);
const SCRIPT = resolve(HOME, 'loop.mjs');
const PIL = [process.execPath, SCRIPT];
const BIN = join(MAIN_ROOT, WORKTREES, '.bin');                     // the `pil` shim for agents
const DIRECTOR_FILE = join(MAIN_ROOT, WORKTREES, 'director.json');   // git-ignored, like the worktrees
const GUARD = resolve(HOME, 'extensions/command-guard.ts');
const numOf = (work) => work.slice(0, work.indexOf('-'));
const attachOff = () => process.env.PIL_NO_ATTACH === '1';   // tests, scripts: build the session, don't attach

function writeJson(file, patch) {
  const next = { ...readJson(file, {}), ...patch };
  writeFileSync(file, JSON.stringify(next, null, 2) + '\n');
  return next;
}

function writeShim() {
  mkdirSync(BIN, { recursive: true });
  const file = join(BIN, 'pil');
  writeFileSync(file, `#!/bin/sh\n# pil for the director and lead panes (written by pil up / pil lead)\nexec ${PIL.map(shq).join(' ')} "$@"\n`);
  chmodSync(file, 0o755);
}

const sessionExists = () => tmux(['has-session', '-t', `=${SESSION}`]).status === 0;
const panes = (target, all = false) => parsePanes(tmux(['list-panes', ...(all ? ['-s'] : []), '-t', target, '-F', PANE_FORMAT]).stdout ?? '');
const directorPane = () => (sessionExists() ? panes(`=${SESSION}`, true).find((p) => p.role === 'director' && !p.dead)?.id ?? '' : '');
function tag(pane, role, title) {
  must(['set-option', '-p', '-t', pane, ROLE, role]);
  must(['select-pane', '-t', pane, '-T', title]);
}

// A new session starts with a first message; a resumed one waits for the person.
function agentPane({ role, session, systemPrompt, message }) {
  const c = interactiveCommand(AGENT, { model: MODEL, session, commands: ROLE_COMMANDS[role], guard: GUARD, systemPrompt, message, create: true });
  return paneCommand({ cmd: c.cmd, args: c.args, env: c.env, path: BIN });
}

// pil and pi both take a name for a new session; Claude's is the UUID made from it.
const sessionIsNew = (name, saved) => (AGENT === 'claude' ? !claudeSessionExists(claudeSessionId(name)) : !saved);
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);

function directorCommand() {
  const saved = readJson(DIRECTOR_FILE, {});
  const session = saved.session ?? `director-${stamp()}`;
  const fresh = sessionIsNew(session, saved.session);
  writeJson(DIRECTOR_FILE, { session, agent: AGENT });
  const systemPrompt = fillPrompt('director.md', null, { project: PROJECT, pil: 'pil', maxParallel: String(MAX_PARALLEL) });
  return agentPane({ role: 'director', session, systemPrompt, message: fresh ? 'Start.' : '' });
}

// The session with window 0, made if missing; a director that exited is started again.
function ensureSession() {
  if (!haveTmux()) die('pil up needs tmux on the PATH (macOS: brew install tmux).');
  writeShim();
  if (sessionExists()) {
    const dead = panes(`=${SESSION}`, true).find((p) => p.role === 'director' && p.dead);
    if (dead) must(['respawn-pane', '-k', '-t', dead.id, '-c', MAIN_ROOT, directorCommand()]);
    return false;
  }
  const dash = (...flags) => paneCommand({ cmd: PIL[0], args: [PIL[1], 'dash', ...flags] });
  const ids = {};
  const steps = upSteps({
    session: SESSION, cwd: MAIN_ROOT, cols: process.stdout.columns || 200, rows: process.stdout.rows || 50,
    director: directorCommand(), dash: dash(), events: dash('--events'),
  });
  for (const step of steps) {
    ids[step.role] = must(step.args(ids));
    if (step.role === 'director') for (const o of sessionOptions(SESSION, `cd ${shq(MAIN_ROOT)} && ${PIL.map(shq).join(' ')} dash --status-line 2>/dev/null`)) must(o);
    tag(ids[step.role], step.role, step.title);
  }
  must(['select-pane', '-t', ids.director]);
  return true;
}

// Show a window: switch to it inside this server's tmux, else attach (from a terminal).
// Inside another tmux, pil doesn't nest a client: it says how to attach instead.
function show(target, made) {
  tmux(['select-window', '-t', target]);
  const tmuxEnv = process.env.TMUX ?? '';
  const ours = tmuxEnv && basename(tmuxEnv.split(',')[0]) === SESSION;
  if (ours) { tmux(['switch-client', '-t', `=${SESSION}`]); return; }
  const how = `tmux -L ${SESSION} attach -t ${SESSION}`;
  if (attachOff() || !process.stdout.isTTY) return say.dim(`${made ? 'Made' : 'Using'} the tmux session ${SESSION}. Attach: ${how}`);
  if (tmuxEnv) return say.dim(`You are in another tmux; pil doesn't nest one in it. From a terminal outside tmux: ${how}`);
  spawnSync('tmux', ['-L', SESSION, 'attach-session', '-t', `=${SESSION}`], { stdio: 'inherit' });
  if (sessionExists()) say.dim(`Detached: everything keeps running. Back to it: pil up (or ${how})`);
}

// ── up ──────────────────────────────────────────────────────────────
export function up() {
  if (ARGS.length) die('Usage: pil up');
  const made = ensureSession();
  show(`=${SESSION}:0`, made);
}

// ── lead ────────────────────────────────────────────────────────────
// The feature for `pil lead NUM` (any feature, by number or name).
function featureArg(arg) {
  const all = features();
  const picked = pickWork(all.map((f) => ({ name: f.name, open: false })), arg);
  if (picked.error) die(picked.error.replace(/^--work /, 'pil lead '));
  return all.find((f) => f.name === picked.name);
}

const findWindow = (number) => (tmux(['list-windows', '-t', `=${SESSION}`, '-F', '#{window_id}\t#{window_index}\t#{window_name}']).stdout ?? '')
  .split('\n').filter(Boolean).map((l) => l.split('\t')).find(([, , name]) => name === number)?.[0] ?? null;

// The lead's window, made (or its lead started again) if needed. → { window, pane, started }.
//   message: what the lead hears first when it starts now ('' = its usual start)
function openLead(f, { message = '' } = {}) {
  const made = ensureSession();
  const stateFile = join(f.dir, 'state.json');
  mkdirSync(f.dir, { recursive: true });
  const saved = readJson(stateFile, {});
  const session = saved.leadSession ?? `lead-${numOf(f.name)}-${stamp()}`;
  const fresh = sessionIsNew(session, saved.leadSession);
  const rel = (file) => `${STATE}/${f.name}/${file}`;
  const systemPrompt = fillPrompt('lead.md', null, {
    work: f.name, number: numOf(f.name), root: f.root, pil: 'pil',
    spec: rel('spec.md'), plan: rel('plan.md'), progress: rel('progress.md'), events: rel('logs/events.jsonl'),
  });
  const first = message || (fresh ? 'Start.' : '');
  const command = () => agentPane({ role: 'lead', session, systemPrompt, message: first });

  let window = findWindow(numOf(f.name));
  let pane = null;
  let started = false;
  if (!window) {
    const number = workNumber(f.name);
    const taken = (tmux(['list-windows', '-t', `=${SESSION}`, '-F', '#{window_index}']).stdout ?? '').split('\n').includes(String(number));
    pane = must(leadWindowArgs({ session: SESSION, number, name: numOf(f.name), cwd: f.root, command: command(), indexFree: !taken }));
    window = must(['display-message', '-p', '-t', pane, '#{window_id}']);
    started = true;
  } else {
    const lead = panes(window).find((p) => p.role === 'lead');
    if (lead?.dead) { must(['respawn-pane', '-k', '-t', lead.id, '-c', f.root, command()]); started = true; }
    if (lead) pane = lead.id;
    else {   // its lead pane was closed: a new one on the left
      const left = panes(window)[0].id;
      pane = must(['split-window', '-h', '-b', '-d', '-t', left, '-l', '40%', '-c', f.root, '-P', '-F', '#{pane_id}', command()]);
      started = true;
    }
  }
  if (started) tag(pane, 'lead', `lead ${numOf(f.name)}`);
  ensureStatusPane(window, pane, f);
  writeJson(stateFile, { leadSession: session, leadPane: pane, agent: AGENT });
  return { window, pane, started, made };
}

// The feature's status pane under its lead (pil dash --feature): made if missing,
// started again if it ended.
function ensureStatusPane(window, leadPane, f) {
  const command = paneCommand({ cmd: PIL[0], args: [PIL[1], 'dash', '--feature', '-w', String(workNumber(f.name))] });
  const status = panes(window).find((p) => p.role === 'status');
  if (status && !status.dead) return;
  if (status) { must(['respawn-pane', '-k', '-t', status.id, '-c', f.root, command]); return; }
  tag(must(statusPaneArgs({ leadPane, cwd: f.root, command })), 'status', `status ${numOf(f.name)}`);
}

export function lead() {
  const [arg, ...extra] = ARGS;
  if (!arg || extra.length) die('Usage: pil lead NUM [--say "<text>"]');
  const f = featureArg(arg);
  process.env.PIL_TMUX_SOCKET = SESSION;   // notify() types into this server's panes
  const text = SAY?.trim() ?? '';
  const line = text && `[director] ${text.replace(/\s+/g, ' ')}`;
  const { window, pane, started, made } = openLead(f, { message: line });
  if (text) {
    emit('say', { from: 'director', text }, { workDir: f.dir, work: f.name });
    if (!started) notify(pane, line);   // a lead started just now hears it as its first message
    say.ok(`told the lead of ${f.name}: ${text}`);
    return;
  }
  show(window, made);
}

// ── pane ────────────────────────────────────────────────────────────
// Run a stage in the feature window's stage pane, right of the lead. One at a time:
// a finished one is replaced, an open one refuses. Its events go to the lead (all)
// and the director (the few it acts on). run waits in a queue at --max-parallel.
export function pane() {
  const stage = ARGS[0];
  if (!STAGES.includes(stage)) die(`Usage: pil pane ${STAGES.join('|')} [args]   e.g. pil pane spec "<idea>", pil pane plan adjust, pil pane run`);
  requireWork();
  const f = { name: WORK, root: ROOT, dir: join(ROOT, WORK_DIR) };
  process.env.PIL_TMUX_SOCKET = SESSION;
  const { window, pane: leadPane } = openLead(f);
  const here = panes(window);
  const open = here.find((p) => p.role === 'stage' && !p.dead);
  if (open) die(`${open.stage || 'a stage'} is still open in its pane (window ${numOf(WORK)}). Wait until it ends, or end it there.`);

  if (stage === 'run') {
    const lock = isLocked(f.dir);
    if (lock) die(`${WORK} is already building (pid ${lock.pid} since ${lock.started}).`);
    const running = features().filter((x) => x.name !== WORK && isLocked(x.dir)).map((x) => x.name);
    if (running.length >= MAX_PARALLEL) {
      const queued = featureEntry({ ...f, worktree: true }).stage === 'queued';
      if (!queued) emit('queued', {});
      say.ok(`${WORK} is ${queued ? 'still' : 'now'} queued: ${running.length} build${running.length > 1 ? 's' : ''} running (${running.join(', ')}; --max-parallel ${MAX_PARALLEL}). It starts in its pane when one ends.`);
      return;
    }
  }

  for (const p of here.filter((x) => x.viewer)) tmux(['kill-pane', '-t', p.id]);   // the last run's agent panes
  const env = { PIL_NOTIFY_PANES: leadPane, PIL_NOTIFY_DIRECTOR: directorPane(), PIL_TMUX_SOCKET: SESSION };
  const command = paneCommand({ cmd: PIL[0], args: [PIL[1], ...stageArgs(process.argv.slice(2), workNumber(WORK))], env });
  const old = here.find((p) => p.role === 'stage');
  const id = old ? old.id : null;
  const made = must(stagePaneArgs({ leadPane, stagePane: id, cwd: f.root, command }));
  const stagePane = id ?? made;
  tag(stagePane, 'stage', `pil ${stage}`);
  must(['set-option', '-p', '-t', stagePane, STAGE, stage]);
  if (stage !== 'run') tmux(['select-pane', '-t', stagePane]);   // spec and plan talk with the person there
  say.ok(`${stage} opened in the pane right of the lead (window ${numOf(WORK)}).`);
}

// When a build ends (run.mjs, on exit): start the queued feature that waited longest,
// if there is room. Only inside the project's session. Never throws.
export function startNextQueued() {
  try {
    if (process.env.PIL_TMUX_SOCKET !== SESSION) return;
    const entries = features().map((f) => {
      const queuedAt = readEvents(f.dir).filter((e) => e.type === 'queued').at(-1)?.t ?? null;
      return { ...featureEntry(f), queuedAt };
    });
    const next = pickQueued(entries, MAX_PARALLEL);
    if (!next) return;
    const env = { ...process.env };
    for (const k of ['PIL_NOTIFY_PANES', 'PIL_NOTIFY_DIRECTOR', 'TMUX', 'TMUX_PANE']) delete env[k];
    spawnSync(PIL[0], [PIL[1], 'pane', 'run', '-w', String(next.number)], { cwd: MAIN_ROOT, env, stdio: 'ignore', timeout: 30000 });
  } catch { /* the queue waits for the next run's end, or a person */ }
}

// ── dash ────────────────────────────────────────────────────────────
// The feature table (every 2s), the event feed (every 1s, redrawn when it changes)
// or, once, the status line. Plain ANSI: clear the screen, draw.
export function dash() {
  if (ARGS.length) die('Usage: pil dash [--events | --status-line | --feature -w NUM]');
  const entries = () => features().map((f) => ({ ...featureEntry(f), events: readEvents(f.dir) }));
  if (DASH_FEATURE) requireWork();
  // One feature, for its window's status pane: read from its folder.
  const panel = () => {
    const f = { name: WORK, root: ROOT, dir: join(ROOT, WORK_DIR), worktree: ROOT !== MAIN_ROOT };
    const entry = featureEntry(f);
    const events = readEvents(f.dir);
    flag(Boolean(attention(entry, events)));
    return featurePanel(entry, loadPlan(join(f.dir, 'plan.json'))?.tasks ?? [], events,
      { width: process.stdout.columns || 60, rows: process.stdout.rows || 20, color: true });
  };
  if (STATUS_LINE) return console.log(statusLine(entries(), { tmux: true }));
  // This pane's window waits for the person: mark it (the tab turns red, see
  // sessionOptions), and ring the bell once when it starts waiting.
  let flagged = null;
  const flag = (on) => {
    if (on === flagged || !process.env.TMUX_PANE) return;
    tmux(['set-option', '-w', '-t', process.env.TMUX_PANE, ...(on ? ['@pil_attn', '1'] : ['-u', '@pil_attn'])]);
    if (on && flagged !== null) process.stdout.write('\x07');
    flagged = on;
  };
  // No newline after the last line: a full pane would scroll its first line away.
  const draw = (text) => process.stdout.write(`\x1b[H\x1b[2J${text}`);
  let last = '';
  const tick = () => {
    let text;
    try {
      text = DASH_FEATURE ? panel()
        : DASH_EVENTS
        ? eventFeed(features().map((f) => readEvents(f.dir)), (process.stdout.rows || 20) - 1).join('\n') || '(no events yet)'
        : (() => { const all = entries(); flag(all.some((e) => attention(e, e.events))); return dashTable(all, process.stdout.columns || 80, { color: true }); })();
    } catch (err) { text = `pil dash: ${err.message}`; }
    if (text !== last) { draw(text); last = text; }
  };
  tick();
  setInterval(tick, DASH_EVENTS || DASH_FEATURE ? 1000 : 2000);
  process.stdout.on('resize', () => { last = ''; tick(); });
  return new Promise(() => {});   // until Ctrl-C or the pane closes
}
