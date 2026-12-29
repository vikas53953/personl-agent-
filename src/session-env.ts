/**
 * A bot, a play or a probe started from a Claude Code session inherits that session's own settings, and hands them to every Claude
 * process it starts. A bot started the usual way has none of them. Only these four are taken out, by name:
 * - CLAUDE_CODE_ENTRYPOINT: with it the same bot sends the model more requests (8 in place of 3, tried one by one 27 Dec 2026).
 * - CLAUDE_CODE_RETRY_WATCHDOG: with it a run refused by the plan's limit waits for hours and says nothing (M13).
 * - CLAUDECODE and MCP_CONNECTION_NONBLOCKING: they mark a session inside a session and change how tool servers are waited for.
 * Every other one stays and is named in the log. Some hold a session to its limits (CLAUDE_CODE_BRIDGE_CHILD_HELD_TO_AUTO,
 * CLAUDE_PREVIEW_CLASSIFIER_FLOOR); those are not ours to take off. Others are his own, his sign-in among them.
 */
const SESSION_ONLY = ['CLAUDE_CODE_ENTRYPOINT', 'CLAUDECODE', 'CLAUDE_CODE_RETRY_WATCHDOG', 'MCP_CONNECTION_NONBLOCKING'];

/** Takes the four out of `env`. Gives back the names taken out and the names of the same kind that stay, never a value. */
export function dropSession(env: NodeJS.ProcessEnv = process.env): { out: string[]; kept: string[] } {
  const all = Object.keys(env).filter((k) => /^(CLAUDE|MCP_)/i.test(k)).sort();
  const out = all.filter((k) => SESSION_ONLY.includes(k.toUpperCase()));
  for (const k of out) delete env[k];
  return { out, kept: all.filter((k) => !out.includes(k)) };
}

/** One line for a log, or nothing when there was nothing to take out. */
export function sessionLine(d: { out: string[]; kept: string[] }): string | undefined {
  return d.out.length ? `settings of a Claude session taken out: ${d.out.join(', ')}; left as they are: ${d.kept.join(', ') || 'none'}` : undefined;
}
