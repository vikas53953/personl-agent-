import { closeSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { uptime } from 'node:os';

// One agent per bot token: two pollers on one token make Telegram answer 409 Conflict.
// The lock is a file holding the pid of the agent that owns it.

export type LockResult = { ok: true; release: () => void } | { ok: false; pid: number };

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function bootTimeMs(): number {
  return Date.now() - uptime() * 1000;
}

/** Takes the lock at `path`, or reports the pid of the live agent that holds it. */
export function takeLock(
  path: string,
  pid: number = process.pid,
  isAlive: (pid: number) => boolean = pidAlive,
  bootedAt: () => number = bootTimeMs,
): LockResult {
  mkdirSync(dirname(path), { recursive: true });
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = openSync(path, 'wx');
      try {
        writeSync(fd, String(pid));
      } finally {
        closeSync(fd);
      }
      return { ok: true, release: () => releaseLock(path, pid) };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    const holder = readHolder(path);
    if (holder && holder.pid === undefined && Date.now() - holder.mtimeMs < 5_000) {
      return { ok: false, pid: 0 }; // another agent is writing its pid right now
    }
    // A lock written before this boot is stale even if its pid now names another process.
    const fromThisBoot = holder !== undefined && holder.mtimeMs >= bootedAt() - 60_000;
    if (holder?.pid !== undefined && holder.pid !== pid && fromThisBoot && isAlive(holder.pid)) {
      return { ok: false, pid: holder.pid };
    }
    try {
      unlinkSync(path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
  throw new Error(`Could not take the lock file ${path}`);
}

function readHolder(path: string): { pid: number | undefined; mtimeMs: number } | undefined {
  try {
    const n = Number.parseInt(readFileSync(path, 'utf8').trim(), 10);
    const mtimeMs = statSync(path).mtimeMs;
    return { pid: Number.isInteger(n) && n > 0 ? n : undefined, mtimeMs };
  } catch {
    return undefined;
  }
}

/** Removes the lock only if it is still ours. */
export function releaseLock(path: string, pid: number = process.pid): void {
  const holder = readHolder(path);
  if (holder?.pid !== pid) return;
  try {
    unlinkSync(path);
  } catch {
    // already gone
  }
}
