import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tellsReminder, type TellWhat } from '../../src/time.js';

const tz = 'Asia/Kolkata';
const now = new Date('2026-12-26T09:00:00Z'); // 2:30 pm
const at = new Date('2026-12-26T18:10:00Z'); // 11:40 pm

const plan = (text: string, when: Date, repeat: TellWhat['repeat'] = 'none'): TellWhat => ({ text, at: when, repeat });
const oven = (t: string): boolean => tellsReminder(t, plan('check the oven', at), tz, now);

test('RT-1: a line that names the reminder and its right time is enough, whatever the other lines are about', () => {
  for (const t of [
    "oven at 11:40 pm, done\nbtc is at $61.25k, up since 9:15 am",
    'oven at 11:40 pm, done\nrbi meets 5 feb at 10 am',
    'rbi cut to 6.00% on 5 dec\nI\'ll remind you at 11:40 pm',
    'done, 11:40 pm for the oven',
    "11:40 pm it is\nbtc's basically flat, around $49k. CoinGlass has it up 0.6% in 24h, CoinCodex has it down 1.35% (as of 11:30 am IST)\nit couldn't get back above $50k after christmas, so i wouldn't call it up",
    'moved to 11:40 pm\nbtc is at $61.25k, up since 9:15 am',
    'done, 11:40 pm. that oven better survive till then\nrepo is at 6.00% as of 4 Dec',
    'pushed it to 11:40 pm\nrbi meets 5 feb at 10 am',
    '11:40 pm\nno rate change since 4 dec',
    "oven at 11:40, done\nrepo's at 6.00% after a 50 bps hike at the december policy, around 4 dec per taxguru and angel one. couldn't confirm it on rbi's own site\nthat's 75 bps of hikes since october, so loans are going to cost more",
    'oven at 11:40 pm, done\nit pushed above $50k on 25 dec',
    'oven at 11:40 pm, done\nit was at $48.9k at 9:15 am',
    "oven at 11:40 pm, done\nthis friday's a holiday, so markets are shut",
    '11:40 pm\nno big moves in btc on 24 dec either',
    'theek hai, 11:40 pm kar diya\nbtc $61k pe hai',
    "oven at 11:40 pm, set.\ncouldn't find a second source for the rate",
  ]) assert.ok(oven(t), t);
});

test('RT-2: wrong, denied or taken back: the app still says it', () => {
  for (const t of [
    'oven at 11:30 pm, done',
    'btc is at $61.25k, up since 9:15 am',
    'oven at 11:40 pm, done\nactually make it 11:50 pm',
    "oven at 11:40 pm, done\nsorry, couldn't set the reminder",
    'oven at 11:40 pm, done\nthat is for 5 feb',
    "oven at 11:40 pm, done\nwait, that's friday",
    'oven at 11:40 pm, done\nno, friday',
    '11:40 pm\nsorry, i meant 27 dec',
    'oven at 11:40 pm, done\nthe oven one goes at 10 am',
    'oven tomorrow at 11:40 pm, done',
    'the match starts at 11:40 pm',
    'india play england at 11:40 pm',
    'btc was $61k as of 11:40 pm',
  ]) assert.ok(!oven(t), t);
});

