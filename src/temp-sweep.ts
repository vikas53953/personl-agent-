import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

/** The working folders the agent makes in the temp folder. Each is made new at every start. */
/** The errand's runner folder (agent-errand-*) too: on Windows it can stay busy at its removal (S6-E8). */
const OURS = /^agent-(brain|hands|hands-calls|apps|reader|reactor|picture|grader|measure|spike|errand)-[A-Za-z0-9_]{4,12}$/;
const DAY_MS = 24 * 60 * 60_000;

/** Where the note goes when a folder of the running bot had to be made again. Set by main.ts. */
export const folderNotes: { note?: (line: string) => void } = {};
/** The working folders this process has open now. */
const open = new Set<string>();
const TOUCH_MS = 60 * 60_000;
let touching: NodeJS.Timeout | undefined;

/** Makes a working folder in the temp folder. It is marked as in use every hour until removeDir(), so no other bot's sweep takes it for an old one. */
export function workDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  open.add(dir);
  if (!touching) {
    touching = setInterval(() => touchOpen(), TOUCH_MS);
    touching.unref();
  }
  return dir;
}

/** Marks every open folder as used now, and makes a missing one again. */
export function touchOpen(now: Date = new Date()): void {
  for (const dir of open) {
    back(dir);
    try {
      utimesSync(dir, now, now);
    } catch {
      // the next hour, or the next message, tries again
    }
  }
}

/**
 * Makes an open working folder again when something else removed it. On 26 Dec 2026 the live bot's folder for tool calls was
 * gone (a disk clean-up, most likely) and from then on no picture, file, reminder or search worked until a restart.
 * True when it had to be made. Never throws.
 */
export function back(dir: string): boolean {
  if (!open.has(dir)) return false;
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch {
    return false; // there, as it nearly always is
  }
  folderNotes.note?.(`temp: the folder ${basename(dir).replace(/-[^-]*$/, '')} of the running bot was gone and was made again`);
  return true;
}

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
  open.delete(path);
  try {
    rmSync(path, { recursive: true, force: true });
    return;
  } catch {
    // tried again below
  }
  rm(path, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 }).catch(() => undefined);
}

/**
 * One pass at removing a folder, off the bot's own thread. True when it is gone. No waiting for a file still held: Node's
 * own retries wait again at every folder level (one busy file two levels down made one call take over a minute).
 */
export async function tryRemove(path: string): Promise<boolean> {
  try {
    await rm(path, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

/** When a folder that could not be removed is tried again: a browser's last process can hold it for a while on his PC. */
const AGAIN_MS = [500, 1000, 2000, 5000, 15_000, 60_000, 300_000, 900_000];
/** The longest a caller is held up by the first try. */
const FIRST_MS = 1000;

/**
 * Removes a folder that may hold what a page showed (an errand's browser profile). Resolves within a second, true when it
 * is gone; if not, it goes on in the background, then tries again later (seen on his PC, 25 Dec: 3 of 7 folders were
 * still held after the browser had ended). What is left even then is taken by sweepFolders, at the next errand or start.
 */
export async function removeSurely(path: string, again: readonly number[] = AGAIN_MS, remove: (path: string) => Promise<boolean> = tryRemove): Promise<boolean> {
  const first = remove(path);
  let cap: NodeJS.Timeout | undefined;
  const gone = await Promise.race([first, new Promise<false>((r) => (cap = setTimeout(() => r(false), FIRST_MS)))]);
  clearTimeout(cap);
  if (gone) return true;
  void (async () => {
    if (await first) return;
    for (const ms of again) {
      await new Promise<void>((r) => setTimeout(r, ms).unref());
      if (await remove(path)) return;
    }
  })();
  return false;
}

/**
 * Removes every folder in `dir` whose name starts with `prefix`, whatever its age: only for a place nothing else uses now.
 * The names are read before this returns, so a folder made after the call is never touched, and nobody has to wait for it.
 */
export async function sweepFolders(dir: string, prefix: string): Promise<void> {
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.startsWith(prefix));
  } catch {
    return;
  }
  await Promise.all(names.map((name) => removeSurely(join(dir, name))));
}

/**
 * The same for a big folder (a browser's profile: thousands of files), never in one go on the bot's own thread.
 * On his PC removing one held the whole bot for up to 53 s while a picture was drawn (run 21, 21 Dec).
 */
export function removeDirLater(path: string): void {
  open.delete(path);
  rm(path, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 }).catch(() => undefined);
}

const sweepIn = (workerData as { sweepTemp?: string } | null)?.sweepTemp;
if (!isMainThread && typeof sweepIn === 'string') parentPort?.postMessage(sweepTemp(sweepIn));
