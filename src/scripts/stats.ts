/** /admin/stats in the browser: the chosen lab's details, drawn from the JSON the page carries. */
import { el } from './dom';
import { DAYS, bars, heat, wireTips } from './stats-charts';
import type { ModuleStats, Person, Question } from '@/lib/progress/stats';
import { VERDICT, helpText, span, times } from '@/lib/progress/stats-text';

/** the permanent session of a lab that is open any time: it never takes attendance */
const OPEN_LAB = 'Open lab';
const FIRST = 10;

const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const ago = (iso: string) => {
  const days = Math.floor((Date.now() - Date.parse(iso)) / 86_400_000);
  return days < 1 ? 'today' : days === 1 ? 'yesterday' : days < 14 ? `${days} days ago` : day(iso);
};
type Col = { head: string; /** a shorter name for phones */ short?: string; num?: boolean; class?: string };
/** a cell: its content, and its column's name for the stacked rows on phones */
const td = (col: Col, ...kids: (Node | string)[]) => el('td', { class: [col.num && 'n', col.class].filter(Boolean).join(' ') || undefined, 'data-label': col.short ?? col.head }, ...kids);
const thead = (cols: Col[]) => el('thead', {}, el('tr', {}, ...cols.map((c) => el('th', { scope: 'col', class: c.num ? 'n' : undefined, text: c.head }))));
const plainTable = (heads: string[], rows: (string | number)[][]) => {
  const cols = heads.map((head, i) => ({ head, num: i > 0 }));
  return el('table', { class: 'st-plain' }, thead(cols), el('tbody', {}, ...rows.map((r) => el('tr', {}, ...r.map((c, i) => el('td', { class: i ? 'n' : undefined, text: c }))))));
};
/** solved (dark), tried but not solved (light), and the rest of the class (the empty track) */
const split = (solved: number, tried: number, all: number) =>
  el('span', { class: 'st-split', 'aria-hidden': 'true', style: `--done:${all ? (100 * solved) / all : 0}%;--started:${all ? (100 * (tried - solved)) / all : 0}%` }, el('i'), el('i'));
const meter = (percent: number) => el('span', { class: 'st-meter', 'aria-hidden': 'true', style: `--v:${percent}%` }, el('i'));
/** quarter to quarter with the middle marked, all on one scale */
const range = (b: { q1: number; median: number; q3: number }, max: number) =>
  el('span', { class: 'st-box', 'aria-hidden': 'true', style: `--a:${(100 * b.q1) / max}%;--b:${(100 * (b.q3 - b.q1)) / max}%;--m:${(100 * b.median) / max}%` }, el('i'), el('b'));

