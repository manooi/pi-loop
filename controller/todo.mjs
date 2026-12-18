// Read and edit task checkboxes in TODO.md.
// Task line format: "- [ ] T3: description"  (unchecked)
//                   "- [x] T3: description"  (checked)
// Ids: T + digits, optionally letters from a split (T3a, T3b).

import { readFileSync, writeFileSync } from 'node:fs';
import { TODO } from './config.mjs';

const read = () => readFileSync(TODO, 'utf8');
const checkedLine = (id) => new RegExp(`^- \\[x\\] ${id}:`, 'm');
const OPEN_LINE = /^- \[ \] (T\d+[a-z]*): (.*)$/gm;

// All unchecked tasks, in file order → [{ id, desc }].
export function openTasks() {
  return [...read().matchAll(OPEN_LINE)].map((m) => ({ id: m[1], desc: m[2] }));
}

// First unchecked task, or null when all are done.
export function nextTask() {
  return openTasks()[0] ?? null;
}

// Unchecked task with this id, or null.
export function findOpenTask(id) {
  return openTasks().find((t) => t.id === id) ?? null;
}

// Did the agent tick the box for this task?
export function isChecked(id) {
  return checkedLine(id).test(read());
}

// Flip "- [x] T3:" back to "- [ ] T3:" (tests failed → reject the agent's "done").
export function uncheck(id) {
  writeFileSync(TODO, read().replace(checkedLine(id), `- [ ] ${id}:`));
}

// Replace open task `id` with one line per part: T3 → T3a, T3b, ...
// Returns the new ids.
export function splitTask(id, parts) {
  const ids = parts.map((_, i) => id + String.fromCharCode(97 + i));   // 97 = 'a'
  const lines = parts.map((desc, i) => `- [ ] ${ids[i]}: ${desc}`).join('\n');
  writeFileSync(TODO, read().replace(new RegExp(`^- \\[ \\] ${id}: .*$`, 'm'), lines));
  return ids;
}
