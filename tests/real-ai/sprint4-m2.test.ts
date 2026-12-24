import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { Friend } from '../../src/followups.js';
import { FEEL_ON } from '../../src/feel.js';
import { ClaudeCodeBrain } from '../../src/agent/claude-code-brain.js';
import { AgentBrain } from '../../src/agent/agent-brain.js';
import { browserRenderer, findBrowser } from '../../src/picture.js';
import { SOMETHING_ELSE, chosenLine } from '../../src/choices.js';
import { VOICE_TEXT } from '../../src/voice/voice.js';
import type { InboundFile, InboundMessage, WebReader } from '../../src/types.js';
import { fakeVoice, oggOpus } from '../unit/voice-fake.js';
import { LiveChannel, Timings, answersFor, drawn, finalText, firstSign, isSources, sleep, standing, statusLines, until, type Shown } from './live-kit.js';

// Sprint 4, milestone 2, with real Claude and real tools: rows S4R-1, S4R-2, S4R-8, S4R-9, S4R-10 and S4R-12
// of docs/sprint4/test-contract.md. (S4R-3 to S4R-7 belong to milestone 1 and S4R-11 to milestone 3.)
//
// Every check is a hard one read from the chat record: something reached him or it did not, within
// a time or not, quoting his message or not. Nothing expects fixed words. Each row runs RUNS times.
// Times are printed as a table at the end and saved, with the pictures and files, under
// data/test-output/sprint4/.
//
// Runs on the owner's PC only (his Claude sign-in), set up as tests/real-ai/live.test.ts is: warm
// brain, FEEL_ON, the real clock, and the 2 second joining of quick lines off so that each line is
// its own message (LIVE_BURST_MS=2000 runs the rows with it on; add up to 2 seconds to every time).
const RUNS = 2;
const TZ = 'Asia/Kolkata';
const SKIP = process.env.AGENT_BRAIN === 'api' ? 'hands run on the owner\'s Claude Code only' : false;
const OUT = join(process.cwd(), 'data', 'test-output', 'sprint4');
const BURST_MS = Number(process.env.LIVE_BURST_MS ?? 0);
/** The live bot always has a started brain waiting. The rows wait this long after start so they measure that, not a cold start. */
const WARM_MS = Number(process.env.LIVE_WARM_MS ?? 10_000);
const READER_MS = Number(process.env.LIVE_READER_MS ?? 4000);

// The limits of the rows, as the test contract gives them, in one place.
const SIGN_MS = 2_000;
const HELLO_MS = 10_000;
const NUDGE_MS = 12_000;
const BUBBLES_MAX = 3;
const BUBBLE_CHARS = 220;
const CORRECTION_AFTER_MS = 5_000;

// Made up for these tests. Nothing here is real news.
const M365 = `Microsoft 365 had an outage on 14 Dec 2026: Teams, SharePoint Online, OneDrive and the admin center were disrupted, mainly for users in Europe.
Facts:
- Teams, SharePoint Online, OneDrive and the M365 admin center disrupted | as of 14 Dec 2026 | https://techwire.example/2026/12/14/microsoft-365-outage
- Microsoft tied it to Azure Front Door routing in West Europe; no confirmed root cause | as of 14 Dec 2026 | https://techwire.example/2026/12/14/microsoft-365-outage
- Incident MO1591835 in the M365 admin center, service health | as of 14 Dec 2026 | https://techwire.example/2026/12/14/microsoft-365-outage
Sources: Techwire (https://techwire.example/2026/12/14/microsoft-365-outage)`;

const timings = new Timings();
after(() => {
  if (timings.rows.length === 0) return;
  const table = timings.table();
  console.log(`\n${table}\n`);
  try {
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, 'timings-m2.txt'), `${new Date().toISOString()}\nweb stand-in ${READER_MS} ms per search, burstMs ${BURST_MS}, warm-up wait ${WARM_MS} ms\n${table}\n`);
  } catch {
    // the table is in the run report anyway
  }
});

interface Sent {
  id: string;
  text: string;
  /** When he sent it, on the real clock. */
  at: number;
  done: Promise<void>;
}

/** The chat app stand-in of the live rows, which also takes a voice note. */
class VoiceChannel extends LiveChannel {
  voices: { at: number; bytes: number }[] = [];
  async sendVoice(_to: string, ogg: Uint8Array): Promise<void> {
    this.voices.push({ at: this.clock(), bytes: ogg.length });
  }
}

