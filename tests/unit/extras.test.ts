import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ALL_EXTRAS, EXTRAS, extrasFrom, leftOut, watchTrial } from '../../src/extras.js';
import { agentPrompt } from '../../src/agent/agent-prompt.js';
import { handTools } from '../../src/agent/hands-tools.js';
import { choiceRows } from '../../src/choices.js';
import { waitNote } from '../../src/job-notes.js';

// The chat-feel features of Sprints 4 and 5 are off unless AGENT_EXTRAS names them (24 Dec 2026): his locked chat
// style was set on the build without them, and errands were to join that build without changing how it chats.

test('X-1: nothing is on unless named; "all" is all; a name it does not know switches nothing on and is given back', () => {
  assert.deepEqual(leftOut(extrasFrom(undefined).on), [...EXTRAS]);
  assert.deepEqual(leftOut(extrasFrom('').on), [...EXTRAS]);
  assert.deepEqual(extrasFrom('all').on, ALL_EXTRAS);
  const some = extrasFrom(' PDF, watch ,quoting');
  assert.deepEqual(leftOut(some.on), ['thread', 'else', 'welcome', 'nudge', 'receipts']);
  assert.deepEqual(some.unknown, ['quoting']);
});

test('X-2: with every extra off the prompt names no PDF, no watcher and no correction line, in all four looks, and still has errands and logins', () => {
  for (const [poke, lead] of [[false, false], [true, false], [false, true], [true, true]] as const) {
    const p = agentPrompt(poke, lead, undefined, EXTRAS);
    for (const word of ['send_pdf', 'PDF', 'watch it for him', '/watchers', '"Correction: ..."', 'never as fresh']) assert.ok(!p.includes(word), `${word} (poke ${poke}, lead ${lead})`);
    assert.match(p, /anything long he would save: send_file\. Never paste/);
    assert.match(p, /ever say something is sent, added or set before the tool's answer or a "Card result" line says so\./);
    assert.match(p, /run_errand/);
    assert.match(p, /save_login/);
    // Named: only that extra's words come back.
    assert.ok(agentPrompt(poke, lead, undefined, EXTRAS.filter((e) => e !== 'pdf')).includes('send_pdf'));
    assert.equal(agentPrompt(poke, lead, undefined, []), agentPrompt(poke, lead));
  }
});

test('X-3: with every extra off the brain has no PDF and no watcher tool, the words of the others are as before them, and errands stay', () => {
  const all = handTools(['👍']).map((t) => t.name);
  const lean = handTools(['👍'], { without: EXTRAS });
  assert.deepEqual(all.filter((n) => !lean.some((t) => t.name === n)), ['send_pdf', 'watch', 'stop_watch']);
  const ask = lean.find((t) => t.name === 'ask_choice')!;
  assert.ok(!JSON.stringify(ask).includes('Something else'));
  assert.ok(!JSON.stringify(ask).includes('likeliest'));
  assert.ok(!lean.find((t) => t.name === 'stop_job')!.description.includes('corrects'));
  assert.ok(lean.some((t) => t.name === 'run_errand') && lean.some((t) => t.name === 'save_login'));
  // One extra on: its tools are back and nothing else.
  assert.deepEqual(handTools(['👍'], { without: EXTRAS.filter((e) => e !== 'watch') }).map((t) => t.name).filter((n) => !lean.some((t) => t.name === n)), ['watch', 'stop_watch']);
});

test('X-4: without "else" a question has the brain\'s buttons alone; without "thread" the note a run gets is as before', () => {
  assert.deepEqual(choiceRows('t', ['Yes', 'No'], false).flat().map((b) => b.label), ['Yes', 'No']);
  assert.deepEqual(choiceRows('t', ['Yes', 'No']).flat().map((b) => b.label), ['Yes', 'No', 'Something else']);
  const t0 = new Date(0);
  const t1 = new Date(60_000);
  assert.ok(!waitNote([t0], t1, false).includes('corrected'));
  assert.ok(waitNote([t0], t1).includes('corrected'));
});

test('X-5: the bot itself starts with the extras off: each is switched in src/main.ts by AGENT_EXTRAS, and only "watch" also by its one-day trial', () => {
  const main = readFileSync(join('src', 'main.ts'), 'utf8');
  for (const re of [/extrasFrom\(process\.env\.AGENT_EXTRAS\)/, /welcome: extras\.welcome,/, /leftOpen: extras\.nudge,/, /const watchers = extras\.watch && /, /const receipts = extras\.receipts && /, /pdf: extras\.pdf && browser \? browserPrinter\(browser\) : undefined,/, /without: leftOut\(extras\),/, /hands\.without = leftOut\(extras\);/, /reactions: extras\.nudge,/])
    assert.match(main, re);
  assert.match(main, /const trialEnds = extras\.watch \? undefined : watchTrial\(store, clock\(\), process\.env\.AGENT_WATCH_TRIAL\);\n  if \(trialEnds\) extras\.watch = true;/);
});

test('X-6: the one-day trial of watchers: a day from the first start, a restart does not begin it anew, and 0 switches it off', () => {
  const kv = new Map<string, string>();
  const store = { getKv: (k: string) => kv.get(k), setKv: (k: string, v: string) => void kv.set(k, v) };
  const at = (h: number) => new Date(Date.UTC(2026, 11, 27, 12) + h * 3_600_000);
  assert.equal(watchTrial(store, at(0), '0'), undefined);
  assert.equal(kv.size, 0, 'switched off, no day is begun');
  assert.deepEqual(watchTrial(store, at(1), undefined), at(25));
  assert.deepEqual(watchTrial(store, at(20), undefined), at(25), 'a restart in the day keeps its end');
  assert.equal(watchTrial(store, at(25), undefined), undefined);
  assert.equal(watchTrial(store, at(400), undefined), undefined, 'and it never comes back by itself');
});

test('X-7: the second day of watchers starts only with his yes in the settings, runs 24 hours once, and leaves the record of the first alone', () => {
  const first = '2026-12-28T13:11:35.000Z';
  const kv = new Map<string, string>([['watch_trial_from', first]]);
  const store = { getKv: (k: string) => kv.get(k), setKv: (k: string, v: string) => void kv.set(k, v) };
  const at = (h: number) => new Date(Date.UTC(2026, 11, 30, 5) + h * 3_600_000);
  assert.equal(watchTrial(store, at(-1), undefined), undefined, 'without his yes the first day stays over and no second one begins');
  assert.equal(kv.size, 1);
  assert.deepEqual(watchTrial(store, at(0), '2'), at(24));
  assert.deepEqual(watchTrial(store, at(23), '2'), at(24), 'a restart in the day keeps its end');
  assert.deepEqual(watchTrial(store, at(23), undefined), at(24), 'and so does a build that comes without the setting');
  assert.equal(watchTrial(store, at(23), '0'), undefined);
  assert.equal(watchTrial(store, at(24), '2'), undefined);
  assert.equal(watchTrial(store, at(400), '2'), undefined, 'and there is no third day by itself');
  assert.equal(kv.get('watch_trial_from'), first);
});

test('X-8: a watcher and the news of his briefs are told apart where both are offered; with watchers off nothing speaks of them', () => {
  const news = (without: readonly (typeof EXTRAS)[number][]) => handTools(['👍'], { without }).find((t) => t.name === 'set_news')!.description;
  const on = EXTRAS.filter((e) => e !== 'watch');
  assert.match(news(on), /never texts him when something comes out.*that is watch\.$/);
  assert.match(news(EXTRAS), /His briefs carry news on these\.$/);
  assert.match(handTools(['👍'], { without: on }).find((t) => t.name === 'watch')!.description, /a new story on a subject.*one message and not one for every story/);
  for (const [poke, lead] of [[false, false], [true, false], [false, true], [true, true]] as const) {
    assert.match(agentPrompt(poke, lead, 'd', on), /a new story on a subject included: watch, .*\n- You text him first only for his traps, watchers and reminders\./);
    assert.match(agentPrompt(poke, lead, 'd', EXTRAS), /the moment it happens\. News for his briefs: set_news\.\n- You text him first only for his traps and reminders\./);
  }
});
