import { spawnSync } from 'node:child_process';
import { dropSession } from '../../src/session-env.js';

/** The same, and says it on the error output, so that every log shows what was taken out. */
export function dropSessionAloud(): void {
  const names = dropSession();
  console.error(`settings of a Claude session taken out: ${names.length ? names.join(', ') : 'none'}`);
}

/**
 * Starts this same program once more with nothing on its input, and ends with it. Some launchers leave an open pipe there; on
 * Windows a program that touches a pipe another one is reading stands still without an error (seen 27 Dec 2026).
 */
export function withoutInput(): void {
  if (process.env.GOLDEN_NO_INPUT === '1') return;
  const r = spawnSync(process.execPath, [...process.execArgv, ...process.argv.slice(1)], { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true, env: { ...process.env, GOLDEN_NO_INPUT: '1' } });
  process.exit(r.status ?? 1);
}
