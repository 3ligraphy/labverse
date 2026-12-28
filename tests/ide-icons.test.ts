import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

before(() => GlobalRegistrator.register({ url: 'http://localhost/' }));
after(() => GlobalRegistrator.unregister());

/** Every icon name written in the editor's own code: icon('trash'), iconButton('refresh', …), iconName: 'files', "iconName": "globe". */
function usedNames(dir = 'src/ide'): string[] {
  const names = new Set<string>();
  for (const f of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    if (!f.endsWith('.ts')) continue;
    const code = readFileSync(`${dir}/${f}`, 'utf8');
    for (const m of code.matchAll(/\bicon(?:Button)?\(\s*'([a-z][a-z0-9-]+)'|\biconName"?:\s*['"]([a-z][a-z0-9-]+)['"]/g)) names.add(m[1] ?? m[2]);
  }
  return [...names];
}

test('an icon rule names the icon and its letter in the icon font', async () => {
  const { iconRules } = await import('../src/ide/core/icons.ts');
  assert.equal(iconRules({ trash: 0xea81, 'mortar-board': 0xeb21 }), '.codicon-trash:before{content:"\\ea81"}\n.codicon-mortar-board:before{content:"\\eb21"}');
});

test('the icons have their letters before any editor is open, and are written only once', async () => {
  const { installIcons } = await import('../src/ide/core/icons.ts');
  installIcons(document);
  installIcons(document);
  const sheets = [...document.querySelectorAll('style[data-ide-icons]')];
  assert.equal(sheets.length, 1);
  const names = usedNames();
  assert.ok(names.length > 25, `only ${names.length} icon names found in the code`);
  assert.deepEqual(names.filter((n) => !sheets[0].textContent!.includes(`.codicon-${n}:before{`)), []);
});

test('a style with its own colour (--c) reaches the element', async () => {
  const { h } = await import('../src/ide/core/dom.ts');
  const card = h('div', { style: { '--c': '#61dafb', color: 'red' } });
  assert.equal(card.style.getPropertyValue('--c'), '#61dafb');
  assert.equal(card.style.color, 'red');
});
