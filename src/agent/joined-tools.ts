import type { HandTool } from './hands-tools.js';

/**
 * M12, step 4 (docs/feel/M12-tools.md): tools that belong together offered as one, with an `action`, as Anthropic's "Writing tools
 * for agents" advises. One group per build, on by itself once its golden chats did no worse than before (reminder and price_alert: 29 Dec 2026, memory: 30 Dec). AGENT_JOINED_TOOLS=0 is the way back.
 * Only what the brain is offered changes here: the checks of each action are those of the tool it replaces (src/hands/tools).
 */
export const JOINED = ['reminder', 'price_alert', 'memory', 'brief'] as const;
export type Joined = (typeof JOINED)[number];
/** Joined with nothing set: the groups whose golden chats have passed. A new one is off until then. */
const PASSED: readonly Joined[] = ['reminder', 'price_alert', 'memory'];

/** Which joined tool, and which action of it, stands for a tool. */
const NOW: Record<string, [Joined, string]> = {
  set_reminder: ['reminder', 'set'],
  cancel_reminder: ['reminder', 'cancel'],
  set_trap: ['price_alert', 'set'],
  cancel_trap: ['price_alert', 'cancel'],
  remember: ['memory', 'keep'],
  forget: ['memory', 'forget'],
  bring_back: ['memory', 'bring_back'],
  set_brief: ['brief', 'set'],
  set_news: ['brief', 'news'],
};

/** What the brain has to call for `tool`, as the tools are offered. Every text that names one of these to it asks here. */
export function toolName(tool: keyof typeof NOW, joined: readonly Joined[] = []): string {
  const now = NOW[tool];
  return now && joined.includes(now[0]) ? `${now[0]} with action ${now[1]}` : tool;
}

/** AGENT_JOINED_TOOLS (and HANDS_JOINED, which the app writes for its tool server): names separated by commas, those that have passed when unset. An unknown one, as "0", joins nothing. */
export function joinedFrom(raw: string | undefined): Joined[] {
  if (raw === undefined || raw.trim() === '') return [...PASSED];
  const names = new Set(raw.split(',').map((s) => s.trim().toLowerCase()));
  return JOINED.filter((j) => names.has(j));
}

/** The two reminder tools as one. Its fields are those of set_reminder and cancel_reminder, so a word changed there changes here. */
function reminder(set: HandTool, cancel: HandTool, poke: boolean): HandTool {
  const told =
    poke
        ? 'Nothing but your own words tells him, once and in a few words: for set and move the day and time the answer gives ("done, 10am"), for cancel that it is gone.'
          : 'The app confirms each change with its own line under your reply. That line is the confirmation, so your words need not say it or repeat the details.';
  const fields = set.inputSchema.properties;
  return {
    name: 'reminder',
    description: `Set, move or cancel one of his reminders, when he asks for it. set: a new one, with at and text. move: another time for one that is in the list in <context>, with its number n and the new at; its words stay, and the old time goes in the same step. cancel: one of that list goes, with its number n. One call for each reminder. ${told}`,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['set', 'move', 'cancel'] },
        n: { type: 'number', description: 'move and cancel: number of the reminder in the list in <context>.' },
        at: { type: 'string', description: 'set and move: local time, YYYY-MM-DDTHH:MM' },
        in_minutes: fields.in_minutes,
        text: { type: 'string', description: 'set: what to remind him of, in his words.' },
        repeat: { ...(fields.repeat as object), description: 'set: default none.' },
        urgent: { ...(fields.urgent as object), description: 'set: true only when he said it must not be missed.' },
        ...Object.fromEntries(Object.entries(cancel.inputSchema.properties).filter(([k]) => k !== 'n')),
      },
      required: ['action', ...(cancel.inputSchema.required ?? []).filter((k) => k !== 'n')],
    },
  };
}

