/**
 * Browser side of /admin/question-bank (TA only): loads the cards, filters them by discussion day and "my groups",
 * renders each group's submission check, project description and questions by marking part, and (admins) imports
 * banks from a .json file. All text is escaped; `code` in backticks is shown as code.
 */
import { questionsByPart, type Bank, type BankQuestion } from '@/lib/question-bank/core';
import type { Criterion } from '@/lib/discussion/core';
import { safeFetch } from '@/scripts/net';

type HandIn = { name: string; size: number; at: string; late: boolean };
type Card = { group: number; start: string | null; minutes: number | null; location: string; tas: { email: string; name: string }[]; members: number; handIns: HandIn[]; bank: Bank | null };
type Data = { role: 'admin' | 'ta'; me: string; source: { id: string; title: string } | null; rubric: Criterion[]; cards: Card[] };

const root = document.querySelector<HTMLElement>('[data-qb]');
if (root) init(root);

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** plain text with line breaks and `code` */
const rich = (s: string) => esc(s).replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/\n/g, '<br>');
const day = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const time = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit' });
const kb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const first = (name: string) => name.replace(/^(dr\.?|eng\.?)\s+/i, '').split(/\s+/)[0] ?? name;

async function init(root: HTMLElement) {
  const module = root.dataset.qb!;
  const msg = root.querySelector<HTMLElement>('[data-qb-msg]')!;
  const daysEl = root.querySelector<HTMLElement>('[data-qb-days]')!;
  const indexEl = root.querySelector<HTMLElement>('[data-qb-index]')!;
  const cardsEl = root.querySelector<HTMLElement>('[data-qb-cards]')!;
  const mine = root.querySelector<HTMLInputElement>('[data-qb-mine]')!;
  root.querySelector('[data-qb-print]')?.addEventListener('click', () => window.print());

  let data: Data | null = null;
  let chosen = '';
  const load = async () => {
    const res = await safeFetch(`/api/admin/question-bank?module=${encodeURIComponent(module)}`, { cache: 'no-store' });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body) { msg.textContent = body?.error ?? 'Could not load the question bank.'; return; }
    data = body as Data;
    const days = [...new Set(data.cards.filter((c) => c.start).map((c) => day(c.start!)))].sort();
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
    if (!chosen) chosen = days.find((d) => d >= today) ?? days[days.length - 1] ?? 'all';
    daysEl.innerHTML = [...days.map((d) => [d, dayLabel(d)]), ['all', 'All groups']]
      .map(([d, label]) => `<button type="button" class="qb-day" data-day="${d}" aria-pressed="${d === chosen}">${esc(label)}</button>`).join('');
    render();
  };

  const render = () => {
    if (!data) return;
    const shown = data.cards
      .filter((c) => chosen === 'all' || (c.start && day(c.start) === chosen))
      .filter((c) => !mine.checked || c.tas.some((t) => t.email === data!.me));
    const withBank = shown.filter((c) => c.bank).length;
    const missing = shown.filter((c) => !c.handIns.length).length;
    msg.textContent = shown.length
      ? `${shown.length} group${shown.length === 1 ? '' : 's'} · ${withBank} with a question bank${missing ? ` · ${missing} with no submission on BUENOVA` : ''}`
      : mine.checked ? 'None of your groups on this day.' : 'No groups on this day.';
    indexEl.innerHTML = shown.map((c) => `<a href="#qb-g${c.group}" class="qb-chip${c.bank ? '' : ' is-empty'}">${c.start ? `<span class="mono">${time(c.start)}</span> ` : ''}G${c.group}</a>`).join('');
    cardsEl.innerHTML = shown.map((c) => cardHtml(c, data!)).join('');
  };

  daysEl.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-day]');
    if (!b) return;
    chosen = b.dataset.day!;
    daysEl.querySelectorAll('[data-day]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    render();
  });
  mine.addEventListener('change', render);

  // admins: "Generate questions" on a group's card
  const busy = new Set<number>();
  cardsEl.addEventListener('click', async (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-qb-gen]');
    if (!btn) return;
    const group = Number(btn.dataset.qbGen);
    if (busy.has(group)) return;
    const say = (text: string) => { const el = cardsEl.querySelector<HTMLElement>(`[data-qb-gen-msg="${group}"]`); if (el) el.textContent = text; };
    busy.add(group);
    btn.disabled = true;
    say('Reading the submission and writing the questions… (1–3 minutes, keep this page open)');
    try {
      const res = await safeFetch(`/api/admin/question-bank?module=${encodeURIComponent(module)}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'generate', group, replace: btn.hasAttribute('data-qb-replace') }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error ?? 'The server had a problem. Try again in a moment.');
      busy.delete(group);
      await load();
      document.getElementById(`qb-g${group}`)?.scrollIntoView({ block: 'start' });
    } catch (error) {
      busy.delete(group);
      btn.disabled = false;
      say(`The questions were not written. ${error instanceof Error ? error.message : 'Try again in a moment.'}`);
    }
  });

  // admins: import a .json file (one bank or a list)
  const file = root.querySelector<HTMLInputElement>('[data-qb-file]');
  const importMsg = root.querySelector<HTMLElement>('[data-qb-import-msg]');
  file?.addEventListener('change', async () => {
    const f = file.files?.[0];
    if (!f || !importMsg) return;
    let banks: unknown;
    try { banks = JSON.parse(await f.text()); } catch { importMsg.textContent = 'That file is not valid JSON.'; return; }
    importMsg.textContent = 'Importing…';
    const res = await safeFetch(`/api/admin/question-bank?module=${encodeURIComponent(module)}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'import', banks }),
    });
    const body = await res.json().catch(() => null);
    const saved: number[] = body?.saved ?? [];
    const errors: { group: unknown; error: string }[] = body?.errors ?? [];
    importMsg.textContent = [saved.length ? `Saved: ${saved.map((g) => `G${g}`).join(', ')}.` : '', ...errors.map((x) => x.error), !saved.length && !errors.length ? body?.error ?? 'Nothing was saved.' : ''].filter(Boolean).join(' ');
    file.value = '';
    if (saved.length) await load();
  });

  await load();
}