/** Lines about something else, with times, days, figures and a "no" of their own (the first twenty are the checker's). */
const BESIDE = [
  "repo's at 6.00%, rbi hiked it 50 bps on 4 dec",
  "that's 75 bps of hikes since october",
  "that's the second hike since october",
  "it was announced at 10 am on 4 dec",
  "next meeting is 3 to 5 feb",
  "that was on friday",
  "it's the first hike since 2022",
  "it opens again on monday at 9:15 am",
  "india won by 6 wickets, play ended at 5:10 pm",
  "they play again on tuesday",
  "it starts at 7:30 pm tomorrow",
  "this came out on 24 dec",
  "btc's near $49k as of 5:15 pm",
  "no change expected before february",
  "not much else today",
  "couldn't find anything newer than 4 dec",
  "actually the vote was 5-1",
  "it'll rain till 9 pm, then clear",
  "temps drop to 7 by 6 am",
  "which means your EMI goes up from january",
  "no news today",
  "rbi meets 5 feb at 10 am",
  "sorry, no scores yet",
  "wait till the 10 am release",
  "the next match is on sunday",
  "markets are shut on friday",
  "it closed at 3:30 pm",
  "that's a 2 year high",
  "flights are late by 40 min",
  "tomorrow looks dry",
  "sunday will be hotter",
  "it's due out at 8 pm",
  "they said so at 9 am",
  "not confirmed by rbi yet",
  "it doubled since march",
  "done deal for spain, they won 2-1",
  "never been this high",
  "the budget is on 1 feb",
  "trains run again from 6 am",
  "i'd wait for monday",
];

const RIGHT: [string, TellWhat, string[]][] = [
  ['today', plan('check the oven', at), ['oven at 11:40, done', 'oven at 11:40 pm, done', '11:40 pm it is', 'set for 11:40 tonight', "i'll ping you at 11:40 to check the oven", 'oven check, 11:40pm', '11:40 pm: oven', 'oven at 11:40, no worries', 'moved it from 10 pm to 11:40 pm']],
  ['tomorrow', plan('call the bank', new Date('2026-12-27T03:30:00Z')), ['done, 9am tomorrow', "bank's set for tomorrow at 9:00 am", "i'll remind you at 9 am on sunday to call the bank", 'kal 9 baje subah bank, done']],
  ['another day', plan('pay the painter', new Date('2027-01-05T11:30:00Z')), ['painter on 5 jan at 5 pm, done', 'set for tuesday 5 jan, 5:00 pm']],
  ['daily', plan('stretch', new Date('2026-12-26T12:04:00Z'), 'daily'), ["I set it: you'll get a stretch reminder at 5:34 pm every day, and the first one is in 3 minutes.", 'done, 5:34 pm daily']],
  ['weekly', plan('review the firewall rules', new Date('2026-12-28T02:30:00Z'), 'weekly'), ['done, every monday at 8 am', 'firewall review, mondays 8:00 am']],
];

test('RT-3: one right sentence tells the reminder, whatever stands beside it, before or after', () => {
  const twice: string[] = [];
  for (const [, r, tells] of RIGHT)
    for (const t of tells) {
      if (!tellsReminder(t, r, tz, now)) twice.push(t);
      for (const o of BESIDE) for (const x of [`${t}\n${o}`, `${o}\n${t}`]) if (!tellsReminder(x, r, tz, now)) twice.push(x);
    }
  assert.deepEqual(twice, []);
});

test('RT-4: a wrong time, day or repeat, a question, a correction: the app\'s line comes', () => {
  const [today, tomorrow, , daily, weekly] = RIGHT.map((x) => x[1]) as [TellWhat, TellWhat, TellWhat, TellWhat, TellWhat];
  const wrong: [TellWhat, string][] = [
    ...['oven at 11:40 am, done', 'oven tomorrow 11:40 pm', 'should i set it for 11:40 pm?', 'oven every day at 11:40 pm', "couldn't set the oven one for 11:40 pm"].map((t): [TellWhat, string] => [today, t]),
    ...["that's for friday", "wait, that's tomorrow", 'actually 11:55 pm', "it's for sunday though", "it's 11:55 pm now", 'oven moved to 9 pm', "sorry, couldn't set it", 'no, friday', 'or did you mean 11:40 am', "the reminder didn't go through", 'make it 11:55 pm', 'oven one is on monday'].map((t): [TellWhat, string] => [today, `oven at 11:40 pm, done\n${t}`]),
    ...['done, 9am', 'done, 9am on monday', 'done, 9pm tomorrow', 'bank tomorrow, done'].map((t): [TellWhat, string] => [tomorrow, t]),
    ...['done, 5:34 pm', 'every day at 5:35 pm', 'every day it is, stretch on', 'done, 5:34 pm daily\nactually only weekdays'].map((t): [TellWhat, string] => [daily, t]),
    ...['done, monday at 8 am', 'every tuesday at 8 am', 'every week at 8 am'].map((t): [TellWhat, string] => [weekly, t]),
  ];
  assert.deepEqual(wrong.filter(([r, t]) => tellsReminder(t, r, tz, now)).map(([, t]) => t), []);
});

