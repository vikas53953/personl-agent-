// M12, step 4 (docs/feel/M12-tools.md): set_reminder and cancel_reminder as one tool, reminder. Scripted stand-ins: a pre-check, never the proof.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { ALIVE_ON, type Feel } from '../../src/feel.js';
import { handTools } from '../../src/agent/hands-tools.js';
import { joinedFrom } from '../../src/agent/joined-tools.js';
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
    store, brain, channel, app, steps,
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
const refused = async (p: Promise<string>): Promise<string> => p.then(() => assert.fail('was carried out'), (e: Error) => e.message);
const due = (s: { store: Store }): string[] => s.store.pendingJobs().map((j) => `${j.dueAt.toISOString()} ${j.text}`);
const at = (s: string, text: string): string => `${ist(s).toISOString()} ${text}`;
const VOICES = [undefined, 'app', 'brain'] as const;
const feelOf = (v: (typeof VOICES)[number]): Partial<Feel> => (v ? { reminderVoice: v } : {});

test('JOIN-1: one tool in place of two, only when switched on, and the rest of the list untouched', () => {
  assert.deepEqual(joinedFrom(undefined), []);
  assert.deepEqual(joinedFrom('0'), []);
  assert.deepEqual(joinedFrom(' Reminder,nonsense'), ['reminder']);
  for (const reminderVoice of VOICES) {
    const o = { poke: true, lead: true, jigri: true, apps: 'only' as const, skills: true, reminderVoice };
    const was = handTools(['👍'], o);
    assert.deepEqual(handTools(['👍'], { ...o, joined: [] }), was);
    const now = handTools(['👍'], { ...o, joined: ['reminder'] });
    assert.equal(now.length, was.length - 1);
    assert.deepEqual(now.filter((t) => t.name !== 'reminder'), was.filter((t) => !/^(set|cancel)_reminder$/.test(t.name)));
    const one = now.find((t) => t.name === 'reminder')!;
    assert.deepEqual(one.inputSchema.required, reminderVoice === 'app' ? ['action', 'lang', 'rest'] : reminderVoice === 'brain' ? ['action', 'rest'] : ['action']);
    // Every field of the two tools is still there, and each has words or a list of answers.
    const old = was.filter((t) => /^(set|cancel)_reminder$/.test(t.name)).flatMap((t) => Object.keys(t.inputSchema.properties));
    assert.deepEqual(Object.keys(one.inputSchema.properties).sort(), [...new Set(['action', ...old])].sort());
    assert.ok(!JSON.stringify(one).includes('undefined'));
  }
});

for (const v of VOICES) {
  test(`JOIN-2: set and cancel end as with the two tools (${v ?? 'as before M12'})`, async () => {
    const play = async (joined: boolean): Promise<unknown> => {
      const s = await setup(feelOf(v));
      const more = { lang: 'english', rest: '' };
      const a = await s.ask('remind me at 9 pm to stretch', remind('2026-12-26T21:00', 'stretch'), async (call) => {
        await call(joined ? 'reminder' : 'set_reminder', { ...(joined ? { action: 'set' } : {}), at: '2026-12-26T21:00', text: 'stretch', ...more });
        return v === 'app' ? '' : 'done, 9pm';
      });
      const mid = due(s);
      const b = await s.ask('cancel that one', 'CANCEL 1', async (call) => {
        await call(joined ? 'reminder' : 'cancel_reminder', { ...(joined ? { action: 'cancel' } : {}), n: 1, ...more });
        return v === 'app' ? '' : 'gone';
      });
      return { a, mid, b, end: due(s), kept: s.store.recentMessages(4) };
    };
    const now = (await play(true)) as { mid: string[]; end: string[] };
    assert.deepEqual(now, await play(false));
    assert.deepEqual([now.mid, now.end], [[at('2026-12-26T21:00', 'stretch')], []]);
  });

  for (const early of [true, false])
    test(`JOIN-3: a move is one call, one reminder left and the new time told once (${v ?? 'as before M12'}, ${early ? 'check beside the run' : 'check when asked'})`, async () => {
      const s = await setup(feelOf(v), { early });
      s.store.addJob(ist('2026-12-26T19:00'), 'none', 'go to the gym', false);
      const set = remind('2026-12-26T20:00', 'gym');
      s.brain.script.push(...(early ? [`${set}\nCANCEL 1`] : ['YES', set]));
      let said = '';
      const out = await s.ask('make the gym one 8', undefined, async (call) => {
        said = await call('reminder', { action: 'move', n: 1, at: '2026-12-26T20:00', lang: 'english', rest: '' });
        return v === 'app' ? '' : 'done, 8pm it is';
      });
      assert.deepEqual(due(s), [at('2026-12-26T20:00', 'gym')]);
      assert.equal(out.length, 1, JSON.stringify(out));
      assert.match(out[0]!, /8 ?pm/);
      assert.doesNotMatch(out[0]!, /7|cancel|dropped/i);
      if (v !== 'app') assert.match(said, /8:00 pm[\s\S]*the old time/);
    });
}

