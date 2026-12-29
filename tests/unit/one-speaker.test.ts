// M12 (docs/feel/M12-one-speaker.md): one fact, one speaker. Scripted stand-ins: a pre-check, never the proof.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { ALIVE_ON, plainList, type Feel } from '../../src/feel.js';
import { agentPrompt } from '../../src/agent/agent-prompt.js';
import { handTools } from '../../src/agent/hands-tools.js';
import { asksForListInScript, asksForReminderList } from '../../src/reminders.js';
import { changeSays, langOf, listSays, whenSays, withoutRetelling, type Lang } from '../../src/reminder-says.js';
import type { BrainOptions, BrainReply, ChatTurn, OutboundMessage } from '../../src/types.js';
import type { ToolCall } from '../../src/agent/hands-host.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';

const OWNER = '1001';
const TZ = 'Asia/Kolkata';
/** Sat 26 Dec 2026, 2:52 pm IST. */
const NOW = new Date('2026-12-26T09:22:00Z');
const ist = (s: string): Date => new Date(`${s}:00+05:30`);

type Step = (call: ToolCall) => Promise<string>;
async function setup(feel: Partial<Feel>, more: { early?: boolean; channel?: FakeChannel } = {}) {
  const store = new Store(':memory:');
  const brain = new FakeBrain();
  const channel = more.channel ?? new FakeChannel();
  const steps: Step[] = [];
  let runs = 0;
  const hands = {
    async run(_h: ChatTurn[], o: BrainOptions & { call: ToolCall }): Promise<BrainReply> {
      runs++;
      return { text: await steps.shift()!(o.call), model: 'x', inputTokens: 1, outputTokens: 1 };
    },
  };
  const reader = { search: async () => ({ text: 'Repo rate is 6.00% (4 Dec 2026).\nSources:\nhttps://www.rbi.org.in/x' }) };
  const app = new App(store, brain, channel, () => NOW, { timeZone: TZ, feel: { ...ALIVE_ON, burstMs: 0, bubbleMs: 0, ...feel }, hands, reader, earlyCheck: more.early !== false } as ConstructorParameters<typeof App>[4]);
  await app.start();
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  let id = 100;
  return {
    store, brain, channel, app,
    runs: () => runs,
    /** One message of his: what the own-words check writes, and what the run does. Back: what he is sent. */
    async ask(text: string, check: string | undefined, step?: Step): Promise<string[]> {
      const from = channel.sent.length;
      if (check !== undefined) brain.script.push(check);
      if (step) steps.push(step);
      await app.enqueue({ ...msg(OWNER, text), messageId: String(++id) });
      await app.idle();
      return channel.sent.slice(from).map((m) => m.text);
    },
  };
}
const remind = (at: string, text: string, repeat = 'none'): string => `[[REMIND ${JSON.stringify({ at, text, repeat })}]]`;
const count = (s: string, re: RegExp): number => (s.match(re) ?? []).length;

test('app: a plain reminder is told once by the app and a leftover "done, 11:40 pm" of the brain is not sent', async () => {
  const s = await setup({ reminderVoice: 'app' });
  let said = '';
  const out = await s.ask('remind me at 11:40 pm to check the oven', remind('2026-12-26T23:40', 'check the oven'), async (call) => {
    said = await call('set_reminder', { at: '2026-12-26T23:40', text: 'check the oven', lang: 'english', rest: '' });
    return 'done, 11:40 pm';
  });
  assert.equal(out.length, 1, JSON.stringify(out));
  assert.match(out[0]!, /check the oven at 11:40 pm/);
  assert.doesNotMatch(out[0]!, /Reminder set/);
  assert.match(said, /has just texted him/);
  assert.match(s.store.recentMessages(1)[0]!.text, /Reminder set: Sat 26 Dec, 11:40 pm IST: check the oven/, 'the chat the model reads keeps the full line');
});

test('app: a reaction line alone, a dot and no words at all end in the one line, never in "no answer"', async () => {
  for (const reply of ['', '.', '👍']) {
    const s = await setup({ reminderVoice: 'app' });
    const out = await s.ask('remind me at 9 pm to stretch', remind('2026-12-26T21:00', 'stretch'), async (call) => {
      await call('set_reminder', { at: '2026-12-26T21:00', text: 'stretch', lang: 'english', rest: '' });
      return reply;
    });
    assert.equal(out.length, 1, JSON.stringify(out));
    assert.match(out[0]!, /stretch at 9 pm/);
  }
});

