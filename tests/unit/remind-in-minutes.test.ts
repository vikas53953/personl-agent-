import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractReminders } from '../../src/reminders.js';

const TZ = 'Asia/Kolkata';
// 10:00:50 in his zone: "in 2 minutes" worked out on the clock's whole minute gives 10:02:00, only 70 s away.
const NOW = new Date('2026-12-25T04:30:50Z');
const line = (o: object) => `ok [[REMIND ${JSON.stringify(o)}]]`;

test('RIM-1: "in 2 minutes" is counted from this second, not from the whole minute', () => {
  const r = extractReminders(line({ at: '2026-12-25T10:02', in_minutes: 2, repeat: 'none', text: 'tea' }), TZ, NOW).requests;
  assert.equal(r.length, 1);
  assert.equal(r[0]!.at.getTime() - NOW.getTime(), 120_000);
});

test('RIM-2: without in_minutes the clock time stands as before', () => {
  const r = extractReminders(line({ at: '2026-12-25T10:02', repeat: 'none', text: 'tea' }), TZ, NOW).requests;
  assert.equal(r[0]!.at.toISOString(), '2026-12-25T04:32:00.000Z');
});

test('RIM-3: a span that is not a real one is left out and the clock time is used', () => {
  for (const bad of [0, -5, Number.NaN, 7 * 24 * 60 + 1, '2']) {
    const r = extractReminders(line({ at: '2026-12-25T10:02', in_minutes: bad, repeat: 'none', text: 'tea' }), TZ, NOW).requests;
    assert.equal(r[0]!.at.toISOString(), '2026-12-25T04:32:00.000Z', String(bad));
  }
});

test('RIM-4: a repeating reminder keeps its clock time, whatever span comes with it', () => {
  const r = extractReminders(line({ at: '2026-12-25T10:02', in_minutes: 2, repeat: 'daily', text: 'tea' }), TZ, NOW).requests;
  assert.equal(r[0]!.at.toISOString(), '2026-12-25T04:32:00.000Z');
});

test('RIM-5: the span alone, with no usable clock time, still sets it', () => {
  const r = extractReminders(line({ in_minutes: 30, repeat: 'none', text: 'tea' }), TZ, NOW).requests;
  assert.equal(r[0]!.at.getTime() - NOW.getTime(), 30 * 60_000);
});
