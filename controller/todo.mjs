// Read and edit task checkboxes in TODO.md.
// Task line format: "- [ ] T3: description"  (unchecked)
//                   "- [x] T3: description"  (checked)

import { readFileSync, writeFileSync } from 'node:fs';
import { TODO } from './config.mjs';

const read = () => readFileSync(TODO, 'utf8');
const checkedLine = (id) => new RegExp(`^- \\[x\\] ${id}:`, 'm');

// First unchecked task → { id: 'T3', desc: '...' }, or null when all are done.
export function nextTask() {
  const match = read().match(/^- \[ \] (T\d+): (.*)$/m);
  return match ? { id: match[1], desc: match[2] } : null;
}

// Did the agent tick the box for this task?
export function isChecked(id) {
  return checkedLine(id).test(read());
}

// Flip "- [x] T3:" back to "- [ ] T3:" (tests failed → reject the agent's "done").
export function uncheck(id) {
  writeFileSync(TODO, read().replace(checkedLine(id), `- [ ] ${id}:`));
}
