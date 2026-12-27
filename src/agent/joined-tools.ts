import type { ReminderVoice } from '../feel.js';
import type { HandTool } from './hands-tools.js';

/**
 * M12, step 4 (docs/feel/M12-tools.md): tools that belong together offered as one, with an `action`, as Anthropic's "Writing tools
 * for agents" advises. One group per build, each behind AGENT_JOINED_TOOLS until its golden chats did no worse than before.
 * Only what the brain is offered changes here: the checks of each action are those of the tool it replaces (src/hands/tools).
 */
export const JOINED = ['reminder'] as const;
export type Joined = (typeof JOINED)[number];

/** AGENT_JOINED_TOOLS (and HANDS_JOINED, which the app writes for its tool server): names separated by commas. An unknown one switches nothing on. */
export function joinedFrom(raw: string | undefined): Joined[] {
  const names = new Set((raw ?? '').split(',').map((s) => s.trim().toLowerCase()));
  return JOINED.filter((j) => names.has(j));
}

/** The two reminder tools as one. Its fields are those of set_reminder and cancel_reminder, so a word changed there changes here. */
function reminder(set: HandTool, cancel: HandTool, voice: ReminderVoice | undefined, poke: boolean): HandTool {
  const told =
    voice === 'app'
      ? 'The app itself tells him what was set, moved or cancelled, in one line in his language. So never say it yourself.'
      : voice === 'brain'
        ? 'Nothing but your own words tells him, once and in a few words: for set and move the day and time the answer gives ("done, 10am"), for cancel that it is gone.'
        : poke
          ? 'For set and move the answer gives you the time it is stored for: tell him in a few words of your own that carry that time, the way a friend texts back "done, 10am". For cancel, say in a few words that it is gone.'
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

/** The tools as offered, with the joined groups in place of the tools they replace. */
export function joinTools(tools: HandTool[], joined: readonly Joined[], voice: ReminderVoice | undefined, poke: boolean): HandTool[] {
  if (!joined.includes('reminder')) return tools;
  const set = tools.find((t) => t.name === 'set_reminder')!;
  const cancel = tools.find((t) => t.name === 'cancel_reminder')!;
  return tools.filter((t) => t !== cancel).map((t) => (t === set ? reminder(set, cancel, voice, poke) : t));
}