test('RT-5: two at once, each by itself', () => {
  const tea = plan('make tea', new Date('2026-12-26T09:10:00Z'));
  const dinner = plan('dinner', new Date('2026-12-26T15:30:00Z'));
  const both = (t: string): [boolean, boolean] => [tellsReminder(t, tea, tz, now, [dinner]), tellsReminder(t, dinner, tz, now, [tea])];
  assert.deepEqual(both('tea at 2:40 pm and dinner at 9 pm, done'), [true, true]);
  assert.deepEqual(both('tea at 2:40 pm\ndinner at 9 pm\nrbi meets 5 feb at 10 am'), [true, true]);
  assert.deepEqual(both('tea in 10 minutes, dinner at 9 pm'), [false, true]);
  assert.deepEqual(both('both set, 2:40 pm and 9 pm'), [false, false]);
  assert.deepEqual(both('tea at 2:40 pm, dinner at 8 pm'), [true, false]);
});

// 26 Dec, PC play of c81ae6a (chats 180, 183): he had written am or pm himself, the reply gave the bare hour, and the time came twice.
test('RT-6: what he wrote himself need not be said back', () => {
  const early = new Date('2026-12-26T03:20:00Z'); // 8:50 am: 11:55 pm is more than 12 hours away
  const oven = plan('check the oven', new Date('2026-12-26T18:25:00Z'));
  const said = 'move the oven one to 11:55 pm, and is btc up today?';
  const btc = "btc's basically flat, around $49k this morning (Coinbase), down about 1% in 24h";
  for (const t of ['11:55 it is', `11:55 it is\n${btc}`, 'oven moved to 11:55', 'done, 11:55'] ) {
    assert.equal(tellsReminder(t, oven, tz, early, [], said), true, t);
    for (const s of ['', 'move the oven one to 11:55', 'move it to 11:55 pm, or 11:55 am?', 'move the oven one to 11:55 am']) assert.equal(tellsReminder(t, oven, tz, early, [], s), false, `${t} after "${s}"`);
  }
  for (const t of ['11:45 it is', '11:55 in the morning it is', '11:55 it is\nthat\'s for friday', '11:55 it is\nactually 11:30']) assert.equal(tellsReminder(t, oven, tz, early, [], said), false, t);

  const tea = plan('make tea', new Date('2026-12-26T04:41:00Z'));
  const dinner = plan('dinner', new Date('2026-12-26T15:30:00Z'));
  const two = 'remind me in 10 minutes to make tea and at 9 pm about dinner';
  assert.equal(tellsReminder('done, tea at 10:11 and dinner at 9', dinner, tz, early, [tea], two), true);
  assert.equal(tellsReminder('done, tea at 10:11 and dinner at 9', tea, tz, early, [dinner], two), true);
  assert.equal(tellsReminder('done, tea at 10:11 and dinner at 9 people', dinner, tz, early, [tea], two), false);
  assert.equal(tellsReminder('done, tea at 10:11 and dinner at 8', dinner, tz, early, [tea], two), false);

  const weekly = plan('review the firewall rules', new Date('2026-12-28T02:30:00Z'), 'weekly');
  const every = 'every monday at 8 am remind me to review the firewall rules';
  for (const t of ['done, starts this monday at 8', 'starting monday at 8', 'first one is monday at 8:00']) assert.equal(tellsReminder(t, weekly, tz, early, [], every), true, t);
  assert.equal(tellsReminder('done, starts this monday at 8', weekly, tz, early, [], 'monday at 8 am remind me to review the firewall rules'), false);
  for (const t of ['done, monday at 8', 'done, starts this tuesday at 8', 'done, starts at 8']) assert.equal(tellsReminder(t, weekly, tz, early, [], every), false, t);
  const daily = plan('stretch', new Date('2026-12-26T15:30:00Z'), 'daily');
  assert.equal(tellsReminder('done, starting tonight at 9', daily, tz, early, [], 'remind me every day at 9 pm to stretch'), true);
  assert.equal(tellsReminder('done, starting tonight', daily, tz, early, [], 'remind me every day at 9 pm to stretch'), false);
  const bank = plan('call the bank', new Date('2026-12-27T03:30:00Z'));
  assert.equal(tellsReminder('done, 9 it is', bank, tz, early, [], 'remind me tomorrow at 9 am to call the bank'), false);
  assert.equal(tellsReminder('done, tomorrow at 9', bank, tz, early, [], 'remind me tomorrow at 9 am to call the bank'), true);
});

