// pil/NNN-x/summary.tsv: one tab-separated row per loop of that work folder (git-ignored).

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { LOG_DIR, SUMMARY } from './config.mjs';
import { say } from './say.mjs';

const rows = () => readFileSync(SUMMARY, 'utf8').trim().split('\n').map((line) => line.split('\t'));

// Create the log folder and the summary file (with header) if missing.
export function initSummary() {
  mkdirSync(LOG_DIR, { recursive: true });
  if (!existsSync(SUMMARY)) writeFileSync(SUMMARY, 'iter\ttask\tstatus\tsecs\tfiles\n');
}

// Loops done in earlier runs (rows minus header) → numbering continues from there.
export function pastLoopCount() {
  return rows().length - 1;
}

export function appendSummary({ n, id, status, secs, files }) {
  appendFileSync(SUMMARY, [n, id, status, secs, files].join('\t') + '\n');
}

// Print the file as an aligned table (like `column -t`).
export function printSummary() {
  const table = rows();
  const widths = table[0].map((_, col) => Math.max(...table.map((r) => (r[col] ?? '').length)));
  console.log();
  say.bold('Summary');
  for (const r of table) console.log(r.map((cell, col) => cell.padEnd(widths[col])).join('  ').trimEnd());
}