/** The two price alert tools as one, by the word he uses for it. */
function priceAlert(set: HandTool, cancel: HandTool): HandTool {
  return {
    name: 'price_alert',
    description: `Set or cancel one of his price alerts, when he asks for it. set, with what and level: ${set.description} cancel, with its number n in the list in <context>: he asks to drop that one.`,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['set', 'cancel'] },
        ...Object.fromEntries(Object.entries(set.inputSchema.properties).map(([k, v]) => [k, { ...(v as object), description: `set: ${(v as { description: string }).description}` }])),
        n: { ...(cancel.inputSchema.properties.n as object), description: 'cancel: number of the alert in the list in <context>.' },
      },
      required: ['action'],
    },
  };
}

/** remember, forget and bring_back as one. erase stays apart: it can't be undone, so it has a name of its own that is picked on purpose. */
function memory(keep: HandTool, forget: HandTool, back: HandTool): HandTool {
  const own = 'For a correction ("that is wrong, it is May") call this for the old fact and remember for the new one in the same turn.';
  if (!forget.description.includes(own)) throw new Error('the tool forget no longer has the words about a correction');
  const { fact, quiet } = keep.inputSchema.properties;
  const { n, about } = forget.inputSchema.properties;
  return {
    name: 'memory',
    description: `Keep, forget or bring back one thing about him. keep, with fact: ${keep.description} forget, with n or about: ${forget.description.replace(own, 'A correction ("that is wrong, it is May") is two calls in the same turn: forget the old fact, keep the new one.')} bring_back, with nothing else: ${back.description} Something he wants erased for good is not this tool: erase.`,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['keep', 'forget', 'bring_back'] },
        fact: { ...(fact as object), description: 'keep: one short sentence.' },
        quiet: { ...(quiet as object), description: 'keep: true for something you noticed in passing.' },
        n: { ...(n as object), description: 'forget: its number in the list in <context>.' },
        about: { ...(about as object), description: 'forget, only without n: a few of his own words from the line to forget.' },
      },
      required: ['action'],
    },
  };
}

/** set_brief and set_news as one: when his briefs come and with whose weather, and the news in them. */
function brief(set: HandTool, news: HandTool): HandTool {
  const fields = Object.entries(set.inputSchema.properties).map(([k, v]) => [k, { ...(v as object), description: `set: ${(v as { description: string }).description}` }]);
  return {
    name: 'brief',
    description: `His two daily briefs: when they come, their weather and their news. set, with time, city or both: ${set.description} news, with nothing else: ${news.description} A time and news asked for in one message are two calls, one of each.`,
    inputSchema: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['set', 'news'] }, ...Object.fromEntries(fields) },
      required: ['action'],
    },
  };
}

/** `one` in the place of the tool `first`, and `second` gone. */
function inPlace(tools: HandTool[], first: string, second: string, one: (a: HandTool, b: HandTool) => HandTool): HandTool[] {
  const a = tools.find((t) => t.name === first);
  const b = tools.find((t) => t.name === second);
  return a && b ? tools.filter((t) => t !== b).map((t) => (t === a ? one(a, b) : t)) : tools;
}

/** The tools as offered, with the joined groups in place of the tools they replace. */
export function joinTools(tools: HandTool[], joined: readonly Joined[], poke: boolean): HandTool[] {
  let now = tools;
  if (joined.includes('reminder')) now = inPlace(now, 'set_reminder', 'cancel_reminder', (a, b) => reminder(a, b, poke));
  if (joined.includes('price_alert')) now = inPlace(now, 'set_trap', 'cancel_trap', priceAlert);
  if (joined.includes('memory')) {
    const back = now.find((t) => t.name === 'bring_back');
    if (back) now = inPlace(now.filter((t) => t !== back), 'remember', 'forget', (a, b) => memory(a, b, back));
  }
  if (joined.includes('brief')) now = inPlace(now, 'set_brief', 'set_news', brief);
  return now;
}