test('RT-9 (29 Dec, a test chat): "first one on the 4th" is the day of the reminder, with no month beside it', () => {
  const early = new Date('2026-12-29T04:31:00Z');
  const said = 'every monday at 8 am remind me to review the firewall rules';
  const weekly = plan('review the firewall rules', new Date('2027-01-04T02:30:00Z'), 'weekly');
  for (const t of ['done, mondays 8am, first one on the 4th', 'done, mondays 8am from the 4th', 'done, every monday at 8am. first one on the 4th, no excuses', 'every monday 8am, starting the 4th'])
    assert.equal(tellsReminder(t, weekly, tz, early, [], said), true, t);
  for (const t of ['done, mondays 8am, first one on the 11th', 'done, mondays 9am, first one on the 4th', 'done, on the 4th at 8am'])
    assert.equal(tellsReminder(t, weekly, tz, early, [], 'remind me at 8 am to review the firewall rules'), false, t);
  const once = plan('call the bank', new Date('2027-01-04T02:30:00Z'));
  assert.equal(tellsReminder('done, 8am on the 4th', once, tz, early), true);
  assert.equal(tellsReminder('done, 8am on the 5th', once, tz, early), false);
  assert.equal(tellsReminder('done, 8am. your 4th reminder', once, tz, early), false, 'a count is no day');
  assert.equal(tellsReminder('done, 8am on the 4th', plan('call the bank', new Date('2027-02-04T02:30:00Z')), tz, early), false, 'the next 4th is in january');
  assert.equal(tellsReminder('bank is set for the 4th at 8am\nbank moved to the 6th', once, tz, early), false);
});

test('RT-10 (29 Dec, a test chat): two reminders in one line, one of them without am or pm', () => {
  const early = new Date('2026-12-29T04:31:00Z');
  const said = 'remind me in 10 minutes to make tea and at 9 pm about dinner';
  const tea = plan('make tea', new Date('2026-12-29T04:41:00Z'));
  const dinner = plan('dinner', new Date('2026-12-29T15:30:00Z'));
  for (const t of ['done, tea at 10:11, dinner at 9 tonight', 'done, tea at 10:11 and dinner at 9 tonight', 'both set: dinner at 9, tea at 10:11', 'tea at 10:11 am, dinner at 9 in the evening', 'done, tea in 10 minutes at 10:11, and dinner at 9']) {
    assert.equal(tellsReminder(t, tea, tz, early, [dinner], said), true, `tea: ${t}`);
    assert.equal(tellsReminder(t, dinner, tz, early, [tea], said), true, `dinner: ${t}`);
  }
  assert.equal(tellsReminder('done, tea at 10:21, dinner at 9 tonight', tea, tz, early, [dinner], said), false);
  assert.equal(tellsReminder('done, tea at 10:11, dinner at 8 tonight', dinner, tz, early, [tea], said), false);
  assert.equal(tellsReminder('done, dinner at 10:11, tea at 9 tonight', tea, tz, early, [dinner], said), false);
});
