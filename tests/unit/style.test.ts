import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentBrain, renderForAgent } from '../../src/agent/agent-brain.js';
import { agentPrompt, CALLBACK_FROM, CALLBACK_TO, chatStyle, STYLE_D } from '../../src/agent/agent-prompt.js';
import { CHATS } from '../golden/chats.js';
import { leadReaction, leadSettled, withoutNotes } from '../../src/feel.js';

// The chat style he picked on 24 Dec ("D. Hinglish yaar") is on since 28 Dec; AGENT_STYLE=0 is the way back to the prompt without it.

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
  assert.equal(p.replace(`\n\n${STYLE_D}`, '').replace(CALLBACK_TO, CALLBACK_FROM), agentPrompt(true, true));
});

test('ST-3 style D is on unless the settings say 0', () => {
  assert.equal(chatStyle('0'), undefined);
  assert.equal(chatStyle(' 0 '), undefined);
  for (const on of [undefined, '', 'd', ' D ', '1']) assert.equal(chatStyle(on), 'd', String(on));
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
  // No prompt asks it to write its own workings out: Opus may refuse the whole run for that (reasoning_extraction).
  for (const dot of [true, false]) for (const style of ['d', undefined]) assert.ok(!/mynote|workings/i.test(agentPrompt(true, true, style, [], dot)));
});

test('ST-8 (run 33) the dot is asked for by default, but never in a message it writes on its own: an errand\'s end began with ". "', () => {
  const b = new AgentBrain(undefined, 'low', process.execPath);
  try {
    b.poke = true;
    b.lead = true;
    assert.equal(b.leadDot, true);
    const a = b.textArgs();
    assert.equal(a[a.indexOf('--system-prompt') + 1], agentPrompt(true, true, 'd'));
    assert.ok(!agentPrompt(true, true, 'd').includes('a single dot instead'));
  } finally {
    b.close();
  }
});

test('ST-9 the way back: with AGENT_STYLE=0 the bot has the prompt without the style, and no word on the language of his message', () => {
  const was = process.env.AGENT_STYLE;
  const promptOf = (value: string | undefined): [string, string | undefined] => {
    if (value === undefined) delete process.env.AGENT_STYLE;
    else process.env.AGENT_STYLE = value;
    const b = new AgentBrain(undefined, 'low', process.execPath);
    try {
      b.poke = true;
      b.lead = true;
      const a = b.textArgs();
      return [a[a.indexOf('--system-prompt') + 1]!, b.style];
    } finally {
      b.close();
    }
  };
  try {
    const [on, onStyle] = promptOf(undefined);
    const [off, offStyle] = promptOf('0');
    assert.equal(off, agentPrompt(true, true));
    assert.equal(on.replace(`\n\n${STYLE_D}`, '').replace(CALLBACK_TO, CALLBACK_FROM), off);
    assert.notEqual(on, off);
    const his = [{ role: 'user' as const, text: 'can you tell me what the plan is for this week?' }];
    assert.equal(renderForAgent(his, undefined, false, offStyle), renderForAgent(his));
    assert.notEqual(renderForAgent(his, undefined, false, onStyle), renderForAgent(his));
  } finally {
    if (was === undefined) delete process.env.AGENT_STYLE;
    else process.env.AGENT_STYLE = was;
  }
});

test('ST-10 the style says how far a jab may go: no vulgar phrase and no stand-in for one, also when he starts it', () => {
  const line = STYLE_D.split('\n').find((l) => l.startsWith('- He is rude for fun')) ?? '';
  assert.match(line, /read out in front of his mother/);
  assert.match(line, /nothing that stands in for a vulgar phrase/);
  assert.match(line, /also when he uses them/);
});

test('ST-11 his line on callbacks is limited to talk about something with the style on, and stands as he gave it without', () => {
  const on = agentPrompt(true, true, 'd');
  const off = agentPrompt(true, true);
  assert.ok(on.includes(CALLBACK_TO));
  assert.ok(off.includes(CALLBACK_FROM) && !off.includes('in small talk you leave it alone'));
  assert.ok(CALLBACK_TO.startsWith(CALLBACK_FROM.slice(0, -1)));
});
