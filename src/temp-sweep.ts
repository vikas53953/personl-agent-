import { readdirSync, rmSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

/** The working folders the agent makes in the temp folder. Each is made new at every start. */
/** The errand's runner folder (agent-errand-*) too: on Windows it can stay busy at its removal (S6-E8). */
const OURS = /^agent-(brain|hands|hands-calls|apps|reader|reactor|picture|grader|measure|spike|errand)-[A-Za-z0-9_]{4,12}$/;
const DAY_MS = 24 * 60 * 60_000;

/**
 * Removes the agent's own temp folders left by earlier starts (a kill, a crash, or Windows
 * keeping a folder busy at exit). Only folders with the agent's own name pattern, only ones
 * older than a day, so a folder of this run or of a test running beside it is never touched.
 * Returns how many were removed. Never throws.
 */
export function sweepTemp(dir: string = tmpdir(), now: number = Date.now()): number {
  let removed = 0;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return 0;
  }
  for (const name of names) {
    if (!OURS.test(name)) continue;
    const path = join(dir, name);
    try {
      const st = statSync(path);
      if (!st.isDirectory() || now - st.mtimeMs < DAY_MS) continue;
      rmSync(path, { recursive: true, force: true });
      removed++;
    } catch {
      // in use or gone: left for the next start
    }
  }
  return removed;
}

/**
 * sweepTemp() on a thread of its own, for the running bot. A browser's folder holds thousands of files, and removing one on
 * the bot's own thread held the whole bot for up to 53 s on his PC (run 21, 21 Dec). A precaution: the freezes of 25 Dec
 * were not this. The one after a restart began about 4 s after the start, and this runs at 30 s. Never throws.
 */
export function sweepTempOff(dir: string = tmpdir()): Promise<number> {
  return new Promise((done) => {
    try {
      const w = new Worker(new URL(import.meta.url), { workerData: { sweepTemp: dir }, execArgv: [] });
      w.unref();
      w.once('message', (n: number) => done(n));
      w.once('error', () => done(0));
      w.once('exit', () => done(0));
    } catch {
      done(0);
    }
  });
}

/**
 * Removes a working folder at close. On Windows a folder stays in use for a moment after its
 * process is ended and the plain removal gives up at once there, so a second try goes on in
 * the background and waits. What is still left is taken by the sweep of a later start.
 */
export function removeDir(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true });
    return;
  } catch {
    // tried again below
  }
  rm(path, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 }).catch(() => undefined);
}

/**
 * The same for a big folder (a browser's profile: thousands of files), never in one go on the bot's own thread.
 * On his PC removing one held the whole bot for up to 53 s while a picture was drawn (run 21, 21 Dec).
 */
export function removeDirLater(path: string): void {
  rm(path, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 }).catch(() => undefined);
}

const sweepIn = (workerData as { sweepTemp?: string } | null)?.sweepTemp;
if (!isMainThread && typeof sweepIn === 'string') parentPort?.postMessage(sweepTemp(sweepIn));
