/**
 * "Marks still missing": every part of the finished discussions that nobody marked, by group. An empty individual
 * mark shows what the groupmates have there: when they all have the same mark one click gives it, when they differ
 * the marker types it. Group parts are always typed. Saving goes through the normal score action, with "no mark
 * before", so a mark someone else entered meanwhile is never overwritten: their mark is shown in its place.
 */
import { countMissing, type MissingGroup, type MissingMember, type MissingPart } from '@/lib/discussion/missing';
import { el } from './dom';

type Deps = {
  host: HTMLElement;
  /** every group with something missing, and the groups with no saved discussion */
  list: () => MissingGroup[];
  /** the group passes the "Assigned TA" filter */
  shown: (group: number) => boolean;
  /** names what the filter shows, e.g. "your groups" ('' for all) */
  scope: () => string;
  showAll: () => void;
  tas: (group: number) => string;
  /** the group's time has passed or it has none: a missing discussion is worth a look */
  overdue: (group: number) => boolean;
  leftOut: () => { group: number; id: string; name: string; why: string }[];
  /** the mark this part has now, as far as the page knows */
  now: (group: number, index: number, member: string | null) => number | null;
  /** null: saved. A number: someone else marked it first, and that mark stays */
  save: (group: number, index: number, score: number, member: string | null) => Promise<number | null>;
  /** asks the server for the newest marks */
  refresh: () => Promise<void>;
  open: (group: number) => void;
  confirm: (title: string, body: string, ok: string) => Promise<boolean>;
  toast: (message: string, tone?: 'ok' | 'error' | 'info') => void;
  run: (fn: () => Promise<unknown>) => void;
};

/** an empty mark on the screen */
type Entry = {
  group: number; index: number; member: string | null;
  /** the mark every groupmate has, and the line for it in the "Give all" question */
  same: number | null; line: string;
  state: 'empty' | 'saving' | 'done'; box: HTMLElement;
  busy: (on: boolean) => void;
  done: (value: number, theirs: boolean) => void;
};

const num = (n: number) => String(Number(n.toFixed(2)));
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

