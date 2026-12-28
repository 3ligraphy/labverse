/**
 * Monaco writes the rule that gives each icon its letter only when its first editor opens. The start screen has no
 * editor, and a project can be open without a file: there the icons stayed empty. This writes the same rules at once,
 * from Monaco's own table.
 */
import 'monaco-editor/base/common/codicons.js'; // fills the table
import { getCodiconFontCharacters } from 'monaco-editor/base/common/codiconsUtil.js';

export const iconRules = (letters: Record<string, number>) =>
  Object.entries(letters).map(([name, letter]) => `.codicon-${name}:before{content:"\\${letter.toString(16)}"}`).join('\n');

export function installIcons(doc: Document = document) {
  if (doc.querySelector('style[data-ide-icons]')) return;
  const style = doc.createElement('style');
  style.dataset.ideIcons = '';
  style.textContent = iconRules(getCodiconFontCharacters());
  doc.head.append(style);
}
