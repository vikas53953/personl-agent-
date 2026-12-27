/**
 * A bot, a play or a probe started from a Claude Code session inherits that session's own settings, and hands them to every Claude
 * process it starts. A bot started the usual way has none of them. In a cloud session they made the same bot send the model 5
 * requests in place of 3 (seen 27 Dec 2026), so what is played is not what runs live.
 */
const SESSION = /^(CLAUDE|MCP_)/i;
/** These are set by the owner of the computer, not by a session, and the live bot has them too: the program, his sign-in folder, bash on Windows. */
const HIS = ['CLAUDE_BIN', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_GIT_BASH_PATH'];

/** A sign-in can be set for good under this name. The bot keeps it, or it would stop answering after a restart; the player drops an inherited one and adds its own. */
export const SIGN_IN = 'CLAUDE_CODE_OAUTH_TOKEN';

/** Takes the settings of a Claude session out of `env` and gives back their names, never a value. `keep`: names that stay as well. */
export function dropSession(env: NodeJS.ProcessEnv = process.env, keep: string[] = []): string[] {
  const names = Object.keys(env).filter((k) => SESSION.test(k) && ![...HIS, ...keep].includes(k.toUpperCase())).sort();
  for (const k of names) delete env[k];
  return names;
}
