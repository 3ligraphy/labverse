/**
 * A row of links or buttons that never leaves one outside the window. What has no room goes into a list behind a
 * "More" button at the end of the row; the button carries the name of the page you are on when that page is in it.
 *
 *   <nav data-fit-row> <a href="…">Overview</a> <a href="…">Labs</a> … </nav>
 *
 * The styles are in global.css ("rows that fit"): the row is one line high and wraps, so before this script runs (or
 * without it) no item is ever cut in half. An item without room stays in the row, out of sight, so it can be measured.
 */
import { fitCount } from '@/lib/ui/fit';

export interface FitRowOptions {
  /** the things in the row (default: its own links and buttons) */
  items?: string;
  /** what the button says while the current page still shows in the row */
  label?: string;
  /** opens something of its own instead of the list of what is left (the admin menu does) */
  open?: (button: HTMLButtonElement) => void;
  /** the button stays, also when everything fits */
  keep?: boolean;
}

const CHEVRON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
let lists = 0;

const nameOf = (el: HTMLElement) => (el.dataset.fitLabel ?? el.textContent ?? '').replace(/\s+/g, ' ').trim();
const isHere = (el: HTMLElement) => ['aria-current', 'aria-selected', 'aria-pressed'].some((a) => { const v = el.getAttribute(a); return v !== null && v !== 'false'; });

/** A row's item as an entry of the list: a link stays a link, a button presses the one in the row. */
function entry(el: HTMLElement, close: (focus?: boolean) => void): HTMLElement {
  if (el instanceof HTMLAnchorElement) {
    const a = document.createElement('a');
    for (const name of ['href', 'target', 'rel', 'title', 'aria-current', 'data-astro-reload']) if (el.hasAttribute(name)) a.setAttribute(name, el.getAttribute(name)!);
    a.textContent = nameOf(el);
    a.addEventListener('click', () => close());
    return a;
  }
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = nameOf(el);
  if (isHere(el)) b.setAttribute('aria-pressed', 'true');
  b.addEventListener('click', () => { close(true); el.click(); }); // the entry goes: the keyboard goes on from the button
  return b;
}

export function fitRow(row: HTMLElement, { items: pick = ':scope > :is(a, button)', label = 'More', open, keep = false }: FitRowOptions = {}): HTMLButtonElement | null {
  if (row.dataset.fitRow === 'on') return null;
  row.dataset.fitRow = 'on';

  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'fit-more';
  more.hidden = true;
  more.setAttribute('aria-expanded', 'false');
  more.innerHTML = `<span></span>${CHEVRON}`;
  const word = more.firstElementChild as HTMLElement;
  row.append(more);
  const items = () => [...row.querySelectorAll<HTMLElement>(pick)].filter((el) => el !== more && !el.hidden);

  let list: HTMLElement | null = null;
  const inFront = 'popover' in HTMLElement.prototype; // above everything else, so no box around the row can cut the list off
  let listening: AbortController | null = null; // what listens to the page, only while the list is open
  const close = (focus = false) => {
    if (!list || list.hidden) return;
    listening?.abort();
    if (inFront) list.hidePopover();
    list.hidden = true;
    more.setAttribute('aria-expanded', 'false');
    if (focus) more.focus();
  };
  if (!open) {
    list = document.createElement('div');
    list.className = 'fit-list';
    list.id = `fit-list-${++lists}`;
    list.hidden = true;
    if (inFront) list.popover = 'manual';
    more.setAttribute('aria-controls', list.id);
    row.after(list); // next to the row, not in it: the row cuts off what sticks out
  }

  /** under the button, and never past the edge of the window */
  const place = () => {
    if (!list) return;
    const from = inFront ? { left: 0, top: 0 } : (list.offsetParent ?? document.body).getBoundingClientRect();
    const at = more.getBoundingClientRect();
    const edge = 12;
    const left = Math.max(edge, Math.min(at.left, document.documentElement.clientWidth - list.offsetWidth - edge));
    list.style.left = `${Math.round(left - from.left)}px`;
    list.style.top = `${Math.round(at.bottom - from.top + 6)}px`;
    list.style.maxHeight = `${Math.max(160, Math.round(innerHeight - at.bottom - 24))}px`;
  };
  /** while it is open the list keeps to its button: the page scrolls, and the bar at the top gets lower as it does */
  const follow = (was = '') => {
    if (!list || list.hidden || !list.isConnected) return;
    const at = more.getBoundingClientRect();
    if (at.bottom < 0 || at.top > innerHeight) { close(); return; }
    const now = `${at.left} ${at.bottom} ${innerHeight}`;
    if (now !== was) place();
    requestAnimationFrame(() => follow(now));
  };
  const inside = (t: EventTarget | null) => t instanceof Node && (more.contains(t) || Boolean(list?.contains(t)));
  const show = () => {
    if (!list) return;
    list.replaceChildren(...items().filter((el) => el.hasAttribute('data-off')).map((el) => entry(el, close)));
    list.hidden = false;
    if (inFront) list.showPopover();
    more.setAttribute('aria-expanded', 'true');
    listening = new AbortController();
    const { signal } = listening;
    document.addEventListener('pointerdown', (e) => { if (!inside(e.target)) close(); }, { signal });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(inside(document.activeElement)); } }, { signal });
    follow();
  };
  more.addEventListener('click', () => {
    if (open) open(more);
    else if (list?.hidden) show();
    else close();
  });
  for (const part of [more, list]) part?.addEventListener('focusout', (e) => { if (e.relatedTarget && !inside(e.relatedTarget)) close(); });

  const measure = () => {
    if (!row.isConnected || !row.clientWidth) return;
    const all = items();
    const css = getComputedStyle(row);
    const room = row.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
    const gap = parseFloat(css.columnGap) || 0;
    const widths = all.map((el) => el.getBoundingClientRect().width);
    const say = (text: string) => { if (word.textContent !== text) word.textContent = text; };
    say(label);
    more.hidden = false;
    const fits = () => {
      const button = more.getBoundingClientRect().width;
      return keep ? fitCount(widths, room - button - gap, gap) : fitCount(widths, room, gap, button);
    };
    let n = fits();
    const here = all.findIndex(isHere);
    const behind = n < all.length && here >= n;
    if (behind) {
      say(nameOf(all[here]));
      n = Math.min(n, fits());
    }
    more.toggleAttribute('data-here', behind);
    more.setAttribute('aria-label', behind ? `${nameOf(all[here])}: more` : keep ? label : `${label}: ${all.length - n} items`);
    more.hidden = !keep && n === all.length;
    all.forEach((el, i) => el.toggleAttribute('data-off', i >= n));
    if (more.hidden) close();
  };
  let width = 0;
  const watch = new ResizeObserver(() => {
    if (row.clientWidth !== width) close();
    width = row.clientWidth;
    measure();
  });
  watch.observe(row);
  items().forEach((el) => watch.observe(el)); // the web font arrives later and is wider
  // the item you are on can change without a new page (filters, tabs), and items can come and go
  new MutationObserver((list) => { if (list.some((m) => m.target !== more && !more.contains(m.target))) measure(); })
    .observe(row, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-current', 'aria-selected', 'aria-pressed', 'hidden'] });
  measure();
  return more;
}

/** Every row marked in the page with `data-fit-row`. */
export function fitRows(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('[data-fit-row]:not([data-fit-row="on"]):not([data-fit-own])').forEach((row) => fitRow(row));
}
