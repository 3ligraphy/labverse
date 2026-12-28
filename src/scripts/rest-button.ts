/**
 * The button at the end of a list that shows only its first lines. After the click the list is drawn whole, and the
 * keyboard goes on at the first line that was missing (index `from` in the list).
 */
export function restButton(label: string, className: string, list: HTMLElement, from: number, drawAll: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  button.addEventListener('click', () => {
    drawAll();
    const line = list.children[from] as HTMLElement | undefined;
    if (!line) return;
    const control = line.querySelector<HTMLElement>('a[href], button:not([disabled]), select, input');
    if (!control) line.tabIndex = -1;
    (control ?? line).focus();
  });
  return button;
}
