/** "Are you still working?": a lab pauses after 30 minutes without a click, a key or a scroll. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SLEEP_MS, createIdle } from '../src/lib/lab/idle.ts';

const MIN = 60_000;

test('a lab pauses after 30 quiet minutes, and says so once', () => {
  const idle = createIdle(SLEEP_MS, 0);
  assert.equal(SLEEP_MS, 30 * MIN);
  assert.equal(idle.check(29 * MIN), false);
  idle.touch(29 * MIN);
  assert.equal(idle.check(58 * MIN), false, 'a click at 29 min starts the 30 minutes again');
  assert.equal(idle.check(59 * MIN), true);
  assert.equal(idle.asleep, true);
  assert.equal(idle.check(70 * MIN), false, 'already paused: the question is not asked again');
});

test('only "Continue" ends the pause: moving the mouse does not', () => {
  const idle = createIdle(SLEEP_MS, 0);
  idle.check(31 * MIN);
  assert.equal(idle.touch(32 * MIN), false);
  assert.equal(idle.asleep, true);
  idle.wake(40 * MIN);
  assert.equal(idle.asleep, false);
  assert.equal(idle.check(69 * MIN), false);
  assert.equal(idle.check(70 * MIN), true);
});

test('a computer that slept: the first click after it asks, it does not hide the hours in between', () => {
  const idle = createIdle(SLEEP_MS, 0);
  assert.equal(idle.touch(3 * 60 * MIN), true);
  assert.equal(idle.asleep, true);
});
