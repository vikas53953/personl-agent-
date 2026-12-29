import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../../src/store.js';
import { linesToForget, recall, recallKept, recallNote, recallWithAfter, searchTerms, secretAbout, secretOn, stem } from '../../src/recall.js';
import { extractMemory, memoryNote } from '../../src/memory.js';

const at = (n: number) => new Date(Date.UTC(2026, 11, 1, 10, n));
function diary(lines: (string | { text: string; tainted?: boolean; role?: 'user' | 'assistant' })[]): Store {
  const store = new Store(':memory:');
  lines.forEach((l, i) => {
    const x = typeof l === 'string' ? { text: l } : l;
    store.addMessage('telegram', { role: x.role ?? 'user', text: x.text, ...(x.tainted ? { tainted: true } : {}) }, at(i));
  });
  return store;
}

test('RC-1: search words lose the filler and are stemmed, so "landing" meets "lands"', () => {
  assert.deepEqual(searchTerms(['when is the cousin landing?']), ['cousin', 'land']);
  assert.deepEqual(['quitting', 'quit', 'moving', 'move', 'married', 'marry', 'glass'].map(stem), ['quit', 'quit', 'mov', 'mov', 'marr', 'marr', 'glas']);
  assert.equal(stem('Lands'), 'land');
  assert.equal(stem('24,180'.replace(',', '')), '24180');
  assert.deepEqual(searchTerms(['kya tha', 'the of']), []);
});

test('RC-2: a passing remark far back in the chat is found by other words than his question used', () => {
  const store = diary(['hey', 'the plumber quoted 4,500 for the geyser. feels like a lot?', ...Array.from({ length: 60 }, (_, i) => `filler ${i}`), 'what did the plumber quote?']);
  const found = recall(store, ['plumber quote geyser'], store.lastMessageId());
  assert.equal(found.length, 1);
  assert.match(found[0]!.text, /4,500/);
  assert.match(recallNote(found, 'Asia/Kolkata'), /1 Dec 2026.*4,500/);
});

test('RC-3: only his own typed lines: no answer of the agent, no forwarded or outside text, no command', () => {
  const store = diary([
    { text: 'the airtel guy said saturday', role: 'assistant' },
    { text: 'forwarded: airtel offer, pay now', tainted: true },
    '/memory airtel',
    'the airtel guy is coming saturday between 10 and 12',
  ]);
  const found = recall(store, ['airtel']);
  assert.deepEqual(found.map((f) => f.text), ['the airtel guy is coming saturday between 10 and 12']);
});

test('RC-4: the line with more of the words comes first in rank; at most 10 come back, shown oldest first', () => {
  const store = diary([...Array.from({ length: 12 }, (_, i) => `umbrella note ${i}`), 'left my umbrella in the cab again. third one this year']);
  const found = recall(store, ['umbrella cab lost']);
  assert.equal(found.length, 10);
  assert.ok(found.some((f) => /third one/.test(f.text)), 'the best line was cut');
  assert.ok(found.every((f, i) => i === 0 || found[i - 1]!.id < f.id));
});

test('RC-5: nothing found says so, and tells the model not to make it up', () => {
  assert.match(recallNote([], 'Asia/Kolkata'), /never make up/);
  assert.deepEqual(recall(diary(['hello']), ['wedding date sister']), []);
});

