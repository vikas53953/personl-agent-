import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { handTools } from '../../src/agent/hands-tools.js';
import { TOOLS } from '../../src/hands/tools/index.js';

// The split of the long switch (docs/feel/M12-split.md): each tool in a file of its own, found by its name.

const DIR = join(process.cwd(), 'src', 'hands', 'tools');

test('SPLIT-1: every tool the brain is offered, with everything switched on, has code behind it', () => {
  const offered = [{}, { apps: 'only' as const }].flatMap((more) => handTools(['👍'], { poke: true, lead: true, apps: true, skills: true, workNote: true, ...more }).map((t) => t.name));
  assert.deepEqual([...new Set(offered)].filter((n) => !TOOLS.has(n)), []);
});

test('SPLIT-2: the look-up table still holds the 36 tools of 26 Dec 2026, none lost, with live_price and the joined reminder, price_alert, memory and brief, and the restart feature work_note, beside them', () => {
  assert.deepEqual([...TOOLS.keys()].sort(), [
    'ask_choice', 'brief', 'bring_back', 'cancel_reminder', 'cancel_trap', 'connect_app', 'erase', 'follow_up', 'forget', 'forget_skill', 'live_price', 'memory', 'my_apps', 'price_alert', 'propose_event', 'propose_mail',
    'react', 'read_calendar', 'read_mail', 'recall', 'remember', 'reminder', 'run_errand', 'save_login', 'save_skill', 'say', 'send_file', 'send_pdf', 'send_picture', 'set_brief',
    'set_news', 'set_reminder', 'set_trap', 'stop_job', 'stop_watch', 'think_deeper', 'think_hard', 'use_app', 'use_skill', 'watch', 'web_search', 'work_note',
  ]);
});

test('SPLIT-3: a name that is no tool finds nothing, also one every object has', () => {
  for (const n of ['', 'constructor', 'toString', '__proto__', 'Bash', 'React']) assert.equal(TOOLS.get(n), undefined, n);
});

test('SPLIT-4: a tool file takes nothing from app.ts, and app.ts holds no tool of its own', () => {
  for (const f of readdirSync(DIR)) assert.doesNotMatch(readFileSync(join(DIR, f), 'utf8'), /^import (?!type).*\/app\.js'/m, f);
  assert.doesNotMatch(readFileSync(join(process.cwd(), 'src', 'app.ts'), 'utf8'), /case '(set_reminder|send_picture|web_search|use_app)'/);
});
