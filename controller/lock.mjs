// One `pil` run per work folder: logs/run.lock = { pid, host, started, command }.
// A lock whose pid is dead on this host is stale and taken over. No pil imports,
// so tests can use it directly.

import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';

export const lockFile = (workDir) => join(workDir, 'logs', 'run.lock');

export function readLock(workDir) {
  try { return JSON.parse(readFileSync(lockFile(workDir), 'utf8')); } catch { return null; }
}

// Alive unless it's this host's and its pid is gone. Another host's pid can't be
// checked: treat it as alive (remove the file by hand if that run is gone).
export function lockAlive(lock, host = hostname()) {
  if (!lock) return false;
  if (lock.host !== host) return true;
  try { process.kill(lock.pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }   // EPERM: alive, someone else's
}

// The live lock on workDir, or null.
export function isLocked(workDir) {
  const lock = readLock(workDir);
  return lockAlive(lock) ? lock : null;
}

// Take the lock for this process. → { release, stale } (stale: the dead run's lock it
// replaced, or null), or { held } when a live run has it.
export function takeLock(workDir, command, pid = process.pid) {
  const file = lockFile(workDir);
  mkdirSync(join(workDir, 'logs'), { recursive: true });
  const mine = { pid, host: hostname(), started: new Date().toISOString(), command };
  let stale = null;
  for (let tries = 0; tries < 2; tries++) {
    try {
      writeFileSync(file, JSON.stringify(mine) + '\n', { flag: 'wx' });   // fails if it exists: no race between two starts
      const release = () => { if (readLock(workDir)?.pid === pid) { try { unlinkSync(file); } catch { /* already gone */ } } };
      return { release, stale };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const lock = readLock(workDir);
      if (lockAlive(lock)) return { held: lock };
      stale = lock ?? { pid: null };   // dead pid, or an unreadable file
      try { unlinkSync(file); } catch { /* another start took it over first */ }
    }
  }
  return { held: readLock(workDir) ?? { pid: '?', started: '?' } };
}
