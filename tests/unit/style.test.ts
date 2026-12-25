import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentBrain } from '../../src/agent/agent-brain.js';
import { agentPrompt, chatStyle, STYLE_D } from '../../src/agent/agent-prompt.js';
import { CHATS } from '../golden/chats.js';
import { leadReaction, leadSettled, withoutNotes } from '../../src/feel.js';

// The chat style he picked on 24 Dec ("D. Hinglish yaar") is off unless asked for: without it the prompt is the live one.

test('ST-1 without the style the prompt is word for word what it was', () => {
  for (const poke of [false, true])
    for (const lead of [false, true]) {
      assert.equal(agentPrompt(poke, lead, undefined), agentPrompt(poke, lead));
      assert.ok(!agentPrompt(poke, lead).includes('How the two of you talk'));
    }
});

test('ST-2 with the style its lines stand after his own persona and before the workings, once', () => {
  const p = agentPrompt(true, true, 'd');
  const at = p.indexOf(STYLE_D);
  assert.ok(at > 0);
  assert.equal(p.indexOf(STYLE_D, at + 1), -1);
  assert.ok(at > p.indexOf('Push back'));
  assert.ok(at < p.indexOf('What you can do'));
  assert.equal(p.replace(`\n\n${STYLE_D}`, ''), agentPrompt(true, true));
});

test('ST-3 only "d" turns it on', () => {
  assert.equal(chatStyle('d'), 'd');
  assert.equal(chatStyle(' D '), 'd');
  assert.equal(chatStyle(undefined), undefined);
  assert.equal(chatStyle(''), undefined);
  assert.equal(chatStyle('1'), undefined);
});

test('ST-4 the style holds none of the locked test messages', () => {
  const low = STYLE_D.toLowerCase();
  for (const c of CHATS.filter((x) => x.n >= 100 && x.n <= 113))
    for (const line of c.send) {
      if (line.startsWith('@')) continue;
      assert.ok(!low.includes(line.toLowerCase()), `test message in the style: ${line}`);
    }
});

test('ST-5 the dot line is asked for only with the switch, and only where the reaction is the first line', () => {
  assert.equal(agentPrompt(true, true, undefined, [], false), agentPrompt(true, true));
  assert.ok(agentPrompt(true, true, undefined, [], true).includes('a single dot instead'));
  assert.equal(agentPrompt(true, false, undefined, [], true), agentPrompt(true, false));
});

test('ST-6 a dot alone on the first line is the reaction line: never sent, no tap', () => {
  assert.deepEqual(leadReaction('.\nhey, what is up', true), { emoji: '', rest: 'hey, what is up' });
  assert.deepEqual(leadReaction('.', true), { emoji: '', rest: '' });
  assert.equal(leadReaction('.', false), undefined, 'not ended yet');
  // A thought written before the dot line is dropped, as before an emoji line.
  assert.deepEqual(leadReaction("It's Christmas, so a short hello fits.\n.\nkya scene hai", true), { emoji: '', rest: 'kya scene hai', dropped: "It's Christmas, so a short hello fits." });
  // Words that only end in a dot, or start with one, are words.
  assert.equal(leadReaction('ok.\nfine', true), undefined);
  assert.equal(leadReaction('...\nfine', true), undefined);
  assert.equal(leadSettled('.\nhey'), false);
});

test('ST-7 its own notes are taken out wherever they stand, and never shown while the reply is being written', () => {
  const T = 'hey, kya scene\n<mynote>he writes English, keep it English</mynote>\nwhat are you up to';
  assert.equal(withoutNotes(T, true), 'hey, kya scene\nwhat are you up to');
  assert.equal(withoutNotes('<mynote>no tap fits\nshort hello</mynote>\n.\nhey', true), '.\nhey');
  assert.equal(withoutNotes('one <mynote>x</mynote>\ntwo', true), 'one\ntwo', 'the bubbles stay apart');
  assert.equal(withoutNotes('one\n<mynote>\nnever closed\ntwo', true).trim(), 'one', 'a note never closed takes the rest with it');
  assert.equal(withoutNotes('<mynote>\nYes he said ok, but to the news.\nNO', true), '', 'and can never turn a NO into a YES');
  assert.equal(withoutNotes('done <mynote>x</mynote> 7pm', true), 'done 7pm');
  assert.equal(withoutNotes('< mynote >a<mynote>b</mynote>c</mynote >hey', true), 'hey');
  assert.equal(withoutNotes('a < b and <b>bold</b>', true), 'a < b and <b>bold</b>');
  // Every step of the writing: nothing of the note, or of a tag half written, is ever shown.
  for (let i = 1; i <= T.length; i++) assert.ok(!/my|note|keep it|<|>/.test(withoutNotes(T.slice(0, i), false)), T.slice(0, i));
  // Asking for notes in the reply made the model decline every message (25 Dec). They are still taken out should one come.
  assert.ok(!/<mynote>|your own workings/i.test(agentPrompt(true, true, undefined, [], true)));
  assert.ok(!agentPrompt(true, true).includes('<mynote>'));
});

test('ST-8 (run 33) the dot is asked for by default, but never in a message it writes on its own: an errand\'s end began with ". "', () => {
  const b = new AgentBrain(undefined, 'low', process.execPath);
  try {
    b.poke = true;
    b.lead = true;
    assert.equal(b.leadDot, true);
    const a = b.textArgs();
    assert.equal(a[a.indexOf('--system-prompt') + 1], agentPrompt(true, true));
    assert.ok(!agentPrompt(true, true).includes('a single dot instead'));
  } finally {
    b.close();
  }
});
