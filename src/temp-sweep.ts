import { readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The working folders the agent makes in the temp folder. Each is made new at every start. */
const OURS = /^agent-(brain|hands|hands-calls|reader|reactor|picture)-[A-Za-z0-9_]{4,12}$/;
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
