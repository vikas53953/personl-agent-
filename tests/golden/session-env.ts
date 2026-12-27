import { spawnSync } from 'node:child_process';

/**
 * A play or a probe started from a Claude Code session inherits that session's own settings, and the bot under test inherits them
 * from it. The live bot has none of them. In a cloud session they made the same bot send the model 5 requests in place of 3 (seen
 * 27 Dec 2026), so what is played is not what runs live.
 */
const SESSION = /^(CLAUDE|MCP_)/i;
/** These are set by the owner of the computer, not by a session, and the live bot has them too: the program, his sign-in folder, bash on Windows. */
const HIS = ['CLAUDE_BIN', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_GIT_BASH_PATH'];

/** Takes the settings of a Claude session out of `env` and gives back their names, never a value. */
export function dropSession(env: NodeJS.ProcessEnv = process.env): string[] {
  const names = Object.keys(env).filter((k) => SESSION.test(k) && !HIS.includes(k.toUpperCase())).sort();
  for (const k of names) delete env[k];
  return names;
}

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
