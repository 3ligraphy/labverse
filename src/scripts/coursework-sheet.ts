import type { Sheet as BaseSheet, StudentRow, GroupRow } from '@/lib/discussion/coursework';
import { gradeText } from '@/lib/discussion/core';
import type { Change } from '@/lib/discussion/coursework-edit';
import { answer, plain, safeFetch } from '@/scripts/net';
import { calmly, keepPlace } from '@/scripts/redraw';

type Sheet = BaseSheet & { access?: 'read' | 'edit'; admin?: boolean };
/** a tiny element builder */
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string | null | false)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'text') e.textContent = String(v);
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v as EventListener);
    else if (k in e && k !== 'list') (e as unknown as Record<string, unknown>)[k] = v;
    else e.setAttribute(k, String(v));
  }
  for (const c of kids) if (c) e.append(c);
  return e;
}

const POLL_MS = 60000;
const RETRY_MS = 10000; // until the first sheet is on screen
const POLL_HIDDEN_MS = 300000;
const fmt = (v: number | null | undefined) => (typeof v === 'number' ? String(Number(v.toFixed(2))) : '—');
const when = (iso: string | null) => (!iso ? '—' : !/^\d{4}-/.test(iso) ? iso : new Intl.DateTimeFormat([], { timeZone: 'Africa/Cairo', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)));