test('JOIN-4: no new time in his own words: the old one stays, nothing is set and no card waits', async () => {
  const s = await setup({});
  s.store.addJob(ist('2026-12-26T19:00'), 'none', 'go to the gym', false);
  let said = '';
  const out = await s.ask('move the gym one', 'CANCEL 1', async (call) => {
    said = await refused(call('reminder', { action: 'move', n: 1, at: '2026-12-26T20:00' }));
    return 'to when?';
  });
  assert.match(said, /stays as it was/);
  assert.deepEqual(due(s), [at('2026-12-26T19:00', 'go to the gym')]);
  assert.deepEqual(out, ['to when?']);
});

test('JOIN-5: his own words do not ask for a move: neither half happens', async () => {
  const s = await setup({}, { early: false });
  s.store.addJob(ist('2026-12-26T19:00'), 'none', 'go to the gym', false);
  s.brain.script.push('NO');
  await s.ask('the gym closes at 8 now', undefined, async (call) => {
    assert.match(await refused(call('reminder', { action: 'move', n: 1, at: '2026-12-26T20:00' })), /Nothing was changed/);
    return 'annoying';
  });
  assert.deepEqual(due(s), [at('2026-12-26T19:00', 'go to the gym')]);
});

test('JOIN-6: two moves in one message, both done, also when both go to the same time', async () => {
  for (const second of ['2026-12-26T21:00', '2026-12-26T20:00']) {
    const s = await setup({});
    s.store.addJob(ist('2026-12-26T18:00'), 'none', 'go to the gym', false);
    s.store.addJob(ist('2026-12-26T19:00'), 'none', 'call the dentist', false);
    await s.ask('move both', `${remind(second, 'call the dentist')}\n${remind('2026-12-26T20:00', 'gym')}\nCANCEL 1\nCANCEL 2`, async (call) => {
      await call('reminder', { action: 'move', n: 1, at: '2026-12-26T20:00' });
      await call('reminder', { action: 'move', n: 2, at: second });
      return 'done';
    });
    assert.deepEqual(due(s).sort(), [at('2026-12-26T20:00', 'gym'), at(second, 'call the dentist')].sort());
  }
});

test('JOIN-7: another reminder set in the same message is never taken for the moved one', async () => {
  const s = await setup({});
  s.store.addJob(ist('2026-12-26T19:00'), 'none', 'go to the gym', false);
  await s.ask('remind me to call the dentist at 5, and gym later', `${remind('2026-12-26T17:00', 'call the dentist')}\nCANCEL 1`, async (call) => {
    assert.match(await refused(call('reminder', { action: 'move', n: 1, at: '2026-12-26T20:00' })), /stays as it was/);
    return 'dentist at 5. gym when?';
  });
  assert.deepEqual(due(s), [at('2026-12-26T17:00', 'call the dentist'), at('2026-12-26T19:00', 'go to the gym')]);
});

test('JOIN-8: his own words win over the time the brain gave', async () => {
  const s = await setup({});
  s.store.addJob(ist('2026-12-26T19:00'), 'none', 'go to the gym', false);
  await s.ask('gym at 9 instead', `${remind('2026-12-26T21:00', 'go to the gym')}\nCANCEL 1`, async (call) => {
    assert.match(await call('reminder', { action: 'move', n: 1, at: '2026-12-26T20:00' }), /9:00 pm/);
    return 'done, 9pm';
  });
  assert.deepEqual(due(s), [at('2026-12-26T21:00', 'go to the gym')]);
});

test('JOIN-9: a call that lacks something is told what, and changes nothing', async () => {
  const s = await setup({});
  s.store.addJob(ist('2026-12-26T19:00'), 'none', 'go to the gym', false);
  await s.ask('hm', 'nothing', async (call) => {
    assert.match(await refused(call('reminder', { at: '2026-12-26T20:00', text: 'x' })), /set, move, cancel/);
    assert.match(await refused(call('reminder', { action: 'set', at: '2026-12-26T20:00' })), /needs at .* and text/);
    assert.match(await refused(call('reminder', { action: 'move', n: 1 })), /needs at/);
    assert.match(await refused(call('reminder', { action: 'move', n: 1, at: '2026-12-26T10:00' })), /lie ahead/);
    assert.match(await refused(call('reminder', { action: 'move', n: 4, at: '2026-12-26T20:00' })), /no such number/);
    assert.match(await refused(call('reminder', { action: 'cancel' })), /no such number/);
    return 'ok';
  });
  assert.deepEqual(due(s), [at('2026-12-26T19:00', 'go to the gym')]);
});