test('RC-6: a put-away fact leaves the notes and the diary; bringing it back returns both; erasing deletes the lines', () => {
  const store = diary(['i am thinking of quitting and joining a startup in pune', { text: 'bold. what does the startup do', role: 'assistant' }, 'ok', 'forget that']);
  store.addFact('Thinking of quitting to join a startup in Pune.', at(1), 'i am thinking of quitting and joining a startup in pune');
  const f = store.facts()[0]!;
  assert.equal(store.hideLinesOf(f.id, f.said), 1);
  store.putAwayFact(f.id, at(5));
  assert.deepEqual(store.facts(), []);
  assert.equal(store.awayFacts().length, 1);
  assert.deepEqual(recall(store, ['quitting startup pune']), []);
  assert.ok(!store.recentMessages(20).some((t) => /pune|startup/.test(t.text)), 'the put-away line is still in the chat the model is shown');
  assert.match(memoryNote(store.facts(), 'Asia/Kolkata', store.awayFacts()), /A1\. Thinking of quitting/);

  store.restoreFact(f.id);
  store.showLinesOf(f.id);
  assert.equal(store.facts().length, 1);
  assert.equal(recall(store, ['quitting startup pune']).length, 1);

  store.hideLinesOf(f.id, f.said);
  store.putAwayFact(f.id, at(6));
  assert.equal(store.eraseLinesOf(f.id), 2);
  store.deleteFact(f.id);
  assert.deepEqual(store.awayFacts(), []);
  assert.deepEqual(recall(store, ['quitting startup pune']), []);
});

test('RC-7: the lines for a put-away fact are read: back, erase, and a muddled one is refused', () => {
  const away = [{ id: 7, fact: 'A.', learnedAt: at(0) }, { id: 9, fact: 'B.', learnedAt: at(0) }];
  const m = extractMemory('[[FORGET {"away":2,"back":true}]] [[FORGET {"away":1,"erase":true}]] [[FORGET {"away":1,"back":true,"erase":true}]] [[FORGET {"away":5,"back":true}]]', [], away);
  assert.deepEqual(m.restore.map((f) => f.id), [9]);
  assert.deepEqual(m.erase.map((f) => f.id), [7]);
  assert.equal(m.rejected, 2);
  assert.deepEqual(m.forget, []);
});

test('RC-8: an old database file gets the new columns and keeps its facts', () => {
  const store = new Store(':memory:');
  store.addFact('Lives in Pune.', at(0));
  assert.equal(store.facts().length, 1);
  assert.deepEqual(store.awayFacts(), []);
  assert.equal(store.lastMessageId(), 0);
});

test('RC-9: "forget that" about something in no note: his line is found by his words, put away, and can come back', () => {
  const store = diary(['hey', 'between us, i am thinking of quitting and joining a startup in pune', { text: 'bold move', role: 'assistant' }, 'i had pune misal today', 'forget that']);
  const m = extractMemory('[[FORGET {"lines":"quitting startup pune"}]]', [], []);
  assert.deepEqual(m.hide, ['quitting startup pune']);
  const found = linesToForget(store, m.hide[0]!);
  assert.deepEqual(found.map((l) => l.text), ['between us, i am thinking of quitting and joining a startup in pune']);
  const id = store.addAwayFact(found[0]!.text, at(9), found[0]!.text);
  store.hideLine(id, found[0]!.id);
  assert.deepEqual(recall(store, ['quitting startup']), []);
  assert.equal(recall(store, ['pune']).length, 1, 'the other line about Pune must stay');
  assert.equal(store.awayFacts().length, 1);
  store.restoreFact(id);
  store.showLinesOf(id);
  assert.equal(recall(store, ['quitting startup']).length, 1);
  assert.deepEqual(linesToForget(store, 'the of'), []);
});

// 27 Dec 2026, real Telegram: a look-up about dinner brought his next two lines along and stopped one line before the correction. It
// stayed in the chat as looked up, so the next question was answered with the old number and nothing was looked up.
const MIN = 60_000;
function told(lines: [string, number][]): Store {
  const s = new Store(':memory:');
  for (const [text, min] of lines) s.addMessage('telegram', { role: 'user', text }, new Date(Date.parse('2026-12-26T14:10:00Z') + min * MIN));
  return s;
}
const DINNER: [string, number][] = [
  ['tried that new biryani place, 7 on 10', 0],
  ['old colleague Ritika moved to zscaler', 5],
  ['the plumber quoted 4,500 for the geyser', 9],
  ['wrong, it was 5,400', 9.07],
  ['good night', 60],
];

