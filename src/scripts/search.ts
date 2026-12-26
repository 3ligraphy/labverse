/**
 * Command-palette search over the whole site. Inside a module its own index loads first and its results come first;
 * everything else follows under "In other modules". Outside a module (home, All modules, admin) every module is searched
 * together. Switching modules resets the results and ignores answers that arrive late.
 */
import { getMe } from './me';
import type { SearchItem as Item } from '@/lib/platform/search';

/** the index of the whole site; any other index belongs to one module */
const SITE = '/api/search';
const KIND_ORDER = ['Module', 'Page', 'Staff', 'Lab', 'Lecture', 'Coursework', 'Project', 'Command', 'Tool', 'Setup', 'Rubric', 'Troubleshooting', 'Resource', 'Extra'];
const ICONS: Record<string, string> = {
  Module: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
  Staff: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  Lecture: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M12 16v4M8 21h8"/>',
  Rubric: '<path d="M9 6h11M9 12h11M9 18h11M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2"/>',
  Page: '<path d="M4 5h16M4 12h16M4 19h10"/>',
  Lab: '<path d="M9 3h6M10 3v6L4.5 18.5A1.7 1.7 0 0 0 6 21h12a1.7 1.7 0 0 0 1.5-2.5L14 9V3"/><path d="M7.5 15h9"/>',
  Coursework: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
  Project: '<path d="M12 15 9 12a15 15 0 0 1 9-9c1.3 0 3 1.7 3 3a15 15 0 0 1-9 9Z"/><path d="M9 12H4s.6-3 2-4c1.6-1 5 0 5 0M12 15v5s3-.6 4-2c1-1.6 0-5 0-5"/>',
  Command: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3M13 15h4"/>',
  Tool: '<path d="M12.7 6.3a4 4 0 0 0 5 5L19 13l-8 8-3-3 8-8-1.3-1.3a4 4 0 0 1-5-5L11 2l1.7 4.3Z"/>',
  Setup: '<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>',
  Troubleshooting: '<rect x="7" y="7" width="10" height="13" rx="5"/><path d="M12 7V4M3 12h4M17 12h4M4 18l3-2M20 18l-3-2"/>',
  Resource: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5v14Z"/>',
  Extra: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8Z"/>',
};
const LABEL: Record<string, string> = { Module: 'Modules', Staff: 'Staff pages', Lecture: 'Lectures', Rubric: 'Rubric', Page: 'Pages', Lab: 'Labs', Coursework: 'Coursework', Project: 'Project', Command: 'Commands', Tool: 'Tools', Setup: 'Setup guides', Troubleshooting: 'Troubleshooting', Resource: 'Resources', Extra: 'Extra learning' };

/** this module's items (outside a module: everything) */
let index: Item[] | null = null;
/** inside a module: the items of every other module */
let others: Item[] = [];
let loading: Promise<Item[]> | null = null;
let indexUrl = '';
/** the indexes of the rest of the site, loaded once each when search first opens */
const extra = new Map<string, Promise<Item[]>>();
let loadError = false;
let active = 0;
let filter = 'All';
let returnFocus: HTMLElement | null = null;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');

function syncContext() {
  const next = document.querySelector<HTMLElement>('[data-search]')?.dataset.searchIndex ?? SITE;
  if (next !== indexUrl) {
    indexUrl = next;
    index = null;
    others = [];
    loading = null;
    active = 0;
    filter = 'All';
    loadError = false;
    document.querySelector('[data-search-filters]')?.replaceChildren();
    document.querySelector('[data-search-input]')?.removeAttribute('aria-activedescendant');
  }
}
function load() {
  syncContext();
  if (index) return Promise.resolve(index);
  const requested = indexUrl;
  loading ??= fetch(requested, { cache: 'no-store' }).then((r) => {
    if (!r.ok) throw new Error('Search unavailable');
    return r.json();
  }).then((d: Item[]) => {
    if (!Array.isArray(d)) throw new Error('Invalid search index');
    if (indexUrl === requested) { index = d; loadError = false; }
    return d;
  }).catch((error) => {
    if (indexUrl === requested) { loading = null; loadError = true; }
    throw error;
  });
  return loading;
}

const fetchItems = (url: string) => {
  let items = extra.get(url);
  if (!items) {
    items = fetch(url).then((r) => { if (!r.ok) throw new Error('Search unavailable'); return r.json() as Promise<Item[]>; });
    extra.set(url, items);
    items.catch(() => extra.delete(url)); // asked again the next time search opens
  }
  return items;
};
/** The rest of the site, and the admin pages for staff. A part that cannot load is left out; `done` runs after each one. */
function loadRest(done: () => void) {
  const requested = indexUrl;
  const urls = (document.querySelector<HTMLElement>('[data-search]')?.dataset.searchMore ?? '').split(' ').filter(Boolean);
  const staff = getMe<{ staff?: boolean }>().then((me) => (me?.staff ? import('./search-staff').then((m) => m.STAFF_PAGES) : []));
  for (const part of [...urls.map(fetchItems), staff]) void part.then((items) => {
    if (indexUrl !== requested || !index || !Array.isArray(items)) return;
    const known = new Set([...index, ...others].map((i) => i.u));
    const fresh = items.filter((i) => !known.has(i.u));
    if (requested === SITE) index = [...index, ...fresh];
    else others = [...others, ...fresh];
    done();
  }).catch(() => { /* this part of the site stays out of the results */ });
}