test('JOIN-10: a forwarded message moves and cancels nothing', async () => {
  const s = await setup({});
  s.store.addJob(ist('2026-12-26T19:00'), 'none', 'go to the gym', false);
  s.steps.push(async (call) => {
    assert.match(await refused(call('reminder', { action: 'move', n: 1, at: '2026-12-26T20:00' })), /Nothing was changed/);
    assert.match(await refused(call('reminder', { action: 'cancel', n: 1 })), /Nothing was changed/);
    return 'someone wants your gym moved';
  });
  await s.app.enqueue({ ...msg(OWNER, 'move the gym reminder to 8 pm'), forwarded: true, messageId: '900' });
  await s.app.idle();
  assert.equal(s.steps.length, 0, 'the run was made');
  assert.deepEqual(due(s), [at('2026-12-26T19:00', 'go to the gym')]);
});

// The checker's two faults in dc24981 (28 Dec, 4:12 am).
test('JOIN-11: another reminder at the very time asked for does not take the place of the old one', async () => {
  for (const [old, other] of [['go to the gym', 'call the dentist'], ['call the CA', 'call the dentist']] as const)
    for (const v of VOICES) {
      const s = await setup(feelOf(v));
      s.store.addJob(ist('2026-12-26T19:00'), 'none', old, false);
      await s.ask('move it to 8', `${remind('2026-12-26T20:00', other)}\nCANCEL 1`, async (call) => {
        const no = await refused(call('reminder', { action: 'move', n: 1, at: '2026-12-26T20:00', lang: 'english', rest: '' }));
        assert.ok(no.includes(old) && no.includes(other) && /Do not cancel/.test(no), no);
        return 'dentist at 8 is set. and the old one, when?';
      });
      assert.deepEqual(due(s), [at('2026-12-26T19:00', old), at('2026-12-26T20:00', other)]);
    }
});

test('JOIN-12: a repeating reminder goes on repeating at its new time, and he is told so', async () => {
  for (const v of VOICES)
    for (const [repeat, says] of [['daily', /every ?day|daily/i], ['weekdays', /weekday/i], ['weekly', /every (?:week|sat)/i]] as const) {
      const s = await setup(feelOf(v));
      s.store.addJob(ist('2026-12-26T19:00'), repeat, 'go to the gym', false);
      let said = '';
      const out = await s.ask('make the gym one 8', `${remind('2026-12-26T20:00', 'gym')}\nCANCEL 1`, async (call) => {
        said = await call('reminder', { action: 'move', n: 1, at: '2026-12-26T20:00', lang: 'english', rest: '' });
        return v === 'app' ? '' : 'done';
      });
      const left = s.store.pendingJobs();
      assert.deepEqual(left.map((j) => [j.repeat, j.dueAt.toISOString()]), [[repeat, ist(repeat === 'weekdays' ? '2026-12-28T20:00' : '2026-12-26T20:00').toISOString()]]);
      assert.match(v === 'brain' ? said : out.join('\n'), says, `${v} ${repeat}: ${said} // ${out.join(' / ')}`);
      assert.match(s.store.recentMessages(2).map((t) => t.text).join('\n') + said, says);
    }
});

test('JOIN-13: his own words can give another repeat, and one day of a daily one is asked about, not moved for good', async () => {
  const s = await setup({});
  s.store.addJob(ist('2026-12-26T19:00'), 'daily', 'go to the gym', false);
  await s.ask('gym on weekdays only, at 8', `${remind('2026-12-28T20:00', 'gym', 'weekdays')}\nCANCEL 1`, async (call) => {
    await call('reminder', { action: 'move', n: 1, at: '2026-12-28T20:00' });
    return 'done';
  });
  assert.deepEqual(s.store.pendingJobs().map((j) => j.repeat), ['weekdays']);
  await s.ask('just tomorrow make it 9', `${remind('2026-12-27T21:00', 'gym')}\nCANCEL 1`, async (call) => {
    assert.match(await refused(call('reminder', { action: 'move', n: 1, at: '2026-12-27T21:00' })), /one day only/);
    return 'only tomorrow, or for good?';
  });
  assert.deepEqual(s.store.pendingJobs().map((j) => [j.repeat, j.dueAt.toISOString()]), [['weekdays', ist('2026-12-28T20:00').toISOString()]]);
});
