import { readdirSync, rmSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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

/** One try at removing a folder, off the bot's own thread, with short waits for a file still held. True when it is gone. */
export async function tryRemove(path: string): Promise<boolean> {
  try {
    await rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    return true;
  } catch {
    return false;
  }
}

/** When a folder that could not be removed is tried again: a browser's last process can hold it for a while on his PC. */
const AGAIN_MS = [2_000, 5_000, 15_000, 60_000, 300_000, 900_000];

/**
 * Removes a folder that may hold what a page showed (an errand's browser profile). Resolves after the first try, true when
 * it is gone; if not, it is tried again later in the background (seen on his PC, 25 Dec: 3 of 7 folders were still held
 * after the browser had ended). What is left even then is taken by sweepFolders at the next start.
 */
export async function removeSurely(path: string, again: readonly number[] = AGAIN_MS, remove: (path: string) => Promise<boolean> = tryRemove): Promise<boolean> {
  if (await remove(path)) return true;
  void (async () => {
    for (const ms of again) {
      await new Promise<void>((r) => setTimeout(r, ms).unref());
      if (await remove(path)) return;
    }
  })();
  return false;
}

/** Removes every folder in `dir` whose name starts with `prefix`, whatever its age: only for a place nothing else uses now. */
export async function sweepFolders(dir: string, prefix: string): Promise<number> {
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.startsWith(prefix));
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of names) if (await tryRemove(join(dir, name))) removed++;
  return removed;
}

/**
 * The same for a big folder (a browser's profile: thousands of files), never in one go on the bot's own thread.
 * On his PC removing one held the whole bot for up to 53 s while a picture was drawn (run 21, 21 Dec).
 */
export function removeDirLater(path: string): void {
  rm(path, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 }).catch(() => undefined);
}
