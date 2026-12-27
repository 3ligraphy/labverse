/**
 * Pages that keep themselves up to date (live class, schedule, booking, marks sheet) exchange parts of the page for
 * fresh ones. What a person is in the middle of has to survive that:
 *   - a click: nothing is exchanged between pressing and releasing, or the click is lost
 *   - an open menu, a half-typed field, a card being dragged: the exchange waits until they are done
 *   - the keyboard's place: the fresh copy of the focused button gets the focus back
 */

import { isOpen } from './menus.ts';

/** how long a menu or a field counts as "in use" after the last touch */
const MENU_MS = 60_000;
const FIELD_MS = 15_000;
/** a release that never arrives (mouse let go outside of the window) must not stop the page for good */
const PRESS_MS = 10_000;
/** the click follows the release, on touch screens a moment later */
const CLICK_MS = 60;
const AGAIN_MS = 1000;

const TEXT = 'textarea, input:not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="file"]):not([type="color"]), [contenteditable="true"]';

let pressed = false;
let dragging = false;
let typing: EventTarget | null = null; // the field with text in it that is not saved yet
let touched = -Infinity;
let timer: ReturnType<typeof setTimeout> | undefined;
const waiting = new Map<HTMLElement, () => void>();

const touch = () => { touched = performance.now(); };
const release = () => { pressed = false; soon(); };

if (typeof document !== 'undefined') {
  const on = (type: string, run: (e: Event) => void) => document.addEventListener(type, run, { capture: true, passive: true });
  on('pointerdown', () => { pressed = true; touch(); });
  on('pointermove', (e) => { if (pressed) { if ((e as PointerEvent).buttons) touch(); else release(); } });
  on('pointerup', release);
  on('pointercancel', release);
  on('keydown', touch);
  on('input', (e) => { touch(); if (e.target instanceof Element && e.target.matches(TEXT)) typing = e.target; });
  on('change', () => { typing = null; touched = -Infinity; release(); }); // chosen or entered: that is done
  on('focusout', (e) => { if (e.target === typing) typing = null; soon(); });
  on('dragstart', () => { dragging = true; touch(); });
  on('dragover', touch);
  for (const end of ['dragend', 'drop']) on(end, () => { dragging = false; soon(); });
}

/** Draws a part of the page again after a refresh: at once, or as soon as the person is done with what they are doing in it. */
export function calmly(root: HTMLElement, draw: () => void): void {
  if (busy(root)) {
    waiting.set(root, draw); // only the newest drawing counts
    soon(AGAIN_MS);
    return;
  }
  waiting.delete(root);
  keepPlace(root, draw);
}

/** Draws a part of the page again at once; the fresh copy of the focused control gets the focus back. */
export function keepPlace(root: HTMLElement, draw: () => void): void {
  const old = document.activeElement;
  const find = old && old !== root && root.contains(old) ? way(root, old) : null;
  const from = old instanceof HTMLInputElement || old instanceof HTMLTextAreaElement ? old.selectionStart : null;
  const to = old instanceof HTMLInputElement || old instanceof HTMLTextAreaElement ? old.selectionEnd : null;
  draw();
  if (!find || root.contains(old) || (document.activeElement && document.activeElement !== document.body)) return;
  const fresh = find();
  fresh?.focus({ preventScroll: true });
  if (from !== null && (fresh instanceof HTMLInputElement || fresh instanceof HTMLTextAreaElement)) fresh.setSelectionRange(from, to);
}

function busy(root: HTMLElement): boolean {
  const since = performance.now() - touched;
  if (pressed && since < PRESS_MS) return true;
  if (dragging && since < MENU_MS) return true;
  const at = document.activeElement;
  if (!at || !root.contains(at)) return false;
  if (at === typing || isOpen(at)) return true;
  return since < (at.matches('select') ? MENU_MS : at.matches(TEXT) ? FIELD_MS : 0);
}

function soon(ms = CLICK_MS): void {
  clearTimeout(timer);
  if (waiting.size) timer = setTimeout(run, ms);
}

function run(): void {
  for (const [root, draw] of [...waiting]) {
    if (!root.isConnected) waiting.delete(root); // another page by now
    else if (!busy(root)) { waiting.delete(root); keepPlace(root, draw); }
  }
  soon(AGAIN_MS); // still at work: look again
}

/** a row's own name; without one it is known by its place among its like */
const keyOf = (x: Element) => x.id || x.getAttribute('data-key') || '';

/** The way from the area to a control inside it, to be walked again in the fresh copy. A named row that is gone ends it: no neighbour gets the focus. */
function way(root: HTMLElement, control: Element): () => HTMLElement | null {
  const steps: { tag: string; key: string; nth: number }[] = [];
  for (let x = control; x !== root; x = x.parentElement!) {
    steps.unshift({ tag: x.tagName, key: keyOf(x), nth: [...x.parentElement!.children].filter((c) => c.tagName === x.tagName).indexOf(x) });
  }
  return () => {
    let at: Element | undefined = root;
    for (const { tag, key, nth } of steps) {
      const like: Element[] = [...at.children].filter((c) => c.tagName === tag);
      at = key ? like.find((c) => keyOf(c) === key) : like[nth];
      if (!at) return null;
    }
    return at as HTMLElement;
  };
}
