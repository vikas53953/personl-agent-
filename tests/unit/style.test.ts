import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentPrompt, chatStyle, STYLE_D } from '../../src/agent/agent-prompt.js';
import { CHATS } from '../golden/chats.js';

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
