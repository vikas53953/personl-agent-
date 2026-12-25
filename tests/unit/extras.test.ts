import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ALL_EXTRAS, EXTRAS, extrasFrom, leftOut } from '../../src/extras.js';
import { agentPrompt } from '../../src/agent/agent-prompt.js';
import { handTools } from '../../src/agent/hands-tools.js';
import { choiceRows } from '../../src/choices.js';
import { sentSays, waitNote } from '../../src/job-notes.js';

// The chat-feel features of Sprints 4 and 5 are off unless AGENT_EXTRAS names them (24 Dec 2026): his locked chat
// style was set on the build without them, and errands were to join that build without changing how it chats.

test('X-1: nothing is on unless named; "all" is all; a name it does not know switches nothing on and is given back', () => {
  assert.deepEqual(leftOut(extrasFrom(undefined).on), [...EXTRAS]);
  assert.deepEqual(leftOut(extrasFrom('').on), [...EXTRAS]);
  assert.deepEqual(extrasFrom('all').on, ALL_EXTRAS);
  const some = extrasFrom(' PDF, watch ,quoting');
  assert.deepEqual(leftOut(some.on), ['thread', 'else', 'welcome', 'nudge', 'receipts', 'alerts']);
  assert.deepEqual(some.unknown, ['quoting']);
});

test('X-2: with every extra off the prompt names no PDF, no watcher and no correction line, in all four looks, and still has errands and logins', () => {
  for (const [poke, lead] of [[false, false], [true, false], [false, true], [true, true]] as const) {
    const p = agentPrompt(poke, lead, undefined, EXTRAS);
    for (const word of ['send_pdf', 'PDF', 'watch it for him', '/watchers', '"Correction: ..."', 'never as fresh']) assert.ok(!p.includes(word), `${word} (poke ${poke}, lead ${lead})`);
    assert.match(p, /anything long he would save: send_file\. Never paste/);
    assert.match(p, /ever say something is sent, added or set before the tool's answer or a "Card result" line says so\./);
    assert.match(p, /run_errand/);
    assert.match(p, /save_login/);
    // Named: only that extra's words come back.
    assert.ok(agentPrompt(poke, lead, undefined, EXTRAS.filter((e) => e !== 'pdf')).includes('send_pdf'));
    assert.equal(agentPrompt(poke, lead, undefined, []), agentPrompt(poke, lead));
  }
});

test('X-3: with every extra off the brain has no PDF and no watcher tool, the words of the others are as before them, and errands stay', () => {
  const all = handTools(['👍']).map((t) => t.name);
  const lean = handTools(['👍'], { without: EXTRAS });
  assert.deepEqual(all.filter((n) => !lean.some((t) => t.name === n)), ['send_pdf', 'watch', 'stop_watch', 'set_trap', 'cancel_trap']);
  const ask = lean.find((t) => t.name === 'ask_choice')!;
  assert.ok(!JSON.stringify(ask).includes('Something else'));
  assert.ok(!JSON.stringify(ask).includes('likeliest'));
  assert.ok(!lean.find((t) => t.name === 'stop_job')!.description.includes('corrects'));
  assert.ok(lean.some((t) => t.name === 'run_errand') && lean.some((t) => t.name === 'save_login'));
  // One extra on: its tools are back and nothing else.
  assert.deepEqual(handTools(['👍'], { without: EXTRAS.filter((e) => e !== 'watch') }).map((t) => t.name).filter((n) => !lean.some((t) => t.name === n)), ['watch', 'stop_watch']);
});

test('X-4: without "else" a question has the brain\'s buttons alone; without "pdf" and "thread" the notes a run gets are as before', () => {
  assert.deepEqual(choiceRows('t', ['Yes', 'No'], false).flat().map((b) => b.label), ['Yes', 'No']);
  assert.deepEqual(choiceRows('t', ['Yes', 'No']).flat().map((b) => b.label), ['Yes', 'No', 'Something else']);
  const t0 = new Date(0);
  const t1 = new Date(60_000);
  assert.ok(!sentSays('file', t0, t1, false).includes('a line or two at most'));
  assert.ok(sentSays('file', t0, t1).includes('a line or two at most'));
  assert.ok(!waitNote([t0], t1, false).includes('corrected'));
  assert.ok(waitNote([t0], t1).includes('corrected'));
});

test('X-5: the bot itself starts with the extras off: each is switched in src/main.ts by AGENT_EXTRAS and nothing else', () => {
  const main = readFileSync(join('src', 'main.ts'), 'utf8');
  for (const re of [/extrasFrom\(process\.env\.AGENT_EXTRAS\)/, /welcome: extras\.welcome,/, /leftOpen: extras\.nudge,/, /const watchers = extras\.watch && /, /const receipts = extras\.receipts && /, /pdf: extras\.pdf && browser \? browserPrinter\(browser\) : undefined,/, /without: leftOut\(extras\),/, /hands\.without = leftOut\(extras\);/, /reactions: extras\.nudge,/])
    assert.match(main, re);
});

test('X-6: price alerts are off unless named: no tool, the prompt says plainly it cannot set them yet, the news tool and brief line stay', () => {
  assert.equal(extrasFrom(undefined).on.alerts, false);
  assert.equal(extrasFrom('alerts').on.alerts, true);
  for (const [poke, lead] of [[false, false], [true, false], [false, true], [true, true]] as const) {
    const off = agentPrompt(poke, lead, undefined, ['alerts']);
    assert.ok(!off.includes('set_trap'));
    assert.match(off, /You cannot set price alerts yet: when he asks to be told the moment a price reaches a level, say so plainly in one line/);
    assert.match(off, /News for his morning brief: set_news\./);
    assert.match(off, /You text him first only for his reminders\. Anything else of yours waits for his morning brief\./);
    assert.match(agentPrompt(poke, lead), /set_trap, and you text him the moment it happens/);
  }
  const names = handTools(['👍'], { without: ['alerts'] }).map((t) => t.name);
  assert.ok(!names.includes('set_trap') && !names.includes('cancel_trap'));
  assert.ok(names.includes('set_news') && names.includes('set_brief'));
  const main = readFileSync(join('src', 'main.ts'), 'utf8');
  assert.match(main, /const alertsOn = trapsOn && extras\.alerts;/);
  assert.match(main, /const traps = alertsOn \? new Traps\(/);
  assert.match(main, /const dashboard = trapsOn \? new Dashboard\(/);
});