test('app: beside a news question the line goes out before the search ends, and the answer follows without the time', async () => {
  const s = await setup({ reminderVoice: 'app' });
  let before = 0;
  const out = await s.ask("remind me at 11:40 pm to check the oven\nwhat's the latest on the repo rate?", remind('2026-12-26T23:40', 'check the oven'), async (call) => {
    await call('set_reminder', { at: '2026-12-26T23:40', text: 'check the oven', lang: 'english', rest: 'the latest on the repo rate' });
    before = s.channel.sent.filter((m: OutboundMessage) => /11:40/.test(m.text)).length;
    await call('web_search', { queries: ['rbi repo rate'] });
    return "repo's at 6.00%, rbi hiked it on 4 dec";
  });
  assert.equal(before, 1, 'told before the look-up');
  assert.equal(count(out.join('\n'), /11:40/g), 1, out.join('\n'));
  assert.match(out.join('\n'), /6\.00%[\s\S]*rbi\.org\.in/);
});

test('app: a question answered without a look-up is not lost, also when the brain left "rest" empty', async () => {
  for (const rest of ['tcp or udp for dns', '']) {
    const s = await setup({ reminderVoice: 'app' });
    const out = await s.ask('remind me at 9 pm to stretch. also, tcp or udp for dns?', remind('2026-12-26T21:00', 'stretch'), async (call) => {
      await call('set_reminder', { at: '2026-12-26T21:00', text: 'stretch', lang: 'english', rest });
      return 'both, udp first';
    });
    assert.equal(out.length, 2, JSON.stringify(out));
    assert.match(out[1]!, /udp/);
  }
});

for (const early of [true, false])
  for (const first of ['cancel', 'set'])
    test(`app: a move is one line with the new time only (${first} first, ${early ? 'check beside the run' : 'check when asked'})`, async () => {
      const s = await setup({ reminderVoice: 'app' }, { early });
      s.store.addJob(ist('2026-12-26T19:00'), 'none', 'go to the gym', false);
      const set = remind('2026-12-26T20:00', 'gym');
      if (early) s.brain.script.push(`${set}\nCANCEL 1`);
      else s.brain.script.push(...(first === 'cancel' ? ['YES', set] : [set, 'YES']));
      const out = await s.ask('make the gym one 8', undefined, async (call) => {
        const steps = [() => call('cancel_reminder', { n: 1, lang: 'english', rest: '' }), () => call('set_reminder', { at: '2026-12-26T20:00', text: 'gym', lang: 'english', rest: '' })];
        for (const go of first === 'cancel' ? steps : steps.reverse()) await go();
        return '';
      });
      assert.equal(out.length, 1, JSON.stringify(out));
      assert.match(out[0]!, /gym at 8 pm now/);
      assert.doesNotMatch(out[0]!, /7 pm|cancel|dropped/);
      assert.deepEqual(s.store.pendingJobs().map((j) => j.dueAt.toISOString()), [ist('2026-12-26T20:00').toISOString()]);
    });

test('app: cancel one and set another says both, and is no move', async () => {
  const s = await setup({ reminderVoice: 'app' }, { early: true });
  s.store.addJob(ist('2026-12-26T19:00'), 'none', 'go to the gym', false);
  const out = await s.ask('cancel the gym one and remind me at 8 pm to call mom', `${remind('2026-12-26T20:00', 'call mom')}\nCANCEL 1`, async (call) => {
    await call('cancel_reminder', { n: 1, lang: 'english', rest: '' });
    await call('set_reminder', { at: '2026-12-26T20:00', text: 'call mom', lang: 'english', rest: '' });
    return '';
  });
  assert.equal(out.length, 1);
  assert.match(out[0]!, /(?:cancelled|dropped), go to the gym at 7 pm\n.*call mom at 8 pm/);
});

