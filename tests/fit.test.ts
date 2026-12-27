import assert from 'node:assert/strict';
import test from 'node:test';
import { fitCount } from '../src/lib/ui/fit.ts';
import { barFor, scrollAt, stepFor } from '../src/lib/ui/wide.ts';

test('a row that fits shows everything and needs no "More" button', () => {
  assert.equal(fitCount([80, 50, 60], 200, 2, 90), 3);
  assert.equal(fitCount([], 200, 2, 90), 0);
});

test('what does not fit leaves room for the "More" button', () => {
  // 80 + 50 + 60 + two gaps = 194: one pixel too much, so "More" (70) needs its room as well
  assert.equal(fitCount([80, 50, 60], 193, 2, 70), 1);
  assert.equal(fitCount([80, 50, 60], 206, 2, 70), 3);
});

test('a very small row keeps only the "More" button', () => {
  assert.equal(fitCount([80, 50, 60], 100, 2, 70), 0);
  assert.equal(fitCount([80, 50, 60], 0, 2, 70), 0);
});

test('half a pixel of rounding does not push the last item out', () => {
  assert.equal(fitCount([80.3, 50.4], 132.4, 2, 70), 2);
});

test('the bar under a wide list shows which part is on the screen', () => {
  assert.deepEqual(barFor({ left: 0, view: 500, all: 1000 }, 400), { size: 200, at: 0 });
  assert.deepEqual(barFor({ left: 500, view: 500, all: 1000 }, 400), { size: 200, at: 200 });
  assert.deepEqual(barFor({ left: 250, view: 500, all: 1000 }, 400), { size: 200, at: 100 });
});

test('the handle of the bar stays big enough to grab', () => {
  const bar = barFor({ left: 9500, view: 500, all: 10000 }, 300);
  assert.equal(bar.size, 44);
  assert.equal(bar.at, 256);
});

test('a list that fits has a full bar', () => {
  assert.deepEqual(barFor({ left: 0, view: 500, all: 500 }, 300), { size: 300, at: 0 });
});

test('dragging the handle to a place scrolls the list to the same part', () => {
  const list = { left: 0, view: 500, all: 1000 };
  assert.equal(scrollAt(0, list, 400), 0);
  assert.equal(scrollAt(100, list, 400), 250);
  assert.equal(scrollAt(200, list, 400), 500);
  assert.equal(scrollAt(9999, list, 400), 500);
  assert.equal(scrollAt(-50, list, 400), 0);
});

test('an arrow moves most of a page, less the column that stays in place', () => {
  assert.equal(stepFor(500, 0), 400);
  assert.equal(stepFor(500, 150), 280);
  assert.equal(stepFor(100, 90), 60); // never a useless tiny step
});