export function createMissing(d: Deps) {
  const at = <T extends HTMLElement>(name: string) => d.host.querySelector<T>(`[data-miss-${name}]`)!;
  const listBox = at('list');
  const fillBtn = at<HTMLButtonElement>('fill');
  const title = d.host.querySelector<HTMLElement>('h1')!;
  /** the empty marks drawn now: saving fills them in place */
  let entries: Entry[] = [];

  const visible = () => d.list().filter((g) => d.shown(g.group));

  function summary() {
    const n = countMissing(visible().filter((g) => g.state === 'done'));
    const scope = d.scope();
    const where = scope ? ` in ${scope}` : '';
    at('sub').textContent = n.students || n.parts
      ? [n.students ? `${many(n.students, 'student')} without all their marks` : '', n.parts ? `${many(n.parts, 'group part')} without a mark` : ''].filter(Boolean).join(' and ') + `${where}. Until these are filled, the coursework sheet shows “Not complete” instead of a grade.`
      : `Every finished discussion${where} is fully marked.`;
    const left = entries.filter((x) => x.state === 'empty' && x.same !== null);
    fillBtn.hidden = !left.length;
    fillBtn.textContent = `Give the group’s mark to ${many(left.length, 'empty part')}`;
    at('scope').hidden = !scope;
  }

  /** keyboard only (on a phone it would open the on-screen keyboard): after a save, on to the next empty mark */
  function onward(from: Element) {
    const left = [...listBox.querySelectorAll<HTMLInputElement>('.dz-miss-act input')];
    const next = left.find((i) => from.compareDocumentPosition(i) & Node.DOCUMENT_POSITION_FOLLOWING) ?? left[0];
    if (next) next.focus(); else title.focus({ preventScroll: true });
  }

  /** an empty mark with its own save; Enter saves too */
  function entry(group: number, part: MissingPart, m: MissingMember | null): HTMLElement {
    const label = `${part.label} for ${m ? m.name : `group ${group}`}`;
    const same = m?.same ?? null;
    const box = el('div', { class: 'dz-miss-act' });
    const note = el('span', { class: 'dz-miss-note', role: 'status' });
    const input = el('input', { class: 'input num', type: 'number', min: '0', max: String(part.max), step: '0.25', inputmode: 'decimal', 'aria-label': `${label}, out of ${num(part.max)}` });
    const go = el('button', { class: 'btn btn-ghost btn-sm', text: 'Save' });
    const quick = same === null ? null : el('button', { class: 'btn btn-ghost btn-sm dz-miss-give', text: `Give ${num(same)}`, 'aria-label': `Give ${num(same)}: ${label}` });
    const controls = [quick, input, go].filter((x) => x !== null);
    const it: Entry = {
      group, index: part.index, member: m?.id ?? null, same, line: `Group ${group} · ${m?.name ?? ''} · ${part.label}: ${num(same ?? 0)}`, state: 'empty', box,
      busy: (on) => { it.state = on ? 'saving' : 'empty'; controls.forEach((c) => { c.disabled = on; }); },
      done: (value, theirs) => {
        it.state = 'done';
        box.dataset.state = theirs ? 'theirs' : 'saved';
        box.replaceChildren(el('strong', { class: 'num', text: `${num(value)} / ${num(part.max)}` }), note);
        note.textContent = theirs ? 'Someone else marked this first' : 'Saved';
      },
    };
    const send = (value: number, byKey: boolean) => d.run(async () => {
      if (!Number.isFinite(value) || value < 0 || value > part.max) { box.dataset.state = 'error'; note.textContent = `Enter 0 to ${num(part.max)}`; input.focus(); return; }
      it.busy(true);
      delete box.dataset.state;
      note.textContent = 'Saving…';
      try {
        const theirs = await d.save(group, part.index, value, it.member);
        it.done(theirs ?? value, theirs !== null);
        summary();
        if (byKey) onward(box);
      } catch (error) {
        it.busy(false);
        box.dataset.state = 'error';
        note.textContent = 'Not saved';
        if (byKey) input.focus();
        throw error;
      }
    });
    const typed = (byKey: boolean) => send(input.value.trim() === '' ? NaN : Number(input.value), byKey);
    // a click with detail 0 is a key press on the button
    go.addEventListener('click', (e) => typed(e.detail === 0));
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); typed(true); } });
    quick?.addEventListener('click', (e) => send(same!, e.detail === 0));
    box.append(...controls, note);
    entries.push(it);
    return box;
  }

  const partText = (p: MissingPart) => el('div', { class: 'dz-miss-part' }, el('span', { text: p.label }), el('small', { class: 'num', text: `/ ${num(p.max)}` }));

  function memberRow(g: MissingGroup, m: MissingMember) {
    const mates = m.same !== null ? `${m.mates.length === 1 ? `${m.mates[0].name} has` : `All ${m.mates.length} groupmates have`} ${num(m.same)}`
      : m.mates.length ? `Groupmates differ: ${m.mates.map((x) => `${x.name.split(' ')[0]} ${num(x.value)}`).join(', ')}` : 'Nobody in the group has a mark here';
    return el('li', { class: 'dz-miss-row' }, partText(m), el('p', { class: 'dz-miss-mates', text: mates }), entry(g.group, m, m));
  }

  function groupCard(g: MissingGroup) {
    const open = () => el('button', { class: 'dz-link', text: 'Open group', 'aria-label': `Open group ${g.group}`, onclick: () => d.open(g.group) });
    const head = el('header', { class: 'dz-miss-h' }, el('h2', { text: `Group ${g.group}` }), d.tas(g.group) ? el('span', { text: d.tas(g.group) }) : null, open());
    if (g.state === 'open') {
      return el('section', { class: 'dz-miss-g' }, head, el('p', { class: 'dz-miss-open', text: `Started but not finished: ${many(g.parts.length + g.members.length, 'part')} without a mark. Open the group to mark it, then press Finish.` }));
    }
    const people = [...new Set(g.members.map((m) => m.id))];
    return el('section', { class: 'dz-miss-g' }, head,
      g.parts.length ? el('div', { class: 'dz-miss-who' }, el('h3', { text: 'Whole group' }), el('ul', {}, ...g.parts.map((p) => el('li', { class: 'dz-miss-row' }, partText(p),
        el('p', { class: 'dz-miss-mates', text: 'One mark for every member' }), entry(g.group, p, null))))) : null,
      ...people.map((id) => {
        const mine = g.members.filter((m) => m.id === id);
        return el('div', { class: 'dz-miss-who' }, el('h3', {}, mine[0].name, mine[0].name === id ? null : el('small', { class: 'mono', text: id })), el('ul', {}, ...mine.map((m) => memberRow(g, m))));
      }));
  }

  /** Draws the list. Called on opening and on a filter change, not on every refresh: rows must not move under a marker's hand. */
  function render() {
    entries = [];
    const all = visible();
    const held = all.filter((g) => g.state !== 'none');
    const none = all.filter((g) => g.state === 'none' && d.overdue(g.group));
    const out = d.leftOut().filter((x) => d.shown(x.group));
    listBox.replaceChildren(
      ...[...held.filter((g) => g.state === 'done'), ...held.filter((g) => g.state === 'open')].map(groupCard),
      ...(none.length ? [el('section', { class: 'dz-miss-g' }, el('header', { class: 'dz-miss-h' }, el('h2', { text: 'No discussion saved' })),
        el('p', { class: 'dz-miss-open', text: 'These groups have no time ahead of them and no saved discussion.' }),
        el('div', { class: 'dz-row' }, ...none.map((g) => el('button', { class: 'btn btn-ghost btn-sm', text: `Group ${g.group}`, onclick: () => d.open(g.group) }))))] : []),
      ...(out.length ? [el('details', { class: 'dz-miss-out' }, el('summary', { text: `${many(out.length, 'entry', 'entries')} from the hand-ins left out: not students` }),
        el('ul', {}, ...out.map((x) => el('li', {}, el('span', { text: `Group ${x.group}` }), el('span', { class: 'mono', text: x.id }), el('span', { text: [x.name, x.why].filter(Boolean).join(' · ') })))))] : []),
    );
    summary();
  }

  /** Marks that someone else gave while this list is open, shown in place. A field being used is left alone. */
  function sync() {
    for (const x of entries) {
      if (x.state !== 'empty' || x.box.contains(document.activeElement)) continue;
      const now = d.now(x.group, x.index, x.member);
      if (now !== null) x.done(now, true);
    }
    summary();
  }

  fillBtn.addEventListener('click', () => d.run(async () => {
    const todo = entries.filter((x) => x.state === 'empty' && x.same !== null);
    if (!todo.length) return;
    const lines = todo.slice(0, 10).map((x) => x.line);
    if (!(await d.confirm(`Give ${many(todo.length, 'mark')}?`, `Each empty part gets the mark that every groupmate has:\n\n${lines.join('\n')}${todo.length > 10 ? `\nand ${todo.length - 10} more` : ''}`, `Give ${many(todo.length, 'mark')}`))) return;
    fillBtn.disabled = true;
    let given = 0, kept = 0;
    const tell = (end: string, tone: 'ok' | 'info') => {
      const text = [given ? `${many(given, 'mark')} given${end}.` : '', kept ? `${kept === 1 ? '1 part was' : `${kept} parts were`} already marked by someone else, so nothing changed there.` : ''].filter(Boolean).join(' ');
      if (text) d.toast(text, tone);
    };
    try {
      for (const x of todo) {
        if (x.state !== 'empty') { kept++; continue; } // came in while the question was open
        x.busy(true);
        const theirs = await d.save(x.group, x.index, x.same!, x.member);
        x.done(theirs ?? x.same!, theirs !== null);
        if (theirs === null) given++; else kept++;
      }
      tell('', 'ok');
    } catch (error) {
      tell(' before this stopped', 'info');
      for (const x of todo) if (x.state === 'saving') x.busy(false);
      throw error;
    } finally {
      fillBtn.disabled = false;
      summary();
      if (fillBtn.hidden) title.focus({ preventScroll: true });
    }
  }));
  at('again').addEventListener('click', () => d.run(async () => { await d.refresh(); render(); d.toast('Checked just now.', 'ok'); }));
  at('all').addEventListener('click', () => { d.showAll(); render(); });

  return { render, sync };
}
