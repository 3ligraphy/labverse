import { GlobalRegistrator } from '@happy-dom/global-registrator';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

GlobalRegistrator.register({ url: 'http://localhost/' });
const { openWithArrows } = await import('../src/scripts/menus.ts');
openWithArrows(document);

let opened = 0;
let picker: (() => void) | undefined = () => { opened++; };
const menu = (html: string) => {
  document.body.innerHTML = html;
  const s = document.querySelector('select')!;
  Object.defineProperty(s, 'showPicker', { configurable: true, value: picker });
  Object.defineProperty(s, 'size', { configurable: true, value: Number(s.getAttribute('size') ?? 0) }); // happy-dom does not know it
  s.focus();
  return s;
};
/** presses a key on the menu; false = the browser's own reaction was stopped */
const press = (s: HTMLElement, key: string, more: KeyboardEventInit = {}) => s.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }));
const OUTSIDE = '<select><option>Actions</option><option>Swap</option></select>';
const IN_FORM = '<form><select><option>1st year</option><option>2nd year</option></select><button>Save</button></form>';

beforeEach(() => { opened = 0; picker = () => { opened++; }; });

test('an arrow key opens the list instead of choosing the next entry', () => {
  for (const key of ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageDown', 'PageUp']) {
    opened = 0;
    assert.equal(press(menu(OUTSIDE), key), false, key);
    assert.equal(opened, 1, key);
    opened = 0;
    assert.equal(press(menu(IN_FORM), key), false, `${key} in a form`);
    assert.equal(opened, 1, `${key} in a form`);
  }
});

test('a letter opens the list of a menu that acts at once; in a form it still jumps to the entry', () => {
  assert.equal(press(menu(OUTSIDE), 's'), false);
  assert.equal(opened, 1);
  opened = 0;
  assert.equal(press(menu(IN_FORM), '2'), true);
  assert.equal(opened, 0);
});

test('other keys keep their meaning', () => {
  const s = menu(OUTSIDE);
  for (const key of ['Tab', 'Enter', ' ', 'Escape', 'F4', 'Shift']) assert.equal(press(s, key), true, key);
  for (const more of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }]) assert.equal(press(s, 'ArrowDown', more), true, JSON.stringify(more));
  assert.equal(opened, 0);
});

test('a list that always stands open, and one that cannot be used, are left alone', () => {
  assert.equal(press(menu('<select multiple><option>a</option></select>'), 'ArrowDown'), true);
  assert.equal(press(menu('<select size="4"><option>a</option></select>'), 'ArrowDown'), true);
  assert.equal(press(menu('<select disabled><option>a</option></select>'), 'ArrowDown'), true);
  assert.equal(opened, 0);
});

test('a browser that cannot open a list by script works as before', () => {
  picker = undefined;
  assert.equal(press(menu(OUTSIDE), 'ArrowDown'), true);
  picker = () => { throw new DOMException('not allowed', 'NotAllowedError'); };
  assert.equal(press(menu(OUTSIDE), 'ArrowDown'), true);
});

test('keys on other controls are not touched', () => {
  document.body.innerHTML = '<input><button>x</button>';
  for (const el of document.querySelectorAll<HTMLElement>('input, button')) assert.equal(press(el, 'ArrowDown'), true);
});
