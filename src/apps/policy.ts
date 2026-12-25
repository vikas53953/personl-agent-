/**
 * Apps (connectors): what a tool call of the app runner may do without the owner, decided from
 * its name alone. The model is never asked and the tool's own description is never trusted.
 *
 * A call runs by itself only when its name reads as looking something up. Every other call,
 * and every name this cannot read, waits for his tap on a card. So a mistake here costs him a
 * tap; it never sends, posts, changes, deletes or pays for something unseen.
 */

/** A name is a lookup only when it starts with one of these, once the product's own name is taken off its front. */
const LOOKS = new Set(['get', 'list', 'search', 'read', 'fetch', 'find', 'view', 'lookup', 'describe', 'show', 'whoami', 'who', 'download', 'suggest']);

/** Product names some connectors put in front of every tool ("slack_search_public", "notion-search"). Taken off before the first word is read. */
const PRODUCTS = new Set(['slack', 'notion', 'gmail', 'drive', 'gdrive', 'calendar', 'outlook', 'sharepoint', 'onedrive', 'teams', 'github', 'kite', 'zoom', 'canva', 'figma', 'asana', 'linear', 'jira', 'confluence', 'todoist', 'evernote', 'hubspot', 'stripe', 'paypal', 'spotify']);

/** Lookups whose names do not start with a looking word, by their exact name. Each was read in the connector's own tool list. */
const KNOWN_LOOKUPS = new Set(['outlook_email_search', 'outlook_calendar_search', 'sharepoint_search', 'sharepoint_folder_search', 'chat_message_search', 'read_resource']);

/** Words that mean the call may change, send, start or cost something, or does two things at once. One of them anywhere is enough for a card. */
const CHANGES = new Set([
  'create', 'send', 'delete', 'update', 'add', 'remove', 'post', 'write', 'edit', 'set', 'move', 'trash', 'untrash', 'share',
  'reply', 'forward', 'label', 'unlabel', 'mark', 'unmark', 'apply', 'copy', 'upload', 'respond', 'cancel', 'archive', 'invite',
  'publish', 'schedule', 'generate', 'buy', 'pay', 'transfer', 'place', 'order', 'run', 'execute', 'deploy', 'start', 'stop',
  'kill', 'approve', 'merge', 'close', 'open', 'comment', 'react', 'save', 'import', 'rename', 'restore', 'revoke', 'activate',
  'enable', 'disable', 'patch', 'put', 'request', 'convert', 'link', 'complete', 'fork', 'assign', 'pause', 'unpause', 'stage',
  'record', 'rerequest', 'retry', 'modify', 'issue', 'claim', 'manage', 'test', 'extend', 'accept', 'authorize', 'logout',
  'feedback', 'submit', 'upsert', 'batch', 'clear', 'reject', 'insert', 'change', 'register', 'subscribe', 'unsubscribe', 'follow',
  'unfollow', 'like', 'pin', 'unpin', 'mute', 'book', 'purchase', 'checkout', 'sign', 'resolve', 'duplicate', 'export', 'sync',
  'trigger', 'install', 'uninstall', 'connect', 'disconnect', 'reset', 'rotate', 'grant', 'crawl', 'agent', 'to', 'and', 'or',
  'then', 'all', 'replace', 'toggle', 'append', 'increment', 'decrement', 'off', 'out', 'query', 'sql', 'graphql', 'http', 'webhook',
  'webhooks', 'url', 'api', 'raw', 'call', 'invoke', 'action', 'do', 'make', 'new', 'draft', 'by',
]);

/**
 * Reading words that can bring back a key or a secret setting. One of them in a name is enough: such a read is never made,
 * with a card or without, because what it returns would stand in his chat.
 */
const SECRETS = new Set(['env', 'envs', 'token', 'tokens', 'secret', 'secrets', 'password', 'passwords', 'credential', 'credentials', 'key', 'keys', 'apikey', 'apikeys', 'vault']);
/** First words that read, beside LOOKS, for the secrets rule alone. */
const ALSO_READS = new Set(['filter', 'export', 'pull', 'decrypt', 'query']);
/**
 * Reads of Vercel that can hold a secret setting though their name does not say so, and what to use in their place. A drain's setup
 * holds the signing secret and the login headers of the place it sends to. Vercel's own types give a project's answer its
 * environment variables with their values; whether the connector takes them out is not known, so it counts as if it does not.
 */
const HOLDS_SECRETS: Record<string, string> = {
  get_drain: '',
  list_drains: '',
  get_project: 'For what he asked, use list_deployments or get_git_deployment_context: they give project names and deployments without settings.',
  list_projects: 'For what he asked, use list_deployments or get_git_deployment_context: they give project names and deployments without settings.',
};

/**
 * Apps that take credits from his account for looking things up, by the word their tools start with, and their tools that the
 * app's own guide calls free. The rest never run, with a card or without (his choice, 25 Dec 2026, for this and for SECRETS).
 */
const PAID = new Map<string, ReadonlySet<string>>([['firecrawl', new Set(['firecrawl_find_tools', 'firecrawl_gov_search', 'alexandria_library_search'])]]);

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

/** The words of a tool name without the product's own name in front. */
function ownWords(tool: string, app: string): string[] {
  const skip = new Set([...PRODUCTS, ...wordsOf(appLabel(app))]);
  const words = wordsOf(tool);
  while (words.length > 1 && skip.has(words[0]!)) words.shift();
  return words;
}

/**
 * True only when the name reads as a plain lookup: its first word, after the product's own name, is a looking
 * word, and no changing word stands anywhere in it. Or it is one of the few lookups known by their exact name.
 * Everything else, every name this cannot read too, is not a lookup and gets a card.
 */
