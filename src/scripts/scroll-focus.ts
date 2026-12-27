/**
 * Code and tables that scroll must also scroll for people who use the keyboard: a box that is bigger than its
 * place becomes focusable (then the arrow keys move it), and stops being focusable when everything fits again.
 * Only boxes close to the screen are measured: measuring every box of a long lab slowed its opening down.
 * They are measured again when the fonts are in and when Tab is pressed, because text can grow after the first look.
 * Code that is wide and tall also gets the bar that stays on the screen (wide.ts).
 */
import { wideCode } from './wide.ts';

const BOXES = 'pre, .cmd-line code, .tw-body, .table-wrap, .table-wrap > table, .mock-fig, .gh-tabs, .gh-code, .et, .cx-fp-lines, .cx-an-code, .dp-scroll, .rv-body, .sql-result, .sql-t, .fc-stage, .fc-canvas, .ax-static-list';

const near = new Set<HTMLElement>();
let io: IntersectionObserver | null = null;

function scrolls(box: HTMLElement) {
  const { overflowX, overflowY } = getComputedStyle(box);
  const sideways = box.scrollWidth > box.clientWidth + 1 && /auto|scroll/.test(overflowX);
  return { sideways, any: sideways || (box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(overflowY)) };
}

function check(boxes: HTMLElement[]) {
  // read everything first, then write: mixing the two makes the browser lay the page out again for every box
  const found = boxes.map((box) => [box, scrolls(box)] as const);
  for (const [box, { sideways, any }] of found) {
    if (sideways) wideCode(box);
    if (any && !box.hasAttribute('tabindex')) {
      box.tabIndex = 0;
      box.dataset.scrollFocus = '';
    } else if (!any && 'scrollFocus' in box.dataset) {
      box.removeAttribute('tabindex');
      delete box.dataset.scrollFocus;
    }
  }
}

let timer = 0;
let wired = false;

export function wireScrollFocus() {
  near.clear();
  io?.disconnect();
  io = null;
  watchScroll(document);
  if (wired) return;
  wired = true;
  const again = () => check([...near]);
  addEventListener('resize', () => { clearTimeout(timer); timer = window.setTimeout(again, 250); });
  addEventListener('keydown', (e) => { if (e.key === 'Tab') again(); }, true);
  void document.fonts?.ready.then(again);
}

/** Looks after the scrolling boxes inside `root`: the page, or a part that a script has just built. */
export function watchScroll(root: ParentNode) {
  const boxes = root.querySelectorAll<HTMLElement>(BOXES);
  if (typeof IntersectionObserver === 'undefined') { check([...boxes]); return; }
  io ??= new IntersectionObserver((entries) => {
    const now: HTMLElement[] = [];
    for (const { target, isIntersecting } of entries) {
      const box = target as HTMLElement;
      if (isIntersecting) { near.add(box); now.push(box); } else near.delete(box);
    }
    check(now);
  }, { rootMargin: '900px 0px' });
  for (const box of boxes) io.observe(box);
}
