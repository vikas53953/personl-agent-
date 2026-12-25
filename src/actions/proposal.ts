import { createHash, randomBytes } from 'node:crypto';
import { formatTime, formatWhen } from '../time.js';
import type { Repeat } from '../store.js';

/** Open choice 1 (spec): how long a card can be approved. The recommended 15 minutes. */
export const APPROVAL_TTL_MS = 15 * 60_000;

/** 12 random bytes, base64url: 16 characters (S2 law 5a). */
export const ID_RE = /^[A-Za-z0-9_-]{16}$/;

export function newProposalId(): string {
  return randomBytes(12).toString('base64url');
}

/** JSON with object keys sorted at every level, so the same payload always gives the same text and hash. */
export function canonical(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(o)
        .sort()
        .map((k) => [k, sortKeys(o[k])]),
    );
  }
  return v;
}

export function hashOf(payloadJson: string): string {
  return createHash('sha256').update(payloadJson, 'utf8').digest('hex');
}

/** What a reminder card asks to set. `at` is an ISO instant in UTC. */
export interface ReminderPayload {
  at: string;
  repeat: Repeat;
  text: string;
  urgent: boolean;
}

export const CARD = {
  warning: 'Careful: I wrote this after reading a mail, web page, photo or file. Check the address and every word.',
  /** M2-6: a reminder has no address, so its card gets its own warning line. */
  reminderWarning: 'This reminder came out of a web page, mail, photo or file I just read, not only from your words. Check it before you approve.',
  approve: 'Approve',
  cancel: 'Cancel',
  cancelled: 'Cancelled. Nothing was sent.',
  expired: 'Expired. Nothing was sent. Ask me again if you still want it.',
  replaced: 'Replaced by a newer version.',
  stopped: 'Stopped. Nothing was sent.',
  reminderDone: 'Reminder set.',
  /** S5-R1: who it went to, and that Gmail taking it is all the app can know. Without addresses, the old short line. */
  mailDone: (time: string, to: string[] = []) =>
    to.length === 0 ? `Sent at ${time}.` : `Sent at ${time} to ${to.join(', ')}. Gmail took it; I cannot see whether it arrived or was read.`,
  /**
   * S5-R1: what was added and when, and Google's own link to it when it gave one that checks out. One line: on WhatsApp
   * only a card's last line is sent.
   */
  eventDone: (time: string, what?: string, link?: string) => `Added at ${time}${what ? `: ${what}` : ''}.${link ? ` ${link}` : ''}`,
  failed: 'Google did not accept it, so nothing was sent. Try again in a minute.',
  /** The PC does not let the bot save (src/aside-db.ts). */
  notSavedYet: 'Not done yet: my PC is not saving right now. I will do it when it can. Send /stop to drop it.',
  savedTooLate: 'Not done: my PC could not save for too long. Ask me again if you still want it.',
  notKeptYet: '(My PC is slow to save this. If it restarts in the next few minutes, check that it is still there.)',
  notConnected: 'Google is not connected, so nothing was sent. Send /connect google.',
  changed: 'This card changed after I showed it, so nothing was sent.',
  /** S2-M8. The cap is the same number for mails and events (open choice 6). */
  capReached: (n: number) => `That is ${n} today, my limit. It resets tomorrow.`,
  toastDone: 'Already done.',
  toastExpired: 'This has expired.',
  typedApproval: 'Tap Approve on the card above.',
  unknownMail: 'I could not confirm that the mail went out. Check your Sent folder before asking again.',
  // Spec gap: the spec gives only "Check your calendar" for an event, and nothing for a reminder.
  unknownEvent: 'I could not confirm that the event was added. Check your calendar before asking again.',
  unknownReminder: 'I could not confirm that the reminder was set. Check /reminders before asking again.',
  /** After a restart: WhatsApp card codes live only in memory, so open WhatsApp cards are gone. Told once, on Telegram. */
  waExpiredOnRestart: 'I restarted, so the WhatsApp cards waiting for your ok have expired. Nothing was sent. Ask me again if you still want them.',
} as const;

const REPEAT_WORDS: Record<Repeat, string> = {
  none: '',
  daily: ', every day',
  weekdays: ', every weekday',
  weekly: ', every week',
};

/**
 * The reminder card, written by the app from the stored payload, never by the model.
 * The spec's card has no repeat or urgent words; they are added the way the Sprint 1
 * confirmation writes them, so the owner sees everything that Approve would set.
 */
export function reminderCard(p: ReminderPayload, expires: Date, tz: string, tainted: boolean): string {
  const when = `${formatWhen(new Date(p.at), tz)}${REPEAT_WORDS[p.repeat]}`;
  return [
    ...(tainted ? [CARD.reminderWarning] : []),
    'Set this reminder?',
    `${when}: ${p.text}${p.urgent ? ' (urgent)' : ''}`,
    `Nothing is set until you tap Approve. This expires at ${formatTime(expires, tz)}.`,
  ].join('\n');
}

/** The line the model sees in the chat instead of the card: no id, no button. */
export function reminderShown(p: ReminderPayload, tz: string): string {
  return `Card shown: reminder ${formatWhen(new Date(p.at), tz)}${REPEAT_WORDS[p.repeat]}: ${p.text}`;
}

/** The card with its last line (the "Nothing is ... until you tap Approve" line) replaced. */
export function withLastLine(card: string, line: string): string {
  const lines = card.split('\n');
  lines[lines.length - 1] = line;
  return lines.join('\n');
}

/** What a reminder card becomes once approved: one line, the same words as a reminder set directly. */
export function reminderSetLine(p: ReminderPayload, tz: string): string {
  return `Reminder set: ${formatWhen(new Date(p.at), tz)}${REPEAT_WORDS[p.repeat]}: ${p.text}${p.urgent ? ' (urgent)' : ''}`;
}
