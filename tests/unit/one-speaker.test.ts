// M12 (docs/feel/M12-one-speaker.md): one fact, one speaker. Scripted stand-ins: a pre-check, never the proof.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { ALIVE_ON, plainList, type Feel } from '../../src/feel.js';
import { agentPrompt } from '../../src/agent/agent-prompt.js';
import { handTools } from '../../src/agent/hands-tools.js';
import { asksForListInScript, asksForReminderList } from '../../src/reminders.js';
import { langOf, listSays, setSays, whenSays, withoutTheirHour, type Lang } from '../../src/reminder-says.js';
import type { BrainOptions, BrainReply, ChatTurn } from '../../src/types.js';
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

test('brain: a reminder the check did not find in his own words is a card, and nothing says it is set', async () => {
  const s = await setup({});
  const out = await s.ask('nice weather today', 'indeed', async (call) => {
    assert.match(await call('set_reminder', { at: '2026-12-26T21:00', text: 'stretch', lang: 'english', rest: '' }), /not set yet/);
    return 'it waits for your tap';
  });
  assert.equal(out[0], 'it waits for your tap');
  assert.equal(s.store.pendingJobs().length, 0);
});

test('brain: its words are the only teller, whatever they say, and the tool gives the stored day and time', async () => {
  for (const words of ['11:40, done', 'done', 'oven kal hai']) {
    const s = await setup({});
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
  const s = await setup({});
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
  const s = await setup({});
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
  const s = await setup({});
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

test('the one line the app has when the brain wrote no words does not look like a form, and holds the time once', () => {
  for (const lang of ['en', 'hinglish', 'punjabi', 'hi', 'pa'] as const) {
    const l = setSays({ at: ist('2026-12-26T23:40'), repeat: 'none', text: 'check the oven' }, NOW, TZ, lang);
    assert.equal(count(l, /11:40/g), 1, l);
    assert.doesNotMatch(l, /:\s|\{/, l);
  }
  assert.equal(listSays([], NOW, TZ, 'hi'), 'अभी कोई रिमाइंडर नहीं है');
});

test('the log says in numbers when a reminder was told without its hour, and the chat stays as it was', async () => {
  const s = await setup({});
  const logged = (): string[] => s.store.auditRows().map((r) => r.detail).filter((d) => d.includes('without its hour'));
  const run = (words: string) => s.ask('remind me at 9 pm to stretch', remind('2026-12-26T21:00', 'stretch'), async (call) => (await call('set_reminder', { at: '2026-12-26T21:00', text: 'stretch', rest: '' }), words));
  for (const ok of ['done, 9pm', 'ho gaya, raat 9 baje', 'हो गया, रात ९ बजे', 'ਹੋ ਗਿਆ, ਰਾਤ ੯ ਵਜੇ', 'done, 21:00', '']) await run(ok);
  assert.deepEqual(logged(), []);
  assert.deepEqual(await run('done, 8pm'), ['done, 8pm']);
  assert.deepEqual(await run('done'), ['done']);
  assert.deepEqual(logged(), Array(2).fill('reminder told without its hour (1 of 1)'));
  const two = [{ at: ist('2026-12-26T21:00') }, { at: ist('2026-12-26T23:40') }];
  assert.equal(withoutTheirHour('done, 11:40 and the other', two, TZ), 1);
});

test('the prompt and the reminder tools leave the telling to the brain, and ask it what else the message holds', () => {
  assert.match(agentPrompt(true, true, 'd', [], true), /only your own words tell him/);
  assert.doesNotMatch(agentPrompt(true, true, 'd', [], true), /only where your words leave the time out/);
  for (const name of ['set_reminder', 'cancel_reminder', 'reminder']) {
    const tool = (poke: boolean) => handTools(['👍'], { poke, joined: name === 'reminder' ? ['reminder'] : [] }).find((t) => t.name === name)!;
    assert.equal((tool(true).inputSchema as { required: string[] }).required.at(-1), 'rest');
    assert.ok(!('rest' in (tool(false).inputSchema as { properties: object }).properties), 'the look before M11 is as it was');
  }
});