test('app: /stop after the line does not tell the reminder a second time', async () => {
  const s = await setup({ reminderVoice: 'app' });
  let free = () => {};
  const held = new Promise<void>((r) => (free = r));
  let told = () => {};
  const line = new Promise<void>((r) => (told = r));
  const from = s.channel.sent.length;
  const going = s.ask("remind me at 11:40 pm to check the oven, and what's the repo rate?", remind('2026-12-26T23:40', 'check the oven'), async (call) => {
    await call('set_reminder', { at: '2026-12-26T23:40', text: 'check the oven', lang: 'english', rest: 'repo rate' });
    told();
    await held;
    return 'late answer';
  });
  await line;
  await s.app.enqueue(msg(OWNER, '/stop'));
  free();
  await going;
  const out = s.channel.sent.slice(from).map((m) => m.text).join('\n');
  assert.equal(count(out, /check the oven at 11:40 pm/g), 1, out);
  assert.doesNotMatch(out, /Reminder set|late answer/);
  assert.equal(s.store.pendingJobs().length, 1);
});

test('app: a line the chat app did not take is not lost: it comes when the run ends', async () => {
  class Flaky extends FakeChannel {
    failed = false;
    override async send(m: OutboundMessage): Promise<string | undefined> {
      if (/stretch/.test(m.text) && !this.failed) {
        this.failed = true;
        throw new Error('no connection');
      }
      return super.send(m);
    }
  }
  const s = await setup({ reminderVoice: 'app' }, { channel: new Flaky() });
  const out = await s.ask('remind me at 9 pm to stretch', remind('2026-12-26T21:00', 'stretch'), async (call) => {
    await call('set_reminder', { at: '2026-12-26T21:00', text: 'stretch', lang: 'english', rest: '' });
    return '';
  });
  assert.equal(count(out.join('\n'), /stretch/g), 1, JSON.stringify(out));
});

test('app: a run that fails after the reminder was told does not say that anything went wrong', async () => {
  const s = await setup({ reminderVoice: 'app' });
  const out = await s.ask('remind me at 9 pm to stretch', remind('2026-12-26T21:00', 'stretch'), async (call) => {
    await call('set_reminder', { at: '2026-12-26T21:00', text: 'stretch', lang: 'english', rest: '' });
    throw new Error('gone');
  });
  assert.equal(out.length, 1, JSON.stringify(out));
  assert.match(out[0]!, /stretch at 9 pm/);
});

test('both ways: a reminder the check did not find in his own words is a card, and nothing says it is set', async () => {
  for (const reminderVoice of ['app', 'brain'] as const) {
    const s = await setup({ reminderVoice });
    const out = await s.ask('nice weather today', 'indeed', async (call) => {
      assert.match(await call('set_reminder', { at: '2026-12-26T21:00', text: 'stretch', lang: 'english', rest: '' }), /not set yet/);
      return 'it waits for your tap';
    });
    assert.equal(out[0], 'it waits for your tap');
    assert.equal(s.store.pendingJobs().length, 0);
  }
});

test('brain: its words are the only teller, whatever they say, and the tool gives the stored day and time', async () => {
  for (const words of ['11:40, done', 'done', 'oven kal hai']) {
    const s = await setup({ reminderVoice: 'brain' });
    let said = '';
    const out = await s.ask('remind me tomorrow at 9 am to call the bank', remind('2026-12-27T09:00', 'call the bank'), async (call) => {
      said = await call('set_reminder', { at: '2026-12-27T09:00', text: 'call the bank' });
      return words;
    });
    assert.deepEqual(out, [words]);
    assert.match(said, /"call the bank" for Sun 27 Dec, 9:00 am IST/);
    assert.match(s.store.recentMessages(1)[0]!.text, /Reminder set: Sun 27 Dec/);
  }
});

