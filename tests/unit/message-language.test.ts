import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderForAgent } from '../../src/agent/agent-brain.js';
import { messageLanguage } from '../../src/agent/message-language.js';

test('ML-1 a clear message is named, an unclear one is left to the model', () => {
  for (const t of ['and in check point, same thing?', 'what is 18% of 2400', 'ok and what about ospf?', 'you never do what i ask', "that's not what I asked"]) assert.equal(messageLanguage(t), 'English', t);
  for (const t of ['fortigate pe policy upar se neeche match hoti hai ya best match?', 'haan bhai kya chal raha hai', 'papa hospital mein hain, bp bahut high tha raat ko', 'chal 15% of 800 bata']) assert.equal(messageLanguage(t), 'Hinglish', t);
  for (const t of ['hello', 'ok', 'lol ok', 'bitcoin news today?', 'ki haal hai veere, aaj kamm bahut si', 'यार आज का दिन खराब था', 'yaar what is the plan for it', '']) assert.equal(messageLanguage(t), undefined, t);
});

test('ML-2 a forward, a long paste and a message that names a language get no word from the app', () => {
  for (const t of ['[forwarded] what is in it', 'how do you say good night in hindi', 'translate this: what is it for', `what is this and is it for you ${'word '.repeat(100)}`]) assert.equal(messageLanguage(t), undefined, t);
});

test('ML-3 the line stands at the end of the prompt, in style D only, and goes by his newest message', () => {
  const chat = [
    { role: 'user' as const, text: 'fortigate pe policy kaise match hoti hai' },
    { role: 'assistant' as const, text: 'upar se neeche' },
    { role: 'user' as const, text: 'and in check point, same thing?' },
  ];
  assert.match(renderForAgent(chat, undefined, false, 'd'), /His newest message is in English[^\n]*$/);
  assert.match(renderForAgent(chat.slice(0, 1), undefined, false, 'd'), /His newest message is in Hinglish[^\n]*$/);
  assert.equal(renderForAgent(chat), renderForAgent(chat, undefined, false, '1'));
  assert.ok(!renderForAgent(chat).includes('newest message is in'));
});
