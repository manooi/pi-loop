// Work folders: one per spec + plan, pil/NNN-slug/ (e.g. pil/003-csv-export/).
// The number keeps them in the order they were started. Pure helpers, no config
// import, so tests can use them directly.

export const WORK_RE = /^(\d{3,})-[a-z0-9-]+$/;

export const workNumber = (name) => Number(name.match(WORK_RE)?.[1]);

// "Add CSV export to the reports page!" → "add-csv-export-to-the-reports"
export function slugify(text) {
  const words = text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  let slug = '';
  for (const w of words.slice(0, 6)) {
    const next = slug ? `${slug}-${w}` : w;
    if (next.length > 40) break;
    slug = next;
  }
  return slug || 'work';
}

// Next free number after the highest one in use: ["001-a", "004-b"] → "005-<slug>".
export function nextWorkName(names, slug) {
  const max = Math.max(0, ...names.map(workNumber).filter(Number.isFinite));
  return `${String(max + 1).padStart(3, '0')}-${slug}`;
}

// works: [{ name, open }] in number order; open = no plan yet, or open tasks left.
// arg (from --work): a number ("3", "003"), a folder name, or the start of its slug.
// No arg: the newest open one, else the newest one.
// Returns { name } (null when there are none) or { error }.
export function pickWork(works, arg) {
  if (!arg) {
    const pick = works.filter((w) => w.open).at(-1) ?? works.at(-1);
    return { name: pick?.name ?? null };
  }
  const slugOf = (name) => name.replace(/^\d+-/, '');
  const tries = /^\d+$/.test(arg)
    ? [(w) => workNumber(w.name) === Number(arg)]
    : [(w) => w.name === arg, (w) => slugOf(w.name) === arg, (w) => slugOf(w.name).startsWith(arg)];
  for (const test of tries) {
    const found = works.filter(test);
    if (found.length === 1) return { name: found[0].name };
    if (found.length > 1) return { error: `--work ${arg} matches ${found.map((w) => w.name).join(', ')}: give the number` };
  }
  const known = works.map((w) => w.name).join(', ') || 'none yet';
  return { error: `--work ${arg}: no such folder in pil/ (have: ${known})` };
}

// Where a feature is, from its files and events:
//   spec (no spec yet) → plan (spec, no plan) → ready / build / stopped / queued → done
//   hasSpec: its spec.md exists; plan: its plan.json or null; locked: a pil run holds it
//   events: its events, oldest first. stage_end and say don't change the stage (a stop
//   is followed by the run's stage_end), so the last other event decides.
export function featureStage({ hasSpec, plan, locked = false, events = [] }) {
  if (!plan) return hasSpec ? 'plan' : 'spec';
  if (!plan.tasks.some((t) => t.status === 'open')) return 'done';
  if (locked) return 'build';
  const last = events.filter((e) => e.type !== 'stage_end' && e.type !== 'say').at(-1);
  if (last?.type === 'stop' && last.kind !== 'done') return 'stopped';
  if (last?.type === 'queued') return 'queued';
  return 'ready';
}
