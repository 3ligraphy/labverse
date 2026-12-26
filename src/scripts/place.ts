/**
 * Keeps the reader's place in long pages. A lab is up to 190,000 px long, and exercises, pictures and far-off code
 * take their real height only after the page has opened. So a link to one part (search, "Continue", a shared link)
 * and a reload both used to end up several screens away. Here the wanted block is held where it belongs until the
 * page has settled or the reader scrolls, taps or types.
 */
export type Box = { children: ArrayLike<Box>; getBoundingClientRect(): { top: number; bottom: number; height: number } };
/** One level of the way to a block: its number among its siblings and where its top was on the screen. */
export type Step = { i: number; top: number };

/** The way to the block at the reading line. Blocks taller than `tall` are entered, so the place is exact inside them. */
export function placeAt(page: Box, line: number, tall: number): Step[] {
  const way: Step[] = [];
  for (let box: Box | undefined = page; box && way.length < 8; ) {
    let found = -1, at = { top: 0, bottom: 0, height: 0 };
    for (let i = 0; i < box.children.length; i++) {
      const r = box.children[i].getBoundingClientRect();
      if (r.height > 0 && r.top <= line) { found = i; at = r; }
    }
    if (found < 0) break;
    way.push({ i: found, top: Math.round(at.top) });
    box = at.height > tall ? box.children[found] : undefined;
  }
  return way;
}

/** The same block after a reload, or the nearest one around it that exists already, with the top it had. */
export function findAgain<T extends Box>(page: T, way: Step[]): { box: T; top: number } | null {
  let box: Box = page, hit: { box: T; top: number } | null = null;
  for (const { i, top } of way) {
    const next = box.children[i];
    if (!next) break;
    hit = { box: next as T, top };
    box = next;
  }
  return hit;
}

/** How this page was opened: through a link, or by coming back to it (reload, back button). `inside` is Astro's word for pages opened after the first one. */
export const wayIn = (first: string, inside: string | null): 'link' | 'back' =>
  (inside ? inside === 'traverse' : first === 'reload' || first === 'back_forward') ? 'back' : 'link';

/* ---------------------------------------------------------------- in the browser */

const QUIET_MS = 3000, MOST_MS = 12_000;
/** the first pixel below the menu bar, plus some air: where a jump puts its target */
export const jumpTop = () => (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--nav-h')) || 64) + 24;
const flow = () => document.querySelector<HTMLElement>('.lab-prose');
const key = (path: string) => `buenova:place:${path}`;
let page = '';
let inside: string | null = null;
let holding: AbortController | null = null;
/** true while the old place is still being put back: what is on screen now is not what the reader chose */
let returning = false;

function save() {
  const lab = flow();
  if (!lab || !page || returning) return;
  try { sessionStorage.setItem(key(page), JSON.stringify(scrollY > 200 ? placeAt(lab, innerHeight * 0.35, innerHeight * 0.6) : [])); } catch { /* storage is off: the browser does what it can */ }
}

/** The saved way; empty = the reader was at the top; null = nothing is known. */
function saved(): Step[] | null {
  try {
    const way = JSON.parse(sessionStorage.getItem(key(page)) ?? 'null') as Step[] | null;
    return Array.isArray(way) && way.every((s) => Number.isInteger(s?.i) && Number.isFinite(s?.top)) ? way : null;
  } catch { return null; }
}

/** Keeps a block at a height on the screen while the page around it changes. */
function hold(find: () => { box: Element; top: number } | null) {
  holding?.abort();
  const mine = (holding = new AbortController());
  const { signal } = mine;
  let quiet = 0;
  const end = () => mine.abort();
  const align = () => {
    clearTimeout(quiet);
    quiet = window.setTimeout(end, QUIET_MS);
    const it = find();
    if (!it || !it.box.getClientRects().length) return;
    const off = it.box.getBoundingClientRect().top - it.top;
    if (Math.abs(off) > 1) scrollTo({ top: scrollY + off, behavior: 'instant' });
  };
  const sizes = new ResizeObserver(align);
  const most = window.setTimeout(end, MOST_MS);
  signal.addEventListener('abort', () => { sizes.disconnect(); clearTimeout(quiet); clearTimeout(most); if (holding === mine) { holding = null; returning = false; } });
  for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) addEventListener(type, end, { signal, passive: true, capture: true });
  sizes.observe(document.body);
}

/** For jumps inside a page: the target stays right under the menu bar while the blocks above it get their height. */
export const holdUnderBar = (target: Element) => hold(() => ({ box: target, top: jumpTop() }));

/** Runs on every page: back to the old place after a reload, or to the part named in the link. */
export function keepPlace() {
  holding?.abort();
  page = location.pathname;
  // a phone may throw a hidden tab away and load it again later: for the reader that is a reload
  const first = (document as Document & { wasDiscarded?: boolean }).wasDiscarded ? 'reload' : ((performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type ?? 'navigate');
  const lab = flow(), way = wayIn(first, inside) === 'back' ? saved() : null;
  if (lab && way) {
    if (way.length) { hold(() => findAgain<Element>(lab, way)); returning = true; }
    return;
  }
  let id = '';
  try { id = decodeURIComponent(location.hash.slice(1)); } catch { /* not a name */ }
  const target = id ? document.getElementById(id) : null;
  if (target) holdUnderBar(target);
}

/** Once per visit: remember the place whenever the page is left. */
export function wirePlace() {
  addEventListener('pagehide', save);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') save(); });
  document.addEventListener('astro:before-preparation', (e) => { save(); inside = (e as Event & { navigationType?: string }).navigationType ?? 'push'; });
}
