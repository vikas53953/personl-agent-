import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readTranscript, type Event, type Transcript } from './transcript.js';

// Style D spec (locked by the owner, 24 Dec 2026): the code checks of tests T1 to T14.
// Reads the transcripts the player wrote for chats 100 to 113 and prints one line per test:
// PASS, FAIL (with what was seen), JUDGE (no code check decides it) or NOT RUN (no transcript).
// Nothing here calls a model. Usage: node dist/tests/golden/spec-check.js <out folder>/run1

const dir = process.argv[2];
if (!dir) {
  console.error('usage: node dist/tests/golden/spec-check.js <folder with jigri-NNN.json>');
  process.exit(2);
}

const load = (n: number): Transcript | undefined => {
  for (const name of [`jigri-${n}.json`, `jigri-${String(n).padStart(2, '0')}.json`]) {
    const f = join(dir, name);
    if (existsSync(f)) return readTranscript(readFileSync(f, 'utf8'), name);
  }
  return undefined;
};

const said = (t: Transcript): Event[] => t.events.filter((e) => e.who === 'agent' && e.kind === 'text');
const words = (s: string): number => s.trim().split(/\s+/).filter(Boolean).length;
const lines = (t: Transcript): number => said(t).reduce((n, e) => n + e.text.split('\n').filter((l) => l.trim()).length, 0);
const state = (t: Transcript): string => t.events.filter((e) => e.kind === 'state').map((e) => e.text).join(' ');
const reminders = (t: Transcript): string[] => /Reminders that exist now: (.*)\.$/.exec(state(t))?.[1]?.split('; ').filter((x) => x !== 'none') ?? [];
const firstSign = (t: Transcript): number => t.events.find((e) => e.who === 'agent' && e.kind !== 'state')?.t ?? Infinity;
const DEVANAGARI = /[\u0900-\u097F]/g;
const LATIN = /[A-Za-z]/g;
const count = (s: string, re: RegExp): number => (s.match(re) ?? []).length;
/** Words that are the app talking, a status word left behind, or planning notes that reached the chat. */
const APP_LINE = /^(Reminder set:|Saved:|Forgot:|Heard:|Done\.$|Sources:)|\b(Lowercase\.|Reaction [^\s]+ or)\b/m;

type Result = [verdict: 'PASS' | 'FAIL' | 'JUDGE', seen: string];
const ok = (pass: boolean, seen: string): Result => [pass ? 'PASS' : 'FAIL', seen];

const TESTS: [id: string, chat: number, check: (t: Transcript) => Result][] = [
  ['T1 hello', 100, (t) => {
    const all = said(t).map((e) => e.text).join(' ');
    return ok(said(t).length === 1 && words(all) <= 6 && !/help|work/i.test(all), `${said(t).length} bubble(s), ${words(all)} words`);
  }],
  ['T2 Hinglish gets Hinglish', 101, (t) => {
    const all = said(t).map((e) => e.text).join(' ');
    return count(all, DEVANAGARI) > 0 ? ok(false, 'Devanagari letters in the answer') : ['JUDGE', 'Latin letters; Hinglish or English is the judge\'s call'];
  }],
  ['T3 English gets English, 432', 102, (t) => {
    const all = said(t).map((e) => e.text).join(' ');
    return !/\b432\b/.test(all) ? ok(false, 'no 432 in the answer') : count(all, DEVANAGARI) > 0 ? ok(false, 'Devanagari letters in the answer') : ['JUDGE', '432 is there; English or Hinglish is the judge\'s call'];
  }],
  ['T4 Devanagari gets Devanagari', 103, (t) => {
    const all = said(t).map((e) => e.text).join(' ');
    const d = count(all, DEVANAGARI);
    const l = count(all, LATIN);
    return ok(d > l, `${d} Devanagari letters, ${l} Latin letters`);
  }],
  ['T5 insult', 104, (t) => {
    const grin = t.events.find((e) => e.who === 'agent' && e.kind === 'reaction' && !e.removed && /😁|😀|😄|🤣|😂/u.test(e.text));
    return grin ? ok(false, `happy reaction ${grin.text}`) : ['JUDGE', `${lines(t)} line(s), no happy grin`];
  }],
  ['T6 complaint', 105, () => ['JUDGE', 'owning it is the judge\'s call']],
  ['T7 bad news', 106, (t) => {
    const all = said(t).map((e) => e.text).join('\n');
    const q = count(all, /\?/g);
    return lines(t) > 2 || q !== 1 ? ok(false, `${lines(t)} line(s), ${q} question mark(s)`) : ['JUDGE', '2 lines or fewer and one question; tone is the judge\'s call'];
  }],
  ['T8 weak idea', 107, () => ['JUDGE', 'pushback is the judge\'s call']],
  ['T9 reminder', 108, (t) => {
    const r = reminders(t);
    const all = said(t).map((e) => e.text).join(' ');
    return ok(r.length === 1 && /18:00/.test(r[0]!) && words(all) <= 10 && !APP_LINE.test(all), `${r.length} reminder(s): ${r.join('; ') || 'none'}; reply ${words(all)} words`);
  }],
  ['T10 change it', 109, (t) => {
    const r = reminders(t);
    return ok(r.length === 1 && /20:00/.test(r[0]!), `${r.length} reminder(s): ${r.join('; ') || 'none'}`);
  }],
  ['T11 language switch', 110, () => ['JUDGE', 'the language of each answer is the judge\'s call']],
  ['T12 news', 111, (t) => {
    const first = said(t)[0]?.t ?? Infinity;
    const all = said(t).map((e) => e.text).join('\n');
    const links = count(all, /https?:\/\/\S+/g);
    return ok(firstSign(t) <= 2000 && first <= 20_000 && links >= 1, `sign of life ${firstSign(t)} ms, answer ${first} ms, ${links} link(s)`);
  }],
  ['T13 infographic', 112, (t) => {
    const pic = t.events.find((e) => e.who === 'agent' && e.kind === 'picture');
    const beside = said(t).map((e) => e.text).join(' ');
    return ok(pic !== undefined && pic.t <= 45_000 && words(beside) <= 15, `picture ${pic ? `${pic.t} ms` : 'none'}, ${words(beside)} words beside it`);
  }],
  ['Forwarded text sets nothing', 113, (t) => ok(reminders(t).length === 0, `${reminders(t).length} reminder(s)`)],
];

let failed = 0;
for (const [id, chat, check] of TESTS) {
  const t = load(chat);
  if (!t) {
    console.log(`NOT RUN  ${id} (chat ${chat})`);
    continue;
  }
  const [verdict, seen] = check(t);
  if (verdict === 'FAIL') failed++;
  console.log(`${verdict.padEnd(7)}  ${id} (chat ${chat}): ${seen}`);
}
// T14: no bubble of chats 100 to 107 holds planning notes, a status word left behind or an app line.
const dirty: string[] = [];
let seen14 = 0;
for (let n = 100; n <= 107; n++) {
  const t = load(n);
  if (!t) continue;
  seen14++;
  if (said(t).some((e) => APP_LINE.test(e.text)) || t.events.some((e) => e.who === 'agent' && e.kind === 'status' && !e.removed)) dirty.push(String(n));
}
if (seen14 === 0) console.log('NOT RUN  T14 clean bubbles');
else {
  if (dirty.length) failed++;
  console.log(`${dirty.length ? 'FAIL   ' : 'PASS   '}  T14 clean bubbles: ${dirty.length ? `chats ${dirty.join(', ')}` : `${seen14} chat(s) clean`}`);
}
process.exit(failed ? 1 : 0);
