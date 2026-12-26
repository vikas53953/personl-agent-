const SAFE_ERRORS =
  /^(could not start (Claude Code|the web reader)|(Claude Code|the web reader) timed out|claude -p (failed: empty reply|failed|returned something that is not JSON)|web reader (timed out|failed|returned something that is not JSON)|google (request failed|sign-in expired|is not connected)|stopped|model unreachable|card too long)/;

/** What may go in the log about an error. Only known fixed phrases: an error message can carry chat or model text. */
export function errText(e: unknown): string {
  if (!(e instanceof Error)) return 'error';
  const known = SAFE_ERRORS.exec(e.message)?.[0];
  return known ? `${e.name}: ${known}` : e.name;
}