function cardHtml(c: Card, data: Data): string {
  const b = c.bank;
  const head = `
    <header class="qb-card-h">
      <div>
        <h2>Group ${c.group}${b ? ` · ${esc(b.title)}` : ''}</h2>
        <p class="qb-meta mono">${c.start ? `${esc(dayLabel(day(c.start)))} · ${time(c.start)}${c.minutes ? ` (${c.minutes} min)` : ''}` : 'No time booked'}${c.location ? ` · ${esc(c.location)}` : ''} · ${c.members} member${c.members === 1 ? '' : 's'}${c.tas.length ? ` · ${c.tas.map((t) => esc(first(t.name))).join(' + ')}` : ''}</p>
      </div>
    </header>`;
  const handIn = c.handIns.length
    ? `<div class="qb-sub ok"><b>Submission found</b>${c.handIns.map((h) => `<span>${esc(h.name)} · ${kb(h.size)} · ${esc(new Date(h.at).toLocaleString('en-GB', { timeZone: 'Africa/Cairo', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))}${h.late ? ' · <em>late</em>' : ''}</span>`).join('')}</div>`
    : `<div class="qb-sub missing"><b>No submission on BUENOVA.</b> Add it on the group's Discussion page (staff upload) or give the files to whoever writes the bank.</div>`;
  // admins: the assistant drafts the bank from the submission, in the style of the banks already written
  const draft = !!b?.by && /\(AI draft\)/.test(b.by);
  const gen = data.role === 'admin' && c.handIns.length && (!b || draft)
    ? `<div class="qb-gen"><button type="button" class="btn ${b ? 'btn-ghost' : 'btn-primary'} btn-sm" data-qb-gen="${c.group}" ${b ? 'data-qb-replace' : ''}>${b ? 'Generate again' : 'Generate questions'}</button><span class="small faint" data-qb-gen-msg="${c.group}">${b ? 'Replaces this AI draft.' : 'Drafted from the submission in the style of the other banks; takes 1–3 minutes.'}</span></div>`
    : '';
  if (!b) return `<article class="qb-card" id="qb-g${c.group}">${head}${handIn}<p class="qb-none">No question bank for this group yet.</p>${gen}</article>`;
  const li = (xs: string[]) => xs.length ? `<ul>${xs.map((x) => `<li>${rich(x)}</li>`).join('')}</ul>` : '<p class="qb-none">—</p>';
  const project = `
    <section class="qb-project">
      <p class="qb-summary">${rich(b.summary)}</p>
      <dl class="qb-checks">
        <div><dt>Report</dt><dd>${rich(b.checks.report || '—')}</dd></div>
        <div><dt>Code</dt><dd>${rich(b.checks.code || '—')}</dd></div>
        <div><dt>GitHub repo</dt><dd>${rich(b.checks.repo || '—')}</dd></div>
      </dl>
      <div class="qb-grid">
        <div><h3>Features</h3>${li(b.features)}</div>
        <div><h3>Tech used</h3>${li(b.stack)}</div>
      </div>
      <div class="qb-arch"><h3>Architecture</h3><p>${rich(b.architecture || '—')}</p></div>
      <div class="qb-grid">
        <div class="qb-pros"><h3>Strong points</h3>${li(b.pros)}</div>
        <div class="qb-cons"><h3>Weak points</h3>${li(b.cons)}</div>
      </div>
      ${b.members?.length ? `<div class="qb-members"><h3>Who made which screens</h3><ul>${b.members.map((m) => `<li><b>${esc(m.name)}</b>: ${m.screens.map(esc).join(', ') || '—'}</li>`).join('')}</ul></div>` : ''}
    </section>`;
  let n = 0;
  const qHtml = (q: BankQuestion) => {
    n += 1;
    return `
      <li class="qb-q">
        <div class="qb-q-top"><span class="qb-n mono">Q${n}</span><span class="qb-for">${q.for === 'group' ? 'Whole group' : `Ask ${esc(q.for)}`}</span></div>
        <p class="qb-ask">${rich(q.question)}</p>
        <div class="qb-q-body">
          <div class="qb-ans"><h4>Expected answer</h4><p>${rich(q.answer)}</p></div>
          ${q.example ? `<div class="qb-ex"><h4>Real-life example</h4><p>${rich(q.example)}</p></div>` : ''}
          <div class="qb-tip"><h4>For you (what this checks)</h4><p>${rich(q.explain)}</p></div>
          <div class="qb-ded"><h4>How to take marks off</h4><p>${rich(q.deduct)}</p></div>
          ${q.followUp ? `<div class="qb-fu"><h4>Follow-up</h4><p>${rich(q.followUp)}</p></div>` : ''}
        </div>
      </li>`;
  };
  const parts = questionsByPart(data.rubric, b).map((p) => `
    <section class="qb-part">
      <h3 class="qb-part-h">${esc(p.part)}</h3>
      ${p.components.map((comp) => `
        <div class="qb-comp">
          <p class="qb-comp-h">${esc(comp.label)}${comp.max ? ` <span class="mono">${comp.max} marks</span>` : ''}</p>
          <ol class="qb-qs">${comp.questions.map(qHtml).join('')}</ol>
        </div>`).join('')}
    </section>`).join('');
  const when = b.at ? esc(new Date(b.at).toLocaleString('en-GB', { timeZone: 'Africa/Cairo', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })) : '';
  const byLine = draft
    ? `AI draft · generated ${when} by ${esc(b.by!.replace(/\s*\(AI draft\)\s*$/, ''))} · check it against the submission before the discussion`
    : `Written ${when}${b.by ? ` · imported by ${esc(b.by)}` : ''}`;
  return `<article class="qb-card" id="qb-g${c.group}">${head}${handIn}${draft ? '<p class="qb-draft small">AI draft: generated from the submission. Check names, screens and files before you ask.</p>' : ''}${project}${parts}<p class="qb-by mono">${byLine}</p>${gen}</article>`;
}
