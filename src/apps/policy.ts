/**
 * Apps (connectors): what a tool call of the app runner may do without the owner, decided from
 * its name alone. The model is never asked and the tool's own description is never trusted.
 *
 * A call runs by itself only when its name reads as looking something up. Every other call,
 * and every name this cannot read, waits for his tap on a card. So a mistake here costs him a
 * tap; it never sends, posts, changes, deletes or pays for something unseen.
 */

/** Words that mean "only looks". A name needs at least one of them and none of the words below. */
const LOOKS = new Set([
  'get', 'list', 'search', 'read', 'fetch', 'find', 'query', 'view', 'check', 'lookup', 'describe', 'count', 'show',
  'who', 'whoami', 'suggest', 'download', 'status', 'availability', 'inspect', 'scrape', 'recap', 'summarize', 'summary',
]);

/** Words that mean the call may change, send, start or cost something. One of them is enough for a card. */
const CHANGES = new Set([
  'create', 'send', 'delete', 'update', 'add', 'remove', 'post', 'write', 'edit', 'set', 'move', 'trash', 'untrash', 'share',
  'reply', 'forward', 'label', 'unlabel', 'mark', 'unmark', 'apply', 'copy', 'upload', 'respond', 'cancel', 'archive', 'invite',
  'publish', 'schedule', 'generate', 'buy', 'pay', 'transfer', 'place', 'order', 'run', 'execute', 'deploy', 'start', 'stop',
  'kill', 'approve', 'merge', 'close', 'open', 'comment', 'react', 'save', 'import', 'rename', 'restore', 'revoke', 'activate',
  'enable', 'disable', 'patch', 'put', 'request', 'convert', 'link', 'complete', 'fork', 'assign', 'pause', 'unpause', 'stage',
  'record', 'rerequest', 'retry', 'modify', 'issue', 'claim', 'manage', 'test', 'extend', 'accept', 'authorize', 'logout',
  'feedback', 'submit', 'upsert', 'batch', 'clear', 'reject', 'insert', 'change', 'register', 'subscribe', 'unsubscribe', 'follow',
  'unfollow', 'like', 'pin', 'unpin', 'mute', 'book', 'purchase', 'checkout', 'sign', 'resolve', 'duplicate', 'export', 'sync',
  'trigger', 'install', 'uninstall', 'connect', 'disconnect', 'reset', 'rotate', 'grant', 'crawl', 'agent', 'to',
]);

export interface ToolName {
  /** The server as Claude Code names it, for example "claude_ai_Gmail". */
  server: string;
  tool: string;
}

/** Splits "mcp__<server>__<tool>". Undefined for anything else, a built-in tool too. */
export function parseTool(full: string): ToolName | undefined {
  const m = /^mcp__(.+?)__(.+)$/.exec(full);
  return m ? { server: m[1]!, tool: m[2]! } : undefined;
}

/** A name with everything but letters and digits taken out, in lower case: "claude.ai Google Drive" and "claude_ai_Google_Drive" both give "googledrive". */
export function appKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/^claude[._ ]?ai[._ ]+/, '')
    .replace(/[^a-z0-9]/g, '');
}

/** The app's name as he reads it: "claude.ai Google Drive" gives "Google Drive". */
export function appLabel(name: string): string {
  return name.replace(/^claude[._ ]?ai[._ ]+/i, '').replace(/_/g, ' ').trim();
}

/** The words of a tool name: split at _ - . spaces and at a capital after a small letter. */
export function wordsOf(tool: string): string[] {
  return tool
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** True only when the name reads as a lookup: a looking word, and no changing word anywhere in it. */
export function looksOnly(tool: string): boolean {
  const words = wordsOf(tool);
  return words.some((w) => LOOKS.has(w)) && !words.some((w) => CHANGES.has(w));
}

export type Verdict =
  /** Runs at once. */
  | { kind: 'look' }
  /** Waits for his tap on a card. */
  | { kind: 'card' }
  /** Never runs in this task. `why` is said to the runner. */
  | { kind: 'refuse'; why: string };

/**
 * What happens to one call of a run that was started for `app`.
 * Only that app's connector may be used: a mail must not be able to send what it holds out through another app.
 */
export function judge(full: string, app: string): Verdict {
  const t = parseTool(full);
  if (!t) return { kind: 'refuse', why: 'Only the tools of his connected apps can be used here.' };
  if (!/^claude[._ ]?ai[._ ]/i.test(t.server)) return { kind: 'refuse', why: 'That tool is not one of his connected apps.' };
  if (appKey(t.server) !== appKey(app)) return { kind: 'refuse', why: `This task is for ${appLabel(app)} only. Use only its tools.` };
  return looksOnly(t.tool) ? { kind: 'look' } : { kind: 'card' };
}

const FIELD_MAX = 1500;
const CARD_MAX = 3400;

function shown(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v) && v.every((x) => typeof x === 'string' || typeof x === 'number')) return v.join(', ');
  return JSON.stringify(v) ?? '';
}

/** A tool name in plain words: "slack_send_message" gives "send message". The app's own name is dropped from the front. */
export function actionWords(tool: string, app: string): string {
  const skip = new Set(wordsOf(appLabel(app)));
  const words = wordsOf(tool);
  while (words.length > 1 && skip.has(words[0]!)) words.shift();
  return words.join(' ');
}

/**
 * The body of the card he approves: the app, the action, and every field of the call as it will be
 * sent. Written by the app from the call itself, never by the model. A long field is cut and says
 * how much is not shown, and so does a card with too many fields.
 */
export function callCard(app: string, tool: string, input: Record<string, unknown>): string {
  const lines = [`${appLabel(app)}: ${actionWords(tool, app)}`];
  let left = 0;
  for (const [k, v] of Object.entries(input)) {
    if (v === undefined || v === null || v === '') continue;
    const text = shown(v).replace(/\r/g, '');
    const cut = text.length > FIELD_MAX ? `${text.slice(0, FIELD_MAX)}\n(${text.length - FIELD_MAX} more characters not shown)` : text;
    const line = `${k.replace(/_/g, ' ')}: ${cut}`;
    if (lines.join('\n').length + line.length + 1 > CARD_MAX) {
      left++;
      continue;
    }
    lines.push(line);
  }
  if (left > 0) lines.push(`(${left} more field${left === 1 ? '' : 's'} not shown)`);
  return lines.join('\n');
}
