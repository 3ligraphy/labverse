/**
 * Menus (<select>) and the keyboard. On Windows an arrow key on a closed menu picks the next entry straight away, and
 * many menus here act as soon as something is picked: they change a role, hand a group to another TA, swap two groups
 * or leave the page. Looking through the choices must not set anything off, so these keys open the list instead, as
 * they do on a Mac; Enter or a click then chooses.
 */
const MOVES = /^(Arrow(Up|Down|Left|Right)|Home|End|Page(Up|Down))$/;

/** Is the list of this menu open? Browsers that cannot tell say no. */
export function isOpen(menu: Element): boolean {
  try {
    return menu.matches(':open');
  } catch {
    return false;
  }
}

export function openWithArrows(doc: Document): void {
  doc.addEventListener('keydown', (e) => {
    const menu = e.target;
    if (!(menu instanceof HTMLSelectElement) || menu.multiple || menu.size > 1 || menu.disabled) return;
    if (e.altKey || e.ctrlKey || e.metaKey || isOpen(menu)) return;
    // in a form nothing happens before "Save", so there a letter may jump to its entry; elsewhere it would act at once
    const letter = e.key.length === 1 && e.key !== ' ' && !menu.form;
    if (!MOVES.test(e.key) && !letter) return;
    try {
      menu.showPicker();
      e.preventDefault();
    } catch {
      /* an older browser: as before */
    }
  }, true);
}
