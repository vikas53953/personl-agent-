/** The reason claude-proc.ts whyFailed adds: a number and names from its own lists. */
const WHY = String.raw`( \[(status \d{3}, )?(end [a-z_]+, )*kind [a-z ]{1,20}\])?`;
/** The names claude-proc.ts is given for what it starts. */
const WHO = '(Claude Code|the web reader|the reaction picker|the app runner|the errand runner)';
const SAFE_ERRORS = new RegExp(
  String.raw`^(could not start ${WHO}|${WHO} timed out|the model had not started \d+ ms after the message went in|claude -p (failed: empty reply|failed: nothing but a note|failed${WHY}|returned something that is not JSON)|web reader (timed out|failed${WHY}|returned something that is not JSON)|google (request failed|sign-in expired|sign-in not renewed, nothing was sent|is not connected)|the errand runner failed${WHY}|drawing the picture took too long|the browser (did not start|made (no|an empty) picture)|stopped|model unreachable|card too long)`,
);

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
