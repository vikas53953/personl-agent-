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
