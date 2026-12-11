import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import type { OutboundMessage } from '../../src/types.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';

// Regression tests for the Sprint 2 checker round on approval cards.
const OWNER = '1001';
const TZ = 'Asia/Kolkata';
const T0 = new Date('2026-12-10T09:30:00Z');

test('checker S2: /stop while a turn is still making cards: no new card after it, and none stays open', async () => {
  const store = new Store(':memory:');
  const brain = new FakeBrain();
  let app!: App;
  let stopped = false;
  class StopOnFirstCard extends FakeChannel {
    override async send(m: OutboundMessage): Promise<string | undefined> {
      const id = await super.send(m);
      if (m.buttons?.length && !stopped) {
        stopped = true;
        void app.enqueue(msg(OWNER, '/stop'));
      }
      return id;
    }
  }
  const channel = new StopOnFirstCard();
  const reader = { search: async () => ({ text: 'page text' }) };
  app = new App(store, brain, channel, () => T0, { timeZone: TZ, reader });
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  brain.script.push(
    '[[SEARCH {"q":"x"}]]',
    'Done.\n[[REMIND {"at":"2026-12-11T09:00","text":"one"}]]\n[[REMIND {"at":"2026-12-11T10:00","text":"two"}]]\n[[REMIND {"at":"2026-12-11T11:00","text":"three"}]]',
  );
  await app.enqueue(msg(OWNER, 'look it up and remind me'));
  await app.idle();
  assert.ok(stopped, 'the turn made at least one card');
  const cards = channel.sent.filter((m) => m.buttons?.length);
  assert.equal(cards.length, 1, 'no card is made after /stop');
  assert.equal(store.proposalsWith('pending').length, 0, 'no card stays open after /stop');
  assert.equal(store.pendingJobs().length, 0);
});
