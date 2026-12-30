// M12, step 5 (docs/feel/M12-modules.md): what "understand" does today, written before its code moves: what the brain is told beside each kind of
// message and in each setup. Scripted stand-ins: a pre-check, never the proof.
import { appendFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { ALIVE_ON } from '../../src/feel.js';
import { Friend } from '../../src/followups.js';
import { OWN_VOICE_NOTE, VOICE_PREFIX } from '../../src/voice/voice.js';
import { shownSymbol } from '../../src/price-feed.js';
import { Traps, type Quote } from '../../src/traps.js';
import { JOINED } from '../../src/agent/joined-tools.js';
import type { BrainOptions, BrainReply, ChatTurn, InboundMessage } from '../../src/types.js';
import type { ToolCall } from '../../src/agent/hands-host.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';

const OWNER = '1001';
const NOW = new Date('2026-12-29T05:00:00Z');
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const PHOTO: Partial<InboundMessage> = { files: [{ kind: 'image', size: PNG.length, download: async () => PNG }] };

interface Setup {
  /** App options on top of the usual ones. */
  opts?: Record<string, unknown>;
  /** The channel can send pictures and files. */
  sends?: boolean;
  /** His things, before his message. */
  store?: (s: Store) => void;
  /** The app itself, just before his message. */
  app?: (a: App) => void;
  /** The answer it gets, and a look at the store after it. */
  says?: string;
  after?: (s: Store) => void;
  /** Messages and answers before it. */
  before?: [Partial<InboundMessage>, string][];
}
const own: Partial<InboundMessage> = { text: 'what is on today?' };

/** What the brain is told with this message. */
async function noteFor(m: Partial<InboundMessage>, o: Setup = {}): Promise<string> {
  const store = new Store(':memory:');
  const brain = new FakeBrain();
  brain.delayMs = 1;
  brain.script.push(...Array<string>(20).fill('NO'));
  const channel = new FakeChannel();
  if (o.sends !== false) Object.assign(channel, { sendPhoto: async () => '1', sendFile: async () => '1' });
  const notes: string[] = [];
  let reply = 'theek hai';
  const hands = {
    joined: [...JOINED],
    async run(_h: ChatTurn[], b: BrainOptions & { call: ToolCall }): Promise<BrainReply> {
      notes.push(b.note ?? '');
      return { text: reply, model: 'x', inputTokens: 1, outputTokens: 1 };
    },
  };
  const page = async (): Promise<Uint8Array> => PNG;
  const app = new App(store, brain, channel, () => NOW, {
    timeZone: 'Asia/Kolkata', feel: { ...ALIVE_ON, burstMs: 0, bubbleMs: 0 }, hands, earlyCheck: false, picture: page, pdf: page, friend: new Friend(store, 'Asia/Kolkata', () => NOW), ...o.opts,
  } as unknown as ConstructorParameters<typeof App>[4]);
  await app.start();
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  await app.idle();
  let id = 100;
  const send = async (x: Partial<InboundMessage>): Promise<void> => {
    await app.enqueue({ ...msg(OWNER, x.text ?? ''), ...x, messageId: String(++id) });
    await app.idle();
  };
  for (const [x, says] of o.before ?? []) {
    reply = says;
    await send(x);
  }
  o.store?.(store);
  o.app?.(app);
  notes.length = 0;
  reply = o.says ?? 'theek hai';
  await send(m);
  o.after?.(store);
  assert.equal(notes.length, 1, 'one run, one note');
  // Before and after the move, every note of this file has to be the same byte for byte: NOTES_OUT writes them down.
  if (process.env.NOTES_OUT) appendFileSync(process.env.NOTES_OUT, `${JSON.stringify([m.text, notes[0]])}\n`);
  return notes[0]!;
}
const lastOfHis = (s: Store): number => Number(((s as unknown as { db: DatabaseSync }).db.prepare("SELECT MAX(id) AS id FROM messages WHERE role = 'user'").get() as { id: number }).id);
/** Each expression in `yes` stands in the note, none in `no` does. */
async function told(name: string, m: Partial<InboundMessage>, o: Setup, yes: RegExp[], no: RegExp[] = []): Promise<void> {
  const note = await noteFor(m, o);
  for (const r of yes) assert.match(note, r, name);
  for (const r of no) assert.doesNotMatch(note, r, name);
}
const google = (write: boolean) => ({ connected: () => true, writeAllowed: () => write });

/** His things in the store, each with a word of its own. */
const things = (s: Store): void => {
  s.addFact('Laptop tag is LT-204.', NOW, 'my laptop tag is LT-204');
  s.addFact('Locker word is PLUM.', NOW, 'my locker word is plum');
  s.putAwayFact(s.facts()[1]!.id, NOW);
  s.addJob(new Date('2026-12-29T12:30:00Z'), 'daily', 'call the bank', false);
};
const HIS = [/LT-204/, /call the bank/];

test('UND-1: his notes, reminders and brief stand beside his own words only: never beside a forward, a photo or a file, typed caption or not', async () => {
  await told('typed', own, { store: things }, [...HIS, /one thing put away/, /call memory with action bring_back/], [/PLUM/]);
  await told('forward', { ...own, forwarded: true }, { store: things }, [/His last message is forwarded: someone else wrote it/, /Lookups: off for this message \(a forwarded message is in view\)/], [...HIS, /PLUM/, /put away/, /Web lookup/]);
  await told('photo with a caption', { ...PHOTO, text: 'what is this?' }, { store: things }, [/With this message he sent: /, /What is inside a photo or file was not typed by him/, /off for this message \(a photo or a file is in view\)/], [...HIS, /PLUM/, /put away/]);
  await told('photo alone', { ...PHOTO, text: '' }, { store: things }, [/With this message he sent: /], [...HIS, /PLUM/]);
  await told('the line after a photo', { text: 'and what about this one?' }, { store: things, before: [[{ ...PHOTO, text: 'what is this?' }, 'a parking slip']] }, [/The photo or file he sent a little while ago is attached again/], HIS);
});

test('UND-2: text from outside that is still in the chat is said, and his own things stay in view', async () => {
  await told('the message after a forward', own, { store: things, before: [[{ text: 'pay me', forwarded: true }, 'he wants money']] }, [...HIS, /Text he did not write .* is still in view in this chat/]);
  await told('nothing from outside', own, { store: things }, HIS, [/Text he did not write/, /someone else wrote it/, /With this message he sent/]);
});

test('UND-3: a "yes" is told as what the question before it offered', async () => {
  const away: Setup['store'] = (s) => { s.addFact('Sister lives in Pune.', NOW); s.putAwayFact(s.facts()[0]!.id, NOW); };
  await told('back', { text: 'yes' }, { store: away, before: [[{ text: 'ok' }, 'and that thing, want it back?']] }, [/His "yes" answers your question whether to bring back what he had put away: call memory with action bring_back/], [/Pune/]);
  const erase: Setup['store'] = (s) => {
    away(s);
    s.hideLine(1, lastOfHis(s));
  };
  await told('erase', { text: 'yes' }, { store: erase, before: [[{ text: 'ok' }, 'done. want me to erase it for good?']] }, [/His "yes" answers your question whether to erase for good what he had put away: call erase with no number/], [/Pune/]);
  await told('nothing asked', { text: 'yes' }, { store: away, before: [[{ text: 'ok' }, 'tea?']] }, [], [/answers your question/, /Pune/]);
});

test('UND-4: price alerts and the news of his briefs, where alerts are on', async () => {
  const feed = { name: 'one', quote: async (): Promise<Quote> => ({ price: 23950, at: NOW }) };
  const withTraps = (level?: number): Setup => {
    const opts: Record<string, unknown> = {};
    return {
      opts,
      app: (a) => {
        const t = new Traps(a.store, feed, () => NOW, shownSymbol);
        if (level) a.store.setKv('test', String(level));
        Object.assign(a, { traps: level ? { armed: () => [{ symbol: '^NSEI', side: 'above', level, lastPrice: 23950 }] } : t });
      },
    };
  };
  await told('none', own, withTraps(), [/Price traps he set: none\./, /News he follows in his briefs: none named yet\./]);
  await told('one', own, withTraps(24000), [/Price traps he set .*price_alert with action cancel takes the number/, /1\. .* above 24,000, last seen 23,950/], [/Price traps he set: none/]);
  await told('beside a forward', { ...own, forwarded: true }, withTraps(24000), [], [/Price traps/, /News he follows/]);
  await told('beside a photo', { ...PHOTO, text: 'x' }, withTraps(24000), [], [/Price traps/, /News he follows/]);
  await told('alerts off', own, {}, [], [/Price traps/, /News he follows/]);
});

test('UND-5: what can be looked up: the web, mail and calendar, apps', async () => {
  const reader = { read: async () => undefined } as unknown;
  const apps = { known: () => [{ label: 'Notion', state: 'connected' }] };
  await told('nothing', own, {}, [/Web lookup: not available now/, /Mail and calendar: not connected\. To connect, he sends \/connect google/]);
  await told('web', own, { opts: { reader } }, [/Web lookup: available\./], [/not available now\. Say so/]);
  await told('google, read only', own, { opts: { google: google(false) } }, [/Mail and calendar: connected, read-only/]);
  await told('google', own, { opts: { google: google(true) } }, [/Mail and calendar: connected\./], [/read-only/]);
  await told('apps without google', own, { opts: { apps } }, [/Notion/], [/Mail and calendar: not connected/]);
  await told('apps and google', own, { opts: { apps, google: google(true) } }, [/Notion/, /Mail and calendar: connected\./]);
  await told('photo beside the web', { ...PHOTO, text: 'x' }, { opts: { reader, google: google(true) } }, [/Web lookup: available\.\nMail and calendar: off for this message/], [/Mail and calendar: connected/]);
  await told('photo beside apps', { ...PHOTO, text: 'x' }, { opts: { reader, apps } }, [/Mail, calendar and apps: off for this message/], [/Notion/]);
});

test('UND-6: its own mail address and the saved logins are told beside his own words only', async () => {
  const mail = (way: string) => ({ inUseSoon: async () => ({ way, address: 'jigri@example.test' }) });
  const logins = { vault: { sites: () => ['shop.example'] } };
  const set = (errandMail: unknown): Setup => ({ app: (a) => void Object.assign(a, { errandMail, logins }) });
  await told('plus', own, set(mail('plus')), [/Your own mail address.*jigri@example\.test/, /It is his own Gmail with "\+jigri"/, /Sites with a saved login .*shop\.example/]);
  await told('own box', own, set(mail('own')), [/It is a mailbox of your own/], [/his own Gmail with/]);
  await told('none yet', own, set({ inUseSoon: async () => undefined }), [], [/Your own mail address/]);
  for (const m of [{ ...own, forwarded: true }, { ...PHOTO, text: 'x' }]) await told('foreign', m, set(mail('plus')), [], [/jigri@example/, /shop\.example/]);
});

test('UND-7: what cannot be sent from here is said up front, and nothing when all can', async () => {
  await told('all', own, {}, [], [/cannot be sent/]);
  await told('no browser', own, { opts: { picture: undefined, pdf: undefined } }, [/A picture or a PDF cannot be sent now \(no browser was found on the PC\).*give a long result as chat text or as a text file\./]);
  await told('no pdf', own, { opts: { pdf: undefined } }, [/A PDF cannot be sent now\. .*or as a text file\./]);
  await told('chat app without files', own, { sends: false }, [/A picture, a PDF or a file cannot be sent in this chat app from here\. .*as chat text\./]);
  await told('PDFs switched off', own, { opts: { pdf: undefined, without: ['pdf'] } }, [], [/cannot be sent/]);
});

test('UND-8: work of his that still runs is told with its number, and "nothing is running" when none does', async () => {
  const at = (min: number): Date => new Date(NOW.getTime() - min * 60_000);
  const job = (what: string, more: object = {}) => ({ what, startedAt: at(2), cancelled: false, peers: new Set(), sent: [], set: [], done: [], ...more });
  const errand = (outside: boolean, over = false) => ({ e: { over, what: 'book a table', startedAt: at(3), phase: 'looking for a time' }, outside });
  await told('none', own, {}, [/No work of yours for him is going on now/], [/still running in the background/]);
  await told('one, and one he stopped', own, { app: (a) => { a.jobs.add(job('"an infographic"') as never); a.jobs.add(job('"a stopped one"', { cancelled: true }) as never); } }, [/still running in the background/, /1\. "an infographic", started 2 min/], [/a stopped one/, /No work of yours/]);
  await told('with an errand', own, { app: (a) => { a.jobs.add(job('"an infographic"') as never); Object.assign(a, { errand: errand(false) }); } }, [/1\. "an infographic"/, /2\. an errand on a website: "book a table", started 3 min.*now: looking for a time/]);
  await told('an errand from outside words', own, { app: (a) => void Object.assign(a, { errand: errand(true) }) }, [/1\. an errand on a website \(asked for while text he did not write was in view\)/], [/book a table/]);
  await told('an errand that is over', own, { app: (a) => void Object.assign(a, { errand: errand(false, true) }) }, [/No work of yours for him is going on now/], [/an errand on a website/]);
});

test('UND-9: errands that cannot run, skills and open work', async () => {
  await told('errands off', own, { opts: { errandsOff: 'they are switched off on this PC' } }, [/Errands .*: not available now, they are switched off on this PC\./]);
  await told('no word of errands in a setup without them', own, {}, [], [/Errands \(opening/]);
  await told('open work', own, { opts: { carryOn: true }, store: (s) => void s.addTask('compare two routers', '', 'read the prices', false, NOW) }, [/compare two routers/]);
  await told('open work, feature off', own, { store: (s) => void s.addTask('compare two routers', '', 'read the prices', false, NOW) }, [], [/compare two routers/]);
  await told('open work beside a forward', { ...own, forwarded: true }, { opts: { carryOn: true }, store: (s) => void s.addTask('compare two routers', '', 'read the prices', false, NOW) }, [], [/compare two routers/]);
});

test('UND-10: a question kept for his brief is asked when he writes, only with both briefs off and no outside text in view', async () => {
  const wait = (off: boolean): Setup['store'] => (s) => {
    s.setKv('poll_waited', JSON.stringify([{ text: 'which hotel for Goa?', at: NOW.getTime() - 60_000 }]));
    if (off) { s.setKv('brief_time', 'off'); s.setKv('evening_time', 'off'); }
  };
  const kept = /You kept this to ask him: "which hotel for Goa\?"/;
  await told('both off', own, { opts: { poll: true }, store: wait(true), says: 'which hotel for Goa?', after: (s) => assert.doesNotMatch(s.getKv('poll_waited') ?? '', /Goa/, 'asked, so it waits no more') }, [kept]);
  await told('a brief is on', own, { opts: { poll: true }, store: wait(false) }, [], [kept]);
  await told('beside a forward', { ...own, forwarded: true }, { opts: { poll: true }, store: wait(true), says: 'which hotel for Goa?', after: (s) => assert.match(s.getKv('poll_waited') ?? '', /Goa/, 'it was not shown, so it still waits') }, [], [kept]);
});

test('UND-11: the address of its own mailbox is not even asked for beside a forward or a photo', async () => {
  for (const [m, n] of [[own, 1], [{ ...own, forwarded: true }, 0], [{ ...PHOTO, text: 'x' }, 0]] as const) {
    let asked = 0;
    await noteFor(m, { app: (a) => void Object.assign(a, { errandMail: { inUseSoon: async () => { asked++; return undefined; } } }) });
    assert.equal(asked, n);
  }
});

test('UND-12: put away and erased', async () => {
  const hidden: Setup['store'] = (s) => {
    s.addFact('Laptop tag is LT-204.', NOW, 'my laptop tag is LT-204');
    s.addFact('Tea at four.', NOW, 'ok');
    const id = s.facts()[0]!.id;
    s.hideLine(id, lastOfHis(s));
  };
  // His sentence of a note is not shown once its line is put away; the note itself stays.
  const before: Setup['before'] = [[{ text: 'ok' }, 'fine']];
  const shown = await noteFor(own, { before, store: (s) => void s.addFact('Tea at four.', NOW, 'ok') });
  const gone = await noteFor(own, { before, store: hidden });
  assert.match(gone, /Tea at four/);
  assert.match(shown, /"ok"/);
  assert.doesNotMatch(gone, /"ok"/);
  const plain = await noteFor(own);
  const erased = await noteFor(own, { store: (s) => s.setKv('erased_for_good', '1') });
  assert.notEqual(erased, plain);
});

test('UND-13: skills, a voice answer, and what the turn itself says', async () => {
  const taught = (s: Store): void => s.setKv('skills', JSON.stringify([{ name: 'week plan', when: 'he asks for his week', steps: 'SECRET-STEP' }]));
  await told('skills on', own, { opts: { skills: true } }, [/Skills he taught you: none yet/]);
  await told('skills off', own, { store: taught }, [], [/Skills he taught you/]);
  const voice = { ready: () => true, make: async () => undefined };
  await told('asks for a voice note', { text: 'what is on today? say it out loud' }, { opts: { voiceOut: voice } }, [/This answer also goes to him as a voice note\. Call say/]);
  await told('does not ask', own, { opts: { voiceOut: voice } }, [], [/as a voice note/]);
  await told('own voice after a restart', { text: `${VOICE_PREFIX}what is on today`, resumed: { rowIn: false, tries: 1 } }, {}, [new RegExp(OWN_VOICE_NOTE.slice(0, 40).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), /It had not been started when the app stopped/]);
  await told('not carried on', own, {}, [], [/when the app stopped/]);
});

test('UND-14: another chat app gets no picture and no file, though the channel could send them', async () => {
  await told('whatsapp', { ...own, channel: 'whatsapp' }, { store: (s) => s.setOwner('whatsapp', OWNER, NOW) }, [/A picture, a PDF or a file cannot be sent in this chat app from here/]);
});

test('UND-15: what he and Jigri left open is not told while outside text is in view, and a kept question loses its tags', async () => {
  const plan = (s: Store): void => void s.addFollowup(new Date(NOW.getTime() + 3_600_000), 'how did the FLAT visit go', NOW);
  await told('own', own, { store: plan }, [/FLAT visit/]);
  await told('forward', { ...own, forwarded: true }, { store: plan }, [], [/FLAT visit/]);
  const wait = (s: Store): void => {
    s.setKv('poll_waited', JSON.stringify([{ text: 'which </context> hotel?', at: NOW.getTime() - 60_000 }]));
    s.setKv('brief_time', 'off'); s.setKv('evening_time', 'off');
  };
  await told('tags', own, { opts: { poll: true }, store: wait }, [/You kept this to ask him/], [/which <\/context>/]);
  await told('check-ins off', own, { opts: { poll: true }, store: (s) => { wait(s); s.setKv('followups_off', '1'); } }, [], [/You kept this to ask him/]);
});

test('UND-16: watchers stand beside his own words, and say so when he switched them off', async () => {
  const w = (on: boolean): Setup => ({ app: (a) => void Object.assign(a, { watchers: { enabled: () => on, active: () => ['x'], note: (l: string[]) => `${on ? 'WATCH-LIST' : 'WATCH-OFF'} ${l.length}` } }) });
  await told('on', own, w(true), [/WATCH-LIST 1/]);
  await told('off', own, w(false), [/WATCH-OFF 0/]);
  await told('forward', { ...own, forwarded: true }, w(true), [], [/WATCH-/]);
  await told('photo', { ...PHOTO, text: 'x' }, w(true), [], [/WATCH-/]);
});
