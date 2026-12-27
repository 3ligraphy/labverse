/**
 * Wide lists. As soon as a table is wider than its box, a bar with two arrows appears under it and stays at the
 * bottom of the window for as long as the list is on the screen. The other half is always one press away, however
 * long the list is. (Before, the only way was the browser's own bar under the last row.)
 *
 * It works for every `.table-wrap` (`.mk-tablewrap` on Marking) and everything marked `data-wide`. First make a list fit;
 * this is for what stays wide. Code gets the bar too when it is so tall that its own bar is out of sight (`wideCode`,
 * called by scroll-focus.ts for the code near the screen).
 * The box itself can be reached with Tab and moved with the arrow keys, so the bar is for the mouse and the finger only.
 */
import { barFor, scrollAt, stepFor, type Sideways } from '../lib/ui/wide.ts';

const WIDE = '.table-wrap, .mk-tablewrap, [data-wide]';
const ARROW = (d: string) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;

/** What a screen reader calls the list: its own label, its caption, or the heading above it. */
function nameOf(box: HTMLElement, what: string): string {
  const caption = box.querySelector('caption')?.textContent?.trim();
  if (caption) return caption;
  const part = box.closest('section, article, aside, [aria-labelledby]');
  const heading = part?.querySelector('h1, h2, h3, h4')?.textContent?.replace(/\s+/g, ' ').trim();
  return heading ? `${heading}: ${what}` : what[0].toUpperCase() + what.slice(1);
}

/** The bars on the screen now: while there is one, the staff bar in the corner moves up (global.css). */
const shown = new Set<HTMLElement>();
function tell(rail: HTMLElement, on: boolean): void {
  if (on) shown.add(rail);
  else shown.delete(rail);
  for (const r of shown) if (!r.isConnected) shown.delete(r); // of a page that is gone
  document.documentElement.toggleAttribute('data-rail', shown.size > 0);
  notice();
}
/** An announcement also stands at the bottom of the window: the bar goes on top of it. */
function notice(): void {
  const tops = [...document.querySelectorAll<HTMLElement>('.ann, .mann')].filter((el) => el.offsetHeight > 0).map((el) => el.getBoundingClientRect().top);
  const high = tops.length && shown.size ? Math.max(0, Math.round(innerHeight - Math.min(...tops))) : 0;
  document.documentElement.style.setProperty('--notice', `${high}px`);
}

/** Every bar's look at its list. A list says so when its own size changes, but not when only the window does. */
const looks = new WeakMap<Element, () => void>();