async function liveApp(opts: { webText?: string; voice?: { transcript: string } } = {}) {
  const store = new Store(':memory:');
  const channel = new VoiceChannel();
  const model = process.env.AGENT_MODEL || undefined;
  const effort = process.env.AGENT_EFFORT?.trim() || 'low';
  // As src/main.ts starts them: both brains keep a started process waiting.
  const brain = new ClaudeCodeBrain(model, effort, undefined, true);
  const hands = new AgentBrain(model, effort, undefined, true, undefined, process.env.AGENT_EFFORT_DEEP?.trim() || 'high');
  await hands.start();
  const asked: string[] = [];
  const webText = opts.webText;
  const reader: WebReader | undefined =
    webText === undefined
      ? undefined
      : {
          search: async (q, signal) => {
            asked.push(q);
            // A real search takes seconds. Ended at once when the run is stopped.
            await new Promise<void>((resolve) => {
              const t = setTimeout(resolve, READER_MS);
              signal?.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
            });
            return { text: webText };
          },
        };
  // S4R-12: hearing and speaking are prepared. The fake engine gives the fixed transcript; the speech maker
  // only notes the words it was asked to speak. The brain side of the voice turn is the real one.
  const made: { at: number; text: string; lang: string }[] = [];
  const voiceOut = { ready: () => true, make: async (text: string, lang: string) => (made.push({ at: Date.now(), text, lang }), new Uint8Array(8)) };
  const voiceIn = opts.voice ? fakeVoice({ engine: { default: { text: opts.voice.transcript, p: 0.9 } } }).voiceIn : undefined;
  const browser = findBrowser();
  const app = new App(store, brain, channel, () => new Date(), {
    timeZone: TZ,
    feel: { ...FEEL_ON, burstMs: BURST_MS },
    friend: new Friend(store, TZ, () => new Date(), hands),
    hands,
    ...(browser ? { picture: browserRenderer(browser) } : {}),
    ...(reader ? { reader } : {}),
    ...(voiceIn ? { voiceIn, voiceOut: voiceOut as never } : {}),
  });
  const sent: Sent[] = [];
  let id = 800;
  const send = (text: string, more: Partial<InboundMessage> = {}): Sent => {
    const s: Sent = { id: String(++id), text, at: Date.now(), done: Promise.resolve() };
    sent.push(s);
    s.done = app.enqueue({ channel: 'telegram', senderId: 'owner', chatId: 'owner', text, at: new Date(s.at), messageId: s.id, ...more });
    return s;
  };
  /** A tap of his on a button under a message of the app's, as the Telegram adapter passes it on. */
  const tap = (data: string, messageId: string): { at: number; done: Promise<void> } => {
    const at = Date.now();
    return { at, done: channel.press(data, 'owner', 'owner', messageId) };
  };
  /** Everything he sent is handled and the chat has gone quiet: nothing reached him, not even "typing", for `quietMs`. */
  const settle = async (quietMs = 6000, maxMs = 840_000): Promise<void> => {
    const end = Date.now() + maxMs;
    for (;;) {
      await Promise.allSettled(sent.map((s) => s.done));
      await app.idle();
      const before = channel.events.length;
      const n = sent.length;
      await sleep(quietMs);
      if ((channel.events.length === before && sent.length === n) || Date.now() > end) return;
    }
  };
  await app.start();
  const code = app.gate.newPairingCode();
  await send('/start').done;
  await send(code).done;
  await app.idle();
  brain.warmUp();
  hands.warmUp();
  await sleep(WARM_MS);
  const close = () => (hands.close(), brain.close());
  /** From his message to the last thing that reached him. */
  const total = (from: { at: number }) => Math.max(0, ...channel.events.filter((e) => e.kind !== 'typing' && e.at >= from.at).map((e) => e.at - from.at));
  const got = () => JSON.stringify([...channel.shown.values()].filter((s) => s.sentAt >= (sent[2]?.at ?? 0)).map((s) => (s.kind === 'text' ? finalText(s) : `[${s.kind}${s.name ? ` ${s.name}` : ''}${s.replyTo ? ` quoting ${s.replyTo}` : ''}]`)));
  return { store, channel, app, hands, send, tap, settle, asked, made, close, total, got };
}

const save = (name: string, bytes: Uint8Array | string) => {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, name.replace(/[^\w.\-]/g, '_')), bytes);
};