export function initStats() {
  const root = document.querySelector<HTMLElement>('[data-st]');
  const raw = root?.querySelector('[data-st-data]')?.textContent;
  if (!root || !raw || root.dataset.wired) return;
  root.dataset.wired = '1';
  const data = JSON.parse(raw) as ModuleStats;
  const module = root.dataset.module ?? '';
  const $ = <T extends HTMLElement = HTMLElement>(s: string) => root.querySelector<T>(s)!;
  const pick = $<HTMLSelectElement>('[data-lab]');
  const order = $<HTMLSelectElement>('[data-q-order]');
  const partPick = $<HTMLSelectElement>('[data-q-part]');
  let lab = data.labs.find((l) => l.lab === pick.value) ?? data.labs[0];
  let everyone = false, allPeople = false, allQuestions = false;

  const more = (sel: string, total: number, open: boolean, what: string) => {
    const b = $<HTMLButtonElement>(sel);
    b.hidden = total <= FIRST;
    b.textContent = open ? `Show the first ${FIRST}` : `Show all ${total} ${what}`;
    b.setAttribute('aria-expanded', String(open));
  };

  /* ------------------------------------------------- the chosen lab */
  const drawScores = () => {
    const bands = lab.spread.map((_, i) => (i === 9 ? '90–100' : `${i * 10}–${i * 10 + 9}`));
    const middle = lab.scores?.median ?? 0;
    $('[data-score-sum]').textContent = `Half of the class is between ${lab.scores?.q1}% and ${lab.scores?.q3}%. The average is ${lab.avgPercent}%.`;
    bars($('[data-chart="scores"]'), {
      cats: bands, edges: Array.from({ length: 11 }, (_, i) => String(i * 10)), series: [{ color: 'var(--solved)', values: lab.spread }], thick: 46,
      tip: (i) => `${bands[i]}%\n${times(lab.spread[i], 'student')}`, axis: { x: 'Score (%)', y: 'Students' },
      mark: { at: middle / 100, label: `Middle student: ${middle}%` },
    });
    $('[data-table="scores"]').replaceChildren(plainTable(['Score', 'Students'], bands.map((b, i) => [`${b}%`, lab.spread[i]])));
  };

  const drawParts = () => {
    const d = lab.drop;
    $('[data-drop]').textContent = d
      ? `The biggest drop is between Part ${d.from} and Part ${d.to}: ${d.before} students tried Part ${d.from}, ${d.after} tried Part ${d.to}.`
      : 'There is no single part where many students stop.';
    $('[data-parts]').replaceChildren(...lab.parts.map((p) => el('li', {
      'data-tip': `Part ${p.n}${p.title ? `: ${p.title}` : ''}\n${p.tried} of ${times(lab.students, 'student')} tried it\n${p.done} solved ${p.questions === 1 ? 'its question' : `all ${p.questions} questions`}${p.stopped ? `\n${p.stopped} went no further` : ''}`,
    }, el('span', { class: 'st-part' }, el('b', { text: p.n }), ` ${p.title}`), split(p.done, p.tried, lab.students), el('span', { class: 'num', text: p.tried }))));
    $('[data-table="parts"]').replaceChildren(plainTable(['Part', 'Tried it', 'Solved all of it', 'Went no further'], lab.parts.map((p) => [`${p.n} ${p.title}`, p.tried, p.done, p.stopped])));
  };

  const PEOPLE: Col[] = [{ head: 'Student', class: 'who' }, { head: 'Score', class: 'w-score' }, { head: 'Solved', num: true }, { head: 'Checks', num: true }, { head: 'Note', class: 'note' }, { head: 'Last Check', class: 'when' }];
  const personRow = (p: Person) => el('tr', {},
    td(PEOPLE[0], el('a', { href: `/admin/progress?lab=${encodeURIComponent(lab.lab)}&student=${encodeURIComponent(p.key)}`, text: p.name }), el('small', { class: 'mono', text: p.id })),
    td(PEOPLE[1], meter(p.percent), el('span', { class: 'num', text: `${p.percent}%` })),
    td(PEOPLE[2], String(p.solved)), td(PEOPLE[3], String(p.tries)),
    td(PEOPLE[4], helpText(p.help) || (p.percent >= 80 ? 'Finished' : '')),
    td(PEOPLE[5], p.last ? el('time', { datetime: p.last, title: new Date(p.last).toLocaleString('en-GB'), text: ago(p.last) }) : '–'));
  const drawPeople = () => {
    const help = lab.people.filter((p) => p.help).sort((a, b) => a.help!.rank - b.help!.rank);
    const list = everyone ? lab.people : help;
    for (const b of root.querySelectorAll<HTMLButtonElement>('[data-who]')) {
      const all = b.dataset.who === 'all';
      b.setAttribute('aria-pressed', String(all === everyone));
      b.querySelector('span')!.textContent = String(all ? lab.people.length : help.length);
    }
    $('[data-people]').replaceChildren(list.length
      ? el('table', { class: 'st-table' }, thead(PEOPLE), el('tbody', {}, ...(allPeople ? list : list.slice(0, FIRST)).map(personRow)))
      : el('p', { class: 'st-empty', text: 'Nobody is stuck or far behind in this lab.' }));
    more('[data-more="people"]', list.length, allPeople, 'students');
  };

  const QUESTIONS: Col[] = [{ head: 'Question', class: 'q' }, { head: 'Solved', class: 'w-split' }, { head: 'Right first time', num: true }, { head: 'Checks each', num: true }, { head: 'Time to solve', class: 'w-time' }, { head: 'Gave up', num: true, class: 'w-quit' }, { head: 'Tells students apart', short: 'Tells apart' }];
  const few = (q: Question) => (q.tried >= 5 ? 0 : q.tried ? 1 : 2);
  const ORDER: Record<string, (a: Question, b: Question) => number> = {
    // a question only a few students tried says little: those come after the others, untried ones last
    hard: (a, b) => few(a) - few(b) || a.solved / (a.tried || 1) - b.solved / (b.tried || 1) || a.firstTryPct - b.firstTryPct,
    first: (a, b) => few(a) - few(b) || a.firstTryPct - b.firstTryPct,
    time: (a, b) => (b.time?.median ?? -1) - (a.time?.median ?? -1),
    quit: (a, b) => b.gaveUp - a.gaveUp || (b.giveUpSec ?? 0) - (a.giveUpSec ?? 0),
    apart: (a, b) => (a.separates ?? 2) - (b.separates ?? 2),
  };
  const drawQuestions = () => {
    const list = lab.exercises.filter((q) => !partPick.value || q.part === partPick.value);
    if (ORDER[order.value]) list.sort(ORDER[order.value]);
    const longest = Math.max(60, ...list.map((q) => q.time?.q3 ?? 0));
    const row = (q: Question) => el('tr', {},
      td(QUESTIONS[0], el('b', { class: 'mono', text: q.label }), ` ${q.title}`),
      td(QUESTIONS[1], split(q.solved, q.tried, lab.students), el('span', { class: 'num', text: q.tried ? `${q.solved} of ${q.tried}` : 'not tried' })),
      td(QUESTIONS[2], q.tried ? `${q.firstTryPct}%` : '–'), td(QUESTIONS[3], q.tried ? q.avgTries.toFixed(1) : '–'),
      td(QUESTIONS[4], ...(q.time ? [range(q.time, longest), el('span', { class: 'num', text: span(q.time.median) })] : ['–'])),
      td(QUESTIONS[5], ...(q.gaveUp ? [String(q.gaveUp), q.giveUpSec ? el('small', { text: ` after ${span(q.giveUpSec)}` }) : ''] : [q.tried ? '0' : '–'])),
      td(QUESTIONS[6], el('span', { class: `st-apart is-${q.verdict}`, 'data-tip': `${VERDICT[q.verdict].word === '–' ? 'Not enough answers' : VERDICT[q.verdict].word}\n${VERDICT[q.verdict].why}`, text: VERDICT[q.verdict].word })));
    $('[data-questions]').replaceChildren(el('table', { class: 'st-table' }, thead(QUESTIONS), el('tbody', {}, ...(allQuestions ? list : list.slice(0, FIRST)).map(row))));
    more('[data-more="questions"]', list.length, allQuestions, 'questions');
  };

  const drawLab = () => {
    const has = lab.exercises.length > 0;
    $('[data-lab-sum]').textContent = !lab.students ? 'Nobody has started this lab yet.'
      : [`${times(lab.students, 'student')} started it`, has && `${lab.tried} tried a question`, `${lab.finished} finished (80% or more)`].filter(Boolean).join(', ') + '.'
        + (has ? '' : ' This lab has no checked questions: the score comes from the tasks students tick as done.');
    $('[data-lab-body]').hidden = !lab.students;
    for (const card of root.querySelectorAll<HTMLElement>('[data-needs-questions]')) card.hidden = !has;
    for (const a of root.querySelectorAll<HTMLAnchorElement>('[data-csv]')) a.href = `/api/admin/progress/stats?module=${encodeURIComponent(module)}&lab=${encodeURIComponent(lab.lab)}&csv=${a.dataset.csv}`;
    for (const row of root.querySelectorAll<HTMLElement>('[data-lab-row]')) {
      const on = row.dataset.labRow === lab.lab;
      row.classList.toggle('on', on);
      row.querySelector('a')?.toggleAttribute('aria-current', on);
    }
    partPick.replaceChildren(new Option('All parts', ''), ...lab.parts.map((p) => new Option(`Part ${p.n}${p.title ? `: ${p.title}` : ''}`, p.n)));
    partPick.closest('label')!.hidden = lab.parts.length < 2;
    if (!lab.students) return;
    drawScores();
    drawPeople();
    if (has) { drawParts(); drawQuestions(); }
  };
  const open = (id: string, scroll = false) => {
    const next = data.labs.find((l) => l.lab === id);
    if (!next) return;
    lab = next;
    pick.value = id;
    everyone = !lab.help;
    allPeople = allQuestions = false;
    drawLab();
    const url = new URL(location.href);
    url.searchParams.set('lab', id);
    history.replaceState(history.state, '', url);
    if (scroll) $('#lab').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  };

  pick.addEventListener('change', () => open(pick.value));
  root.addEventListener('click', (e) => {
    const link = (e.target as Element).closest<HTMLElement>('[data-lab-row] a');
    if (!link || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    open(link.closest<HTMLElement>('[data-lab-row]')!.dataset.labRow!, true);
  });
  for (const b of root.querySelectorAll<HTMLButtonElement>('[data-who]')) b.addEventListener('click', () => { everyone = b.dataset.who === 'all'; allPeople = false; drawPeople(); });
  $('[data-more="people"]').addEventListener('click', () => { allPeople = !allPeople; drawPeople(); });
  $('[data-more="questions"]').addEventListener('click', () => { allQuestions = !allQuestions; drawQuestions(); });
  order.addEventListener('change', drawQuestions);
  partPick.addEventListener('change', () => { allQuestions = Boolean(partPick.value); drawQuestions(); });

  /* --------------------------------------------------- all labs */
  const drawAll = () => {
    heat($('[data-chart="heat"]'), data.heat);
    $('[data-table="heat"]').replaceChildren(plainTable(['Day', ...Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0'))], data.heat.map((r, i) => [DAYS[i], ...r])));
    const box = root.querySelector<HTMLElement>('[data-chart="sessions"]');
    if (!box) return;
    const titles = new Map(data.labs.map((l) => [l.lab, l.title]));
    const all = data.sessions.filter((s) => s.ta !== OPEN_LAB), shown = all.slice(-16);
    bars(box, {
      cats: shown.map((s) => day(s.at)), axis: { x: 'Session date', y: 'Students' },
      series: [{ color: 'var(--s1)', values: shown.map((s) => s.joined) }, { color: 'var(--s2)', values: shown.map((s) => s.attended) }],
      tip: (i) => { const s = shown[i]; return `${titles.get(s.lab) ?? s.lab}\n${day(s.at)} · ${s.slot} · ${s.ta}\n${s.joined} joined, ${s.attended} checked in`; },
    });
    $('[data-table="sessions"]').replaceChildren(plainTable(['Session', 'Joined', 'Checked in'], all.map((s) => [`${day(s.at)} · ${titles.get(s.lab) ?? s.lab} · ${s.slot} · ${s.ta}`, s.joined, s.attended])));
  };

  everyone = !lab?.help;
  drawLab();
  drawAll();
  wireTips(root, $('[data-tipbox]'));
  let width = root.clientWidth;
  new ResizeObserver(() => {
    if (Math.abs(root.clientWidth - width) <= 8) return;
    width = root.clientWidth;
    if (lab.students) drawScores();
    drawAll();
  }).observe(root);
}