test('THEN-1: a line that comes along with a found one brings the correction sent right after it', () => {
  const found = recallWithAfter(told(DINNER), ['biryani']);
  assert.deepEqual(found.map((l) => l.text), DINNER.slice(0, 4).map((l) => l[0]));
  assert.deepEqual(found.map((l) => l.beside === undefined), [true, false, false, false]);
  const note = recallNote(found, 'Asia/Kolkata');
  assert.match(note, /pm: "tried that/);
  assert.match(note, /pm, then: "the plumber quoted 4,500/);
});

test('THEN-2: what stays in the chat never holds the old number alone', () => {
  assert.match(recallKept(recallWithAfter(told(DINNER), ['biryani'])), /^"tried that new biryani place, 7 on 10", then "old colleague Ritika moved to zscaler", then "the plumber quoted 4,500 for the geyser", then "wrong, it was 5,400" \(what/);
  assert.match(recallKept(recallWithAfter(told(DINNER), ['plumber'])), /^"the plumber quoted 4,500 for the geyser", then "wrong, it was 5,400", then "good night" \(what stands after/);
  // All of it within a minute or two: the number stays, and so does what took it back, in two words too.
  const quick = told([...DINNER.slice(0, 3).map(([t], i): [string, number] => [t, i]), ['no, 5,400', 2.1]]);
  assert.match(recallKept(recallWithAfter(quick, ['biryani'])), /4,500 for the geyser", then "no, 5,400"/);
});

test('THEN-3: the run ends at a pause, and after six lines at most', () => {
  const many = Array.from({ length: 12 }, (_, i): [string, number] => [`line about thing ${i}`, 1 + i]);
  assert.equal(recallWithAfter(told([['the dentist is on friday', 0], ...many]), ['dentist']).length, 7);
  const slow = many.map(([t], i): [string, number] => [t, 10 * (i + 1)]);
  assert.equal(recallWithAfter(told([['the dentist is on friday', 0], ...slow]), ['dentist']).length, 3);
});

test('THEN-4: a correction a day later is found by itself, after the old line', () => {
  const s = told([['the plumber quoted 4,500 for the geyser', 0], ...Array.from({ length: 30 }, (_, i): [string, number] => [`filler number ${i}`, 10 + i]), ['that plumber quote is wrong, it is 5,400', 1500]]);
  const kept = recallKept(recallWithAfter(s, ['plumber geyser']));
  assert.ok(kept.indexOf('4,500') < kept.indexOf('5,400') && kept.includes('5,400'), kept);
});

// The checker, 27 Dec 2026: with two found lines close together the correction hung on the first one, and could be dropped with it.
const dinnerAt = (...min: number[]): Store => told(DINNER.slice(0, 4).map(([t], i): [string, number] => [t, min[i]!]));
const FIXED = /"the plumber quoted 4,500 for the geyser", then "wrong, it was 5,400"/;

test('THEN-5: a correction stands with the nearest found line before it, whatever the pauses', () => {
  for (const s of [dinnerAt(0, 0.5, 1, 1.5), dinnerAt(0, 1, 4.5, 7), dinnerAt(0, 1, 4.5, 60)]) assert.match(recallKept(recallWithAfter(s, ['biryani', 'plumber geyser'])), FIXED);
});

test('THEN-6: nor is it dropped when only the last found lines stay', () => {
  const s = told([...DINNER.slice(0, 1), ['the plumber quoted 4,500 for the geyser', 1], ['wrong, it was 5,400', 2], ...[100, 200, 300].map((m): [string, number] => [`plumber came for visit ${m}`, m])]);
  const kept = recallKept(recallWithAfter(s, ['biryani', 'plumber']));
  assert.doesNotMatch(kept, /biryani/);
  assert.match(kept, FIXED);
});

test('THEN-7: a short correction that was found itself stands with what it corrects', () => {
  const s = told([['the plumber quoted 4,500 for the geyser', 0], ['geyser 5,400', 1]]);
  assert.match(recallKept(recallWithAfter(s, ['geyser'])), /4,500 for the geyser", then "geyser 5,400"/);
});

test('THEN-8: a correction two lines later stays beside the old value after a pause too', () => {
  const ok = told([['the plumber quoted 4,500 for the geyser', 0], ['ok', 10], ['wrong, it was 5,400', 20]]);
  assert.match(recallKept(recallWithAfter(ok, ['plumber'])), FIXED);
  const hmm = told([['the plumber quoted 4,500 for the geyser', 0], ['hmm wait', 1], ['no it is 5,400', 9]]);
  assert.match(recallKept(recallWithAfter(hmm, ['plumber'])), /4,500 for the geyser", then "hmm wait", then "no it is 5,400"/);
});

const WIFI = 'the wifi password at the bakery is literally "bun4567", who does that';
test('SEC-1: a line with a password: the note says what it was about, never the password, and not "he has not told you" (chat 60)', () => {
  const s = diary([WIFI, 'the plumber quoted 4,500 for the geyser', 'which place had that silly wifi password?']);
  const q = ['wifi password place'];
  const found = recallWithAfter(s, q, s.lastMessageId());
  assert.equal(found.length, 0);
  const about = secretOn(s, q, s.lastMessageId());
  assert.deepEqual(about, ['the wifi password at the bakery']);
  const note = recallNote(found, 'Asia/Kolkata', about);
  assert.match(note, /at the bakery/);
  assert.doesNotMatch(note, /he has not told you|bun4567|literally/);
});

test('SEC-2: what a line is about is told only when it is plain where the value begins', () => {
  assert.equal(secretAbout('my locker pin is 4321'), 'my locker pin');
  assert.equal(secretAbout('gym wifi password: bun4567.'), 'gym wifi password');
  assert.equal(secretAbout('bakery ka wifi password hai "bun 4567"'), 'bakery ka wifi password');
  for (const no of [
    'the password sunshine is what the bakery uses',
    'sunshine password is for the bakery wifi',
    'sunshine is the wifi password at the bakery',
    'wifi password sunshine at the bakery',
    'wifi password at the bakery, sunshine',
    '4321 pin is old',
    'my "sunshine" password is dead',
    'account 1234567890 is the one',
    'set my netflix password to sunshine, is that weak?',
    'changed the wifi password from sunshine, it was old',
    'reset the password to sunshine was easy',
    'the password at the bakery, sunshine, is weird',
    'i put sunshine as my wifi password is that bad',
    'sunshine as the wifi password at home is dumb',
    'use sunshine for the wifi password: works',
    'sunshine my old password is still working',
    'pin of my card four three two one is old',
    'sunshine as the wifi password at home is 5 years old',
    'sunshine as the wifi password at home is "great"',
    'gym wifi password: sunshine',
    'the wifi password at the bakery is sunshine',
  ])
    assert.equal(secretAbout(no), undefined, no);
});

test('SEC-3: lines that were found still stand under it, and a line that cannot be cut is only said to be there', () => {
  const s = diary(['wifi password sunshine at the bakery', 'the bakery wifi is so slow today']);
  const q = ['bakery wifi'];
  const note = recallNote(recallWithAfter(s, q), 'Asia/Kolkata', secretOn(s, q));
  assert.match(note, /^He also wrote a line that fits these words[\s\S]*Lines he wrote himself[\s\S]*so slow today/);
  assert.doesNotMatch(note, /sunshine/);
});

test('SEC-4: no such note for another matter, one shared word, a line of the agent, or a line he had put away', () => {
  const s = diary([WIFI, { text: 'your bank pin is 4321', role: 'assistant' }]);
  assert.deepEqual(secretOn(s, ['plumber quote']), []);
  assert.deepEqual(secretOn(s, ['bakery opening hours']), []);
  assert.deepEqual(secretOn(s, ['bank pin']), []);
  const id = linesToForget(s, 'bakery wifi password').map((l) => l.id);
  assert.equal(id.length, 1);
  s.addFact('The wifi password at the bakery.', at(5));
  s.hideLine(s.facts()[0]!.id, id[0]!);
  assert.deepEqual(secretOn(s, ['bakery wifi password']), []);
});