export function initSheet() {
  const root = document.querySelector<HTMLElement>('[data-sheet]');
  if (!root || root.dataset.ready) return;
  root.dataset.ready = 'true';
  const $ = <T extends HTMLElement = HTMLElement>(n: string) => root.querySelector<T>(`[data-${n}]`)!;
  const module = root.dataset.sheet!;
  const token = new URLSearchParams(location.search).get('token') ?? '';
  const api = (format: string) => `/api/coursework-sheet?module=${encodeURIComponent(module)}&format=${format}${token ? `&token=${encodeURIComponent(token)}` : ''}`;
  $<HTMLAnchorElement>('cs-xlsx').href = api('xlsx');
  let sheet: Sheet | null = null;
  let view: 'students' | 'groups' = 'students';
  let previous = new Map<string, string>();
  let timer: number | undefined;
  /** students whose components are expanded (kept across refreshes) */
  const open = new Set<string>();
  /** only the students whose discussion is over but who still miss a mark */
  let gapsOnly = false;
  const isGap = (r: StudentRow) => gradeText(r) === 'Not complete';
  let editing = false;
  const editorName = () => $<HTMLInputElement>('cs-editor').value.trim();
  $<HTMLInputElement>('cs-editor').value = localStorage.getItem('cs-editor') ?? '';
  $<HTMLInputElement>('cs-editor').addEventListener('input', () => localStorage.setItem('cs-editor', editorName()));
  $('cs-expand').addEventListener('click', () => {
    const all = sheet?.students.length && open.size < sheet.students.length;
    open.clear();
    if (all) for (const r of sheet!.students) open.add(r.id);
    $('cs-expand').textContent = all ? 'Collapse all' : 'Expand all';
    render();
  });
  $('cs-history-open').addEventListener('click', () => void history());
  $('cs-history-close').addEventListener('click', () => $<HTMLDialogElement>('cs-history').close());

  $('cs-csv').addEventListener('click', async () => {
    const url = new URL(api('csv'), location.origin).toString();
    await navigator.clipboard?.writeText(url).catch(() => {});
    $('cs-csv').textContent = 'Copied ✓';
    setTimeout(() => { $('cs-csv').textContent = 'Copy live CSV link'; }, 1800);
  });
  $<HTMLInputElement>('cs-search').addEventListener('input', () => render());
  // the column names stop right under the toolbar, however many rows its buttons take
  new ResizeObserver(() => root.style.setProperty('--cs-bar-h', `${$('cs-bar').offsetHeight}px`)).observe($('cs-bar'));
  $('cs-gaps').addEventListener('click', () => {
    gapsOnly = !gapsOnly;
    if (gapsOnly && view !== 'students') root.querySelector<HTMLButtonElement>('[data-cs-view="students"]')!.click(); else render();
  });
  root.querySelectorAll<HTMLButtonElement>('[data-cs-view]').forEach((b) => b.addEventListener('click', () => {
    view = b.dataset.csView as typeof view;
    if (view === 'groups') gapsOnly = false;
    root.querySelectorAll('[data-cs-view]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    previous = new Map();
    render();
  }));

  async function load() {
    window.clearTimeout(timer);
    try {
      const body = await answer<Sheet>(await safeFetch(api('json'), { cache: 'no-store' }), 'Could not load the sheet.');
      sheet = body;
      editing = body.access === 'edit';
      $('cs-editbar').hidden = !editing;
      $('cs-history-open').hidden = !editing;
      $('cs-kind').textContent = editing ? 'Edit access' : 'Read only';
      if (body.admin) { $<HTMLInputElement>('cs-editor').placeholder = 'Optional'; $('cs-who').textContent = 'your account'; }
      void drive();
      $('cs-error').hidden = true;
      $('cs-live').dataset.state = 'ok';
      // do not redraw under someone typing a mark
      if (!(document.activeElement instanceof HTMLInputElement && document.activeElement.closest('.cs-detail'))) calmly(root!, render);
    } catch (e) {
      $('cs-error').textContent = plain(e, 'Could not show the sheet.');
      if (!sheet) $('cs-sub').textContent = `Not loaded yet · tries again every ${RETRY_MS / 1000} seconds`;
      $('cs-error').hidden = false;
      $('cs-live').dataset.state = 'off';
    }
    timer = window.setTimeout(load, document.hidden ? POLL_HIDDEN_MS : sheet ? POLL_MS : RETRY_MS);
  }

  /** the OneDrive badge: shown when the sheet is synced to OneDrive, linking to its view-only copy */
  async function drive() {
    const badge = $<HTMLAnchorElement>('cs-od');
    try {
      const res = await fetch(`/api/onedrive?module=${encodeURIComponent(module)}${token ? `&token=${encodeURIComponent(token)}` : ''}`, { cache: 'no-store' });
      const s = await res.json() as { connected?: boolean; lastSync?: string; shareUrl?: string };
      badge.hidden = !res.ok || !s.connected;
      if (badge.hidden) return;
      if (s.shareUrl) badge.href = s.shareUrl; else badge.removeAttribute('href');
      const ago = s.lastSync ? Math.max(0, Math.round((Date.now() - Date.parse(s.lastSync)) / 60000)) : null;
      $('cs-od-text').textContent = ago === null ? 'Connected to OneDrive' : `Synced to OneDrive · ${ago < 1 ? 'just now' : `${ago} min ago`}${s.shareUrl ? ' ↗' : ''}`;
    } catch { badge.hidden = true; }
  }

  const td = (text: string, cls = '', key = '') => {
    const c = document.createElement('td');
    c.textContent = text;
    if (cls) c.className = cls;
    // a cell whose value changed since the last refresh glows for a moment
    if (key) { const was = previous.get(key); if (was !== undefined && was !== text) c.classList.add('cs-changed'); next.set(key, text); }
    return c;
  };
  let next = new Map<string, string>();

  function render() {
    const s = sheet;
    if (!s) return;
    const d = s.distribution;
    const L = d.labels;
    $('cs-sub').textContent = `Updated ${when(s.generatedAt)} (Cairo) · refreshes every ${POLL_MS / 1000} seconds while open`;
    $('cs-dist').replaceChildren(...[
      ['Coursework', `${d.coursework}% of module`, 'Exam ' + d.exam + '%'],
      [L.phase1, `/${d.phase1}`, L.phase1Detail],
      [L.phase2, `/${d.phase2}`, L.phase2Detail],
      [L.demo, `/${d.demo}`, L.demoDetail],
    ].map(([k, v, n]) => { const li = document.createElement('li'); li.innerHTML = '<span></span><strong></strong><small></small>'; li.children[0].textContent = k; li.children[1].textContent = v; li.children[2].textContent = n; return li; }));
    $('cs-stats').replaceChildren(...[
      ['Students', String(s.summary.students)], ['Discussed', `${s.summary.discussed}/${s.summary.students}`], ['Discussing now', String(s.summary.live)],
      ['Complete', `${s.summary.complete}/${s.summary.students}`], ['Average coursework', s.summary.average === null ? '—' : `${fmt(s.summary.average)}/${d.total}`],
    ].map(([k, v]) => { const li = document.createElement('li'); li.innerHTML = '<span></span><strong class="num"></strong>'; li.children[0].textContent = k; li.children[1].textContent = v; return li; }));

    const gaps = s.students.filter(isGap).length;
    if (!gaps) gapsOnly = false;
    $('cs-gaps').hidden = !gaps;
    $('cs-gaps').textContent = gapsOnly ? 'Show every student' : `Only not complete (${gaps})`;
    $('cs-gaps').setAttribute('aria-pressed', String(gapsOnly));
    // staff fill the gaps on the discussion page; a private link cannot open it
    $('cs-fill').hidden = !gaps || Boolean(token);
    const out = $<HTMLDetailsElement>('cs-out');
    out.hidden = !s.leftOut?.length;
    if (s.leftOut?.length) {
      out.querySelector('summary')!.textContent = `${s.leftOut.length} ${s.leftOut.length === 1 ? 'entry' : 'entries'} from the hand-ins left out: not students`;
      out.querySelector('ul')!.replaceChildren(...s.leftOut.map((x) => el('li', { text: [`Group ${x.group}`, x.id, x.name, x.why].filter(Boolean).join(' · ') })));
    }

    const q = $<HTMLInputElement>('cs-search').value.trim().toLowerCase();
    const table = $('cs-table');
    next = new Map();
    const head = document.createElement('thead');
    const tr = document.createElement('tr');
    const cols = view === 'students'
      ? ['', 'Student ID', 'Name', '#Group', 'TA', 'Discussion', `#${L.phase1} /${d.phase1}`, `#${L.phase2} /${d.phase2}`, `#${L.demo} /${d.demo}`, `#Coursework /${d.total}`, `#Module /${d.coursework}`, 'Grade', 'Status', 'Notes']
      : ['#Group', 'TA', '#Members', 'Discussion', `#${L.phase1} /${d.phase1}`, `#${L.phase2} avg /${d.phase2}`, `#${L.demo} avg /${d.demo}`, `#Coursework avg /${d.total}`, 'Status'];
    // "#" marks a column of numbers
    for (const c of cols) tr.append(el('th', { scope: 'col', class: c.startsWith('#') ? 'num' : c === 'Name' ? 'cs-name' : undefined, text: c.replace('#', '') }));
    head.append(tr);
    const body = document.createElement('tbody');
    if (view === 'students') {
      const rows = s.students.filter((r) => !gapsOnly || isGap(r)).filter((r) => !q || `${r.id} ${r.name} ${r.group} ${r.ta}`.toLowerCase().includes(q));
      let lastGroup = -1;
      for (const r of rows) body.append(studentRow(r, r.group !== lastGroup && (lastGroup = r.group, true)));
      $('cs-foot').textContent = `${rows.length} of ${s.students.length} students · A grade shows once every part has a mark; until then it is “Not complete” and out of the average · ${L.absent}`;
    } else {
      const rows = s.groups.filter((g) => !q || `${g.group} ${g.ta}`.toLowerCase().includes(q));
      for (const g of rows) body.append(groupRow(g));
      $('cs-foot').textContent = `${rows.length} of ${s.groups.length} groups · ${L.phase2}, ${L.demo.toLowerCase()} and coursework are the members' averages.`;
    }
    table.replaceChildren(head, body);
    table.dataset.view = view;
    // where the columns have no room, each row becomes a block and every mark carries its column's name
    for (const part of [head, body]) part.setAttribute('role', 'rowgroup');
    for (const row of [...head.rows, ...body.rows]) {
      row.setAttribute('role', 'row');
      [...row.cells].forEach((c, i) => {
        c.setAttribute('role', c.tagName === 'TH' ? 'columnheader' : 'cell');
        if (c.tagName === 'TD' && c.colSpan === 1) c.dataset.label = cols[i].replace('#', '');
      });
    }
    previous = next;
  }

  /** the discussion's time with its room under it */
  const place = (r: { slot: string | null; location: string }) => el('td', { class: 'cs-when' }, when(r.slot), r.location ? el('small', { text: r.location }) : null);
  function status(text: string, more = '') {
    const c = document.createElement('td');
    const b = document.createElement('span');
    b.className = 'cs-status';
    b.dataset.s = text.toLowerCase().replace(/\s+/g, '-');
    b.textContent = text;
    c.append(b);
    if (more) c.append(el('small', { class: 'cs-more', text: more }));
    return c;
  }
  function studentRow(r: StudentRow, first: boolean) {
    const row = document.createElement('tr');
    row.dataset.key = r.id;
    if (first) row.classList.add('cs-first');
    if (r.status === 'Live') row.classList.add('cs-live-row');
    const k = (c: string) => `${r.id}|${c}`;
    const isOpen = open.has(r.id);
    const toggle = el('button', { type: 'button', class: 'cs-toggle', 'aria-expanded': String(isOpen), 'aria-label': `${isOpen ? 'Hide' : 'Show'} ${r.id}'s grading components`, text: '▸',
      onclick: () => { if (open.has(r.id)) open.delete(r.id); else open.add(r.id); keepPlace(root!, render); } });
    row.append(
      el('td', { class: 'cs-tcell' }, toggle), td(r.id, 'mono'), td(r.name || '—', 'cs-name'), td(String(r.group), 'num'), td(r.ta || '—', 'cs-ta'), place(r),
      td(fmt(r.phase1), 'num', k('p1')), td(fmt(r.phase2), 'num', k('p2')), td(fmt(r.demo), 'num', k('demo')),
      td(fmt(r.coursework), 'num cs-strong', k('cw')), td(fmt(r.module), 'num', k('mod')), td(gradeText(r), `cs-grade cs-g-${r.grade || (isGap(r) ? 'open' : 'none')}`, k('g')),
      status(r.status), td(r.notes.join(' · '), 'cs-notes'),
    );
    if (!isOpen) return row;
    const frag = document.createDocumentFragment();
    frag.append(row, el('tr', { class: 'cs-detail' }, el('td', { colSpan: 14 }, detail(r))));
    return frag;
  }

  /** every grading component of one student, by part; inputs when the link can edit */
  function detail(r: StudentRow) {
    const s = sheet!;
    const d = s.distribution;
    const L = d.labels;
    const notHeld = r.status === 'Not started';
    const item = (label: string, max: number, value: number | null, tag: string, send: ((v: number | null) => Promise<void>) | null, locked = '') => {
      const v = el('span', { class: 'cs-v num', text: `${value === null ? '—' : fmt(value)}` });
      let field: HTMLElement = v;
      if (editing && send && !locked) {
        const input = el('input', { type: 'number', class: 'cs-in num', min: '0', max: String(max), step: '0.25', value: value === null ? '' : String(value), 'aria-label': `${label} (out of ${max})` }) as HTMLInputElement;
        input.addEventListener('change', async () => {
          const raw = input.value.trim();
          const n = raw === '' ? null : Number(raw);
          if (n !== null && (!Number.isFinite(n) || n < 0 || n > max)) { input.setCustomValidity(`0 to ${max}`); input.reportValidity(); return; }
          input.setCustomValidity('');
          input.disabled = true;
          input.classList.remove('cs-saved', 'cs-failed');
          try { await send(n); input.classList.add('cs-saved'); } catch (e) { input.classList.add('cs-failed'); input.value = value === null ? '' : String(value); flash((e as Error).message, true); }
          input.disabled = false;
          void load();
        });
        field = input;
      }
      return el('li', { class: 'cs-item', title: locked || undefined }, el('span', { class: 'cs-il', text: label }), el('span', { class: 'cs-tag', 'data-t': tag, text: tag }), el('span', { class: 'cs-iv' }, field, el('small', { text: `/${fmt(max)}` })));
    };
    const block = (title: string, total: string, kids: HTMLElement[], cls: string) => el('section', { class: `cs-block ${cls}` }, el('header', {}, el('h4', { text: title }), el('strong', { class: 'num', text: total })), ...kids);
    // Phase 1, by section (the whole group)
    const sections = [...new Set(s.phase1Criteria.map((c) => c.section))];
    const p1 = block(L.phase1, `${fmt(r.phase1)} / ${d.phase1}`, sections.map((sec) => el('div', { class: 'cs-cat' }, el('h5', { text: sec }), el('ul', {}, ...s.phase1Criteria.filter((c) => c.section === sec).map((c) => item(c.label, c.max, r.p1Items?.[c.id] ?? null, 'Group',
      (v) => edit({ kind: 'phase1', group: r.group, criterion: c.id, value: v })))))), 'cs-b-p1');
    const disc = (part: 'phase2' | 'demo', title: string, total: string, cls: string) => {
      const comps = s.rubric.filter((c) => c.part === part);
      const cats = [...new Set(comps.map((c) => c.category))];
      return block(title, total, cats.map((cat) => el('div', { class: 'cs-cat' }, el('h5', { text: `${cat} · ${fmt(r.categories?.[cat] ?? null)}` }), el('ul', {}, ...comps.filter((c) => c.category === cat).map((c) => item(c.label, c.max, r.items?.[c.index] ?? null, c.scope === 'individual' ? 'Individual' : 'Group',
        (v) => edit({ kind: 'discussion', group: r.group, index: c.index, member: c.scope === 'individual' ? r.id : undefined, value: v }), notHeld ? 'Editable once the discussion has started' : ''))))), cls);
    };
    const deductions = r.deductions ? el('p', { class: 'cs-ded', text: `AI policy deductions: −${fmt(r.deductions)} (taken off ${L.phase2})` }) : null;
    return el('div', { class: 'cs-detail-in' },
      el('div', { class: 'cs-blocks' }, p1, disc('phase2', L.phase2, `${fmt(r.phase2)} / ${d.phase2}`, 'cs-b-p2'), disc('demo', L.demo, `${fmt(r.demo)} / ${d.demo}`, 'cs-b-demo')),
      el('p', { class: 'cs-detail-foot' }, `Discussion raw ${fmt(r.raw)} / ${fmt(s.schemeMax)}${notHeld ? ' · discussion not held yet' : ''} · Group marks apply to every member of group ${r.group}.`), deductions);
  }

  async function edit(body: Record<string, unknown>) {
    const name = editorName();
    if (!sheet?.admin && name.length < 2) { $<HTMLInputElement>('cs-editor').focus(); throw new Error('Enter your name at the top first: every change is recorded with it.'); }
    const res = await safeFetch(`/api/coursework-sheet?module=${encodeURIComponent(module)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'edit', token, editor: name, ...body }) });
    const c = (await answer<{ change: Change }>(res, 'Could not save the change.')).change;
    if (c && c.from !== c.to) flash(`Saved: group ${c.group}${c.member ? ` · ${c.member}` : ''} · ${c.component} ${c.from ?? '—'} → ${c.to ?? '—'}`);
  }
  function flash(text: string, bad = false) {
    const t = $('cs-toast');
    t.textContent = text; t.dataset.bad = String(bad); t.hidden = false;
    window.clearTimeout(Number(t.dataset.timer));
    t.dataset.timer = String(window.setTimeout(() => { t.hidden = true; }, 4000));
  }
  async function history() {
    const list = $('cs-history-list');
    list.replaceChildren(el('li', { class: 'cs-muted', text: 'Loading…' }));
    $<HTMLDialogElement>('cs-history').showModal();
    try {
      const { changes } = await answer<{ changes: Change[] }>(await safeFetch(api('changes'), { cache: 'no-store' }), 'Could not load the history.');
      list.replaceChildren(...(changes.length ? changes.map((c) => el('li', {},
        el('div', { class: 'cs-h-top' }, el('strong', { text: c.editor }), el('span', { class: 'cs-tag', 'data-t': c.via === 'admin' ? 'Group' : 'Individual', text: c.via }), el('time', { text: when(c.at) })),
        el('div', { text: `Group ${c.group}${c.member ? ` · ${c.member}` : ''} · ${c.part} · ${c.component}: ${c.from ?? '—'} → ${c.to ?? '—'}` }),
        c.reason ? el('small', { class: 'cs-muted', text: c.reason }) : null)) : [el('li', { class: 'cs-muted', text: 'No changes made from the sheet yet.' })]));
    } catch (e) { list.replaceChildren(el('li', { class: 'cs-error', text: (e as Error).message })); }
  }
  function groupRow(g: GroupRow) {
    const row = document.createElement('tr');
    const k = (c: string) => `g${g.group}|${c}`;
    row.append(
      td(String(g.group), 'num cs-strong cs-name'), td(g.ta || '—', 'cs-ta'), td(String(g.members), 'num'), place(g),
      td(fmt(g.phase1), 'num', k('p1')), td(fmt(g.phase2), 'num', k('p2')), td(fmt(g.demo), 'num', k('demo')), td(fmt(g.coursework), 'num cs-strong', k('cw')), status(g.status, g.missing ? `${g.missing} not complete` : ''),
    );
    return row;
  }

  document.addEventListener('visibilitychange', () => { if (!document.hidden) void load(); });
  void load();
}
