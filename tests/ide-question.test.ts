import { GlobalRegistrator } from '@happy-dom/global-registrator';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

GlobalRegistrator.register({ url: 'http://localhost/' });
const { confirmBox } = await import('../src/ide/ui/widgets.ts');

const press = (key: string, shiftKey = false) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }));
const at = () => document.activeElement?.textContent;
beforeEach(() => { document.body.innerHTML = '<button id="bin">Delete</button><button>behind</button>'; document.getElementById('bin')!.focus(); });

test('a question says its words to a screen reader', () => {
  void confirmBox('Delete the project "A"?', 'This cannot be undone.', ['Delete'], true);
  const box = document.querySelector('[role="alertdialog"]')!;
  assert.equal(box.getAttribute('aria-label'), 'Delete the project "A"?');
  assert.equal(document.getElementById(box.getAttribute('aria-describedby')!)?.textContent, 'This cannot be undone.');
});

test('Tab goes round inside the question, forwards and backwards', () => {
  void confirmBox('Sure?', '', ['Delete', 'Keep a copy']);
  const seen = [at()];
  for (let i = 0; i < 3; i++) { press('Tab'); seen.push(at()); }
  assert.deepEqual(seen, ['Delete', 'Keep a copy', 'Cancel', 'Delete']);
  press('Tab', true);
  assert.equal(at(), 'Cancel');
});

test('Escape means no, and the keyboard is back where it was', async () => {
  const answer = confirmBox('Sure?', '', ['Delete']);
  press('Tab');
  press('Escape');
  assert.equal(await answer, null);
  assert.equal(document.querySelector('[role="alertdialog"]'), null);
  assert.equal(document.activeElement?.id, 'bin');
});

test('a press beside the question does not take the keyboard away from it', () => {
  void confirmBox('Sure?', '', ['Delete']);
  const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
  document.querySelector('.ide-veil')!.dispatchEvent(press);
  assert.equal(press.defaultPrevented, true);
});
