import { afterEach, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost/' });
const { calmly, keepPlace } = await import('../src/scripts/redraw.ts');

/** a list as the live pages draw it: every refresh throws the old rows away */
let root: HTMLElement;
let drawn = 0;
const list = (names: string[]) => () => {
  drawn++;
  root.innerHTML = `<div class="chips"><button>Here</button><button>All</button></div><ul>${names.map((n) => `<li data-key="${n}"><button>Open</button><input class="room" name="room"><select><option>Actions</option><option>Swap</option></select></li>`).join('')}</ul>`;
};
const at = <T extends HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
const fire = (el: Element, type: string) => el.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
/** the wait after a release lets the click arrive first */
const settle = () => new Promise((r) => setTimeout(r, 120));

beforeEach(() => {
  document.body.innerHTML = '<main><section id="live"></section></main>';
  root = document.getElementById('live')!;
  list(['a', 'b', 'c'])();
  drawn = 0;
});
afterEach(() => mock.restoreAll());

test('the fresh copy of the focused button gets the focus back', () => {
  at('.chips button:nth-child(2)').focus();
  keepPlace(root, list(['a', 'b', 'c']));
  assert.equal(document.activeElement, at('.chips button:nth-child(2)'));
});

test('the focus follows the row, not its number in the list', () => {
  at('[data-key="a"] button').focus();
  keepPlace(root, list(['x', 'c', 'a']));
  assert.equal(document.activeElement, at('[data-key="a"] button'));
});

test('a row that is gone does not hand its focus to a neighbour', () => {
  at('[data-key="a"] button').focus();
  keepPlace(root, list(['b', 'c']));
  assert.equal(document.activeElement, document.body);
});

test('a focus outside of the redrawn part is left alone', () => {
  document.querySelector('main')!.insertAdjacentHTML('beforeend', '<button id="out">Out</button>');
  document.getElementById('out')!.focus();
  keepPlace(root, list(['a']));
  assert.equal(document.activeElement!.id, 'out');
});

test('nothing is exchanged between pressing and releasing, and only the newest drawing counts', async () => {
  const button = at('[data-key="b"] button');
  fire(button, 'pointerdown');
  calmly(root, list(['old']));
  calmly(root, list(['a', 'b', 'new']));
  assert.equal(drawn, 0);
  assert.ok(button.isConnected);
  fire(button, 'pointerup');
  await settle();
  assert.equal(drawn, 1);
  assert.ok(at('[data-key="new"]'));
});

test('with nobody at work it draws at once', () => {
  calmly(root, list(['a']));
  assert.equal(drawn, 1);
});

test('half-typed text is not thrown away: the page waits until the field is left', async () => {
  const room = at<HTMLInputElement>('[data-key="b"] .room');
  room.focus();
  room.value = 'H - Lab';
  fire(room, 'input');
  calmly(root, list(['a', 'b', 'c']));
  await settle();
  assert.equal(drawn, 0);
  assert.equal(at<HTMLInputElement>('[data-key="b"] .room').value, 'H - Lab');
  fire(room, 'change');
  room.blur();
  await settle();
  assert.equal(drawn, 1);
});

test('an open menu stays open, and a choice lets the page go on', async () => {
  const menu = at<HTMLSelectElement>('[data-key="b"] select');
  fire(menu, 'pointerdown');
  menu.focus();
  fire(menu, 'pointerup');
  calmly(root, list(['a', 'b', 'c']));
  await settle();
  assert.equal(drawn, 0);
  fire(menu, 'change');
  await settle();
  assert.equal(drawn, 1);
});

test('a card that is being dragged is not taken away', async () => {
  const card = at('[data-key="b"]');
  fire(card, 'dragstart');
  calmly(root, list(['a', 'b', 'c']));
  await settle();
  assert.equal(drawn, 0);
  fire(card, 'dragend');
  await settle();
  assert.equal(drawn, 1);
});

test('a cursor forgotten in a field does not stop the updates', () => {
  const room = at<HTMLInputElement>('[data-key="b"] .room');
  fire(room, 'pointerdown');
  room.focus();
  fire(room, 'pointerup');
  const now = performance.now();
  mock.method(performance, 'now', () => now + 60_000);
  calmly(root, list(['a', 'b', 'c']));
  assert.equal(drawn, 1);
  assert.equal(document.activeElement, at('[data-key="b"] .room'));
});
