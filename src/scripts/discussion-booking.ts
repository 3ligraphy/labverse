import type { Slot } from '@/lib/discussion/core';
import { safeFetch } from './net';
import { calmly, keepPlace } from './redraw';

export const formatSlot = (slot: Slot) => `${new Date(slot.start).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })} · ${slot.minutes} min`;

export class DiscussionRequestError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function discussionRequest<T>(url: string, body?: object | Blob, headers: Record<string, string> = {}): Promise<T> {
  const response = await safeFetch(url, body === undefined ? { cache: 'no-store' } : {
    method: 'POST',
    headers: { 'content-type': body instanceof Blob ? body.type : 'application/json', ...headers },
    body: body instanceof Blob ? body : JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) throw new DiscussionRequestError(data?.error || 'The server had a problem. Try again in a moment.', response.status);
  return data;
}

type BookingState = {
  signedIn: boolean;
  leader: string | null;
  groups: number[];
  changeWindowMs: number;
  slots: Slot[];
  reservations: (Slot & { group: number })[];
};

const POLL_MS = 60000;
const time = (d: Date) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const endOf = (s: Slot) => new Date(Date.parse(s.start) + s.minutes * 60000);
const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
/** a slot on the extra day whose date is not announced yet (staff set it later; the time stays) */
const tbd = (s: { tbd?: boolean; draft?: boolean }) => Boolean(s.tbd || s.draft);
const TBD_KEY = 'tbd';
const TBD_TEXT = 'Date to be announced soon';
const shortDay = (d: Date) => d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
};

function icsFor(slot: Slot, group: number, course: string) {
  const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const esc = (s: string) => s.replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\n/g, '\\n');
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//LabVerse//Discussion booking//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'BEGIN:VEVENT', `UID:${slot.id}@labverse`, `DTSTAMP:${stamp(new Date())}`,
    `DTSTART:${stamp(new Date(slot.start))}`, `DTEND:${stamp(endOf(slot))}`,
    `SUMMARY:${esc(`Project discussion · Group ${group}`)}`,
    `DESCRIPTION:${esc(`${course} final project discussion for group ${group}.`)}`,
    ...(slot.location ? [`LOCATION:${esc(slot.location)}`] : []),
    'BEGIN:VALARM', 'TRIGGER:-PT30M', 'ACTION:DISPLAY', 'DESCRIPTION:Project discussion', 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n');
}

