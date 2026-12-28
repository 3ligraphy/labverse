import { GlobalRegistrator } from '@happy-dom/global-registrator';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

GlobalRegistrator.register({ url: 'http://localhost/' });
const { closeMenus, showMenu } = await import('../src/ide/ui/widgets.ts');

const press = (key: string) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
const at = () => document.activeElement?.querySelector('.ide-menu-label')?.textContent;
const menus = () => document.querySelectorAll('.ide-menu').length;
let ran: string[] = [];
beforeEach(() => {
  closeMenus();
  ran = [];
  showMenu(0, 0, [
    { label: 'New file', run: () => ran.push('new') },
    { label: 'File', submenu: [{ label: 'Save', run: () => ran.push('save') }, { label: 'Close', run: () => ran.push('close') }] },
  ]);
  press('ArrowDown');
});

test('the right arrow goes into a submenu, the left arrow back to its row', () => {
  press('ArrowDown');
  assert.equal(at(), 'File');
  press('ArrowRight');
  assert.equal(menus(), 2);
  assert.equal(at(), 'Save');
  press('ArrowDown');
  assert.equal(at(), 'Close');
  press('ArrowLeft');
  assert.equal(menus(), 1);
  assert.equal(at(), 'File');
});

test('Enter on such a row goes in too (Enter presses the button), and an entry there works', () => {
  press('ArrowDown');
  (document.activeElement as HTMLButtonElement).click();
  assert.equal(at(), 'Save');
  (document.activeElement as HTMLButtonElement).click();
  assert.deepEqual(ran, ['save']);
  assert.equal(menus(), 0);
});

test('the right arrow does nothing on a row without a submenu', () => {
  assert.equal(at(), 'New file');
  press('ArrowRight');
  assert.equal(menus(), 1);
  assert.equal(at(), 'New file');
});

test('a row with a submenu says so to a screen reader', () => {
  const [plain, file] = [...document.querySelectorAll('.ide-menu-item')];
  assert.equal(file.getAttribute('aria-haspopup'), 'menu');
  assert.equal(plain.hasAttribute('aria-haspopup'), false);
});

test('Escape in a submenu closes everything', () => {
  press('ArrowDown');
  press('ArrowRight');
  press('Escape');
  assert.equal(menus(), 0);
});

test('after Escape the keyboard is back where it was before the menu', () => {
  closeMenus();
  document.body.innerHTML = '<button id="opener">File</button>';
  document.getElementById('opener')!.focus();
  showMenu(0, 0, [{ label: 'Sub', submenu: [{ label: 'Inside' }] }]);
  press('ArrowDown');
  press('ArrowRight');
  assert.equal(at(), 'Inside');
  press('Escape');
  assert.equal(document.activeElement?.id, 'opener');
});
