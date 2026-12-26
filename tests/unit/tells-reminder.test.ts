import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tellsDaily, tellsReminder } from '../../src/time.js';

const tz = 'Asia/Kolkata';
const now = new Date('2026-12-26T09:00:00Z'); // 2:30 pm
const at = new Date('2026-12-26T18:10:00Z'); // 11:40 pm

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
  ]) assert.ok(tellsReminder(t, 'check the oven', at, tz, now), t);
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
  ]) assert.ok(!tellsReminder(t, 'check the oven', at, tz, now), t);
});

test('RT-3: a daily reminder is told by its time and that it is daily', () => {
  const five34 = new Date('2026-12-26T12:04:00Z');
  const at531 = new Date('2026-12-26T12:01:00Z');
  for (const t of ["I set it: you'll get a stretch reminder at 5:34 every day, and the first one is in 3 minutes.", 'done, 5:34 pm daily', 'roz 5:34 pm pe yaad dilaunga']) assert.ok(tellsDaily(t, five34, tz, at531), t);
  for (const t of ['done, 5:34 pm', 'every day at 5:35 pm', 'every day it is, stretch on', 'done, 5:34 pm daily\nactually only weekdays']) assert.ok(!tellsDaily(t, five34, tz, at531), t);
});