test('brain: B4, a change with nothing else asked is one message; two changes are one message of two lines', async () => {
  const s = await setup({ reminderVoice: 'brain' });
  s.store.addJob(ist('2026-12-26T19:00'), 'none', 'go to the gym', false);
  const set = async (call: ToolCall, rest: unknown): Promise<string> => call('set_reminder', { at: '2026-12-26T23:00', text: 'leave for the airport', ...(rest === undefined ? {} : { rest }) });
  const ask = (rest: unknown, words: string) => s.ask('my flight lands at 11:40 pm, remind me at 11 pm to leave for the airport', remind('2026-12-26T23:00', 'leave for the airport'), async (call) => (await set(call, rest), words));
  assert.deepEqual(await ask('', "done, 11pm tonight\n40 minutes is tight if it's far"), ["done, 11pm tonight. 40 minutes is tight if it's far"]);
  assert.deepEqual(await ask('nothing', 'हो गया, रात 11 बजे याद दिला दूँगा\nभूलना मत'), ['हो गया, रात 11 बजे याद दिला दूँगा. भूलना मत']);
  // Something else was asked, or it did not say: every line stays the message it was.
  assert.equal((await ask('tcp or udp for dns', 'done, 11pm tonight\nboth, udp first')).length, 2);
  assert.equal((await ask(undefined, 'done, 11pm tonight\nboth, udp first')).length, 2);
  const both = await s.ask('cancel the gym one and remind me at 8 pm to call mom', `${remind('2026-12-26T20:00', 'call mom')}\nCANCEL 1`, async (call) => {
    await call('cancel_reminder', { n: 1, rest: '' });
    await call('set_reminder', { at: '2026-12-26T20:00', text: 'call mom', rest: '' });
    return "the gym one is gone\nmom's at 8pm";
  });
  assert.deepEqual(both, ["the gym one is gone\nmom's at 8pm"]);
  assert.match(s.store.recentMessages(1)[0]!.text, /the gym one is gone\nmom's at 8pm\nCancelled: go to the gym\nReminder set/, 'the chat the model reads keeps the lines, with no tag');
});

test('brain: B4 is not used beside a look-up, a list, a long answer or a question with buttons', async () => {
  const s = await setup({ reminderVoice: 'brain' });
  const run = (words: string, more?: Step) => s.ask('remind me at 9 pm to stretch', remind('2026-12-26T21:00', 'stretch'), async (call) => {
    await call('set_reminder', { at: '2026-12-26T21:00', text: 'stretch', rest: '' });
    if (more) await more(call);
    return words;
  });
  assert.equal((await run(`done, 9pm\n${'dns uses udp and tcp. '.repeat(10)}`)).length, 2);
  assert.match((await run('done, 9pm\n1. one\n2. two')).join('|'), /done, 9pm\|/);
  assert.ok((await run("done, 9pm\nrepo's at 6.00%", (call) => call('web_search', { queries: ['repo'] }))).length >= 2);
});

test('brain: with no words from it the app says it in one line', async () => {
  const s = await setup({ reminderVoice: 'brain' });
  const out = await s.ask('kal 9 baje bank ko call karna yaad dilana', remind('2026-12-27T09:00', 'bank ko call karna'), async (call) => {
    await call('set_reminder', { at: '2026-12-27T09:00', text: 'bank ko call karna' });
    return '';
  });
  assert.equal(out.length, 1);
  assert.match(out[0]!, /bank ko call karna kal 9 am/);
});

test('the bare ask for the list is answered with no model call; anything more goes to the brain', async () => {
  const s = await setup({ plainList: true });
  assert.deepEqual(await s.ask('show my reminders', undefined), ['nothing set right now']);
  s.store.addJob(ist('2026-12-26T19:00'), 'none', 'gym', false);
  s.store.addJob(ist('2026-12-28T08:00'), 'weekly', 'review the firewall rules', false);
  const out = await s.ask('mere reminders dikhao', undefined);
  assert.deepEqual(out, ['ye rahe:\n1. gym, 7 pm\n2. review the firewall rules, har monday 8 am']);
  assert.equal(s.channel.sent.at(-1)!.buttonRows?.flat().length, 2);
  assert.equal(s.runs(), 0);
  assert.match(s.store.recentMessages(1)[0]!.text, /reminder list shown, 2 pending/);
  assert.deepEqual(await s.ask('show my reminders and tell me if two clash', undefined, async () => 'no clash'), ['no clash']);
  assert.equal(s.runs(), 1);
  const off = await setup({});
  assert.deepEqual(await off.ask('show my reminders', undefined, async () => 'none, all clear'), ['none, all clear'], 'switched off: the brain, as before');
});

test('the plain list is on by itself, and 0 is its way back', () => {
  for (const raw of [undefined, '', '1']) assert.equal(plainList(raw), true);
  for (const raw of ['0', ' 0 ']) assert.equal(plainList(raw), false);
});

test('the list is asked for in his own script too, and only as the whole message', () => {
  for (const l of ['मेरे रिमाइंडर दिखाओ', 'रिमाइंडर बताओ', 'ਮੇਰੇ ਰਿਮਾਈਂਡਰ ਦਿਖਾਓ', 'ਰਿਮਾਈਂਡਰ ਦੱਸੋ']) assert.ok(asksForListInScript(l), l);
  for (const l of ['मेरे रिमाइंडर दिखाओ और गाना सुनाओ', 'रिमाइंडर', 'मुझे 9 बजे रिमाइंडर दो', 'show my reminders']) assert.ok(!asksForListInScript(l), l);
  assert.ok(asksForReminderList('show my reminders'));
});

test('his language: the script decides, then what the brain says, then the words', () => {
  const rows: [string, unknown, Lang][] = [
    ['remind me at 9', 'english', 'en'], ['kal 9 baje yaad dilana', undefined, 'hinglish'], ['mainu kal yaad karvayi', undefined, 'punjabi'],
    ['मुझे 9 बजे याद दिलाना', 'english', 'hi'], ['ਮੈਨੂੰ ਯਾਦ ਕਰਵਾਈਂ', 'hinglish', 'pa'], ['do it', undefined, 'en'], ['remind har to call', undefined, 'en'],
  ];
  for (const [text, hint, lang] of rows) assert.equal(langOf(text, hint), lang, text);
});

test('when it is due, in every form', () => {
  const evening = ist('2026-12-26T21:00');
  const rows: [string, 'none' | 'daily' | 'weekdays' | 'weekly', Lang, Date, string][] = [
    ['2026-12-26T23:40', 'none', 'en', NOW, 'at 11:40 pm'], ['2026-12-27T09:00', 'none', 'en', NOW, 'tomorrow at 9 am'],
    ['2026-12-27T00:30', 'none', 'en', evening, 'tonight at 12:30 am'], ['2026-12-28T08:00', 'none', 'en', NOW, 'mon 28 dec at 8 am'],
    ['2027-01-20T10:00', 'none', 'en', NOW, 'wed 20 jan at 10 am'], ['2027-12-24T10:00', 'none', 'en', NOW, 'fri 24 dec 2027 at 10 am'],
    ['2026-12-28T08:00', 'weekly', 'en', NOW, 'every monday at 8 am'], ['2027-01-11T08:00', 'weekly', 'en', NOW, 'every monday at 8 am, from mon 11 jan'],
    ['2026-12-26T21:00', 'daily', 'hinglish', NOW, 'roz 9 pm'], ['2026-12-28T08:00', 'weekdays', 'en', NOW, 'every weekday at 8 am'],
    ['2026-12-27T09:00', 'none', 'hi', NOW, 'कल सुबह 9 बजे'], ['2026-12-26T21:00', 'none', 'pa', NOW, 'ਰਾਤ 9 ਵਜੇ'],
  ];
  for (const [at, repeat, lang, now, want] of rows) assert.equal(whenSays({ at: ist(at), repeat }, now, TZ, lang, true), want);
});

test('no line of the app looks like a form, and each holds the time once', () => {
  for (const lang of ['en', 'hinglish', 'punjabi', 'hi', 'pa'] as const)
    for (const pick of [0, 1, 2]) {
      const oven = { at: ist('2026-12-26T23:40'), repeat: 'none' as const, text: 'check the oven' };
      const old = { at: ist('2026-12-26T19:05'), repeat: 'none' as const, text: 'oven' };
      for (const l of [changeSays([oven], [], NOW, TZ, lang, pick), changeSays([], [oven], NOW, TZ, lang, pick), changeSays([oven], [old], NOW, TZ, lang, pick)]) {
        assert.equal(count(l, /11:40/g), 1, l);
        assert.doesNotMatch(l, /:\s|19|7:05|\{/, l);
      }
    }
  assert.equal(changeSays([{ at: ist('2026-12-26T15:02'), repeat: 'none', text: 'make tea' }, { at: ist('2026-12-26T21:00'), repeat: 'none', text: 'dinner' }], [], NOW, TZ, 'en'), 'make tea at 3:02 pm and dinner at 9 pm, done');
  assert.equal(listSays([], NOW, TZ, 'hi'), 'अभी कोई रिमाइंडर नहीं है');
});

test('the prompt and the tools change with the way, and not at all without one', () => {
  assert.equal(agentPrompt(true, true, 'd', [], true, undefined), agentPrompt(true, true, 'd', [], true));
  assert.match(agentPrompt(true, true, 'd', [], true, 'app'), /the app texts him that itself/);
  assert.match(agentPrompt(true, true, 'd', [], true, 'brain'), /only your own words tell him/);
  const tool = (name: string, reminderVoice?: 'app' | 'brain') => handTools(['👍'], { poke: true, reminderVoice }).find((t) => t.name === name)!;
  for (const name of ['set_reminder', 'cancel_reminder']) {
    assert.deepEqual(tool(name), handTools(['👍'], { poke: true }).find((t) => t.name === name));
    assert.deepEqual((tool(name, 'app').inputSchema as { required: string[] }).required.slice(-2), ['lang', 'rest']);
    // 29 Dec, B4: this way needs to know if anything else was asked; the language is its own matter.
    assert.deepEqual((tool(name, 'brain').inputSchema as { required: string[] }).required.slice(-1), ['rest']);
    assert.ok(!('lang' in (tool(name, 'brain').inputSchema as { properties: object }).properties));
  }
});

// The checker's two faults in fa01763 (26 Dec, 8:45 pm).
test('app: only words that tell the reminder again are dropped, never an answer', () => {
  const told = [{ at: ist('2026-12-26T21:00'), repeat: 'none' as const, text: 'stretch' }];
  const left = (s: string): string => withoutRetelling(s, told, NOW, TZ);
  for (const s of ['done', 'done, 9 pm', 'set for 9 pm', 'got it, stretch at 9:00 pm', "i'll ping you at 9 pm", "done, i'll give you a shout at 9 pm", 'ho gaya, 9 baje', 'हो गया, रात 9 बजे', 'ਹੋ ਗਿਆ', 'done, 9pm 👍', 'done, sat 26 dec 9 pm']) assert.equal(left(s), '', s);
  for (const s of ['udp, tcp for big answers', 'both', 'yes', 'no', 'sunday', '26', 'the match starts at 9 pm', 'node.js 22', 'want it daily?']) assert.equal(left(s), s, s);
  assert.equal(left('done, 9 pm. udp, tcp for big answers'), 'udp, tcp for big answers');
  assert.equal(left('udp mostly, reminder set for 9 pm'), 'udp mostly');
  assert.equal(left("i'll remind you at 9 pm, dns uses both"), 'dns uses both');
  assert.equal(left("i'll ping you at 9 pm and dns uses both"), 'dns uses both');
  assert.equal(left("i'll be honest, 9 pm is late for coffee"), "i'll be honest, 9 pm is late for coffee");
  assert.equal(left("i'll say udp at 9 pm"), "i'll say udp at 9 pm");
  assert.equal(left('udp and tcp'), 'udp and tcp');
  assert.equal(left('done, sunday'), 'sunday');
  assert.equal(left('set for 9 pm\nabout 1,428 metres'), 'about 1,428 metres');
});

test('app: an answer to a question without a question mark reaches him, also when the brain left "rest" empty', async () => {
  const s = await setup({ reminderVoice: 'app' });
  const out = await s.ask('remind me at 9 pm to stretch. also tcp or udp for dns', remind('2026-12-26T21:00', 'stretch'), async (call) => {
    await call('set_reminder', { at: '2026-12-26T21:00', text: 'stretch', lang: 'english', rest: '' });
    return 'done, 9 pm. udp, tcp for big answers';
  });
  assert.equal(out.length, 2, JSON.stringify(out));
  assert.equal(out[1], 'udp, tcp for big answers');
  assert.equal(count(out.join('\n'), /9 pm/g), 1);
});

test('a cancel is always told: one shared word is no move, and his own "cancel" is never told as a move', () => {
  const old = { at: ist('2026-12-26T17:00'), repeat: 'none' as const, text: 'dentist appointment' };
  const add = { at: ist('2026-12-26T21:00'), repeat: 'none' as const, text: 'call the dentist about the report' };
  for (const his of ['', 'cancel the dentist appointment and remind me at 9 pm to call the dentist about the report'])
    assert.match(changeSays([add], [old], NOW, TZ, 'en', 0, his), /^cancelled, dentist appointment at 5 pm\ncall the dentist about the report at 9 pm, done$/);
  const short = { ...old, text: 'dentist' };
  for (const his of ['cancel dentist, remind me at 9 pm to call the dentist about the report', 'dentist wala hata do aur 9 baje yaad dilana', 'डेंटिस्ट वाला हटा दो'])
    assert.match(changeSays([add], [short], NOW, TZ, 'en', 0, his), /^cancelled, dentist at 5 pm\n/, his);
  assert.match(changeSays([{ ...old, at: ist('2026-12-26T18:00') }], [old], NOW, TZ, 'en', 0, 'make the dentist one 6 pm'), /^moved, dentist appointment at 6 pm now$/);
});
