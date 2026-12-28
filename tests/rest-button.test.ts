import { GlobalRegistrator } from '@happy-dom/global-registrator';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

GlobalRegistrator.register({ url: 'http://localhost/' });
const { restButton } = await import('../src/scripts/rest-button.ts');

let list: HTMLElement;
/** a list of n lines of which the first three are shown; what a line holds is up to the test */
const draw = (n: number, line: (i: number) => string, all = false) => {
  list.innerHTML = Array.from({ length: all ? n : Math.min(3, n) }, (_, i) => `<li>${line(i)}</li>`).join('');
  if (all || n <= 3) return;
  const li = document.createElement('li');
  li.append(restButton(`Show all ${n}`, 'btn', list, 3, () => draw(n, line, true)));
  list.append(li);
};
beforeEach(() => { document.body.innerHTML = '<ol></ol>'; list = document.querySelector('ol')!; });

test('the button brings the whole list and goes away', () => {
  draw(5, (i) => `line ${i + 1}`);
  assert.equal(list.querySelectorAll('li').length, 4);
  assert.equal(list.querySelector('button')!.type, 'button');
  list.querySelector('button')!.click();
  assert.deepEqual([...list.children].map((x) => x.textContent), ['line 1', 'line 2', 'line 3', 'line 4', 'line 5']);
});

test('the keyboard goes on at the first line that was missing: its first control', () => {
  draw(5, (i) => `<button disabled>no</button><button id="b${i + 1}">open</button>`);
  list.querySelector<HTMLButtonElement>('.btn')!.click();
  assert.equal(document.activeElement?.id, 'b4');
});

test('a line without a control gets the focus itself, and is no extra stop for the Tab key', () => {
  draw(4, (i) => `line ${i + 1}`);
  list.querySelector('button')!.click();
  assert.equal(document.activeElement, list.children[3]);
  assert.equal((list.children[3] as HTMLElement).tabIndex, -1);
});
