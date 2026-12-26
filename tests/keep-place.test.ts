import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findAgain, placeAt, wayIn, type Box } from '../src/scripts/place.ts';

/** a block on the page: where it starts, how tall it is and what is inside it */
const box = (top: number, height: number, children: Box[] = []): Box => ({ children, getBoundingClientRect: () => ({ top, bottom: top + height, height }) });

test('the place is the block at the reading line', () => {
  const page = box(-1000, 3000, [box(-1000, 900), box(-100, 200), box(100, 300), box(400, 500)]);
  assert.deepEqual(placeAt(page, 250, 480), [{ i: 2, top: 100 }]);
});

test('a block taller than the screen is entered, so the place is exact inside a long task', () => {
  const task = box(-4000, 9000, [box(-4000, 60), box(-3940, 3900), box(-40, 220), box(180, 300), box(480, 4000)]);
  const page = box(-5000, 20000, [box(-5000, 1000), task, box(5000, 10000)]);
  assert.deepEqual(placeAt(page, 280, 480), [{ i: 1, top: -4000 }, { i: 3, top: 180 }]);
});

test('between two blocks the one above the line counts, and hidden blocks never do', () => {
  const page = box(0, 1000, [box(0, 100), box(0, 0), box(220, 100)]);
  assert.deepEqual(placeAt(page, 160, 480), [{ i: 0, top: 0 }]);
  assert.deepEqual(placeAt(box(600, 1000, [box(600, 100)]), 280, 480), []);
});

test('after a reload the same block is found again, however far it has moved', () => {
  const inner = box(7000, 300), task = box(3000, 9000, [box(3000, 60), box(3060, 3900), inner]);
  const page = box(0, 20000, [box(0, 3000), task]);
  assert.deepEqual(findAgain(page, [{ i: 1, top: -4000 }, { i: 2, top: 180 }]), { box: inner, top: 180 });
});

test('a part that is not drawn yet: the block around it is held where it was', () => {
  const mount = box(3000, 40);
  assert.deepEqual(findAgain(box(0, 9000, [box(0, 3000), mount]), [{ i: 1, top: -500 }, { i: 4, top: 180 }]), { box: mount, top: -500 });
  assert.equal(findAgain(box(0, 9000, []), [{ i: 1, top: -500 }]), null);
  assert.equal(findAgain(box(0, 9000, [box(0, 10)]), []), null);
});

test('only a reload or the back button returns to the old place; a link always goes where it points', () => {
  assert.equal(wayIn('reload', null), 'back');
  assert.equal(wayIn('back_forward', null), 'back');
  assert.equal(wayIn('navigate', null), 'link');
  // later pages are opened inside the first one (client-side), so their own way counts
  assert.equal(wayIn('reload', 'push'), 'link');
  assert.equal(wayIn('navigate', 'traverse'), 'back');
});
