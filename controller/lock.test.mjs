import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { isLocked, lockAlive, lockFile, readLock, takeLock } from './lock.mjs';

const workDir = () => mkdtempSync(join(tmpdir(), 'pil-lock-'));
// A pid that just exited: dead.
const deadPid = () => spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' }).stdout.trim() * 1;
const writeLock = (dir, lock) => {
  mkdirSync(join(dir, 'logs'), { recursive: true });
  writeFileSync(lockFile(dir), JSON.stringify(lock));
};

test('takeLock: taken, refused while live, released only by its owner', () => {
  const dir = workDir();
  const a = takeLock(dir, 'pil run');
  assert.equal(a.stale, null);
  assert.equal(readLock(dir).pid, process.pid);
  assert.equal(readLock(dir).command, 'pil run');
  assert.equal(isLocked(dir).pid, process.pid);
  const b = takeLock(dir, 'pil run');   // same live pid: refused
  assert.equal(b.held.pid, process.pid);
  takeLock(dir, 'x', 999999).release?.();   // someone else's release can't remove it
  assert.ok(existsSync(lockFile(dir)));
  a.release();
  assert.ok(!existsSync(lockFile(dir)));
  assert.equal(isLocked(dir), null);
});

test('takeLock: a dead pid on this host is stale and taken over', () => {
  const dir = workDir();
  const dead = { pid: deadPid(), host: hostname(), started: '2026-01-01T00:00:00.000Z', command: 'pil' };
  writeLock(dir, dead);
  assert.equal(isLocked(dir), null);
  const got = takeLock(dir, 'pil run');
  assert.equal(got.stale.pid, dead.pid);
  assert.equal(readLock(dir).pid, process.pid);
  got.release();
});

test('lockAlive: another host counts as alive; an unreadable file is stale', () => {
  assert.equal(lockAlive({ pid: deadPid(), host: 'elsewhere' }), true);
  assert.equal(lockAlive({ pid: process.pid, host: hostname() }), true);
  assert.equal(lockAlive(null), false);
  const dir = workDir();
  mkdirSync(join(dir, 'logs'));
  writeFileSync(lockFile(dir), 'not json');
  assert.equal(isLocked(dir), null);
  const got = takeLock(dir, 'pil');
  assert.ok(got.release && got.stale);
  got.release();
});

test('lock is released when the process exits, also on SIGTERM', () => {
  const dir = workDir();
  const lockMod = new URL('./lock.mjs', import.meta.url).href;
  const script = `import { takeLock } from ${JSON.stringify(lockMod)};
    const l = takeLock(${JSON.stringify(dir)}, 'child');
    process.on('exit', l.release);
    process.once('SIGTERM', () => process.exit(143));
    if (process.argv[2] === 'crash') throw new Error('boom');
    if (process.argv[2] === 'term') process.kill(process.pid, 'SIGTERM');
    setTimeout(() => {}, 200);`;
  for (const how of ['normal', 'crash', 'term']) {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script, how], { encoding: 'utf8' });
    assert.notEqual(r.status, null, how);
    assert.ok(!existsSync(lockFile(dir)), `lock left after ${how}`);
  }
});