export function initBooking() {
  const found = document.querySelector<HTMLElement>('[data-booking]');
  if (!found || found.dataset.ready || !found.querySelector('[data-bk-app]')) return;
  const root: HTMLElement = found;
  root.dataset.ready = 'true';
  const $ = <T extends HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
  const endpoint = `/api/discussion?module=${encodeURIComponent(root.dataset.booking!)}&booking`;
  const course = root.dataset.course || '';
  const status = $('[data-bk-status]');
  const loading = $('[data-bk-loading]');
  const empty = $('[data-bk-empty]');
  const leaderId = $('[data-bk-leader]');
  const groupBox = $('[data-bk-groups]');
  const ticket = $('[data-bk-ticket]');
  const picker = $('[data-bk-picker]');
  const pickerTitle = $('[data-bk-picker-title]');
  const pickerCancel = $<HTMLButtonElement>('[data-bk-picker-cancel]');
  const days = $('[data-bk-days]');
  const times = $<HTMLFieldSetElement>('[data-bk-times]');
  const timesGrid = $('[data-bk-times-grid]');
  const timesLegend = $('[data-bk-times-legend]');
  const noSlots = $('[data-bk-noslots]');
  const note = $('[data-bk-note]');
  const bar = $('[data-bk-bar]');
  const barText = $('[data-bk-bar-text]');
  const confirmBtn = $<HTMLButtonElement>('[data-bk-confirm]');
  const dialog = $<HTMLDialogElement>('[data-bk-dialog]');
  const dialogText = $('[data-bk-dialog-text]');
  const steps = [...root.querySelectorAll<HTMLElement>('[data-bk-step]')];

  let state: BookingState | null = null;
  let group: number | null = null;
  let day: string | null = null;
  let selected: string | null = null;
  let changing = false;
  let busy = false;
  let timer = 0;

  const say = (message: string, tone: 'info' | 'ok' | 'error' = 'info') => {
    status.textContent = message;
    status.dataset.tone = tone;
    status.hidden = !message;
  };
  const sayError = (e: unknown) => say(e instanceof Error ? e.message : 'Something went wrong. Try again.', 'error');
  const reservation = () => state?.reservations.find((r) => r.group === group) ?? null;
  const locked = (r: Slot) => Date.parse(r.start) - Date.now() <= (state?.changeWindowMs ?? 0);

  function setStep(n: number) {
    steps.forEach((s, i) => {
      s.dataset.state = i + 1 < n ? 'done' : i + 1 === n ? 'current' : 'todo';
      if (i + 1 === n) s.setAttribute('aria-current', 'step'); else s.removeAttribute('aria-current');
    });
  }

  function renderGroups() {
    const list = state!.groups;
    groupBox.replaceChildren();
    groupBox.hidden = !list.length;
    if (!list.length) return;
    if (list.length === 1) {
      const chip = el('p', 'bk-chip');
      chip.append(el('span', 'bk-chip-dot'), el('span', '', `Group ${list[0]}`), el('span', 'bk-chip-sub', 'Your group'));
      groupBox.append(chip);
      return;
    }
    const label = el('p', 'bk-label', 'Booking for');
    label.id = 'bk-group-label';
    const seg = el('div', 'bk-seg');
    seg.setAttribute('role', 'radiogroup');
    seg.setAttribute('aria-labelledby', 'bk-group-label');
    for (const g of list) {
      const id = `bk-group-${g}`;
      const input = el('input', 'sr-only');
      Object.assign(input, { type: 'radio', name: 'bk-group', id, value: String(g), checked: g === group });
      const lab = el('label', 'bk-seg-item');
      lab.htmlFor = id;
      lab.append(el('span', '', `Group ${g}`));
      if (state!.reservations.some((r) => r.group === g)) lab.append(el('span', 'bk-seg-badge', 'Booked'));
      seg.append(input, lab);
    }
    groupBox.append(label, seg);
  }

  function renderTicket() {
    const r = reservation();
    ticket.hidden = !r;
    if (!r) return;
    const start = new Date(r.start);
    const later = tbd(r);
    $('[data-bk-t-month]').textContent = later ? 'Date' : start.toLocaleDateString([], { month: 'short' });
    $('[data-bk-t-day]').textContent = later ? 'TBA' : String(start.getDate());
    $('[data-bk-t-date]').textContent = later ? `${TBD_TEXT}. We will email you the day; your time stays the same.` : start.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
    $('[data-bk-ics]').hidden = later;
    $('[data-bk-t-time]').textContent = `${time(start)} – ${time(endOf(r))}`;
    const loc = $('[data-bk-t-loc]');
    loc.hidden = false;
    loc.querySelector('span')!.textContent = r.location || 'Location to be announced';
    loc.dataset.tbd = r.location ? 'false' : 'true';
    $('[data-bk-t-meta]').textContent = `${r.minutes} min · Group ${r.group}`;
    // course staff moved the discussion: say so, with the old time
    const moved = (r as Slot).moved;
    if (moved && !later) $('[data-bk-t-meta]').textContent += ` · moved by course staff from ${shortDay(new Date(moved.from))} ${time(new Date(moved.from))}`;
    // only the member who booked can change or cancel it
    const other = Boolean(r.by && state?.leader && r.by !== state.leader);
    const isLocked = locked(r) || other;
    if (other) $('[data-bk-t-meta]').textContent += ` · booked by ${r.by}`;
    $('[data-bk-t-actions]').hidden = isLocked;
    $('[data-bk-t-locked]').hidden = !isLocked;
    $('[data-bk-t-locked]').textContent = other ? `Your teammate ${r.by} booked this slot, so only they can change or cancel it.` : 'Your discussion is within 2 hours — contact course staff to change it.';
    $('[data-bk-change]').setAttribute('aria-expanded', String(changing));
  }

  function slotsByDay() {
    const map = new Map<string, Slot[]>();
    for (const s of state!.slots) {
      const k = tbd(s) ? TBD_KEY : dayKey(new Date(s.start));
      map.set(k, [...(map.get(k) ?? []), s]);
    }
    return map;
  }

  function renderPicker() {
    const r = reservation();
    const show = Boolean(group !== null && (!r || (changing && !locked(r))));
    picker.hidden = !show;
    if (!show) { bar.hidden = true; return; }
    pickerTitle.textContent = r ? 'Pick a new time' : 'Pick a time';
    pickerCancel.hidden = !r;
    const map = slotsByDay();
    noSlots.hidden = map.size > 0;
    days.hidden = times.hidden = map.size === 0;
    if (!day || !map.has(day)) day = map.keys().next().value ?? null;
    days.replaceChildren();
    for (const [k, list] of map) {
      const d = new Date(list[0].start);
      const b = el('button', 'bk-day');
      b.type = 'button';
      b.dataset.day = b.dataset.key = k;
      b.setAttribute('aria-pressed', String(k === day));
      if (k === TBD_KEY) b.classList.add('bk-day-tbd');
      b.append(
        el('span', 'bk-day-wd', k === TBD_KEY ? 'Extra day' : d.toLocaleDateString([], { weekday: 'short' })),
        el('span', 'bk-day-num', k === TBD_KEY ? 'TBA' : String(d.getDate())),
        el('span', 'bk-day-mo', k === TBD_KEY ? 'Date soon' : d.toLocaleDateString([], { month: 'short' })),
        el('span', 'bk-day-count', `${list.length} ${list.length === 1 ? 'slot' : 'slots'}`),
        ...(list[0].location ? [el('span', 'bk-day-loc', list[0].location)] : []),
      );
      days.append(b);
    }
    const list = (day && map.get(day)) || [];
    timesLegend.textContent = (!list.length ? 'Available times' : tbd(list[0]) ? `Available times on the extra day · ${TBD_TEXT.toLowerCase()}` : `Available times on ${new Date(list[0].start).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })}`)
      + (list[0]?.location ? ` · ${list[0].location}` : list.length ? ' · location to be announced' : '');
    timesGrid.replaceChildren();
    for (const s of list) {
      const id = `bk-slot-${s.id}`;
      const input = el('input', 'bk-time-input');
      Object.assign(input, { type: 'radio', name: 'bk-slot', id, value: s.id, checked: s.id === selected });
      const lab = el('label', 'bk-time');
      lab.htmlFor = id;
      lab.append(el('span', 'bk-time-at', time(new Date(s.start))), el('span', 'bk-time-len', `${s.minutes} min`));
      timesGrid.append(input, lab);
    }
    renderBar();
  }

  function renderBar() {
    const s = state?.slots.find((x) => x.id === selected);
    bar.hidden = !s || picker.hidden;
    if (!s) return;
    const start = new Date(s.start);
    barText.textContent = `Group ${group} · ${tbd(s) ? 'Extra day (date announced soon)' : shortDay(start)} · ${time(start)}–${time(endOf(s))}`;
    confirmBtn.textContent = reservation() ? 'Move booking' : 'Confirm booking';
  }

  function render() {
    if (!state) return;
    loading.hidden = true;
    const none = state.groups.length === 0;
    empty.hidden = !none;
    leaderId.textContent = state.leader ?? 'unknown';
    if (none) { group = null; groupBox.hidden = ticket.hidden = picker.hidden = bar.hidden = true; setStep(1); return; }
    if (group === null || !state.groups.includes(group)) group = state.groups[0];
    renderGroups();
    renderTicket();
    renderPicker();
    const r = reservation();
    setStep(r && !changing ? 3 : 2);
    schedule();
  }

  async function load() {
    const next = await discussionRequest<BookingState>(endpoint);
    if (busy) return;
    const hadSelection = selected;
    state = next;
    if (hadSelection && !next.slots.some((s) => s.id === hadSelection)) {
      selected = null;
      note.textContent = 'That time was just taken. Please pick another.';
      note.hidden = false;
    }
    calmly(root, render);
  }

  function schedule() {
    const want = !picker.hidden;
    if (want && !timer) timer = window.setInterval(() => { if (!document.hidden) void load().catch(() => {}); }, POLL_MS);
    if (!want && timer) { clearInterval(timer); timer = 0; }
  }

  async function act(body: object, success: (slot: Slot | null) => string) {
    if (busy) return;
    busy = true;
    root.setAttribute('aria-busy', 'true');
    confirmBtn.disabled = true;
    try {
      const { slot } = await discussionRequest<{ slot: Slot | null }>(endpoint, body);
      busy = false;
      selected = null;
      changing = false;
      note.hidden = true;
      say(success(slot), 'ok');
      await load();
    } catch (e) {
      busy = false;
      sayError(e);
      await load().catch(() => {});
    } finally {
      busy = false;
      root.removeAttribute('aria-busy');
      confirmBtn.disabled = false;
    }
  }

  root.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.name === 'bk-group') { group = Number(t.value); selected = null; changing = false; note.hidden = true; say(''); render(); }
    if (t.name === 'bk-slot') { selected = t.value; note.hidden = true; renderBar(); }
  });
  days.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-day]');
    if (!b) return;
    day = b.dataset.day!;
    keepPlace(root, renderPicker);
  });
  days.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const all = [...days.querySelectorAll<HTMLButtonElement>('[data-day]')];
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    e.preventDefault();
    all[Math.max(0, Math.min(all.length - 1, i + (e.key === 'ArrowRight' ? 1 : -1)))]?.focus();
  });
  confirmBtn.addEventListener('click', () => {
    if (!selected || group === null) return;
    const moving = Boolean(reservation());
    void act({ action: 'reserve', group, slot: selected }, (slot) => slot
      ? `${moving ? 'Moved' : 'Booked'}: ${shortDay(new Date(slot.start))} at ${time(new Date(slot.start))}.`
      : 'Saved.');
  });
  $('[data-bk-change]').addEventListener('click', () => {
    changing = !changing;
    selected = null;
    render();
    if (changing) picker.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  });
  pickerCancel.addEventListener('click', () => { changing = false; selected = null; render(); $<HTMLButtonElement>('[data-bk-change]').focus(); });
  $('[data-bk-cancel]').addEventListener('click', () => {
    const r = reservation();
    if (!r) return;
    const start = new Date(r.start);
    dialogText.textContent = `Group ${r.group} will lose the ${shortDay(start)} ${time(start)} slot. Someone else may book it.`;
    dialog.showModal();
  });
  dialog.addEventListener('close', () => {
    const r = reservation();
    if (dialog.returnValue !== 'confirm' || !r) return;
    void act({ action: 'cancel', group: r.group, slot: r.id }, () => 'Your booking was cancelled. You can pick a new time below.');
  });
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close('dismiss'); });
  $('[data-bk-ics]').addEventListener('click', () => {
    const r = reservation();
    if (!r) return;
    const url = URL.createObjectURL(new Blob([icsFor(r, r.group, course)], { type: 'text/calendar;charset=utf-8' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: `project-discussion-group-${r.group}.ics` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  void load().catch((e) => { loading.hidden = true; sayError(e); });
  document.addEventListener('astro:before-swap', () => { clearInterval(timer); timer = 0; }, { once: true });
}