function watch(box: HTMLElement, code = false): void {
  if (box.dataset.reach) return;
  box.dataset.reach = 'off';

  const rail = document.createElement('div');
  rail.className = 'wide-rail';
  rail.hidden = true;
  rail.setAttribute('aria-hidden', 'true');
  rail.innerHTML = `<button type="button" tabindex="-1" title="Move left">${ARROW('m15 6-6 6 6 6')}</button><div class="wide-track"><i></i></div><button type="button" tabindex="-1" title="Move right">${ARROW('m9 6 6 6-6 6')}</button>`;
  const [back, track, on] = [...rail.children] as [HTMLButtonElement, HTMLElement, HTMLButtonElement];
  const handle = track.firstElementChild as HTMLElement;
  box.after(rail);

  const list = (): Sideways => ({ left: box.scrollLeft, view: box.clientWidth, all: box.scrollWidth });
  /** the first column that stays in place while the rest moves under it */
  const held = () => {
    const first = box.querySelector<HTMLElement>('th, td');
    return first && getComputedStyle(first).position === 'sticky' ? first.offsetWidth : 0;
  };
  const draw = () => {
    const now = list();
    const { size, at } = barFor(now, track.clientWidth);
    handle.style.width = `${size}px`;
    handle.style.transform = `translateX(${at}px)`;
    back.disabled = now.left <= 1;
    on.disabled = now.left >= now.all - now.view - 1;
  };
  const check = () => {
    if (!box.isConnected) return;
    const wide = box.clientWidth > 0 && box.scrollWidth - box.clientWidth > 1 && (!code || tall(box));
    if (wide !== (box.dataset.reach === 'on')) {
      box.dataset.reach = wide ? 'on' : 'off';
      rail.hidden = !wide;
      tell(rail, wide && !rail.hasAttribute('data-out'));
      if (wide) {
        // in a grid or a column the bar would stand one gap below its list
        const around = getComputedStyle(box.parentElement!);
        rail.style.marginTop = /grid|flex/.test(around.display) ? `-${parseFloat(around.rowGap) || 0}px` : '';
        if (!box.hasAttribute('tabindex')) { box.tabIndex = 0; box.dataset.reachTab = ''; }
        if (!box.hasAttribute('role')) { box.setAttribute('role', 'region'); box.dataset.reachRole = ''; }
        if (!box.hasAttribute('aria-label') && !box.hasAttribute('aria-labelledby')) { box.setAttribute('aria-label', nameOf(box, code ? 'code' : 'list')); box.dataset.reachName = ''; }
      } else {
        if (box.dataset.reachTab === '') { box.removeAttribute('tabindex'); delete box.dataset.reachTab; }
        if (box.dataset.reachRole === '') { box.removeAttribute('role'); delete box.dataset.reachRole; }
        if (box.dataset.reachName === '') { box.removeAttribute('aria-label'); delete box.dataset.reachName; }
      }
    }
    if (!wide) return;
    // the round "to the top" button stands in the corner (16 + 44 px): the bar ends before it, so both can be pressed
    rail.style.marginRight = `${Math.max(6, Math.round(box.getBoundingClientRect().right - document.documentElement.clientWidth + 68))}px`;
    draw();
  };

  const smooth = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth') as ScrollBehavior;
  const move = (way: number) => box.scrollBy({ left: way * stepFor(box.clientWidth, held()), behavior: smooth() });
  back.addEventListener('click', () => move(-1));
  on.addEventListener('click', () => move(1));
  track.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const start = track.getBoundingClientRect().left;
    const grab = handle.getBoundingClientRect();
    // hold the handle where it was taken; a press beside it brings its middle there
    const inHand = e.clientX >= grab.left && e.clientX <= grab.right ? e.clientX - grab.left : grab.width / 2;
    const go = (x: number) => { box.scrollLeft = scrollAt(x - start - inHand, list(), track.clientWidth); };
    const drag = (m: PointerEvent) => go(m.clientX);
    const stop = () => { track.removeEventListener('pointermove', drag); delete rail.dataset.drag; };
    track.setPointerCapture(e.pointerId);
    rail.dataset.drag = '';
    track.addEventListener('pointermove', drag);
    track.addEventListener('pointerup', stop, { once: true });
    track.addEventListener('pointercancel', stop, { once: true });
    go(e.clientX);
  });
  box.addEventListener('scroll', draw, { passive: true });

  // the bar belongs to its list: when the list is not on the screen, neither is the bar
  new IntersectionObserver((list) => {
    const seen = list[list.length - 1].isIntersecting;
    rail.toggleAttribute('data-out', !seen);
    tell(rail, seen && !rail.hidden);
  }).observe(box);
  const size = new ResizeObserver(check);
  size.observe(box);
  // the list is often filled in later
  const inner = () => { for (const kid of box.children) size.observe(kid); };
  inner();
  new MutationObserver(() => { inner(); check(); }).observe(box, { childList: true });
  looks.set(rail, check);
  check();
}

/**
 * So tall that its own bar, under the last line, is often not on the screen. Measured without that bar (clientHeight):
 * it goes when ours comes, and a box right at the limit would switch on and off for ever.
 */
const tall = (box: HTMLElement, part = 0.6) => box.clientHeight > innerHeight * part;

/**
 * A box with code that is wider than its place: gets the bar as soon as it is tall as well. (Code can still grow a little.)
 * Code laid into a frame (`position: absolute`) only when that frame keeps a place for the bar, as the code tours do.
 */
export function wideCode(box: HTMLElement): void {
  if (box.matches(WIDE) || !tall(box, 0.4)) return;
  if (getComputedStyle(box).position !== 'absolute' || box.matches('.ct-code')) watch(box, true);
}

let looking = false;
/** Watches every wide list in the page, also the ones a script draws later. */
export function wideLists(): void {
  document.querySelectorAll<HTMLElement>(WIDE).forEach((box) => watch(box));
  if (looking) return;
  looking = true;
  let turn = 0;
  addEventListener('resize', () => {
    cancelAnimationFrame(turn);
    turn = requestAnimationFrame(() => document.querySelectorAll('.wide-rail').forEach((rail) => looks.get(rail)?.()));
  });
  let due = 0;
  new MutationObserver((list) => {
    if (due || !list.some((m) => m.addedNodes.length)) return;
    due = requestAnimationFrame(() => { due = 0; wideLists(); });
  }).observe(document.documentElement, { childList: true, subtree: true });
}