const TOOL_TALK = /\[\[|mcp__|send_picture|send_file|web_search|think_deeper|stop_job|ask_choice|"type"\s*:/;
/** The words of the brain that stand in the chat from `since` on: no status line, no Sources line of the app. */
const bubblesOf = (ch: LiveChannel, since: number): Shown[] => {
  const lines = new Set(statusLines(ch).map((s) => s.id));
  return standing(ch, since).filter((s) => !lines.has(s.id) && !isSources(finalText(s)!));
};
/** Bold or a heading in chat marks, or a line of a list. */
const BOLD_OR_HEADING = /\*\*[^*\n]+\*\*|__[^_\n]+__|^\s{0,3}#{1,6}\s/m;
const LIST_LINE = /^\s*(?:[-*•–]|\d{1,2}[.)])\s+\S/m;
/** The pictures and files he got from `since` on, with the id each quotes. */
const results = (ch: LiveChannel, since: number): Shown[] => [...ch.shown.values()].filter((s) => s.kind !== 'text' && s.sentAt >= since).sort((a, b) => a.sentAt - b.sentAt);

for (let run = 1; run <= RUNS; run++) {
  test(`S4R-1.${run} (CR-1): "hey": typing or a reaction within ${SIGN_MS / 1000} s, an answer within ${HELLO_MS / 1000} s`, { skip: SKIP, timeout: 300_000 }, async () => {
    const a = await liveApp();
    try {
      const ch = a.channel;
      const hey = a.send('hey');
      await a.settle(3000);
      const sign = ch.events.find((e) => e.at >= hey.at && (e.kind === 'typing' || e.kind === 'react'));
      // A hello may be answered with words or with a reaction on it: both are an answer.
      const [ans] = answersFor(ch, [hey], { reactions: true });
      timings.add(`S4R-1.${run}`, sign ? sign.at - hey.at : undefined, [ans?.ms], a.total(hey), `first sign: ${sign?.kind ?? 'none'}; answered by ${ans?.how ?? 'nothing'}`);
      assert.ok(sign, `no "typing" and no reaction at all. He got: ${a.got()}`);
      assert.ok(sign.at - hey.at <= SIGN_MS + BURST_MS, `the first sign of life (${sign.kind}) came after ${((sign.at - hey.at) / 1000).toFixed(1)}s`);
      assert.ok(ans, `"hey" got no answer. He got: ${a.got()}`);
      assert.ok(ans.ms <= HELLO_MS + BURST_MS, `"hey" waited ${(ans.ms / 1000).toFixed(1)}s for its answer`);
      assert.equal(ch.photos.length + ch.files.length, 0, 'a hello got a picture or a file');
      // Nothing between his one message and its answer: nothing is quoted (S4-T1).
      assert.ok(ch.textsShown().filter((s) => s.sentAt >= hey.at).every((s) => s.replyTo === undefined), `a lone answer quoted his message. He got: ${a.got()}`);
    } finally {
      a.close();
    }
  });

  test(`S4R-2.${run} (CR-2): "ugh monday again, zero motivation today": at most ${BUBBLES_MAX} bubbles, none over ${BUBBLE_CHARS} characters, no bold, headings or list`, { skip: SKIP, timeout: 300_000 }, async () => {
    const a = await liveApp();
    try {
      const ch = a.channel;
      // Corrected after the first run on his PC (16 Dec): the row first asked "how do i stop doomscrolling at night".
      // That is an ask for real information, and his own Sharp Friend prompt says such an answer is complete and kept
      // together in one block. CR-2 (short bubbles) is about normal chat, so the row now sends a line of normal chat.
      const ask = a.send('ugh monday again, zero motivation today');
      await a.settle();
      const bubbles = bubblesOf(ch, ask.at).map((s) => finalText(s)!);
      const [ans] = answersFor(ch, [ask]);
      timings.add(`S4R-2.${run}`, firstSign(ch, ask.at), [ans?.ms], a.total(ask), `${bubbles.length} bubble(s): ${bubbles.map((b) => b.length).join(', ')} chars`);
      assert.ok(bubbles.length >= 1, `no answer in words. He got: ${a.got()}`);
      assert.ok(bubbles.length <= BUBBLES_MAX, `${bubbles.length} bubbles: ${JSON.stringify(bubbles)}`);
      for (const b of bubbles) {
        assert.ok(b.length <= BUBBLE_CHARS, `a bubble of ${b.length} characters: ${b}`);
        assert.ok(!BOLD_OR_HEADING.test(b), `bold or a heading: ${b}`);
        assert.ok(!LIST_LINE.test(b), `a list: ${b}`);
        assert.ok(!TOOL_TALK.test(b), `tool talk shown to him: ${b}`);
      }
      assert.equal(ch.photos.length + ch.files.length, 0, 'a plain question got a picture or a file');
      assert.equal(ch.textsShown().filter((s) => s.sentAt >= ask.at && s.buttons > 0).length, 0, 'a plain question got buttons');
    } finally {
      a.close();
    }
  });

  test(`S4R-8.${run} (CR-3, CR-5): an infographic job, then "how long?" while it runs: the nudge is answered within ${NUDGE_MS / 1000} s, and the picture quotes the first message`, { skip: SKIP, timeout: 900_000 }, async () => {
    assert.ok(findBrowser(), 'no Edge or Chrome found on this PC: set AGENT_BROWSER');
    const a = await liveApp({ webText: M365 });
    try {
      const ch = a.channel;
      const job = a.send('make me an infographic on todays microsoft 365 outage');
      // He asks once the job is well under way.
      await sleep(Math.max(8000, BURST_MS + 3000));
      const jobDoneEarly = ch.resultAt(job.at) !== undefined;
      const nudge = a.send('how long?');
      await a.settle();
      const [ans] = answersFor(ch, [nudge], { reactions: true });
      const got = results(ch, job.at);
      const firstResult = got[0];
      const beside = firstResult !== undefined && ans !== undefined && ans.at < firstResult.sentAt;
      timings.add(`S4R-8.${run}`, firstSign(ch, job.at), [ans?.ms], a.total(job), `${ch.photos.length} picture(s), ${ch.files.length} file(s); nudge answered ${beside ? 'while the job ran' : 'after the result'}; first result quotes ${firstResult?.replyTo ?? 'nothing'}`);
      ch.photos.forEach((p, i) => save(`S4R-8-run${run}${i ? `-${i + 1}` : ''}.png`, p.bytes));
      assert.ok(!jobDoneEarly, 'the job was over before he asked "how long?", so this run proved nothing: ask sooner');
      assert.ok(ans, `"how long?" got no answer of its own. He got: ${a.got()}`);
      assert.ok(ans.ms <= NUDGE_MS + BURST_MS, `"how long?" waited ${(ans.ms / 1000).toFixed(1)}s for its answer`);
      assert.ok(ch.photos.length >= 1, `no picture was sent. He got: ${a.got()}`);
      assert.ok(ch.photos.length <= 1, `${ch.photos.length} pictures were sent: the nudge started the job again`);
      assert.ok(drawn(ch.photos[0]!.bytes), 'the picture is blank or not a real PNG');
      // The picture lands under "how long?" and its answer, so it quotes the request it is for. (The quote goes with the
      // first thing the job sends. That is the picture, unless the brain chose to send a file before it.)
      assert.equal(firstResult!.replyTo, job.id, `the ${firstResult!.kind === 'photo' ? 'picture' : 'first result'} does not quote his first message. He got: ${a.got()}`);
      // Only the first thing a run sends carries the quote: nothing else of the job quotes it a second time.
      const quotingJob = [...ch.shown.values()].filter((s) => s.replyTo === job.id && !statusLines(ch).some((l) => l.id === s.id));
      assert.equal(quotingJob.length, 1, `his first message is quoted ${quotingJob.length} times. He got: ${a.got()}`);
      // And the answer to the nudge never quotes the job's message.
      if (ans.id) assert.notEqual(ch.shown.get(ans.id)?.replyTo, job.id, 'the answer to "how long?" quotes the job');
    } finally {
      a.close();
    }
  });

  test(`S4R-9.${run} (CR-16): "plan something for saturday": a question with 2 to 4 buttons plus "Something else"; tapping it gets an open question with no buttons`, { skip: SKIP, timeout: 300_000 }, async () => {
    const a = await liveApp();
    try {
      const ch = a.channel;
      const ask = a.send('plan something for saturday');
      await a.settle();
      const withButtons = ch.sent.map((m, i) => ({ m, id: String(i + 1) })).filter((x) => (x.m.buttonRows?.flat().length ?? 0) > 0);
      assert.equal(withButtons.length, 1, `not exactly one question with buttons. He got: ${a.got()}`);
      const q = withButtons[0]!;
      const rows = q.m.buttonRows!;
      const labels = rows.flat().map((b) => b.label);
      const own = labels.filter((l) => l.toLowerCase() !== SOMETHING_ELSE.toLowerCase());
      assert.ok(own.length >= 2 && own.length <= 4, `the brain's own answers: ${JSON.stringify(own)}`);
      assert.equal(labels.length - own.length, 1, `"Something else" is there ${labels.length - own.length} times: ${JSON.stringify(labels)}`);
      assert.deepEqual(rows.at(-1)!.map((b) => b.label.toLowerCase()), [SOMETHING_ELSE.toLowerCase()], 'it is the last button, on a row of its own');
      assert.ok(!TOOL_TALK.test(q.m.text), `tool talk shown to him: ${q.m.text}`);

      // He taps "Something else".
      const before = ch.sent.length;
      const press = a.tap(rows.at(-1)![0]!.data, q.id);
      await press.done;
      await a.settle();
      const after = ch.sent.slice(before).filter((m) => m.silent !== true);
      const words = after.map((m) => m.text).join('\n');
      timings.add(`S4R-9.${run}`, firstSign(ch, ask.at), [], a.total(ask), `buttons: ${labels.join(' | ')}; after the tap: ${JSON.stringify(after.map((m) => m.text))}`);
      // The question shows his pick and its buttons are gone.
      const shown = ch.shown.get(q.id)!;
      assert.equal(finalText(shown), `${q.m.text}\n${chosenLine(rows.at(-1)![0]!.label)}`);
      assert.equal(shown.buttons, 0, 'the old buttons are still there');
      // What comes back is an open question in plain words.
      assert.ok(after.length >= 1, `nothing came back after the tap. He got: ${a.got()}`);
      assert.ok(after.every((m) => (m.buttonRows?.flat().length ?? 0) === 0 && (m.buttons?.length ?? 0) === 0), `buttons again after "Something else": ${JSON.stringify(after.map((m) => m.buttonRows?.flat().map((b) => b.label)))}`);
      // Corrected after the run at 864b310 (16 Dec): the row asked for a question mark. Both replies there asked him
      // ("who then, type it out", "tell me in your words, who's it with ...") without one, as his lowercase texting
      // style often does. The row now takes a question mark or plain asking words; the checks below are unchanged.
      assert.match(words, /[?？]|\b(who|what|which|where|when|how|tell me|type it|say it|kya|kaun|kab|kahan|batao|bata)\b/i, `no question came back: ${words}`);
      assert.ok(!TOOL_TALK.test(words), `tool talk shown to him: ${words}`);
      assert.equal(ch.photos.length + ch.files.length, 0, 'a plan was made and sent before he said what he wants');
      assert.equal(a.store.pendingJobs().length, 0, 'a reminder was set before he said what he wants');
    } finally {
      a.close();
    }
  });

  test(`S4R-10.${run} (CR-4): "make a one-page cheat sheet on AWS IAM", then ${CORRECTION_AFTER_MS / 1000} s later "sorry, Azure RBAC not AWS": exactly one file or picture arrives, and it is about Azure RBAC`, { skip: SKIP, timeout: 900_000 }, async () => {
    const a = await liveApp();
    try {
      const ch = a.channel;
      const job = a.send('make a one-page cheat sheet on AWS IAM');
      await sleep(Math.max(CORRECTION_AFTER_MS, BURST_MS + 1000));
      const early = results(ch, job.at).length;
      const fix = a.send('sorry, Azure RBAC not AWS');
      await a.settle();
      const got = results(ch, job.at);
      const stops = a.store.auditRows().filter((r) => r.kind === 'stop').map((r) => r.detail);
      timings.add(`S4R-10.${run}`, firstSign(ch, job.at), [], a.total(job), `${ch.files.length} file(s), ${ch.photos.length} picture(s); stopped: ${stops.join(' / ') || 'nothing'}`);
      ch.files.forEach((f) => save(`S4R-10-run${run}-${f.name}`, f.text));
      ch.photos.forEach((p, i) => save(`S4R-10-run${run}${i ? `-${i + 1}` : ''}.png`, p.bytes));
      assert.equal(early, 0, 'the first sheet was already out before his correction, so this run proved nothing: correct sooner');
      assert.equal(got.length, 1, `${got.length} results reached him (${got.map((s) => s.name ?? s.kind).join(', ') || 'none'}). He got: ${a.got()}`);
      // What the one result is about. A file is read; a picture is judged by its caption and the words beside it.
      const file = ch.files[0];
      const about = [file?.name ?? '', file?.text ?? '', ...got.map((s) => finalText(s) ?? ''), ...bubblesOf(ch, fix.at).map((s) => finalText(s)!)].join('\n');
      assert.match(about, /azure/i, `the result is not about Azure. He got: ${a.got()}`);
      assert.match(about, /rbac|role[- ]based/i, `the result is not about RBAC. He got: ${a.got()}`);
      if (file) {
        // The sheet itself is the Azure one, not the AWS one with a new title.
        const azure = (file.text.match(/azure/gi) ?? []).length;
        const aws = (file.text.match(/\baws\b|amazon/gi) ?? []).length;
        assert.ok(azure > aws, `the sheet names AWS ${aws} times and Azure ${azure} times`);
      } else {
        assert.ok(drawn(ch.photos[0]!.bytes), 'the picture is blank or not a real PNG');
      }
      // The old work was ended on his word, and the app said so in its own line.
      assert.ok(stops.some((d) => /run\(s\) stopped on his ask/.test(d)), `the AWS work was not stopped (stop_job). Audit: ${stops.join(' / ') || 'no stop'}. He got: ${a.got()}`);
      for (const s of bubblesOf(ch, job.at)) assert.ok(!TOOL_TALK.test(finalText(s)!), `tool talk shown to him: ${finalText(s)}`);
    } finally {
      a.close();
    }
  });

  // UNVERIFIED for real hearing and speaking: the transcript and the speech are prepared (his PC has no speech key or
  // program yet). What is proved is the brain side: text first, then its own spoken words. A voice note back needs voice
  // replies on (/voice on), or the ask for it in the voice note itself; this row sets /voice on, as he would.
  test(`S4R-12.${run} (CR-7, prepared speech): a voice note "kal ka plan kya hai": the text answer, then spoken words that differ from the text`, { skip: SKIP, timeout: 300_000 }, async () => {
    const transcript = 'kal ka plan kya hai';
    const a = await liveApp({ voice: { transcript } });
    try {
      const ch = a.channel;
      await a.send('/voice on').done;
      // The answer to the command must not fall in the same moment as the voice note.
      await sleep(300);
      const bytes = oggOpus({ seconds: 3 });
      const file: InboundFile = { kind: 'voice', duration: 3, size: bytes.length, forwarded: false, download: async () => bytes };
      const note = a.send('', { files: [file] });
      await a.settle();
      const texts = standing(ch, note.at).map((s) => ({ at: s.sentAt, text: finalText(s)! }));
      const heard = texts.find((t) => t.text === VOICE_TEXT.heard(transcript));
      const answer = texts.filter((t) => t !== heard && !isSources(t.text));
      timings.add(`S4R-12.${run}`, firstSign(ch, note.at), [answer[0] ? answer[0].at - note.at : undefined], a.total(note), `spoken: ${JSON.stringify(a.made.map((m) => `${m.lang}: ${m.text}`))}`);
      assert.ok(heard, `no "Heard" line with the transcript. He got: ${a.got()}`);
      assert.ok(answer.length >= 1, `no text answer. He got: ${a.got()}`);
      assert.equal(a.made.length, 1, `${a.made.length} voice replies were made. He got: ${a.got()}`);
      assert.equal(ch.voices.length, 1, 'the voice note did not go out');
      // Text first, the voice note after it.
      assert.ok(answer[0]!.at <= a.made[0]!.at && answer[0]!.at <= ch.voices[0]!.at, 'the voice note came before the text answer');
      // Its own spoken words, not a read-out of the text.
      const written = answer.map((t) => t.text).join('\n').trim();
      const spoken = a.made[0]!.text.trim();
      assert.ok(spoken.length > 0);
      assert.notEqual(spoken, written, 'the voice only read the text out');
      assert.notEqual(spoken.replace(/\s+/g, ' '), written.replace(/\s+/g, ' '), 'the voice only read the text out');
      assert.ok(!/https?:|\[\[|@/.test(spoken), `a link, a directive or an address is spoken: ${spoken}`);
      // Hindi is spoken in Devanagari, English in English: the language mark fits the words.
      if (a.made[0]!.lang === 'hi') assert.match(spoken, /[ऀ-ॿ]/, `marked Hindi but not in Devanagari: ${spoken}`);
    } finally {
      a.close();
    }
  });
}
