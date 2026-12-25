const SAFE_ERRORS =
  /^(could not start (Claude Code|the web reader)|(Claude Code|the web reader) timed out|claude -p (failed: empty reply|failed|returned something that is not JSON)|web reader (timed out|failed|returned something that is not JSON)|google (request failed|sign-in expired|sign-in not renewed, nothing was sent|is not connected)|stopped|model unreachable|card too long)/;

/** What may go in the log about an error. Only known fixed phrases: an error message can carry chat or model text. */
export function errText(e: unknown): string {
  if (!(e instanceof Error)) return 'error';
  const known = SAFE_ERRORS.exec(e.message)?.[0];
  return known ? `${e.name}: ${known}` : e.name;
}

/** Where in the agent's own code an error came from, as " at file.js:line". File name and line only: never the message, never a folder. */
export function errAt(e: unknown): string {
  if (!(e instanceof Error) || typeof e.stack !== 'string') return '';
  for (const line of e.stack.split('\n').slice(1, 12)) {
    if (line.includes('node_modules') || line.includes('node:')) continue;
    const hit = /([\w.-]+\.js):(\d+):\d+\)?\s*$/.exec(line);
    if (hit) return ` at ${hit[1]}:${hit[2]}`;
  }
  return '';
}