export function looksOnly(tool: string, app = ''): boolean {
  if (KNOWN_LOOKUPS.has(tool)) return true;
  const words = ownWords(tool, app);
  return words.length > 0 && LOOKS.has(words[0]!) && !words.some((w) => CHANGES.has(w));
}

/** A read whose name says that it brings back a key or a secret setting. */
function readsSecret(tool: string, app: string): boolean {
  const words = ownWords(tool, app);
  return words.length > 0 && (LOOKS.has(words[0]!) || ALSO_READS.has(words[0]!)) && (words.some((w) => SECRETS.has(w)) || (words.includes('environment') && words.includes('variables')));
}

/** A call that spends credits of his account with that app, a plain search too. */
const spendsCredits = (tool: string, app: string): boolean => {
  const free = PAID.get(appKey(app)) ?? PAID.get(wordsOf(tool)[0] ?? '');
  return free !== undefined && !free.has(tool);
};

export type Verdict =
  /** Runs at once. */
  | { kind: 'look' }
  /** Waits for his tap on a card. */
  | { kind: 'card' }
  /**
   * Never runs in this task. `why` is said to the runner. `log`: what the log says of it, when it is one of the two kinds he
   * closed. `stop`: no other call of this task runs after it, so the same thing is not fetched another way.
   */
  | { kind: 'refuse'; why: string; log?: string; stop?: true; reason?: 'secret' | 'paid' };

/**
 * What happens to one call of a run that was started for `app`.
 * Only that app's connector may be used: a mail must not be able to send what it holds out through another app.
 */
export function judge(full: string, app: string): Verdict {
  const t = parseTool(full);
  if (!t) return { kind: 'refuse', why: 'Only the tools of his connected apps can be used here.' };
  if (!/^claude[._ ]?ai[._ ]/i.test(t.server)) return { kind: 'refuse', why: 'That tool is not one of his connected apps.' };
  if (appKey(t.server) !== appKey(app)) return { kind: 'refuse', why: `This task is for ${appLabel(app)} only. Use only its tools.` };
  const secret = 'a read of a key or secret setting';
  if (readsSecret(t.tool, app)) return { kind: 'refuse', log: secret, reason: 'secret', stop: true, why: 'That would read a key or a secret setting, and those never come into this chat. Nothing was read. Do not try another way. Stop and tell him that he can see it in the app itself.' };
  const holds = appKey(app).startsWith('vercel') && Object.entries(HOLDS_SECRETS).find(([n]) => n === wordsOf(t.tool).join('_'));
  if (holds) return { kind: 'refuse', log: secret, reason: 'secret', why: `That answer can hold keys and secret settings, and those never come into this chat. Nothing was read. ${holds[1] || 'Stop and tell him that he can see it in the app itself.'}` };
  if (spendsCredits(t.tool, app)) return { kind: 'refuse', log: 'a call that spends credits', reason: 'paid', stop: true, why: `That would spend credits of his ${appLabel(app)} account, and he has switched that off. Nothing was spent. Do not try another way. Stop and tell him so.` };
  return looksOnly(t.tool, app) ? { kind: 'look' } : { kind: 'card' };
}

/** The longest a short field (an address list, a subject, an id) may be and still be shown whole. */
const FIELD_MAX = 300;
/** The longest the one long text of a call (a mail body, a message, a page) may be and still be shown whole. */
const BODY_MAX = 2400;
const FIELDS_MAX = 14;
const CARD_MAX = 3600;

/** Characters that draw nothing or turn the reading order round. They are taken out of everything shown. */
const UNSEEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/g;

function shown(v: unknown): string {
  const t = typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : Array.isArray(v) && v.every((x) => typeof x === 'string' || typeof x === 'number') ? v.join(', ') : (JSON.stringify(v) ?? '');
  return t.replace(/\r\n?/g, '\n').replace(UNSEEN, '');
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
 * sent. Written by the app from the call itself, never by the model.
 *
 * The card shows everything or it is not made (undefined): nothing is ever cut, so nothing that will
 * run can sit past the cut. A short field stays on one line, whatever line breaks it holds. The one
 * long text of the call comes last, and each of its lines is marked, so no line of it can pass for a
 * field or for the card's own question.
 */
export function callCard(app: string, tool: string, input: Record<string, unknown>): string | undefined {
  const fields = Object.entries(input)
    .map(([k, v]) => ({ k: k.replace(UNSEEN, '').replace(/[_\s]+/g, ' ').trim().slice(0, 40), text: v === undefined || v === null ? '' : shown(v) }))
    .filter((f) => f.text.trim() !== '');
  if (fields.length > FIELDS_MAX || fields.some((f) => !f.k)) return undefined;
  // The long text: the longest field, when it is longer than a short field may be or holds line breaks of its own.
  const longest = fields.reduce<(typeof fields)[number] | undefined>((a, f) => (a === undefined || f.text.length > a.text.length ? f : a), undefined);
  const body = longest && (longest.text.length > FIELD_MAX || longest.text.includes('\n')) ? longest : undefined;
  const lines = [`${appLabel(app)}: ${actionWords(tool, app)}`];
  for (const f of fields) {
    if (f === body) continue;
    const one = f.text.replace(/\s*\n\s*/g, ' / ').trim();
    if (one.length > FIELD_MAX) return undefined;
    lines.push(`${f.k}: ${one}`);
  }
  if (body) {
    if (body.text.length > BODY_MAX) return undefined;
    lines.push(`${body.k}:`, ...body.text.trim().split('\n').map((l) => `| ${l}`));
  }
  const card = lines.join('\n');
  return card.length > CARD_MAX ? undefined : card;
}