function highlight(text: string, terms: string[]) {
  let out = esc(text);
  terms.filter((t) => t.length > 1).forEach((t) => {
    const re = new RegExp(`(${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'ig');
    out = out.replace(re, '<mark>$1</mark>');
  });
  return out;
}

function score(item: Item, terms: string[]) {
  const t = norm(item.t), d = norm(item.d), s = norm(item.s || ''), m = norm(item.m || '');
  let total = 0;
  for (const term of terms) {
    let best = 0;
    if (t === term) best = 100;
    else if (t.startsWith(term)) best = 60;
    else if (new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(t)) best = 45;
    else if (t.includes(term)) best = 30;
    else if (m.includes(term)) best = 22;
    else if (d.includes(term)) best = 14;
    else if (s.includes(term)) best = 8;
    if (!best) return 0;
    total += best;
  }
  return total + (item.k === 'Module' ? 6 : item.k === 'Page' ? 4 : 0);
}

function run(q: string) {
  const terms = norm(q).split(/\s+/).filter(Boolean);
  const wanted = (i: Item) => filter === 'All' || i.k === filter;
  const pool = (index || []).filter(wanted);
  if (!terms.length) {
    // before typing: this module's sections, or (outside a module) the modules and the site's own pages
    const start = (i: Item) => i.k === 'Module' || (i.k === 'Page' && (indexUrl !== SITE || !i.g));
    return { results: filter === 'All' ? pool.filter(start) : pool.slice(0, 40), elsewhere: [], terms };
  }
  const best = (items: Item[], max: number) => items
    .map((i) => ({ i, s: score(i, terms) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || KIND_ORDER.indexOf(a.i.k) - KIND_ORDER.indexOf(b.i.k))
    .slice(0, max)
    .map((x) => x.i);
  return { results: best(pool, 40), elsewhere: best(others.filter(wanted), 8), terms };
}

const ELSEWHERE = 'In other modules';
function render(q: string) {
  const box = document.querySelector<HTMLElement>('[data-search-results]');
  if (!box) return;
  document.querySelector('[data-search-input]')?.removeAttribute('aria-activedescendant');
  if (loadError) {
    box.innerHTML = '<div class="sp-empty"><strong>Search is unavailable.</strong><span>Close and reopen search to try again.</span></div>';
    return;
  }
  if (!index) {
    box.innerHTML = '<div class="sp-loading" aria-label="Loading"><div></div><div></div><div></div></div>';
    return;
  }
  const { results, elsewhere, terms } = run(q);
  active = 0;
  if (!results.length && !elsewhere.length) {
    box.innerHTML = `<div class="sp-empty"><strong>Nothing found${q.trim() ? ` for “${esc(q.trim())}”` : ''}.</strong><span class="faint">Try one shorter word, or <a class="sp-all" href="/modules">open All modules</a>.</span></div>`;
    return;
  }
  // group preserving rank order of first appearance when searching; kind order when browsing
  const groups = new Map<string, Item[]>();
  const order = terms.length ? results : [...results].sort((a, b) => KIND_ORDER.indexOf(a.k) - KIND_ORDER.indexOf(b.k));
  const cap = terms.length && filter === 'All' ? 5 : Infinity; // keep every kind visible
  order.forEach((r) => {
    if (!groups.has(r.k)) groups.set(r.k, []);
    const g = groups.get(r.k)!;
    if (g.length < cap) g.push(r);
  });
  if (elsewhere.length) groups.set(ELSEWHERE, elsewhere);
  let n = 0;
  box.innerHTML = [...groups.entries()]
    .map(([k, items]) =>
      `<div class="sp-group" role="presentation">${k === ELSEWHERE ? k : terms.length || indexUrl === SITE ? LABEL[k] ?? k : 'Jump to'}</div>` +
      items
        .map((it) => {
          const id = `sp-opt-${n}`;
          const html = `<a href="${esc(it.u)}" class="sp-item" role="option" id="${id}" data-i="${n}" aria-selected="${n === 0}">
            <span class="ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${ICONS[it.k] || ICONS.Page}</svg></span>
            <span style="min-width:0"><div class="t">${it.k === 'Command' ? `<code>${highlight(it.t, terms)}</code>` : highlight(it.t, terms)}</div><div class="d">${it.g && (k === ELSEWHERE || indexUrl === SITE) ? `<b>${esc(it.g)}</b>${it.d ? ' · ' : ''}` : ''}${highlight(it.d, terms)}</div></span>
            <span class="meta">${esc(it.m || '')}</span></a>`;
          n++;
          return html;
        })
        .join(''),
    )
    .join('');
  document.querySelector('[data-search-input]')?.setAttribute('aria-activedescendant', 'sp-opt-0');
}

function renderFilters() {
  const bar = document.querySelector<HTMLElement>('[data-search-filters]');
  if (!bar || !index) return;
  const kinds = KIND_ORDER.filter((k) => k !== 'Page' && (index!.some((i) => i.k === k) || others.some((i) => i.k === k)));
  bar.innerHTML = ['All', ...kinds]
    .map((k) => `<button type="button" class="chip" data-filter="${k}" aria-pressed="${k === filter}">${k === 'All' ? 'All' : LABEL[k]}</button>`)
    .join('');
}

function setActive(i: number) {
  const items = Array.from(document.querySelectorAll<HTMLElement>('.sp-item'));
  if (!items.length) return;
  active = (i + items.length) % items.length;
  items.forEach((el, k) => el.setAttribute('aria-selected', String(k === active)));
  items[active].scrollIntoView({ block: 'nearest' });
  document.querySelector('[data-search-input]')?.setAttribute('aria-activedescendant', items[active].id);
}

export function openSearch(prefill = '') {
  const root = document.querySelector<HTMLElement>('[data-search]');
  if (!root || !root.hidden) return;
  returnFocus = document.activeElement as HTMLElement;
  root.hidden = false;
  document.body.style.overflow = 'hidden';
  const input = root.querySelector<HTMLInputElement>('[data-search-input]')!;
  syncContext();
  loadError = false;
  input.value = prefill;
  input.focus();
  render(prefill);
  const show = () => { if (root === document.querySelector('[data-search]') && !root.hidden) { renderFilters(); render(input.value); } };
  load().then(() => { show(); loadRest(show); })
    .catch(() => { if (root === document.querySelector('[data-search]')) render(input.value); });
}
function closeSearch() {
  const root = document.querySelector<HTMLElement>('[data-search]');
  if (!root || root.hidden) return;
  root.hidden = true;
  document.body.style.overflow = '';
  returnFocus?.focus?.();
}

export function initSearch() {
  document.addEventListener('astro:before-swap', closeSearch);
  document.addEventListener('astro:page-load', syncContext);
  document.addEventListener('keydown', (e) => {
    const root = document.querySelector<HTMLElement>('[data-search]');
    const open = root && !root.hidden;
    const typing = /INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement).tagName) || (e.target as HTMLElement).isContentEditable;
    if ((e.key === 'k' || e.key === 'K') && (e.metaKey || e.ctrlKey)) { e.preventDefault(); open ? closeSearch() : openSearch(); return; }
    if (e.key === '/' && !typing && !open) {
      e.preventDefault();
      // pages with their own filter (e.g. Command Handbook) focus it instead
      const local = document.querySelector<HTMLInputElement>('[data-local-search]');
      local ? (local.focus(), local.select()) : openSearch();
      return;
    }
    if (!open) return;
    if (e.key === 'Escape') { e.preventDefault(); closeSearch(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setActive(active + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(active - 1); }
    else if (e.key === 'Enter') {
      const el = document.querySelectorAll<HTMLAnchorElement>('.sp-item')[active];
      if (el) { e.preventDefault(); closeSearch(); el.click(); }
    } else if (e.key === 'Tab') {
      // keep focus inside dialog
      const f = Array.from(root!.querySelectorAll<HTMLElement>('input, button, a[href]'));
      const i = f.indexOf(document.activeElement as HTMLElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
    }
  });
  document.addEventListener('input', (e) => {
    const t = e.target as HTMLElement;
    if (t.matches('[data-search-input]')) render((t as HTMLInputElement).value);
  });
  document.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const opener = t.closest<HTMLElement>('[data-search-open]');
    if (opener) { openSearch(opener.dataset.searchQuery || ''); return; }
    if (t.closest('[data-search-close]')) { closeSearch(); return; }
    const f = t.closest<HTMLElement>('[data-filter]');
    if (f) {
      filter = f.dataset.filter!;
      renderFilters();
      const input = document.querySelector<HTMLInputElement>('[data-search-input]')!;
      render(input.value);
      input.focus();
      return;
    }
    if (t.closest('.sp-item')) closeSearch();
  });
  document.addEventListener('mousemove', (e) => {
    const it = (e.target as HTMLElement).closest?.<HTMLElement>('.sp-item');
    if (it && Number(it.dataset.i) !== active) setActive(Number(it.dataset.i));
  });
  // warm the index when idle so first open is instant
  const idle = (window as any).requestIdleCallback || ((cb: () => void) => setTimeout(cb, 1500));
  idle(() => load().catch(() => {}));
}
