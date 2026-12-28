/**
 * Project discussion workspace (src/pages/admin/discussion.astro).
 * Views: Sessions (queue + one group's live record and marks), Schedule (slots) and Setup (admins).
 * Everything is polled from /api/discussion every few seconds; notes and marks save themselves.
 */
import { isBreak, tasOf, locationOf, cairoDay, startWords, overWords, aiDeduction, groupAverage, memberTotal, scopeOf, type MemberTotal, type Score, groupsOf, clarityOf, draftMarks, finalTotal, policyOf, LATE_REASONS, parseTeams, projectStarts, type Config, type Criterion, type Discussion, type Draft, type Sentiment, type Slot, type StaffMember, type VoiceSummary } from '@/lib/discussion/core';
import { compactDay, freeTimes, started, usualGap, type LogEntry, type LogMove, type RunStates } from '@/lib/discussion/schedule';
import { createProjectPanel } from '@/scripts/project-panel';
import { DiscussionRequestError, discussionRequest } from './discussion-booking';
import { calmly } from './redraw';
import { restButton } from './rest-button';
import { speechInput, type SpeechInput } from './voice-chain';
import { clipMeta, sampleVoice } from './voiceprint';
import { createTapes } from './discussion-tapes';
import { createMissing } from './discussion-missing';
import { countMissing, markIn, missingMarks, scopeText } from '@/lib/discussion/missing';
import { WEIGHTS, WIRELESS_MODULE } from '@/lib/wireless/project';

/** total: the final mark after AI usage deductions; raw: the sum of the component marks */
type BoardRow = { group: number; status: Discussion['status']; by: string; at: string; count: number; total: number; raw?: number; aiShare?: number | null; aiSource?: 'ta' | 'ai' | null; aiDeduction?: number; explainDeduction?: number; scores?: Record<string, number>; members?: { id: string; name?: string; total: number; raw: number; absent: boolean; aiDeduction?: number; explainDeduction?: number }[]; memberScores?: Record<string, Record<string, number>>; absent?: string[]; startedAt?: string; endedAt?: string; plannedMinutes?: number; lateReason?: string };
type Board = { role: 'admin' | 'ta'; me: string; staff: StaffMember[]; ai: boolean; stt: boolean; config: Config; files: { id: string; title: string }[]; board: BoardRow[]; names?: Record<string, string>; /** entries in the hand-ins that are not students */ leftOut?: { group: number; id: string; name: string; why: string }[] };
type Speech = {
  continuous: boolean; lang: string; start(): void; stop(): void;
  onresult: ((event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: (() => void) | null;
};
type AudioDraft = { group: number; blob: Blob; language: string; id: string; target: number; kind: 'q' | 'a'; /** individual components: the student being asked */ member?: string; /** the selected student (the server uses it if the clip turns out to answer an individual component) */ selected?: string; pinned?: boolean };
type Suggestion = { value: number | null; reasoning: string; evidence: string };
type View = 'sessions' | 'schedule' | 'setup';
type Phase = 'live' | 'waiting' | 'finished';
type Tab = 'talk' | 'project' | 'marks' | 'report' | 'upload' | 'tapes';

/* ------------------------------------------------------------------ helpers */

/** only the parts that exist: the browser's own replaceChildren(null) would print the word “null” */
const present = (...parts: (Node | string | null | undefined | false)[]) => parts.filter((x): x is Node | string => Boolean(x));
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> | string = {}, ...children: (Node | string | null | undefined | false)[]) {
  const el = document.createElement(tag);
  if (typeof props === 'string') el.className = props;
  else for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = String(v);
    else if (k === 'text') el.textContent = String(v);
    else if (k === 'value') (el as HTMLInputElement).value = String(v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k in el && typeof v !== 'string') (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  if (tag === 'button' && !(el as HTMLButtonElement).getAttribute('type')) (el as HTMLButtonElement).type = 'button';
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}
const fmtNum = (n: number) => String(Number(n.toFixed(2)));
/** The file names of an uploaded archive: the first 200, the rest after "Show all". */
function archiveList(files: string[]) {
  const line = (f: string) => h('li', { text: f });
  const list = h('ul', {}, ...files.slice(0, 200).map(line));
  if (files.length > 200) list.append(h('li', {}, restButton(`Show all ${files.length} files`, 'dz-link', list, 200, () => list.replaceChildren(...files.map(line)))));
  return list;
}
const pad = (n: number) => String(n).padStart(2, '0');
const mmss = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${pad(Math.floor(s / 60))}:${pad(s % 60)}`; };
const dayKey = (iso: string) => { const d = new Date(iso); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const dayOf = (iso: string) => new Date(iso).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
const shortDay = (iso: string) => {
  const d = new Date(iso);
  const today = new Date();
  const tomorrow = new Date(Date.now() + 864e5);
  if (dayKey(iso) === dayKey(today.toISOString())) return 'Today';
  if (dayKey(iso) === dayKey(tomorrow.toISOString())) return 'Tomorrow';
  return d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
};
const relative = (iso: string) => {
  const diff = Date.parse(iso) - Date.now();
  const min = Math.round(Math.abs(diff) / 60000);
  const text = min < 60 ? `${min} min` : min < 1440 ? `${Math.round(min / 60)} h` : `${Math.round(min / 1440)} d`;
  return diff >= 0 ? `in ${text}` : `${text} ago`;
};
const slotEnd = (slot: Slot) => new Date(Date.parse(slot.start) + slot.minutes * 60000).toISOString();
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('') || '·';

export function initDiscussion() {
  const found = document.querySelector<HTMLElement>('[data-discussion]');
  if (!found || found.dataset.ready) return;
  const root = found;
  root.dataset.ready = 'true';
  const $ = <T extends HTMLElement = HTMLElement>(sel: string) => root.querySelector<T>(sel);
  const get = <T extends HTMLElement = HTMLElement>(name: string) => root.querySelector<T>(`[data-${name}]`)!;
  const module = root.dataset.discussion!;
  const isAdmin = root.dataset.role === 'admin';
  const endpoint = `/api/discussion?module=${encodeURIComponent(module)}${root.dataset.acting ? '&as=ta' : ''}`;
  const marker = get<HTMLSelectElement>('marker');
  const bookingURL = `${location.origin}/discussion-booking?module=${encodeURIComponent(module)}`;
  const groupURL = (n: number) => `${endpoint}&group=${n}`;
  const send = <T>(body: object, n?: number) => discussionRequest<T>(n ? groupURL(n) : endpoint, body);

  /* ---------------------------------------------------------------- toasts */
  const toastBox = get('toasts');
  function toast(message: string, tone: 'ok' | 'error' | 'info' = 'info') {
    const t = h('div', { class: 'dz-toast', 'data-tone': tone }, h('span', { class: 'dz-toast-ic', 'aria-hidden': 'true', text: tone === 'ok' ? '✓' : tone === 'error' ? '!' : 'i' }), h('span', { text: message }));
    toastBox.append(t);
    while (toastBox.children.length > 4) toastBox.firstElementChild?.remove();
    window.setTimeout(() => { t.classList.add('out'); window.setTimeout(() => t.remove(), 260); }, tone === 'error' ? 6500 : 3800);
  }
  const report = (error: unknown) => toast(error instanceof Error ? error.message : 'The request failed.', 'error');
  const run = (fn: () => Promise<unknown>) => void fn().catch(report);

  /* ---------------------------------------------------------------- dialog */
  const dialog = get<HTMLDialogElement>('dialog');
  function ask(title: string, body: string, ok = 'Continue', danger = false): Promise<boolean> {
    get('dialog-title').textContent = title;
    get('dialog-body').textContent = body;
    const okBtn = get<HTMLButtonElement>('dialog-ok');
    okBtn.textContent = ok;
    okBtn.classList.toggle('dz-danger', danger);
    dialog.returnValue = '';
    dialog.showModal();
    return new Promise((resolve) => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true }));
  }

  /* ----------------------------------------------------------------- state */
  let data: Board | null = null;
  let view: View = 'sessions';
  let group = 0;
  let session: Discussion | null = null;
  let tab: Tab = 'talk';
  let filter: 'all' | Phase = 'all';
  const seen = { board: '', stats: '', schedule: '', setup: -1, rubric: '', marks: '', clips: '', ready: '' };
  let polling = false;
  // notes
  let dirty = false;
  let conflict = false;
  let notesRevision = 0;
  let savingNotes: Promise<void> | null = null;
  let notesTimer: number | undefined;
  // marks
  const markTimers = new Map<number, number>();
  /** the member a pending mark belongs to (individual components) */
  const markMember = new Map<number, string>();
  /** the selected group member: individual components show and save their marks */
  let member = '';
  const suggestions = new Map<number, Suggestion>();
  const drafts = new Map<number, Draft>();
  const questions = new Map<number, string[]>();
  const polished = new Map<number, string>();
  /** the auto-mark drafts and polished comments are saved on the discussion (until applied or dismissed) */
  let pendingShown = '';
  let pendingTimer: number | undefined;
  function savePending() {
    window.clearTimeout(pendingTimer);
    const n = group;
    const body = { action: 'ai-pending', drafts: Object.fromEntries(drafts), polished: Object.fromEntries(polished) };
    pendingTimer = window.setTimeout(() => { if (n === group && session) void send(body, n).catch(() => {}); }, 400);
  }
  let recommendation: { total: number | null; band: string; confidence: string; rationale: string } | null = null;
  const sentimentOut = get('sentiment-out');
  const alerted = new Set<string>();
  // analysis
  let analyzing = false;
  let lastAnalyzed = '';
  let analysisTimer: number | undefined;
  // recording
  let stream: MediaStream | undefined;
  /** the processed microphone (voice isolation, speech band, compressor) the recorder uses */
  let mic: SpeechInput | undefined;
  const closeMic = () => { mic?.close(); stream?.getTracks().forEach((track) => track.stop()); mic = undefined; stream = undefined; };
  /** students with a voice sample; whether this TA calibrated their own voice */
  let voiced: string[] = [];
  let taVoiced = false;
  let recorder: MediaRecorder | undefined;
  let recognition: Speech | undefined;
  let recording = false;
  let recordTarget = -1;
  /** the marking component open in the book view (one page per component) */
  let page = 0;
  let pageGroup: number | null = null;
  let recordKind: 'q' | 'a' = 'a';
  /** the microphone is pinned to one component ("Mic here"): browsing other components does not move it */
  let micPinned = false;
  let markerDefaulted = false;
  let recordStarted = 0;
  let audioTimer: number | undefined;
  let meterFrame: number | undefined;
  let audioContext: AudioContext | undefined;
  let audioQueue = Promise.resolve();
  let uploads = 0;
  const retries: AudioDraft[] = [];
  let clockTimer: number | undefined;
  // setup
  let rubricDirty = false;
  let rubricRevision = -1;

  const transcript = get<HTMLTextAreaElement>('transcript');
  const evidence = get<HTMLTextAreaElement>('evidence');
  const language = get<HTMLSelectElement>('language');
  const recordButton = get<HTMLButtonElement>('record');
  const auto = get<HTMLInputElement>('auto');
  // paid AI toggle (admins): the module setting, on unless switched off
  const paidAi = get<HTMLInputElement>('paid-ai');
  const paidOn = () => data?.config.paidAi !== false;
  paidAi.addEventListener('change', () => run(async () => {
    const on = paidAi.checked;
    paidAi.disabled = true;
    try {
      await send({ action: 'paid-ai', on }, group || 0);
      if (data) data.config.paidAi = on;
      toast(on ? 'Paid AI on: OpenRouter does the analysis and the speech first.' : 'Paid AI off: free models only.', 'ok');
    } catch (error) { paidAi.checked = !on; throw error; } finally { paidAi.disabled = false; }
  }));
  const analyzeButton = get<HTMLButtonElement>('analyze');
  const search = get<HTMLInputElement>('group-search');
  const projectHost = get('project-panel');
  const bars = [...get('wave').querySelectorAll('i')];
  const body = get('ws-body');
  const project = createProjectPanel(projectHost, { item: () => data?.config.source || null, discussionModule: module });
  /** the Tapes tab: all recordings analysed, hot spots, enhanced audio, podcast */
  let tapesShown = '';
  const tapes = createTapes({
    host: root.querySelector<HTMLElement>('[data-tapes]')!,
    group: () => group,
    groupURL: (n) => groupURL(n),
    send: (b, n) => send(b, n),
    saved: () => session?.tapes,
    allClips: () => [...(session?.clips ?? [])].sort((a, b) => a.at.localeCompare(b.at)).map((c) => c.id),
    isAdmin,
    label: (i) => `${i + 1}. ${rubric()[i]?.label ?? ''}`,
    toast: (m, t) => toast(m, t),
    run: (f) => run(async () => { await f(); if (group) await loadSession(group); }),
  });

  /* ------------------------------------------------------------- derived */
  const rubric = () => data?.config.rubric ?? [];
  const maxTotal = () => rubric().reduce((s, c) => s + c.max, 0);
  const rowOf = (n: number) => data?.board.find((b) => b.group === n);
  const slotOf = (n: number) => data?.config.slots.find((s) => s.group === n);
  const phaseOf = (n: number): Phase => rowOf(n)?.status ?? 'waiting';
  const leaderOf = (n: number) => data?.config.teams.find((t) => t.number === n)?.leader ?? '';
  const taOf = (n: number) => data?.config.teams.find((t) => t.number === n)?.ta ?? '';
  /** both TAs of a discussion (first, then second) */
  const tasFor = (n: number) => tasOf(data?.config.teams.find((t) => t.number === n));
  const tasText = (n: number) => tasFor(n).map(staffName).join(' + ');
  const staffName = (email: string) => data?.staff.find((s) => s.email === email)?.name || email.split('@')[0];
  /* individual marking: members come from the group's submissions; names from the Phase 1 marking groups */
  const membersOf = (n: number) => (data?.config.teams.find((t) => t.number === n) as { members?: string[] } | undefined)?.members ?? [];
  const nameOf = (id: string) => data?.names?.[id] || data?.board.find((b) => b.group === group)?.members?.find((m) => m.id === id)?.name || id;
  const firstName = (id: string) => nameOf(id) === id ? id : nameOf(id).split(/\s+/)[0];
  const isIndividual = (i: number) => Boolean(rubric()[i]) && scopeOf(rubric()[i]) === 'individual' && membersOf(group).length > 0;
  /** the saved score a component shows: the selected member's own for individual components (a pre-scope group mark as fallback) */
  function scoreFor(i: number, s: Discussion | null = session, m = member): Score | undefined {
    if (!s) return undefined;
    if (isIndividual(i)) return s.memberScores?.[m]?.[i] ?? s.scores[i];
    return s.scores[i];
  }
  /** the version a save must match: only the member's own score counts for individual components */
  const versionFor = (i: number, m = member) => { const sc = isIndividual(i) ? session?.memberScores?.[m]?.[i] : session?.scores[i]; return sc?.version ?? sc?.at ?? ''; };
  type MemberRow = MemberTotal & { id: string; name: string };
  /** each member's final total and the group average of the members present (null without members) */
  function totalsOf(s: Discussion | null) {
    const ids = membersOf(group);
    const members: MemberRow[] = ids.map((id) => ({ id, name: nameOf(id), ...memberTotal(s ?? {}, rubric(), policy(), id) }));
    return { members, average: members.length ? groupAverage(members) : null, final: finalOf(s) };
  }
  /** the group's figure: average of present members, or the group total when the team has no member list */
  const groupFigure = (s: Discussion | null) => { const t = totalsOf(s); return t.members.length ? t.average ?? 0 : t.final.total; };
  /** a marker value for comparisons with the AI (reports): individual components average the members present */
  function markerValue(i: number, s: Discussion | null = session): number | null {
    if (!s) return null;
    if (!isIndividual(i)) return s.scores[i]?.value ?? null;
    const vals = membersOf(group).filter((id) => !s.absent?.includes(id)).map((id) => s.memberScores?.[id]?.[i]?.value ?? s.scores[i]?.value).filter((v): v is number => typeof v === 'number');
    return vals.length ? Math.round((vals.reduce((a, v) => a + v, 0) / vals.length) * 100) / 100 : null;
  }

  /** the queue order: live first, then booked by time, then unbooked, then finished */
  function ordered() {
    if (!data) return [];
    const rank = (n: number) => {
      const p = phaseOf(n);
      const slot = slotOf(n);
      if (p === 'live') return [0, slot ? Date.parse(slot.start) : 0];
      if (p === 'finished') return [3, Date.parse(rowOf(n)?.at ?? '') || 0];
      return slot ? [1, Date.parse(slot.start)] : [2, n];
    };
    return data.config.teams.map((t) => t.number).sort((a, b) => {
      const [ra, ta] = rank(a), [rb, tb] = rank(b);
      return ra - rb || ta - tb || a - b;
    });
  }
  /** the group passes the "Assigned TA" filter */
  const byMarker = (n: number) => {
    const who = marker.value;
    return !who || (who === '__me' ? tasFor(n).includes(data!.me) : who === '__none' ? !tasFor(n).length : tasFor(n).includes(who));
  };
  function visible() {
    const q = search.value.trim().replace(/^(?:group|g)\s*/i, '');
    return ordered().filter((n) => String(n).includes(q) && (filter === 'all' || phaseOf(n) === filter) && byMarker(n));
  }

  /* ---------------------------------------------------------------- views */
  function setView(next: View, push = true) {
    if (next === 'setup' && !isAdmin) next = 'sessions';
    view = next;
    root.dataset.view = next;
    root.querySelectorAll<HTMLElement>('[data-view-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.viewTab === next)));
    root.querySelectorAll<HTMLElement>('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== next; });
    if (push) history.replaceState(null, '', next === 'sessions' ? (group ? `#group-${group}` : location.pathname + location.search) : `#${next}`);
    renderAll();
    if (next === 'schedule') void loadLog().catch(() => {});
  }
  root.querySelectorAll<HTMLElement>('[data-view-tab]').forEach((b) => b.addEventListener('click', () => setView(b.dataset.viewTab as View)));

  function setTab(next: Tab) {
    tab = next;
    body.dataset.tab = next;
    root.querySelectorAll<HTMLElement>('[data-ws-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.wsTab === next)));
    if (next === 'project') void refreshProject();
    if (next === 'report') renderReport();
    if (next === 'upload') void loadUploads().catch(report);
    if (next === 'tapes') { tapesShown = session?.tapes?.at ?? ''; tapes.render(); }
  }
  // phones: the tabs sit in a bar at the bottom of the screen, so a new tab opens at its top, not where the last one was scrolled
  const phone = window.matchMedia('(max-width: 720px)');
  root.querySelectorAll<HTMLElement>('[data-ws-tab]').forEach((b) => b.addEventListener('click', () => {
    const changed = tab !== b.dataset.wsTab;
    setTab(b.dataset.wsTab as Tab);
    if (changed && phone.matches && body.getBoundingClientRect().top < 0) body.scrollIntoView({ block: 'start' });
  }));
  body.dataset.tab = 'talk';

  /* -------------------------------------------------------------- polling */
  async function refresh() {
    if (polling) return;
    polling = true;
    const sync = get('sync');
    try {
      const latest = await discussionRequest<Board>(endpoint);
      if (data?.role === 'admin' && data.config.revision > latest.config.revision) return;
      data = latest;
      renderAll();
      if (group) await loadSession(group);
      sync.dataset.state = 'ok';
      sync.querySelector('span')!.textContent = 'Live';
      sync.title = `Updated ${new Date().toLocaleTimeString()}`;
    } catch (error) {
      sync.dataset.state = 'error';
      sync.querySelector('span')!.textContent = 'Offline';
      throw error;
    } finally {
      polling = false;
    }
  }

  /** The newest data, also when a timed refresh is running: that one may have asked before the last change. */
  async function refreshNow() {
    while (polling) await new Promise((r) => setTimeout(r, 60));
    await refresh();
  }

  function renderAll() {
    if (!data) return;
    renderStats();
    renderMarkers();
    calmly(get('board'), renderBoard);
    renderEmpty();
    renderMissing();
    if (view === 'schedule') calmly(root.querySelector<HTMLElement>('[data-panel="schedule"]')!, renderSchedule);
    if (isAdmin) renderSetup();
    if (group) renderHead();
  }

  /* ---------------------------------------------------------------- stats */
  function renderStats() {
    const d = data!;
    const count = (p: Phase) => d.config.teams.filter((t) => phaseOf(t.number) === p).length;
    const values = { groups: d.config.teams.length, booked: d.config.slots.filter((s) => s.group).length, live: count('live'), finished: count('finished') };
    const key = JSON.stringify(values);
    if (key === seen.stats) return;
    seen.stats = key;
    for (const [k, v] of Object.entries(values)) get(`stat="${k}"`).textContent = String(v);
  }

  /* ---------------------------------------------------------------- queue */
  function renderBoard() {
    const d = data!;
    const list = visible();
    const key = JSON.stringify([d.board, d.staff, d.config.teams, d.config.slots, d.config.rubric.length, group, list, marker.value, Math.floor(Date.now() / 60000)]);
    if (key === seen.board) return;
    seen.board = key;
    const board = get('board');
    const focused = board.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.group : undefined;
    const scroll = board.scrollTop;
    const sections: [string, Phase | 'unbooked', number[]][] = [
      ['Live now', 'live', list.filter((n) => phaseOf(n) === 'live')],
      ['Up next', 'waiting', list.filter((n) => phaseOf(n) === 'waiting' && slotOf(n))],
      ['No booking', 'unbooked', list.filter((n) => phaseOf(n) === 'waiting' && !slotOf(n))],
      ['Finished', 'finished', list.filter((n) => phaseOf(n) === 'finished')],
    ];
    const total = rubric().length;
    const nodes: Node[] = [];
    for (const [title, kind, numbers] of sections) {
      if (!numbers.length) continue;
      nodes.push(h('p', { class: 'dz-list-h', 'data-kind': kind }, h('span', { text: title }), h('span', { class: 'dz-count', text: String(numbers.length) })));
      for (const n of numbers) {
        const row = rowOf(n);
        const phase = phaseOf(n);
        const pct = total ? Math.min(100, ((row?.count ?? 0) / total) * 100) : 0;
        const line = whenText(n);
        const card = h('button', { class: 'dz-item', 'data-group': String(n), 'data-phase': phase, 'aria-current': group === n ? 'true' : undefined, onclick: () => run(() => selectGroup(n)) },
          h('span', { class: 'dz-item-n', text: String(n) }),
          h('span', { class: 'dz-item-main' },
            h('span', { class: 'dz-item-t' }, h('strong', { text: `Group ${n}` }), phase === 'live' ? h('span', { class: 'dz-live', text: 'Live' }) : null),
            h('span', { class: 'dz-item-s', text: line, title: line }),
            taOf(n) ? h('span', { class: 'dz-item-ta', title: `TA${tasFor(n).length > 1 ? 's' : ''}: ${tasText(n)}` }, ...tasFor(n).map((e) => h('i', { 'aria-hidden': 'true', text: initials(staffName(e)) })), h('span', { text: tasFor(n).map((e) => staffName(e).split(/\s+/)[0]).join(' + ') })) : null,
            total ? h('span', { class: 'dz-meter', 'aria-hidden': 'true' }, h('i', { style: `width:${pct}%` })) : null),
          h('span', { class: 'dz-item-r' }, row?.count ? h('strong', { class: 'num', text: fmtNum(row.total) }) : null, row?.count ? h('small', { text: `/ ${fmtNum(maxTotal())}` }) : null));
        card.setAttribute('aria-label', `Group ${n}, ${phase === 'waiting' ? '' : `${phase}, `}${line}${row?.count ? `, ${fmtNum(row.total)} of ${fmtNum(maxTotal())} marks` : ''}`);
        nodes.push(card);
      }
    }
    if (!nodes.length) {
      nodes.push(h('div', 'dz-list-empty', h('strong', { text: d.config.teams.length ? 'No groups match' : 'No groups yet' }),
        h('span', { text: d.config.teams.length ? 'Clear the search or filter.' : isAdmin ? 'Add groups in Setup.' : 'An admin adds groups in Setup.' })));
    }
    board.replaceChildren(...nodes);
    board.scrollTop = scroll;
    if (focused) board.querySelector<HTMLElement>(`[data-group="${focused}"]`)?.focus({ preventScroll: true });
  }
  search.addEventListener('input', renderBoard);
  marker.addEventListener('change', () => { seen.board = ''; renderBoard(); renderMissing(); if (!get('missing').hidden) missing.render(); });
  function renderMarkers() {
    const d = data!;
    const count = (email: string) => d.config.teams.filter((t) => tasOf(t).includes(email)).length;
    const key = JSON.stringify([d.me, d.staff, d.config.teams.map((t) => tasOf(t).join('+'))]);
    if (marker.dataset.names !== key) {
      marker.dataset.names = key;
      const current = marker.value;
      [...marker.options].slice(3).forEach((o) => o.remove());
      for (const s of d.staff) marker.add(new Option(`${s.name || s.email}${s.email === d.me ? ' (you)' : ''} (${count(s.email)})`, s.email));
      marker.value = [...marker.options].some((o) => o.value === current) ? current : '';
    }
    if (!markerDefaulted) {
      markerDefaulted = true;
      if ((d.role === 'ta' || root.dataset.acting) && d.me && count(d.me)) { marker.value = '__me'; seen.board = ''; }
    }
  }
  get('filters').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-filter]');
    if (!b) return;
    filter = b.dataset.filter as typeof filter;
    get('filters').querySelectorAll('[data-filter]').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
    renderBoard();
  });

  /* ---------------------------------------------------- empty state + ready */
  function readiness() {
    const d = data!;
    const noLeader = d.config.teams.filter((t) => !t.leader).length;
    return [
      { key: 'rubric', ok: d.config.rubric.length > 0, text: d.config.rubric.length ? `Marking scheme · ${d.config.rubric.length} components, ${fmtNum(maxTotal())} marks` : 'Add a marking scheme' },
      { key: 'teams', ok: d.config.teams.length > 0 && !noLeader, text: d.config.teams.length ? `${d.config.teams.length} groups${noLeader ? ` · ${noLeader} without a leader` : ' with leaders'}` : 'Add groups and their leaders' },
      { key: 'slots', ok: d.config.slots.length > 0, text: d.config.slots.length ? `${d.config.slots.length} booking slots · ${d.config.slots.filter((s) => s.group).length} booked` : 'Publish booking slots' },
      { key: 'source', ok: Boolean(d.config.source), text: d.config.source ? `Reviewing “${d.files.find((f) => f.id === d.config.source)?.title ?? 'submission'}”` : 'Choose the submission to review' },
    ];
  }
  function renderEmpty() {
    const next = ordered().find((n) => phaseOf(n) === 'live') ?? ordered().find((n) => phaseOf(n) === 'waiting' && slotOf(n) && Date.parse(slotEnd(slotOf(n)!)) > Date.now());
    const box = get('up-next');
    if (next) {
      const slot = slotOf(next);
      const live = phaseOf(next) === 'live';
      box.hidden = false;
      box.replaceChildren(
        h('span', { class: 'dz-next-k mono', text: live ? 'Live now' : 'Up next' }),
        h('div', 'dz-next-b', h('strong', { text: `Group ${next}` }), h('span', { text: slot ? `${shortDay(slot.start)} · ${timeOf(slot.start)}–${timeOf(slotEnd(slot))} · ${relative(slot.start)}` : 'No booking' })),
        h('button', { class: 'btn btn-primary btn-sm', text: live ? 'Join' : 'Open', onclick: () => run(() => selectGroup(next)) }));
    } else box.hidden = true;
    const ready = $('[data-ready]');
    if (ready) {
      const items = readiness();
      const key = JSON.stringify(items);
      if (key !== seen.ready) {
        seen.ready = key;
        ready.replaceChildren(...items.map((i) => h('li', { 'data-ok': String(i.ok) },
          h('span', { class: 'dz-ready-ic', 'aria-hidden': 'true', text: i.ok ? '✓' : '' }),
          h('span', { text: i.text }),
          i.ok ? null : h('button', { class: 'dz-link', text: i.key === 'slots' ? 'Schedule' : 'Set up', onclick: () => setView(i.key === 'slots' ? 'schedule' : 'setup') }))));
      }
      const dot = $('[data-setup-dot]');
      if (dot) dot.hidden = items.filter((i) => i.key !== 'slots').every((i) => i.ok);
    }
  }

  /* ------------------------------------------------- marks nobody entered */
  const missingList = () => missingMarks({ rubric: rubric(), teams: data?.config.teams ?? [], board: data?.board ?? [], names: data?.names ?? {} });
  const missing = createMissing({
    host: get('missing'),
    list: missingList,
    shown: byMarker,
    scope: () => scopeText(marker.value, marker.selectedOptions[0]?.textContent ?? ''),
    showAll: () => { marker.value = ''; seen.board = ''; renderBoard(); renderMissing(); },
    tas: tasText,
    overdue: (n) => { const slot = slotOf(n); return !slot || (!slot.draft && Date.parse(slotEnd(slot)) < Date.now()); },
    leftOut: () => data?.leftOut ?? [],
    now: (n, index, who) => markIn(rowOf(n), index, who),
    save: async (n, index, score, who) => {
      try {
        await send({ action: 'score', index, score, previous: null, ...(who ? { member: who } : {}) }, n);
        return null;
      } catch (error) {
        // someone else marked it first: the server kept that mark, so show it
        if (!(error instanceof DiscussionRequestError) || error.status !== 409) throw error;
        const theirs = markIn((await discussionRequest<{ session: Discussion | null }>(groupURL(n))).session, index, who);
        if (theirs === null) throw error;
        return theirs;
      } finally { void refresh().catch(() => {}); }
    },
    refresh: refreshNow,
    open: (n) => run(() => selectGroup(n)),
    confirm: (title, text, ok) => ask(title, text, ok),
    toast,
    run,
  });
  /** the count on the rail and the note beside "Pick a group"; the list itself is drawn when it is opened */
  function renderMissing() {
    const held = data!.board.some((b) => b.status === 'finished');
    const n = countMissing(missingList().filter((g) => g.state === 'done' && byMarker(g.group)));
    const total = n.marks + n.parts;
    root.querySelectorAll<HTMLElement>('.dz-miss-btn').forEach((b) => { b.hidden = !held; b.dataset.tone = total ? 'warn' : 'ok'; });
    get('missing-count').textContent = String(total);
    if (!get('missing').hidden) missing.sync();
    get('missing-note').hidden = !total;
    get('missing-title').textContent = n.students ? `${n.students} student${n.students === 1 ? ' has' : 's have'} parts with no mark` : `${n.parts} group part${n.parts === 1 ? ' has' : 's have'} no mark`;
  }
  async function openMissing() {
    if (group) await closeGroup();
    if (view !== 'sessions') setView('sessions', false);
    root.dataset.open = 'missing';
    get('empty').hidden = true;
    get('missing').hidden = false;
    history.replaceState(null, '', `${location.pathname}${location.search}#missing`);
    missing.render();
    get('missing').scrollTop = 0;
    root.querySelector<HTMLElement>('#dz-miss-title')!.focus({ preventScroll: true });
  }
  function closeMissing() {
    if (get('missing').hidden) return;
    get('missing').hidden = true;
    if (group) return;
    get('empty').hidden = false;
    delete root.dataset.open;
    history.replaceState(null, '', location.pathname + location.search);
  }
  root.querySelectorAll('[data-missing-open]').forEach((b) => b.addEventListener('click', () => run(openMissing)));
  get('missing-close').addEventListener('click', closeMissing);

  /* ------------------------------------------------------------ one group */
  async function flushNotes() {
    window.clearTimeout(notesTimer);
    if (savingNotes) await savingNotes;
    if (dirty && !conflict && session) await saveNotes();
    await flushParts();
  }

  async function selectGroup(n: number) {
    if (group === n) { if (view !== 'sessions') setView('sessions'); return; }
    if (recording || recorder || uploads || retries.length) throw new Error('Stop the live transcript and let the uploads finish before switching groups.');
    try { await flushNotes(); } catch { /* reported */ }
    if (dirty && !(await ask('Leave unsaved notes?', 'Your latest notes for this group could not be saved. Leaving discards them.', 'Discard and leave', true))) return;
    for (const t of markTimers.values()) window.clearTimeout(t);
    markTimers.clear(); markMember.clear();
    group = n;
    member = '';
    session = null;
    // the start card: this group's own length, and no reason carried over from the one before
    delete get('start-minutes').dataset.touched;
    get<HTMLSelectElement>('late-reason').value = '';
    dirty = conflict = false;
    notesRevision = 0;
    lastAnalyzed = '';
    suggestions.clear(); drafts.clear(); questions.clear(); polished.clear(); recommendation = null;
    analysisShown = sentimentShown = pendingShown = tapesShown = '';
    tapes.stop();
    seen.marks = seen.clips = seen.rubric = '';
    window.clearTimeout(analysisTimer);
    get('advice').replaceChildren();
    sentimentOut.hidden = true; sentimentOut.replaceChildren();
    get('clips').replaceChildren();
    get('conflict').hidden = true;
    transcript.value = evidence.value = '';
    get('notes-state').textContent = '';
    root.dataset.open = 'true';
    get('workspace').hidden = false;
    get('empty').hidden = true;
    get('missing').hidden = true;
    projectHost.replaceChildren();
    projectHost.dataset.shown = '';
    if (view !== 'sessions') setView('sessions', false);
    history.replaceState(null, '', `${location.search}#group-${n}`);
    renderBoard();
    renderHead();
    renderMarks();
    renderAi();
    setTab(tab === 'marks' && window.matchMedia('(min-width: 1100px)').matches ? 'talk' : tab);
    await loadSession(n);
  }

  async function closeGroup() {
    if (recording || recorder || uploads) throw new Error('Stop the live transcript before closing this group.');
    await flushNotes().catch(() => {});
    group = 0;
    session = null;
    window.clearInterval(clockTimer);
    delete root.dataset.open;
    get('workspace').hidden = true;
    get('empty').hidden = false;
    history.replaceState(null, '', location.pathname + location.search);
    seen.board = '';
    renderBoard();
  }

  function step(dir: 1 | -1) {
    const list = visible();
    if (!list.length) return;
    const i = list.indexOf(group);
    const next = list[(i + dir + list.length) % list.length];
    if (next !== group) run(() => selectGroup(next));
  }

  async function loadSession(n: number) {
    if (n === group) ensureLive();
    const latest = await discussionRequest<{ session: Discussion | null; joined?: string[]; presence?: Presence[]; voiced?: string[]; taVoiced?: boolean }>(groupURL(n));
    if (group === n) { joined = latest.joined ?? []; presence = latest.presence ?? []; voiced = latest.voiced ?? []; taVoiced = Boolean(latest.taVoiced); acceptSession(latest.session); renderPresence(); if (tab === 'upload') void loadUploads().catch(() => {}); }
  }

  /* --------------------------------------------------------------- timing */
  function projections() {
    return projectStarts(data!.config.slots, new Map(data!.board.map((b) => [b.group, b])));
  }
  const signed = (min: number) => (min > 0 ? `+${min}` : String(min));
  /** queue / schedule / header line: delay, actual start, overrun */
  function timingText(n: number) {
    const p = projections().get(n);
    const row = rowOf(n);
    if (!p) return '';
    const booked = new Date(p.scheduled).toISOString();
    if (p.ended && row?.startedAt) {
      const over = row.plannedMinutes ? Math.round((p.ended - Date.parse(row.startedAt)) / 60000 - row.plannedMinutes) : 0;
      const words = startWords(booked, row.startedAt);
      const moved = cairoDay(booked) !== cairoDay(row.startedAt);
      return `${moved ? `Held ${shortDay(row.startedAt)} · ` : ''}${timeOf(row.startedAt)}–${timeOf(new Date(p.ended).toISOString())}${/late/.test(words) ? ` · started ${words}` : ''}${over > 0 ? ` · ${overWords(over)}` : ''}`;
    }
    if (p.actual) return `Started ${timeOf(new Date(p.actual).toISOString())} (${startWords(booked, new Date(p.actual).toISOString())})`;
    if (cairoDay(booked) < cairoDay(new Date().toISOString())) return 'Not held yet';
    const d = Math.round((p.expected - p.scheduled) / 60000);
    return d > 1 ? `Expected ${timeOf(new Date(p.expected).toISOString())} (${signed(d)} min)` : '';
  }
  /** one line for the list: the booking or, once it was held, when it really was */
  function whenText(n: number) {
    const row = rowOf(n);
    const slot = slotOf(n);
    const timing = timingText(n);
    if (row?.status === 'finished' && row.startedAt && timing) return timing.startsWith('Held ') ? timing : `${shortDay(row.startedAt)} · ${timing}`;
    return [slot ? `${shortDay(slot.start)} · ${timeOf(slot.start)}` : 'Not booked', row?.status === 'live' ? row.by : '', timing].filter(Boolean).join(' · ');
  }
  function chime(times = 1) {
    try {
      const ctx = new AudioContext();
      for (let k = 0; k < times; k++) {
        const o = ctx.createOscillator(); const g = ctx.createGain();
        o.frequency.value = 880; o.connect(g); g.connect(ctx.destination);
        const t = ctx.currentTime + k * 0.28;
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.18, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
        o.start(t); o.stop(t + 0.24);
      }
      window.setTimeout(() => void ctx.close(), 1500);
    } catch { /* no audio */ }
    navigator.vibrate?.(times > 1 ? [120, 80, 120] : 120);
  }

  function renderHead() {
    if (!group || !data) return;
    const slot = slotOf(group);
    const leader = leaderOf(group);
    const ta = taOf(group);
    get('group-title').textContent = `Group ${group}`;
    const chip = (text: string, tone = '') => h('span', { class: 'dz-chip', 'data-tone': tone || undefined, text });
    const meta: Node[] = [];
    meta.push(!session ? chip('Not started') : session.status === 'live' ? chip('Live', 'live') : chip('Finished', 'done'));
    meta.push(chip(slot ? `${shortDay(slot.start)} · ${timeOf(slot.start)}–${timeOf(slotEnd(slot))}` : 'No booking'));
    const room = slot ? locationOf(data.config, slot.start) : '';
    if (room) meta.push(chip(`📍 ${room}`));
    const tt = timingText(group);
    if (tt) meta.push(chip(tt, /late|over|Expected|Not held/.test(tt) ? 'warn' : ''));
    meta.push(chip(ta ? `TA${tasFor(group).length > 1 ? 's' : ''} ${tasText(group)}` : 'No TA assigned'));
    if (leader) meta.push(chip(`Leader ${leader}`));
    get('session-meta').replaceChildren(...meta);

    const live = session?.status === 'live';
    get<HTMLButtonElement>('start').hidden = live;
    get('start').lastChild!.textContent = session ? 'Reopen' : 'Start discussion';
    get<HTMLButtonElement>('finish').hidden = !live;
    get<HTMLButtonElement>('extend').hidden = !live;
    const resetBtn = root.querySelector<HTMLButtonElement>('[data-reset]');
    if (resetBtn) resetBtn.hidden = !session;
    get('start-card').hidden = Boolean(session);
    get('session').hidden = !session;
    if (!session) {
      const minutes = get<HTMLInputElement>('start-minutes');
      if (!minutes.dataset.touched) minutes.value = String(slot?.minutes ?? 15);
      const lateBy = slot ? Math.round((Date.now() - Date.parse(slot.start)) / 60000) : 0;
      get('late-field').hidden = !(slot && lateBy > 1);
      const p = projections().get(group);
      const today = !slot || cairoDay(slot.start) === cairoDay(new Date().toISOString());
      get('start-sched').textContent = slot && !today
        ? `Booked for ${shortDay(slot.start)}, ${timeOf(slot.start)}. Starting now records today as the day it was held.`
        : slot
        ? `Booked ${timeOf(slot.start)}${p && p.expected - p.scheduled > 60000 ? `, expected ${timeOf(new Date(p.expected).toISOString())} because of earlier delays` : ''}.${lateBy > 1 ? ` Starting now is ${lateBy} min late.` : lateBy < -1 ? ` Starting now is ${-lateBy} min early.` : ''}`
        : 'This group has no booking. The start time is recorded anyway.';
    }
    const banner = get('banner');
    banner.hidden = session?.status !== 'finished';
    if (session?.status === 'finished') banner.textContent = 'This discussion is finished. Marks and comments stay editable. Reopen it to put the group back live.';
    renderTimeline();
    window.clearInterval(clockTimer);
    const clock = get('clock');
    clock.hidden = !live;
    if (live) {
      const began = Date.parse(session!.startedAt ?? session!.at);
      const limit = (session!.plannedMinutes ?? slot?.minutes ?? 0) * 60000;
      const n = group;
      const tick = () => {
        const used = Date.now() - began;
        const left = limit - used;
        const forgotten = Boolean(limit) && left < -2 * 3600000; // still open hours later: nobody pressed Finish
        get('clock-time').textContent = forgotten ? `+${Math.round(-left / 3600000)} h` : !limit ? mmss(used) : left >= 0 ? mmss(left) : `+${mmss(-left)}`;
        get('clock-of').textContent = forgotten ? 'not finished' : !limit ? 'elapsed' : left >= 0 ? `left of ${Math.round(limit / 60000)} min` : 'over time';
        get('clock-bar').style.width = `${limit ? Math.min(100, (used / limit) * 100) : 0}%`;
        clock.dataset.state = !limit ? '' : left < 0 ? 'over' : left < 2 * 60000 ? 'warn' : '';
        if (!limit || n !== group) return;
        for (const [mark, label, beeps] of [[5, '5 minutes left', 1], [2, '2 minutes left', 2], [0, 'Time is up', 3]] as const) {
          const key = `${n}:${mark}:${limit}`;
          if (left <= mark * 60000 && left > mark * 60000 - 15000 && !alerted.has(key)) {
            alerted.add(key);
            toast(`Group ${n}: ${label}.`, mark === 0 ? 'error' : 'info');
            chime(beeps);
          }
        }
      };
      tick();
      clockTimer = window.setInterval(tick, 1000);
    }
    const list = visible();
    get<HTMLButtonElement>('prev-group').disabled = get<HTMLButtonElement>('next-group').disabled = list.length < 2;
  }

  function renderTimeline() {
    const box = get('timeline');
    const events = session?.timeline ?? [];
    const slot = slotOf(group);
    const items: Node[] = [];
    if (slot) items.push(h('li', { 'data-kind': 'booked' }, h('time', { class: 'mono', text: timeOf(slot.start) }), h('span', { text: `Booked · ${slot.minutes} min` })));
    // (minutes in older notes are worked out again: they were saved as "4600 min late" and "ran 641 min over")
    const noteOf = (e: (typeof events)[number]) => (slot && e.event === 'started' ? e.note?.replace(/^\d+ min (late|early)/, startWords(slot.start, e.at)) : e.note?.replace(/^ran (\d+) min over$/, (_, min) => overWords(Number(min))));
    for (const e of events) items.push(h('li', { 'data-kind': e.event }, h('time', { class: 'mono', text: timeOf(e.at) }),
      h('span', {}, h('strong', { text: e.event[0].toUpperCase() + e.event.slice(1) }), noteOf(e) ? ` · ${noteOf(e)}` : '', h('small', { text: ` · ${e.by}` }))));
    if (session?.lateReason) items.push(h('li', { 'data-kind': 'reason' }, h('time', { class: 'mono', text: '' }), h('span', { text: `Late reason: ${LATE_REASONS[session.lateReason] ?? session.lateReason}` })));
    box.replaceChildren(...(items.length ? items : [h('li', { class: 'dz-hint', text: 'Start the discussion to record timing.' })]));
    const sum = get('timing-sum');
    if (session?.startedAt) {
      const end = session.endedAt ? Date.parse(session.endedAt) : Date.now();
      sum.textContent = `${Math.round((end - Date.parse(session.startedAt)) / 60000)} of ${session.plannedMinutes ?? '–'} min`;
    } else sum.textContent = '';
  }

  /** the general section: the assistant's bullet summary of every component's transcript */
  function renderOverview() {
    const list = root.querySelector<HTMLUListElement>('[data-overview]');
    if (!list) return;
    const o = session?.overview;
    list.replaceChildren(...(o?.bullets.length ? o.bullets.map((b) => h('li', { text: b }))
      : [h('li', { class: 'dz-hint', text: data?.ai ? 'Written while you record (about every 90 seconds) from all the components’ transcripts, or press Summarize now.' : 'The assistant is not set up.' })]));
    const at = root.querySelector('[data-overview-at]');
    if (at) at.textContent = o ? `updated ${new Date(o.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '';
  }
  root.querySelector<HTMLButtonElement>('[data-overview-now]')?.addEventListener('click', (e) => run(async () => {
    const b = e.currentTarget as HTMLButtonElement;
    if (!group || !session) return;
    b.disabled = true;
    b.textContent = 'Summarizing…';
    try { await send({ action: 'overview' }, group); await loadSession(group); } finally { b.disabled = false; b.textContent = 'Summarize now'; }
  }));
  function acceptSession(next: Discussion | null) {
    if (session && (!next || session.revision > next.revision)) return;
    const changedClips = JSON.stringify(next?.clips ?? []) !== JSON.stringify(session?.clips ?? []);
    session = next;
    renderHead();
    renderOverview();
    if (tab === 'tapes' && (session?.tapes?.at ?? '') !== tapesShown) { tapesShown = session?.tapes?.at ?? ''; tapes.render(); }
    // the saved AI analysis and communication reading (after a reload, or made on the other laptop)
    if (session?.analysis && session.analysis.at > analysisShown && !analyzing) showAnalysis(session.analysis.result as AnalysisResult, session.analysis.at);
    if (session?.aiPending && session.aiPending.at > pendingShown) {
      pendingShown = session.aiPending.at;
      drafts.clear(); polished.clear();
      for (const [k, d] of Object.entries(session.aiPending.drafts)) if (!scoreFor(Number(k))) drafts.set(Number(k), d);
      for (const [k, v] of Object.entries(session.aiPending.polished)) polished.set(Number(k), v);
      renderAi();
    }
    if (session?.sentimentSaved && session.sentimentSaved.at > sentimentShown) showSentiment(session.sentimentSaved as Parameters<typeof showSentiment>[0], session.sentimentSaved.at);
    if (!session) { renderMarks(); renderAi(); renderReport(); return; }
    if (!dirty && !conflict) {
      if (transcript.value !== session.transcript) transcript.value = session.transcript;
      if (evidence.value !== session.evidence) evidence.value = session.evidence;
      notesRevision = session.notesRevision;
    }
    auto.disabled = !data!.ai;
    get('paid-wrap').hidden = !isAdmin;
    if (!paidAi.disabled) paidAi.checked = paidOn();
    const hint = get('ai-hint');
    hint.textContent = data!.ai ? '' : 'The AI assistant is not configured on this server. Manual marking, comments, timing and the marker report all work without it.';
    hint.hidden = Boolean(data!.ai);
    renderMarks();
    renderAi();
    if (tab === 'report') renderReport();
    if (isAdmin && (changedClips || !seen.clips)) renderClips();
  }

  async function changeSession(action: string, details: object = {}) {
    const n = group;
    const { session: saved } = await send<{ session: Discussion }>({ action, ...details }, n);
    if (n === group) acceptSession(saved);
    return saved;
  }

  async function start() {
    const minutes = Number(get<HTMLInputElement>('start-minutes').value) || undefined;
    const reason = get('late-field').hidden ? undefined : get<HTMLSelectElement>('late-reason').value;
    await changeSession('start', session ? {} : { minutes, reason });
    toast(`Group ${group} is live.`, 'ok');
    await refresh();
  }
  async function finish() {
    if (recording || recorder || uploads || retries.length) throw new Error('Stop the live transcript and let the uploads finish first.');
    await flushNotes();
    const ids = membersOf(group);
    const missing = ids.length
      ? rubric().reduce((a, c, i) => a + (isIndividual(i) ? ids.filter((id) => !session?.absent?.includes(id) && !scoreFor(i, session, id)).length : session?.scores[i] ? 0 : 1), 0)
      : rubric().filter((_, i) => !session?.scores[i]).length;
    const fin = finalOf(session);
    const total = groupFigure(session);
    const ok = await ask(`Finish Group ${group}?`,
      `${ids.length ? 'Group average ' : ''}${fmtNum(total)} of ${fmtNum(maxTotal())} marks${!ids.length && fin.aiDeduction + fin.explainDeduction ? ` after −${fmtNum(fin.aiDeduction + fin.explainDeduction)} for AI usage` : ''} saved.${missing ? ` ${missing} mark${missing > 1 ? 's are' : ' is'} still missing.` : ' Every component is marked.'} The end time is recorded. You can still edit after finishing.`,
      'Finish discussion');
    if (!ok) return;
    await changeSession('finish', { revision: session?.revision });
    toast(`Group ${group} finished.`, 'ok');
    await refresh();
  }
  get('start').addEventListener('click', () => run(start));
  get<HTMLFormElement>('start-card').addEventListener('submit', (e) => { e.preventDefault(); run(start); });
  get('start-minutes').addEventListener('input', (e) => { (e.target as HTMLElement).dataset.touched = 'true'; });
  get('finish').addEventListener('click', () => run(finish));
  /** admins: delete a test or false-start discussion; the group goes back to "not started", its booking stays */
  async function resetSession() {
    if (!session) return;
    if (recording || recorder || uploads) throw new Error('Stop the live transcript and let the uploads finish first.');
    const n = group;
    const live = session.status === 'live';
    const ok = await ask(`Reset Group ${n}?`, `This deletes Group ${n}'s discussion: every mark, comment, answer, the transcript, the recordings and the timing${live ? ', and stops it while it is live' : ''}. The booking and the team stay. This cannot be undone.`, 'Reset discussion', true);
    if (!ok || n !== group) return;
    for (const t of [...partTimers.values(), ...markTimers.values()]) window.clearTimeout(t);
    partTimers.clear(); partDirty.clear(); markTimers.clear(); markMember.clear();
    window.clearTimeout(notesTimer); dirty = false; conflict = false;
    await send({ action: 'reset', ...(live ? { confirm: 'live' } : {}) }, n);
    if (n !== group) return;
    suggestions.clear(); drafts.clear(); questions.clear(); polished.clear(); recommendation = null; joined = []; stageSent = '';
    transcript.value = ''; evidence.value = '';
    session = null;
    seen.rubric = '';
    acceptSession(null);
    toast(`Group ${n} was reset. It is back to "not started".`, 'ok');
    await refresh();
  }
  root.querySelector('[data-reset]')?.addEventListener('click', () => run(resetSession));
  get('extend').addEventListener('click', () => run(async () => { await changeSession('extend', { minutes: 5 }); toast('5 minutes added.', 'ok'); }));
  // on tablets the members' names stick right under the header of the group, however many lines it takes
  const head = root.querySelector<HTMLElement>('.dz-ws-head')!;
  new ResizeObserver(() => { if (head.offsetHeight) root.style.setProperty('--head-h', `${head.offsetHeight}px`); }).observe(head);
  get('close-group').addEventListener('click', () => run(closeGroup));
  get('prev-group').addEventListener('click', () => step(-1));
  get('next-group').addEventListener('click', () => step(1));

  /* ------------------------------------------------------- general notes */
  function notesState(text: string, tone: '' | 'saving' | 'ok' | 'error' = '') {
    const el = get('notes-state');
    el.textContent = text;
    el.dataset.tone = tone;
  }
  function noteChanged() {
    if (!session) return;
    dirty = true;
    notesState(conflict ? 'Not saved' : 'Editing…', conflict ? 'error' : '');
    window.clearTimeout(notesTimer);
    if (!conflict) notesTimer = window.setTimeout(() => run(saveNotes), 1200);
    scheduleAuto();
  }
  function scheduleAuto() {
    window.clearTimeout(analysisTimer);
    if (auto.checked && data?.ai) analysisTimer = window.setTimeout(() => run(() => analyze(false)), 9000);
  }
  async function saveNotes(): Promise<void> {
    if (savingNotes) { await savingNotes; if (dirty && !conflict) return saveNotes(); return; }
    if (!dirty || conflict || !session) return;
    const n = group;
    const answer = transcript.value;
    const code = evidence.value;
    notesState('Saving…', 'saving');
    savingNotes = (async () => {
      try {
        const saved = await changeSession('notes', { revision: notesRevision, transcript: answer, evidence: code });
        if (n !== group) return;
        notesRevision = saved.notesRevision;
        dirty = transcript.value !== answer || evidence.value !== code;
        notesState(dirty ? 'Editing…' : 'Saved', dirty ? '' : 'ok');
        if (dirty) notesTimer = window.setTimeout(() => run(saveNotes), 1200);
      } catch (error) {
        if (n !== group) return;
        if (error instanceof DiscussionRequestError && error.status === 409) {
          conflict = true;
          get('conflict').hidden = false;
          get<HTMLDetailsElement>('general').open = true;
          notesState('Not saved', 'error');
          return;
        }
        notesState('Not saved · retrying', 'error');
        notesTimer = window.setTimeout(() => run(saveNotes), 5000);
        throw error;
      }
    })();
    try { await savingNotes; } finally { savingNotes = null; }
  }
  transcript.addEventListener('input', noteChanged);
  evidence.addEventListener('input', noteChanged);
  get('keep-mine').addEventListener('click', () => run(async () => {
    const { session: latest } = await discussionRequest<{ session: Discussion | null }>(groupURL(group));
    if (latest) notesRevision = latest.notesRevision;
    conflict = false;
    get('conflict').hidden = true;
    dirty = true;
    await saveNotes();
  }));
  get('take-theirs').addEventListener('click', () => run(async () => {
    conflict = dirty = false;
    get('conflict').hidden = true;
    session = null;
    await loadSession(group);
    notesState('Loaded the shared notes', 'ok');
  }));

  /** speech goes to the component being recorded, or to the general transcript */
  function addAnswer(answer: string, target = recordTarget, kind: 'q' | 'a' = recordKind) {
    if (!answer.trim()) return;
    const box = target >= 0 ? get('marks').querySelector<HTMLTextAreaElement>(`[data-mark="${target}"] [data-answer]`) : null;
    if (box) {
      const prev = box.value.trimEnd();
      const lastLine = prev.split('\n').pop() ?? '';
      const text = answer.trim();
      // a question is its own "Q: " line; an answer after a question starts a new line, otherwise it continues the answer
      box.value = (kind === 'q' ? [prev, `Q: ${text}`].filter(Boolean).join('\n')
        : !prev || /^Q:/i.test(lastLine.trim()) ? [prev, text].filter(Boolean).join('\n') : `${prev} ${text}`).slice(0, 8000);
      box.scrollTop = box.scrollHeight;
      partChanged(target);
      return;
    }
    transcript.value = [transcript.value.trimEnd(), answer.trim()].filter(Boolean).join('\n').slice(0, 24000);
    transcript.scrollTop = transcript.scrollHeight;
    noteChanged();
  }

  /* ------------------------------------------------- components (manual) */
  const partTimers = new Map<number, number>();
  const partDirty = new Set<number>();
  /** per component: the saved answer the box last showed (the server keeps transcript text added since then) */
  const partBase = new Map<string, string>(); // `${component}:${member}` → the answer as last read
  function partChanged(i: number) {
    if (!session) return;
    if (!partDirty.has(i)) partOwner.set(i, ownerOf(i));
    partDirty.add(i);
    if (i === page) pushStage();
    const st = get('marks').querySelector(`[data-mark="${i}"] [data-part-state]`);
    if (st) st.textContent = 'Editing…';
    window.clearTimeout(partTimers.get(i));
    partTimers.set(i, window.setTimeout(() => run(() => savePart(i)), 1000));
    scheduleAuto();
  }
  /** individual components: each student's own answer box */
  const ownerOf = (i: number) => (isIndividual(i) ? member : '');
  /** the saved answer a component row shows: the selected student's own, or (answers from before they were kept per
   *  student) the shared one until anyone has their own answer there */
  function shownPart(i: number) {
    if (!isIndividual(i)) return session?.parts?.[i];
    const own = session?.memberParts?.[member]?.[i];
    if (own) return own;
    const anyone = Object.values(session?.memberParts ?? {}).some((p) => p?.[i]);
    return anyone ? undefined : session?.parts?.[i];
  }
  /** the student whose box was being edited (saved for them even if the marker switched student meanwhile) */
  const partOwner = new Map<number, string>();
  async function savePart(i: number) {
    partTimers.delete(i);
    const who = partOwner.get(i) ?? ownerOf(i);
    const row = get('marks').querySelector<HTMLElement>(`[data-mark="${i}"]`);
    if (!row || !session) return;
    const answer = row.querySelector<HTMLTextAreaElement>('[data-answer]')!.value;
    const comment = row.querySelector<HTMLTextAreaElement>('[data-comment]')!.value;
    const st = row.querySelector('[data-part-state]')!;
    st.textContent = 'Saving…';
    try {
      partDirty.delete(i);
      partOwner.delete(i);
      await changeSession('part', { index: i, answer, comment, base: partBase.get(`${i}:${who}`) ?? null, ...(who ? { member: who } : {}) });
      st.textContent = 'Saved';
    } catch (e) { partDirty.add(i); partOwner.set(i, who); st.textContent = 'Not saved'; throw e; }
  }
  async function flushParts() {
    for (const i of [...partDirty]) { window.clearTimeout(partTimers.get(i)); await savePart(i); }
  }

  let askKey = '';
  function renderMarks() {
    const box = get('marks');
    const r = rubric();
    const key = JSON.stringify([r, group]);
    if (key !== seen.rubric) {
      seen.rubric = key;
      box.replaceChildren(...r.map((c, i) => markRow(c, i)));
      box.classList.add('dz-book');
      if (!r.length) box.append(h('li', 'dz-marks-empty', h('strong', { text: 'No marking scheme yet' }), h('span', { text: isAdmin ? 'Add one in Setup to start marking.' : 'Ask a discussion admin to add one.' }),
        isAdmin ? h('button', { class: 'dz-link', text: 'Open Setup', onclick: () => setView('setup') }) : null));
    }
    const ids = membersOf(group);
    if (ids.length && !ids.includes(member)) member = ids.find((id) => !session?.absent?.includes(id)) ?? ids[0];
    if (!ids.length) member = '';
    renderMembers();
    const memberAbsent = Boolean(member && session?.absent?.includes(member));
    const locked = !session;
    box.querySelectorAll<HTMLElement>('[data-mark]').forEach((row) => {
      const i = Number(row.dataset.mark);
      const individual = isIndividual(i);
      const saved = scoreFor(i);
      const num = row.querySelector<HTMLInputElement>('input[type=number]')!;
      const range = row.querySelector<HTMLInputElement>('input[type=range]')!;
      const badge = row.querySelector<HTMLElement>('[data-scope-badge]')!;
      badge.hidden = !ids.length;
      badge.dataset.scope = individual ? 'individual' : 'group';
      badge.textContent = individual ? `Individual · ${firstName(member)}` : 'Group';
      badge.title = individual ? `Marked for ${nameOf(member)} (${member}) only. Switch members above or with [ and ].` : 'One mark for the whole group';
      row.dataset.scope = individual ? 'individual' : 'group';
      num.disabled = range.disabled = locked || (individual && memberAbsent);
      row.querySelectorAll<HTMLTextAreaElement>('textarea').forEach((t) => { t.disabled = locked; });
      const owner = individual ? member : '';
      const switched = (num.dataset.member ?? '') !== owner;
      if (switched || (!num.dataset.dirty && document.activeElement !== num && document.activeElement !== range)) {
        num.dataset.member = owner;
        delete num.dataset.dirty;
        num.value = saved ? String(saved.value) : '';
        range.value = saved ? String(saved.value) : '0';
        num.dataset.previous = versionFor(i);
        paintRange(range);
      }
      const part = shownPart(i);
      if (!partDirty.has(i)) {
        const a = row.querySelector<HTMLTextAreaElement>('[data-answer]')!;
        const c = row.querySelector<HTMLTextAreaElement>('[data-comment]')!;
        // live transcript text arrives here even while the box has focus, as long as the marker is not typing in it
        const fresh = part?.answer ?? '';
        if (a.value !== fresh) {
          const focused = document.activeElement === a;
          const [from, to] = [a.selectionStart, a.selectionEnd];
          const atEnd = to >= a.value.length;
          a.value = fresh;
          if (focused) a.setSelectionRange(atEnd ? fresh.length : from, atEnd ? fresh.length : to);
          a.scrollTop = a.scrollHeight;
        }
        partBase.set(`${i}:${ownerOf(i)}`, fresh);
        // the assistant's cleaned version: only the TA–student exchange, with a summary
        const box = row.querySelector<HTMLElement>('[data-clean]')!;
        const cl = (part as { clean?: { text: string; summary: string; at: string; removed?: number } } | undefined)?.clean;
        box.hidden = !cl && !fresh.trim();
        row.querySelector('[data-clean-sum]')!.textContent = cl?.summary ?? (data?.ai ? 'The cleaned transcript appears here while you record (about every 2 minutes), or press Clean now.' : '');
        row.querySelector('[data-clean-text]')!.textContent = cl?.text ?? '';
        row.querySelector('[data-clean-meta]')!.textContent = cl ? `updated ${new Date(cl.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}${cl.removed ? ` · ${cl.removed} off-topic passage${cl.removed === 1 ? '' : 's'} removed` : ''}` : '';
        if (document.activeElement !== c && c.value !== (part?.comment ?? '')) c.value = part?.comment ?? '';
      }
      row.dataset.state = num.dataset.dirty ? 'pending' : saved ? 'saved' : 'empty';
      const st = row.querySelector<HTMLElement>('.dz-mark-st')!;
      if (!num.dataset.dirty) st.textContent = saved ? `✓ ${saved.by.split(' ')[0]}` : locked ? 'Start to mark' : '';
      st.title = saved ? `Saved by ${saved.by} at ${new Date(saved.at).toLocaleTimeString()}` : '';
      const target = recording && recordTarget === i;
      row.classList.toggle('is-target', target);
      const micBtn = row.querySelector<HTMLButtonElement>('[data-mic-here]')!;
      micBtn.disabled = locked;
      micBtn.dataset.on = target ? (micPinned ? 'pinned' : 'follow') : '';
      micBtn.querySelector('span')!.textContent = target ? (micPinned ? 'Mic pinned here · unpin' : 'Mic here now · pin') : 'Mic here';
      micBtn.setAttribute('aria-pressed', String(target && micPinned));
      if (target) row.dataset.recKind = recordKind; else delete row.dataset.recKind;
    });
    renderBook();
    if (askKey !== `${group}:${page}`) { askKey = `${group}:${page}`; syncAsk(true); }
    pushStage();
    renderAsk();
    renderPresence();
    sendPresence();
    const totals = totalsOf(session);
    const final = totals.final;
    const max = maxTotal();
    const marked = r.filter((_, i) => scoreFor(i)).length;
    const groups = groupsOf(r);
    const sub = (g: { indices: number[] }) => g.indices.reduce((a, i) => a + (scoreFor(i)?.value ?? 0), 0);
    groups.forEach((g, gi) => {
      const el = box.querySelector(`[data-cat-sum="${gi}"]`);
      const done = g.indices.filter((i) => scoreFor(i)).length;
      if (el) el.textContent = `${done ? fmtNum(sub(g)) : '–'} / ${fmtNum(g.max)}`;
    });
    const bars = get('cat-bars');
    const multi = groups.some((g) => g.indices.length > 1);
    bars.hidden = !multi;
    if (multi) bars.replaceChildren(...groups.map((g) => h('li', { title: `${g.name}: ${fmtNum(sub(g))} of ${fmtNum(g.max)}` },
      h('span', { class: 'dz-cat-bar-l', text: g.name }), h('span', { class: 'dz-cat-bar' }, h('i', { style: `width:${g.max ? Math.min(100, (sub(g) / g.max) * 100) : 0}%` })),
      h('span', { class: 'num', text: `${fmtNum(sub(g))}/${fmtNum(g.max)}` }))));
    const shown = totals.members.length ? totals.average ?? 0 : final.total;
    get('total').textContent = fmtNum(shown);
    get('total-max').textContent = `/ ${fmtNum(max)}`;
    get('ring').style.setProperty('--p', String(max ? Math.min(100, (shown / max) * 100) : 0));
    get('score-title').textContent = totals.members.length ? 'Group average' : "Marker's grade";
    get('marked').textContent = r.length ? `${marked} of ${r.length} components marked${totals.members.length ? ` for ${firstName(member)}` : ' by hand'}` : 'No marking scheme yet';
    const bd = get('score-breakdown');
    const cuts = final.aiDeduction + final.explainDeduction;
    bd.hidden = totals.members.length ? false : !cuts;
    bd.dataset.tone = totals.members.length ? 'info' : '';
    bd.textContent = totals.members.length ? `Average of ${totals.members.filter((m) => !m.absent).length} present member${totals.members.filter((m) => !m.absent).length === 1 ? '' : 's'}; absent members score 0.`
      : cuts ? `Raw ${fmtNum(final.raw)} − ${fmtNum(cuts)} AI usage = ${fmtNum(final.total)}` : '';
    const list = get('member-totals');
    list.hidden = !totals.members.length;
    list.replaceChildren(...totals.members.map((m) => h('li', { 'data-absent': m.absent ? 'true' : undefined, 'aria-current': m.id === member ? 'true' : undefined, title: m.absent ? 'Absent' : `Raw ${fmtNum(m.raw)}${m.deductions ? ` − ${fmtNum(m.deductions)} (AI ${fmtNum(m.aiDeduction)}, explain ${fmtNum(m.explainDeduction)})` : ''}` },
      h('span', { class: 'dz-mt-n', text: m.name }), h('small', { class: 'mono', text: m.name === m.id ? '' : m.id }),
      h('strong', { class: 'num', text: m.absent ? 'Absent' : `${fmtNum(m.total)}` }), m.absent ? null : h('small', { class: 'num', text: `/ ${fmtNum(max)}` }))));
    renderAiUse();
  }

  /* -------------------------------------------------------- group members */
  const memberBox = get('members');
  /* ---------------------------------------------- the students' stage screen */
  /** student IDs of this group who pressed Join on the stage screen */
  let joined: string[] = [];
  /* ------------------------------------------- asking now (all screens) */
  // the question being asked and who answers it: highlighted here and on the students' screen at the same moment
  const askInput = h('input', { class: 'input dz-ask-in', maxLength: 600, dir: 'auto', placeholder: 'Your question: students see it as you type', 'aria-label': 'Question being asked now' }) as HTMLInputElement;
  const askWho = h('span', { class: 'dz-ask-who' });
  const askBar = h('div', { class: 'dz-ask', hidden: true },
    h('span', { class: 'dz-ask-k' }, h('i', { 'aria-hidden': 'true' }), 'Asking now'), askWho, askInput,
    h('button', { class: 'dz-link', type: 'button', text: 'Add to answer', title: 'Adds it as a Q: line to this component’s answer (Enter)', onclick: () => addAsked() }));
  get('marks').before(askBar);
  function addAsked() {
    const q = askInput.value.trim();
    if (!q || !rubric()[page]) return;
    const box = get('marks').querySelector<HTMLTextAreaElement>(`[data-mark="${page}"] [data-answer]`);
    const last = (box?.value ?? '').split('\n').reverse().find((l) => /^Q:/i.test(l.trim()))?.trim().replace(/^Q:\s*/i, '');
    if (last !== q) addAnswer(q, page, 'q');
  }
  askInput.addEventListener('input', () => { pushStage(); renderPresence(); });
  askInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addAsked(); } });
  /** on a new component: the input shows that component's last question (unless the marker is typing) */
  function syncAsk(pageChanged = false) {
    if (document.activeElement === askInput && !pageChanged) return;
    const box = get('marks').querySelector<HTMLTextAreaElement>(`[data-mark="${page}"] [data-answer]`);
    askInput.value = (box?.value ?? '').split('\n').reverse().find((l) => /^Q:/i.test(l.trim()))?.trim().replace(/^Q:\s*/i, '') ?? '';
  }
  function renderAsk() {
    const live = Boolean(session && session.status === 'live' && rubric()[page]);
    askBar.hidden = !live;
    askBar.classList.toggle('is-rec', live && recording);
    const individual = live && isIndividual(page);
    askWho.textContent = !live ? '' : individual ? nameOf(member) : 'Whole group';
    askWho.dataset.scope = individual ? 'individual' : 'group';
    // the member chip of the student being asked glows too
    memberBox.querySelectorAll<HTMLElement>('.dz-mem').forEach((b) => {
      if (individual && b.getAttribute('aria-checked') === 'true') b.dataset.asking = 'true'; else delete b.dataset.asking;
    });
  }

  /* ------------------------------------------- where the other TAs stand */
  type Presence = { email: string; name: string; page: number; member: string; question: string; at: string };
  let presence: Presence[] = [];
  const presenceBox = h('div', { class: 'dz-presence', hidden: true, 'aria-live': 'polite' });
  askBar.after(presenceBox);
  let presenceSent = '';
  let presenceAt = 0;
  /** tells the other TAs on this group where this TA is: the component, the student, the question */
  function sendPresence(force = false) {
    if (!group || !rubric().length) return;
    const body = { action: 'presence', page, member: rubric()[page] && isIndividual(page) ? member : '', question: askInput.value.trim().slice(0, 300) };
    const k = JSON.stringify([group, body]);
    if (!force && k === presenceSent && Date.now() - presenceAt < 20000) return;
    presenceSent = k;
    presenceAt = Date.now();
    void send(body, group).catch(() => { presenceSent = ''; });
  }
  window.setInterval(() => { if (!document.hidden) sendPresence(true); }, 20000);
  const initialsOf = (name: string) => name.split(/[\s.@_-]+/).filter(Boolean).slice(0, 2).map((x) => x[0]!.toUpperCase()).join('');
  function renderPresence() {
    const r = rubric();
    presenceBox.hidden = !group || !r.length;
    const mineQ = askInput.value.trim();
    const mine = h('span', { class: 'dz-pres dz-pres-me' },
      h('b', { text: 'You' }), ` on ${r[page] ? `${page + 1}. ${r[page].label}` : 'the group'}`,
      r[page] && isIndividual(page) && member ? h('span', { class: 'dz-pres-who', text: `asking ${firstName(member)}` }) : h('span', { class: 'dz-pres-who', text: 'whole group' }),
      mineQ ? h('q', { text: mineQ.slice(0, 90) }) : null);
    presenceBox.replaceChildren(h('span', { class: 'dz-pres-k', text: presence.length ? 'Where the TAs are' : 'Where you are' }), mine, ...presence.map((p) => {
      const c = rubric()[p.page];
      const same = p.page === page;
      return h('span', { class: 'dz-pres', 'data-same': same ? 'true' : undefined, title: `${p.email} · updated ${new Date(p.at).toLocaleTimeString()}` },
        h('b', { text: p.name }), ` on ${c ? `${p.page + 1}. ${c.label}` : 'the group'}`,
        p.member ? h('span', { class: 'dz-pres-who', text: `asking ${firstName(p.member)}` }) : null,
        p.question ? h('q', { text: p.question.slice(0, 90) }) : null,
        !same && c ? h('button', { class: 'dz-link', type: 'button', text: 'Go there', onclick: () => goTo(p.page) }) : null);
    }));
    // initials on the component dots: you and each other TA
    bookNav().querySelectorAll<HTMLElement>('.dz-toc-dot').forEach((dot) => {
      const i = Number(dot.dataset.i);
      const who = [...(i === page ? ['You'] : []), ...presence.filter((p) => p.page === i).map((p) => initialsOf(p.name))];
      if (who.length) dot.dataset.who = who.join(' '); else delete dot.dataset.who;
      dot.title = dot.title.replace(/ · here: .*$/, '') + (who.length ? ` · here: ${[...(i === page ? ['you'] : []), ...presence.filter((p) => p.page === i).map((p) => p.name)].join(', ')}` : '');
    });
    // a small marker on the component another TA is on
    get('marks').querySelectorAll<HTMLElement>('[data-mark]').forEach((row) => {
      const here = presence.filter((p) => String(p.page) === row.dataset.mark).map((p) => p.name);
      if (here.length) row.dataset.others = here.join(', '); else delete row.dataset.others;
    });
  }

  /* ------------------------------------------- submission uploaded by staff */
  type UploadRow = { id: string; name: string; url?: string; size: number; by: string; at: string; files?: string[]; readFiles: number; hasText: boolean; error?: string;
    analysis?: { summary: string; features: string[]; stack: string[]; structure: string; quality: string; aiSignals: string[]; questions: string[] } | null };
  let upFolder = '';
  const upList = get('up-list');
  const upBusy = new Map<string, string>(); // local file name → progress text
  const size = (b: number) => b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`;
  async function loadUploads() {
    handInsChecked.delete(group);
    delete projectHost.dataset.shown;
    if (!group) return;
    const n = group;
    const r = await send<{ folder: string; uploads: UploadRow[] }>({ action: 'uploads' }, n);
    if (n !== group) return;
    upFolder = r.folder;
    renderUploads(r.uploads);
  }
  function renderUploads(list: UploadRow[]) {
    const busy = [...upBusy.entries()].map(([name, state]) => h('li', 'dz-up dz-up-busy', h('strong', { text: name }), h('span', { text: state })));
    upList.replaceChildren(...busy, ...[...list].reverse().map((u) => {
      const a = u.analysis;
      const sec = (title: string, items: string[]) => items.length ? h('div', 'dz-up-sec', h('h4', { text: title }), h('ul', {}, ...items.map((t) => h('li', { text: t })))) : null;
      return h('li', 'dz-up',
        h('div', 'dz-up-head', h('strong', { text: u.name }), h('span', { class: 'dz-up-meta', text: `${size(u.size)} · ${u.by} · ${new Date(u.at).toLocaleString()}${u.files?.length ? ` · ${u.files.length} files` : ''}` }),
          h('span', 'dz-row',
            u.url ? h('a', { class: 'dz-link', href: u.url, target: '_blank', rel: 'noopener', text: 'Open' }) : null,
            h('button', { class: 'dz-link', type: 'button', text: 'Analyse again', onclick: () => run(async () => { upBusy.set(u.name, 'Analysing…'); renderUploads(list); try { await send({ action: 'upload-analyze', id: u.id }, group); } finally { upBusy.delete(u.name); } await loadUploads(); }) }),
            h('button', { class: 'dz-link', type: 'button', text: 'Remove', onclick: () => run(async () => { await send({ action: 'upload-remove', id: u.id }, group); await loadUploads(); }) }))),
        u.error ? h('p', { class: 'dz-up-err', text: u.error }) : null,
        a ? h('div', 'dz-up-body',
          h('p', { text: a.summary }),
          a.structure ? h('p', {}, h('b', { text: 'Structure: ' }), a.structure) : null,
          a.quality ? h('p', {}, h('b', { text: 'Quality: ' }), a.quality) : null,
          sec('Features', a.features), sec('Stack', a.stack), sec('Signs of AI-generated code', a.aiSignals), sec('Questions to ask', a.questions))
          : !u.error ? h('p', { class: 'dz-hint', text: data?.ai ? 'Not analysed yet.' : 'Stored. The assistant is not configured, so it was not analysed.' }) : null);
    }));
    if (!list.length && !busy.length) upList.append(h('li', 'dz-up-empty', h('span', { text: 'No files uploaded for this group yet.' })));
  }
  async function uploadFiles(files: File[]) {
    if (!group || !files.length) return;
    if (!upFolder) await loadUploads();
    const n = group;
    const { uploadFile } = await import('./blob-upload');
    await Promise.all(files.map(async (file) => {
      upBusy.set(file.name, 'Uploading… 0%');
      renderUploads([]);
      try {
        const safe = file.name.replace(/[^\w.\-]+/g, '_').slice(-120);
        const blob = await uploadFile(`${upFolder}/${safe}`, file, {
          access: 'public', handleUploadUrl: '/api/discussion-upload', multipart: file.size > 8 * 1024 * 1024,
          clientPayload: JSON.stringify({ module, group: n }), contentType: file.type || undefined,
          onUploadProgress: ({ percentage }) => { upBusy.set(file.name, `Uploading… ${Math.round(percentage)}%`); void loadUploads().catch(() => {}); },
        });
        upBusy.set(file.name, 'Reading and analysing… this can take a minute for a big project');
        void loadUploads().catch(() => {});
        await send({ action: 'upload-add', url: blob.url, pathname: blob.pathname, name: file.name }, n);
      } finally {
        upBusy.delete(file.name);
      }
    }));
    if (n === group) await loadUploads();
  }
  const upInput = get<HTMLInputElement>('up-input');
  upInput.addEventListener('change', () => { const f = [...(upInput.files ?? [])]; upInput.value = ''; run(() => uploadFiles(f)); });
  const upDrop = get('up-drop');
  upDrop.addEventListener('dragover', (e) => { e.preventDefault(); upDrop.dataset.over = 'true'; });
  upDrop.addEventListener('dragleave', () => { delete upDrop.dataset.over; });
  upDrop.addEventListener('drop', (e) => { e.preventDefault(); delete upDrop.dataset.over; run(() => uploadFiles([...(e.dataTransfer?.files ?? [])])); });

  /* --------------------------------------------- realtime (WebSocket) */
  // the server says "changed" the moment anything in this group is saved (either microphone, marks, the stage):
  // the page reloads the group at once. Without WebSockets (local dev) the 4-second poll still runs.
  let liveSock: WebSocket | undefined;
  let liveGroup = 0;
  let liveRetry = 0;
  let livePing: number | undefined;
  function ensureLive() {
    if (liveGroup === group && liveSock) return;
    liveSock?.close();
    liveSock = undefined;
    window.clearInterval(livePing);
    liveGroup = group;
    if (!group || typeof WebSocket === 'undefined' || !root.isConnected) return;
    const n = group;
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/discussion-live?module=${encodeURIComponent(module)}&group=${n}`);
    liveSock = ws;
    ws.onopen = () => { liveRetry = 0; livePing = window.setInterval(() => { if (ws.readyState === ws.OPEN) ws.send('ping'); }, 25000); };
    ws.onmessage = (e) => {
      try { if (JSON.parse(String(e.data)).t === 'changed' && n === group) void loadSession(n).catch(() => {}); } catch { /* ignore */ }
    };
    ws.onclose = () => {
      if (liveSock !== ws) return;
      liveSock = undefined;
      window.clearInterval(livePing);
      const wait = Math.min(30000, 500 * 2 ** liveRetry++);
      window.setTimeout(() => { if (liveGroup === n && !liveSock && root.isConnected) { liveGroup = 0; ensureLive(); } }, wait);
    };
  }
  document.addEventListener('astro:before-swap', () => { liveGroup = -1; liveSock?.close(); liveSock = undefined; window.clearInterval(livePing); }, { once: true });

  let stageSent = '';
  let stageTimer: number | undefined;
  const stageURL = `${location.origin}/discussion-stage?module=${encodeURIComponent(module)}`;
  /** tell the stage what is being asked now: the open page, the student (individual parts), the last question, recording */
  function pushStage() {
    window.clearTimeout(stageTimer);
    stageTimer = window.setTimeout(() => {
      if (!session || session.status !== 'live' || !rubric()[page]) return;
      // while recording, the students' screen shows the component the microphone is on (it may be pinned elsewhere)
      const at = recording && rubric()[recordTarget] ? recordTarget : page;
      const box = get('marks').querySelector<HTMLTextAreaElement>(`[data-mark="${at}"] [data-answer]`);
      sendPresence();
      const question = ((at === page ? askInput.value.trim() : '') || ((box?.value ?? '').split('\n').reverse().find((l) => /^Q:/i.test(l.trim()))?.trim().replace(/^Q:\s*/i, '') ?? '')).slice(0, 600);
      renderAsk();
      const body = { action: 'stage', index: at, member: isIndividual(at) ? member : '', question, rec: recording && recordTarget === at ? recordKind : '', pinned: recording && micPinned };
      const n = group;
      const k = JSON.stringify([n, body]);
      if (k === stageSent) return;
      stageSent = k;
      void send<{ joined: string[] }>(body, n).then((r) => {
        if (n !== group || JSON.stringify(r.joined) === JSON.stringify(joined)) return;
        joined = r.joined;
        delete memberBox.dataset.key;
        renderMembers();
      }).catch(() => { stageSent = ''; });
    }, 350);
  }
  let memberNoteTimer = 0;
  /** the member bar: one chip per member with their live total, then the selected member's absent/explain/note row */
  function renderMembers() {
    const ids = membersOf(group);
    memberBox.hidden = !ids.length;
    if (!ids.length) { memberBox.replaceChildren(); return; }
    const totals = new Map(totalsOf(session).members.map((m) => [m.id, m]));
    const max = maxTotal();
    const key = JSON.stringify([group, ids, member, joined, [...totals.values()].map((m) => [m.total, m.absent, m.explainDeduction]), data?.names, Boolean(session), session?.memberNotes?.[member] ?? '']);
    if (memberBox.dataset.key === key) return;
    memberBox.dataset.key = key;
    const locked = !session;
    const sel = totals.get(member);
    const explainOn = Boolean(sel?.explainDeduction) || Boolean(session?.memberAi?.[member]?.explainPenalty);
    const noteField = memberBox.querySelector<HTMLTextAreaElement>('[data-member-note]');
    const keepNote = noteField && document.activeElement === noteField && noteField.dataset.member === member ? noteField : null;
    const note = keepNote ?? h('textarea', { class: 'input', rows: 1, maxLength: 2000, 'data-member-note': '', placeholder: `Comment on ${firstName(member)} (optional)`, 'aria-label': `Comment on ${nameOf(member)}`, disabled: locked }) as HTMLTextAreaElement;
    if (!keepNote) { note.value = session?.memberNotes?.[member] ?? ''; note.dataset.member = member; }
    const absentBox = h('input', { type: 'checkbox', checked: Boolean(sel?.absent), disabled: locked, 'aria-label': `${nameOf(member)} is absent` }) as HTMLInputElement;
    const explainBoxM = h('input', { type: 'checkbox', checked: explainOn, disabled: locked || Boolean(sel?.absent), 'aria-label': `${nameOf(member)} could not explain AI code` }) as HTMLInputElement;
    absentBox.addEventListener('change', () => run(async () => {
      const on = absentBox.checked;
      try { await changeSession('absent', { member, on }); } catch (e) { absentBox.checked = !on; throw e; }
      void refresh().catch(() => {});
      toast(on ? `${nameOf(member)} marked absent: total 0.` : `${nameOf(member)} marked present.`, 'ok');
    }));
    explainBoxM.addEventListener('change', () => run(async () => {
      const on = explainBoxM.checked;
      try { await changeSession('member-explain', { member, on }); } catch (e) { explainBoxM.checked = !on; throw e; }
      void refresh().catch(() => {});
      toast(on ? `−${fmtNum(policyOf(data?.config).explain ?? 2)} for ${nameOf(member)}: could not explain AI-generated code.` : `Explain penalty removed for ${nameOf(member)}.`, 'ok');
    }));
    if (!keepNote) note.addEventListener('input', () => {
      const m = note.dataset.member!;
      window.clearTimeout(memberNoteTimer);
      memberNoteTimer = window.setTimeout(() => run(async () => { await changeSession('member-note', { member: m, text: note.value }); }), 900);
    });
    memberBox.replaceChildren(
      h('div', { class: 'dz-mem-bar', role: 'radiogroup', 'aria-label': 'Group member for individual marks' },
        h('span', { class: 'dz-mem-k', text: 'Member' }),
        ...ids.map((id) => {
          const t = totals.get(id);
          const on = joined.includes(id);
          return h('button', { class: 'dz-mem', role: 'radio', 'data-twin': ids.some((x) => x !== id && nameOf(x) === nameOf(id)) ? 'name' : ids.some((x) => x !== id && firstName(x) === firstName(id)) ? 'first' : undefined, 'aria-checked': String(id === member), 'data-absent': t?.absent ? 'true' : undefined, 'data-joined': on ? 'true' : undefined, title: `${nameOf(id)} (${id})${on ? ' · joined the student screen' : ''}`, onclick: () => run(() => switchMember(id)) },
            h('span', { class: 'dz-mem-n', text: firstName(id) }, h('span', { class: 'dz-mem-rest', text: nameOf(id).slice(firstName(id).length) })), nameOf(id) === id ? null : h('small', { class: 'mono', text: id }),
            h('strong', { class: 'num', text: t?.absent ? 'Absent' : fmtNum(t?.total ?? 0) }, t?.absent ? null : h('span', { class: 'dz-mem-of', text: `/${fmtNum(max)}` })));
        })),
      h('div', 'dz-mem-more', h('div', 'dz-mem-row',
        h('label', 'dz-switch', absentBox, h('span', { text: 'Absent' })),
        h('label', 'dz-switch', explainBoxM, h('span', { text: `Could not explain AI code (−${fmtNum(policyOf(data?.config).explain ?? 2)})` })),
        h('span', { class: 'dz-hint dz-mem-keys', text: '[ ] to switch member' }),
        h('button', { class: 'dz-link dz-stage-link', type: 'button', title: stageURL, text: `Student screen · ${joined.filter((j) => ids.includes(j)).length}/${ids.length} joined`, onclick: () => {
          void navigator.clipboard?.writeText(stageURL).then(() => toast('Student screen link copied. Open it on the screen the group faces.', 'ok'), () => {});
          window.open(stageURL, '_blank', 'noopener');
        } }),
        // answers recorded before transcripts were kept per student: split them by the order the students were marked
        isAdmin && session?.clips.some((c) => c.index !== undefined && isIndividual(c.index) && !c.member) ? h('button', { class: 'dz-link', type: 'button', text: 'Separate past transcripts by student',
          title: 'Gives each recorded clip of an individual component to the student marked right after it (this group). Nothing is deleted.',
          onclick: () => run(async () => {
            const r = await send<{ assigned: number }>({ action: 'separate' }, group);
            toast(r.assigned ? `${r.assigned} transcript clip${r.assigned === 1 ? '' : 's'} separated by student.` : 'Nothing to separate: no marked student matches the recorded clips.', r.assigned ? 'ok' : 'info');
            await loadSession(group);
          }) }) : null,
        note),
      voiceRow()));
  }
  /** speaker detection: on/off, a student's voice sample, the TA's own calibration */
  function voiceRow() {
    const auto = h('input', { type: 'checkbox', checked: session?.autoSpeaker !== false, disabled: !session, 'aria-label': 'Detect the student answering from their voice' }) as HTMLInputElement;
    auto.addEventListener('change', () => run(async () => { await changeSession('auto-speaker', { on: auto.checked }); }));
    const have = membersOf(group).filter((m) => voiced.includes(m)).length;
    const sample = async (forMember: string) => {
      const who = forMember ? nameOf(forMember) : 'you';
      toast(`Recording a voice sample: ${forMember ? `ask ${who} to` : ''} speak normally for 5 seconds…`, 'info');
      const input = await speechInput();
      try {
        const print = await sampleVoice(input.stream, 5);
        if (!print) throw new Error('The sample was too quiet. Try again closer to the microphone.');
        await send({ action: 'voice', print, ...(forMember ? { member: forMember } : {}) }, group);
        toast(forMember ? `${who}'s voice saved.` : 'Your voice saved: your questions are now told apart from the answers.', 'ok');
      } finally { input.close(); }
      await loadSession(group);
    };
    return h('div', 'dz-mem-row dz-voice-row',
      h('label', 'dz-switch', auto, h('span', { text: 'Detect who answers by voice' })),
      h('span', { class: 'dz-hint', text: `Voice samples: ${have}/${membersOf(group).length} students${taVoiced ? ' · your voice ✓' : ''}. Students can record theirs on the student screen.` }),
      h('button', { class: 'dz-link', type: 'button', text: `${voiced.includes(member) ? 'Re-record' : 'Record'} ${nameOf(member)}'s voice`, onclick: () => run(() => sample(member)) }),
      h('button', { class: 'dz-link', type: 'button', text: taVoiced ? 'Re-record my voice' : 'Record my voice', title: 'So your questions are not mistaken for a student', onclick: () => run(() => sample('')) }));
  }
  async function flushMarks() {
    const pending = [...markTimers.keys()];
    for (const i of pending) {
      window.clearTimeout(markTimers.get(i));
      const row = get('marks').querySelector<HTMLElement>(`[data-mark="${i}"]`);
      if (row) await saveMark(i, row);
    }
  }
  async function switchMember(id: string) {
    if (id === member || !membersOf(group).includes(id)) return;
    await flushMarks();
    await flushParts();
    // the clip being recorded belongs to the previous student: cut it so the next one is the new student's
    if (recording && recorder && recorder.state !== 'inactive' && recordTarget >= 0 && isIndividual(recordTarget)) { window.clearTimeout(audioTimer); recorder.stop(); }
    // a pending note for the previous member is saved before switching
    const note = memberBox.querySelector<HTMLTextAreaElement>('[data-member-note]');
    if (note && note.dataset.member && (session?.memberNotes?.[note.dataset.member] ?? '') !== note.value) {
      window.clearTimeout(memberNoteTimer);
      await changeSession('member-note', { member: note.dataset.member, text: note.value });
    }
    member = id;
    suggestionsShown();
    renderMarks();
    renderAi();
  }
  /** AI hints are group-level: they stay, and apply to the selected member's individual components */
  const suggestionsShown = () => { if (drafts.size) { drafts.clear(); savePending(); } };
  function stepMember(dir: 1 | -1) {
    const ids = membersOf(group);
    if (ids.length < 2) return;
    const i = ids.indexOf(member);
    run(() => switchMember(ids[(i + dir + ids.length) % ids.length]));
  }

  /* ------------------------------------------------------------- AI usage */
  const policy = () => policyOf(data?.config);
  const finalOf = (s: Discussion | null) => finalTotal(s?.scores ?? {}, rubric(), s, policy());
  const ALLOWED = 30;
  const aiUseIn = get<HTMLInputElement>('aiuse-value');
  const explainBox = get<HTMLInputElement>('aiuse-explain');
  let aiUseTimer = 0;
  /** what a share means under the policy, in words */
  function aiUseText(share: number | null) {
    const p = policy();
    if (share === null) return `Not set. Above ${p.threshold}% AI-generated code, ${fmtNum(p.perStep)} mark${p.perStep === 1 ? '' : 's'} per ${fmtNum(p.step)}% are deducted (at most ${fmtNum(p.cap)}).`;
    const cut = aiDeduction(share, p);
    if (cut) return `−${fmtNum(cut)} mark${cut === 1 ? '' : 's'}: ${fmtNum(share)}% is over the ${p.threshold}% threshold.`;
    return share > ALLOWED ? `No deduction: ${fmtNum(share)}% is over the ${ALLOWED}% allowed but within the ${p.threshold}% threshold.` : `No deduction: ${fmtNum(share)}% is within the ${ALLOWED}% allowed.`;
  }
  function paintAiUse(share: number | null) {
    const p = policy();
    const cut = aiDeduction(share, p);
    const fill = get('aiuse-fill');
    fill.style.width = `${share ?? 0}%`;
    fill.dataset.tone = share === null ? '' : cut ? 'over' : share > ALLOWED ? 'warn' : 'ok';
    get('aiuse-threshold').style.left = `${p.threshold}%`;
    get('aiuse-threshold').querySelector('i')!.textContent = `${fmtNum(p.threshold)}% threshold`;
    get('aiuse-allowed').hidden = Math.abs(p.threshold - ALLOWED) < 4;
    const out = get('aiuse-out');
    out.textContent = aiUseText(share);
    out.dataset.tone = cut ? 'over' : '';
  }
  function renderAiUse() {
    const locked = !session;
    aiUseIn.disabled = explainBox.disabled = locked;
    const share = session?.aiShare ?? null;
    if (document.activeElement !== aiUseIn && !aiUseIn.dataset.dirty) aiUseIn.value = share ? String(share.value) : '';
    explainBox.checked = Boolean(session?.explainPenalty);
    if (explainBox.nextElementSibling) explainBox.nextElementSibling.textContent = `Could not explain AI-generated code (−${fmtNum(policyOf(data?.config).explain ?? 2)})`;
    explainBox.closest('label')!.hidden = membersOf(group).length > 0 && !session?.explainPenalty;
    get('aiuse-clear').hidden = !share || locked;
    get('aiuse-source').textContent = share ? `${share.source === 'ai' ? 'Assistant estimate, applied' : 'Set'} by ${share.by.split(' ')[0]}` : '';
    get('aiuse-source').title = share ? `${share.by}, ${new Date(share.at).toLocaleString()}${share.note ? ` · ${share.note}` : ''}` : '';
    const typed = aiUseIn.value === '' ? null : aiUseIn.valueAsNumber;
    paintAiUse(aiUseIn.dataset.dirty ? (Number.isFinite(typed) ? typed : null) : share?.value ?? null);
  }
  async function saveAiShare(value: number | null, source: 'ta' | 'ai' = 'ta', note = '') {
    await changeSession('ai-share', { value, source, ...(note ? { note } : {}) });
    delete aiUseIn.dataset.dirty;
    renderMarks();
    void refresh().catch(() => {});
  }
  aiUseIn.addEventListener('input', () => {
    aiUseIn.dataset.dirty = 'true';
    const v = aiUseIn.value === '' ? null : aiUseIn.valueAsNumber;
    paintAiUse(v !== null && Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : null);
    window.clearTimeout(aiUseTimer);
    aiUseTimer = window.setTimeout(() => run(async () => {
      const value = aiUseIn.value === '' ? null : aiUseIn.valueAsNumber;
      if (value !== null && (!Number.isFinite(value) || value < 0 || value > 100)) { get('aiuse-out').textContent = 'Enter 0 to 100%.'; get('aiuse-out').dataset.tone = 'over'; return; }
      if (value === null && !session?.aiShare) { delete aiUseIn.dataset.dirty; return; }
      if (value !== null && session?.aiShare?.value === value && session.aiShare.source === 'ta') { delete aiUseIn.dataset.dirty; return; }
      await saveAiShare(value);
      toast(value === null ? 'AI share cleared.' : `AI share set to ${fmtNum(value)}%.`, 'ok');
    }), 800);
  });
  get('aiuse-clear').addEventListener('click', () => run(async () => {
    aiUseIn.value = '';
    await saveAiShare(null);
    toast('AI share cleared.', 'ok');
  }));
  explainBox.addEventListener('change', () => run(async () => {
    const on = explainBox.checked;
    try { await changeSession('explain-penalty', { on }); } catch (e) { explainBox.checked = !on; throw e; }
    renderMarks();
    void refresh().catch(() => {});
    toast(on ? `−${fmtNum(policyOf(data?.config).explain ?? 2)} marks: could not explain AI-generated code.` : 'Explain penalty removed.', 'ok');
  }));
  /** the assistant's estimate (never saved until a marker applies it) */
  type AiEstimate = { percent: number; confidence: string; signals: string[]; undocumented: string[] };
  let estimate: { group: number; result: AiEstimate } | null = null;
  function renderEstimate() {
    const box = get('aiest');
    const e = estimate && estimate.group === group ? estimate.result : null;
    box.hidden = !e;
    if (!e) { box.replaceChildren(); return; }
    const current = session?.aiShare;
    const applied = current?.value === e.percent && current.source === 'ai';
    box.replaceChildren(
      h('div', 'dz-senti-h', h('span', { class: 'dz-ai-tag', text: 'AI' }), h('strong', { text: 'Estimated AI share' }), h('button', { class: 'dz-link', text: 'Close', onclick: () => { estimate = null; renderEstimate(); } })),
      h('div', 'dz-rg-v', h('strong', { class: 'num', text: `${e.percent}%` }), h('span', { class: 'dz-chip', text: `${e.confidence} confidence` }),
        applied ? h('span', { class: 'dz-hint', text: 'Applied' }) : h('button', { class: 'btn btn-primary btn-sm', text: 'Apply', onclick: () => run(async () => {
          if (current && current.source === 'ta' && !(await ask('Replace the manual AI share?', `${current.by} set ${fmtNum(current.value)}% by hand. Replace it with the assistant's estimate of ${e.percent}%?`, 'Replace'))) return;
          await saveAiShare(e.percent, 'ai', `${e.confidence} confidence`);
          renderEstimate();
          toast(`AI share set to ${e.percent}% from the estimate.`, 'ok');
        }) })),
      h('p', { class: 'dz-aiuse-out', 'data-tone': aiDeduction(e.percent, policy()) ? 'over' : '', text: aiUseText(e.percent) }),
      e.signals.length ? h('div', 'dz-senti-row', h('span', { class: 'dz-rp-l', text: 'Signals' }), h('ul', 'dz-senti-list', ...e.signals.map((x) => h('li', { text: x })))) : '',
      e.undocumented.length ? h('div', 'dz-senti-row', h('span', { class: 'dz-rp-l', text: 'Not in the AI log' }), h('ul', 'dz-senti-list', ...e.undocumented.map((x) => h('li', { text: x })))) : '',
      h('p', { class: 'dz-hint', text: 'An estimate only. Check the signals with the group; the value you enter by hand decides the deduction.' }));
  }
  get('estimate-ai').addEventListener('click', () => run(() => withBusy('estimate', async () => {
    if (!session) throw new Error('Start the discussion first.');
    await flushNotes();
    const n = group;
    const box = get('aiest');
    box.hidden = false;
    box.replaceChildren(h('div', 'dz-thinking', h('i'), h('i'), h('i'), h('span', { text: 'Reading the code, the AI log and the answers…' })));
    try {
      const result = await send<AiEstimate>({ action: 'estimate-ai-share', ...evidenceBody(await reviewed()) }, n);
      if (n !== group) return;
      estimate = { group: n, result };
      renderEstimate();
    } catch (error) {
      if (n === group) renderEstimate();
      throw error;
    }
  })));
  function paintRange(range: HTMLInputElement) {
    const max = Number(range.max) || 1;
    range.style.setProperty('--v', `${(Number(range.value) / max) * 100}%`);
  }
  /* ------------------------------------------------ book view: one component per page */
  function bookNav() {
    let nav = document.querySelector<HTMLElement>('[data-book-nav]');
    if (nav) return nav;
    nav = h('nav', { class: 'dz-book-nav', 'data-book-nav': '', 'aria-label': 'Marking components' },
      h('div', 'dz-book-bar',
        h('button', { class: 'dz-book-btn', 'data-book-prev': '', 'aria-label': 'Previous component', onclick: () => flip(-1) }, h('span', { 'aria-hidden': 'true', text: '‹' })),
        h('div', 'dz-book-where', h('span', { class: 'dz-book-cat', 'data-book-cat': '' }), h('strong', { class: 'dz-book-count num', 'data-book-count': '' })),
        h('button', { class: 'dz-book-btn', 'data-book-next': '', 'aria-label': 'Next component', onclick: () => flip(1) }, h('span', { 'aria-hidden': 'true', text: '›' }))),
      h('ol', { class: 'dz-book-toc', 'data-book-toc': '' })) as HTMLElement;
    get('marks').before(nav);
    return nav;
  }
  function goTo(i: number, dir = 0) {
    const n = rubric().length;
    if (!n) return;
    const next = Math.max(0, Math.min(n - 1, i));
    if (next === page && dir === 0) { renderBook(); return; }
    const d = dir || Math.sign(next - page);
    page = next;
    if (recording && recordTarget >= 0 && !micPinned) moveMic(next, false);
    renderBook(d);
    syncAsk(true);
    renderPresence();
    sendPresence();
    pushStage();
    markAiCurrent();
    // keep the page in view without jumping: only scroll when its top is off screen
    const nav = bookNav();
    const top = nav.getBoundingClientRect().top;
    const names = memberBox.hidden ? null : memberBox.querySelector<HTMLElement>('.dz-mem-bar'); // stays on top of the page: never land under it
    if (top < (names?.getBoundingClientRect().bottom ?? 0) || top > window.innerHeight * 0.6) {
      nav.style.scrollMarginTop = `${names ? names.offsetHeight + Math.max(0, parseFloat(getComputedStyle(names).top) || 0) + 12 : 12}px`;
      nav.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
  }
  const flip = (d: number) => goTo(page + d, d);
  function renderBook(dir = 0) {
    const r = rubric();
    const box = get('marks');
    const nav = bookNav();
    nav.hidden = !r.length;
    if (pageGroup !== group) { pageGroup = group; page = 0; }
    if (page >= r.length) page = Math.max(0, r.length - 1);
    box.querySelectorAll<HTMLElement>('[data-mark]').forEach((row) => {
      const on = Number(row.dataset.mark) === page;
      row.hidden = !on;
      if (on && dir) {
        row.classList.remove('flip-next', 'flip-prev');
        void row.offsetWidth;
        row.classList.add(dir > 0 ? 'flip-next' : 'flip-prev');
      }
    });
    if (!r.length) return;
    const c = r[page];
    nav.querySelector('[data-book-cat]')!.textContent = c.group ?? 'Marking';
    nav.querySelector('[data-book-count]')!.textContent = `${page + 1} / ${r.length}`;
    nav.querySelector<HTMLButtonElement>('[data-book-prev]')!.disabled = page === 0;
    nav.querySelector<HTMLButtonElement>('[data-book-next]')!.disabled = page === r.length - 1;
    const toc = nav.querySelector<HTMLElement>('[data-book-toc]')!;
    toc.replaceChildren(...groupsOf(r).map((g) => h('li', 'dz-toc-g',
      h('span', { class: 'dz-toc-l', text: g.name, title: g.name }),
      h('span', 'dz-toc-dots', ...g.indices.map((i) => {
        const saved = scoreFor(i);
        const b = h('button', { class: 'dz-toc-dot', type: 'button', 'data-i': String(i), text: String(i + 1), title: `${i + 1}. ${r[i].label}${saved ? ` · ${fmtNum(saved.value)}/${fmtNum(r[i].max)}` : ''}`, 'aria-label': `Component ${i + 1}: ${r[i].label}`, onclick: () => goTo(i) });
        if (i === page) b.setAttribute('aria-current', 'step');
        b.dataset.state = saved ? 'saved' : (session?.parts?.[i]?.answer ? 'notes' : 'empty');
        if (recording && recordTarget === i) b.dataset.rec = 'true';
        return b;
      })))));
    box.querySelectorAll<HTMLElement>('[data-mark]').forEach((row) => {
      const i = Number(row.dataset.mark);
      const prev = row.querySelector<HTMLButtonElement>('[data-page-prev]');
      const next = row.querySelector<HTMLButtonElement>('[data-page-next]');
      if (prev) { prev.hidden = i === 0; prev.querySelector('small')!.textContent = prev.title = r[i - 1]?.label ?? ''; }
      if (next) { next.hidden = i === r.length - 1; next.querySelector('small')!.textContent = next.title = r[i + 1]?.label ?? ''; }
    });
  }

  function markRow(c: Criterion, i: number) {
    const stepSize = c.max <= 20 ? 0.25 : 1;
    const num = h('input', { type: 'number', min: '0', max: String(c.max), step: 'any', inputMode: 'decimal', 'aria-label': `${c.label} mark out of ${c.max}`, class: 'dz-mark-num' }) as HTMLInputElement;
    const range = h('input', { type: 'range', min: '0', max: String(c.max), step: String(stepSize), 'aria-label': `${c.label} slider`, class: 'dz-range', tabIndex: -1 }) as HTMLInputElement;
    const answer = h('textarea', { class: 'input dz-page-answer', 'data-answer': '', rows: 9, maxLength: 8000, placeholder: 'Your questions (Q: lines) and what the students said. Record or type.', 'aria-label': `Student answer for ${c.label}` }) as HTMLTextAreaElement;
    const comment = h('textarea', { class: 'input dz-page-comment', 'data-comment': '', rows: 4, maxLength: 2000, placeholder: 'Your comment for this component', 'aria-label': `Your comment for ${c.label}` }) as HTMLTextAreaElement;
    const row = h('li', { class: 'dz-mark dz-part', 'data-mark': String(i) },
      h('div', 'dz-mark-top',
        h('span', { class: 'dz-mark-i', text: String(i + 1), 'aria-hidden': 'true' }),
        h('div', 'dz-mark-l', h('span', 'dz-mark-lt', h('strong', { text: c.label }), h('span', { class: 'dz-scope', 'data-scope-badge': '', hidden: true })), c.guidance ? h('p', { class: 'dz-mark-g open', text: c.guidance }) : null),
        h('div', 'dz-mark-v', num, h('span', { class: 'dz-mark-max', text: `/ ${fmtNum(c.max)}` })),
        h('button', { class: 'dz-mic-here', type: 'button', 'data-mic-here': '', title: 'Send the transcript of the microphones to this question only, whichever page is open', onclick: () => run(() => pinMic(i)) }, h('i', { 'aria-hidden': 'true' }), h('span', { text: 'Mic here' }))),
      h('div', 'dz-mark-bottom', range, h('span', { class: 'dz-mark-st', 'aria-live': 'polite' })),
      h('div', 'dz-quick', ...[0, 0.25, 0.5, 0.75, 1].map((f) => {
        const v = Math.round(c.max * f * 4) / 4;
        return h('button', { type: 'button', class: 'dz-quick-b', 'data-quick': String(v), text: f === 0 ? '0' : f === 1 ? `Full ${fmtNum(v)}` : fmtNum(v),
          onclick: () => { if (num.disabled) return; num.value = range.value = String(v); num.dataset.dirty = 'true'; paintRange(range); queueMark(i, row); } });
      })),
      h('div', 'dz-part-body',
        h('div', 'dz-part-f', h('div', 'dz-part-l', h('span', { text: 'Questions and answers · live from both microphones' })), answer,
          h('div', { class: 'dz-clean', 'data-clean': '', hidden: true },
            h('div', 'dz-clean-head', h('strong', { text: 'Clean transcript' }), h('span', { class: 'dz-clean-meta', 'data-clean-meta': '' }),
              h('button', { class: 'dz-link', type: 'button', text: 'Clean now', onclick: () => run(async () => { await send({ action: 'clean-part', index: i }, group); await loadSession(group); }) })),
            h('p', { class: 'dz-clean-sum', 'data-clean-sum': '' }),
            h('div', { class: 'dz-clean-text', 'data-clean-text': '', dir: 'auto' }))),
        h('div', 'dz-part-f', h('div', 'dz-part-l', h('span', { text: 'Your comment' }), h('span', { class: 'dz-save', 'data-part-state': '' })), comment)),
      h('div', 'dz-page-foot',
        h('button', { type: 'button', class: 'dz-page-turn', 'data-page-prev': '', onclick: () => flip(-1) }, h('span', { text: '← Previous' }), h('small', {})),
        h('button', { type: 'button', class: 'dz-page-turn next', 'data-page-next': '', onclick: () => flip(1) }, h('span', { text: 'Next →' }), h('small', {}))));
    num.addEventListener('input', () => { num.dataset.dirty = 'true'; range.value = num.value || '0'; paintRange(range); queueMark(i, row); });
    range.addEventListener('input', () => { num.value = range.value; num.dataset.dirty = 'true'; paintRange(range); queueMark(i, row); });
    num.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); window.clearTimeout(markTimers.get(i)); run(() => saveMark(i, row)); } });
    answer.addEventListener('input', () => partChanged(i));
    comment.addEventListener('input', () => partChanged(i));
    return row;
  }
  function queueMark(i: number, row: HTMLElement) {
    row.dataset.state = 'pending';
    row.querySelector('.dz-mark-st')!.textContent = 'Saving…';
    window.clearTimeout(markTimers.get(i));
    markMember.set(i, isIndividual(i) ? member : '');
    markTimers.set(i, window.setTimeout(() => run(() => saveMark(i, row)), 700));
  }
  /** Basic grade D: every component at 40% of its maximum (rounded to one decimal, the last absorbing the rounding), total 40 of 100 */
  const basicD = get<HTMLButtonElement>('basic-d');
  basicD.addEventListener('click', () => run(async () => {
    const list = rubric();
    if (!group || !list.length) return;
    if (!session) { toast('Start the discussion first, then give the basic grade.', 'error'); return; }
    const who = member;
    const marked = list.some((_, i) => versionFor(i, who));
    if (marked && !window.confirm('Replace the marks already entered with the basic grade D?')) return;
    const total = list.reduce((a, c) => a + c.max, 0);
    // Where a proposal grade counts (wireless: proposal 20 + final project 40), a D is 40 marks of the 60:
    // the final project gets 40 − proposal out of 40, scaled to the discussion scheme
    let share = 0.4;
    if (module === WIRELESS_MODULE) {
      const proposal = data?.config.proposals?.[String(group)];
      if (typeof proposal !== 'number') { toast('Enter this student\'s proposal grade on the coursework sheet first: the basic grade D depends on it.', 'error'); return; }
      const coursework = WEIGHTS.proposal + WEIGHTS.finalProject;
      const p = (proposal / WEIGHTS.proposalOutOf) * WEIGHTS.proposal;
      share = Math.min(1, Math.max(0, (40 - p) / WEIGHTS.finalProject)); // a D is 40 module marks of the 60
      void coursework;
    }
    let left = Math.round(total * share * 10) / 10;
    basicD.disabled = true;
    try {
      for (let i = 0; i < list.length; i++) {
        const max = list[i].max;
        const value = i === list.length - 1 ? Math.min(max, Math.max(0, Math.round(left * 10) / 10)) : Math.round(max * share * 10) / 10;
        left -= value;
        await changeSession('score', { index: i, score: value, previous: versionFor(i, who) || null, ...(isIndividual(i) ? { member: who } : {}) });
      }
      renderMarks();
      renderAi();
      void refresh().catch(() => {});
      toast(`Basic grade D given: ${fmtNum(Math.round(total * share * 10) / 10)} / ${fmtNum(total)}${module === WIRELESS_MODULE ? ' — with the proposal, coursework totals 40/60 (D)' : ''}.`, 'ok');
    } finally {
      basicD.disabled = false;
    }
  }));
  async function saveMark(i: number, row: HTMLElement) {
    markTimers.delete(i);
    const who = markMember.get(i) ?? (isIndividual(i) ? member : '');
    markMember.delete(i);
    const num = row.querySelector<HTMLInputElement>('input[type=number]')!;
    const c = rubric()[i];
    if (num.value === '') { delete num.dataset.dirty; renderMarks(); return; }
    const value = num.valueAsNumber;
    if (!c || !Number.isFinite(value) || value < 0 || value > c.max) {
      row.dataset.state = 'error';
      row.querySelector('.dz-mark-st')!.textContent = `0–${fmtNum(c?.max ?? 0)}`;
      return;
    }
    try {
      await changeSession('score', { index: i, score: value, previous: (who === member ? num.dataset.previous : versionFor(i, who)) || null, ...(who ? { member: who } : {}) });
      delete num.dataset.dirty;
      if (drafts.delete(i)) savePending();
      renderMarks();
      renderAi();
      void refresh().catch(() => {});
    } catch (error) {
      delete num.dataset.dirty;
      if (error instanceof DiscussionRequestError && error.status === 409) {
        session = null;
        await loadSession(group);
        toast('Another marker changed this mark. The latest value is shown.', 'error');
        return;
      }
      row.dataset.state = 'error';
      throw error;
    }
  }
  /** a marker's click applies an AI value: it goes through the normal manual save */
  function applyMark(i: number, value: number) {
    const row = get('marks').querySelector<HTMLElement>(`[data-mark="${i}"]`);
    if (!row || !session) return;
    const num = row.querySelector<HTMLInputElement>('input[type=number]')!;
    const range = row.querySelector<HTMLInputElement>('input[type=range]')!;
    num.value = range.value = String(value);
    num.dataset.dirty = 'true';
    paintRange(range);
    window.clearTimeout(markTimers.get(i));
    run(() => saveMark(i, row));
  }
  function setComment(i: number, text: string) {
    const c = get('marks').querySelector<HTMLTextAreaElement>(`[data-mark="${i}"] [data-comment]`);
    if (!c) return;
    c.value = text;
    partChanged(i);
  }

  /* ----------------------------------------------------- AI assistant zone */
  const answersOf = (i: number) => get('marks').querySelector<HTMLTextAreaElement>(`[data-mark="${i}"] [data-answer]`)?.value ?? '';
  const commentOf = (i: number) => get('marks').querySelector<HTMLTextAreaElement>(`[data-mark="${i}"] [data-comment]`)?.value ?? '';
  async function reviewed() {
    if (!data?.config.source) return null;
    return Promise.race([project.evidence(group, true).catch(() => null), new Promise<null>((r) => window.setTimeout(r, 3500, null))]);
  }
  const evidenceBody = (r: Awaited<ReturnType<typeof reviewed>>) => ({ report: r?.report.slice(0, 12000), files: r?.files.join('\n').slice(0, 3500), code: r?.code });
  const busy = new Set<string>();
  async function withBusy(key: string, fn: () => Promise<void>) {
    if (busy.has(key)) return;
    busy.add(key); renderAi();
    try { await fn(); } finally { busy.delete(key); renderAi(); }
  }

  function renderAi() {
    const r = rubric();
    const off = !session || !data?.ai;
    get<HTMLButtonElement>('analyze').disabled = off || busy.has('analyze');
    get<HTMLButtonElement>('polish').disabled = off || busy.has('polish');
    get<HTMLButtonElement>('sentiment').disabled = off || busy.has('sentiment');
    get('sentiment').classList.toggle('busy', busy.has('sentiment'));
    get<HTMLButtonElement>('automark').disabled = !session;
    get('analyze').classList.toggle('busy', busy.has('analyze'));
    get('polish').classList.toggle('busy', busy.has('polish'));
    get<HTMLButtonElement>('estimate-ai').disabled = off || busy.has('estimate');
    get('estimate-ai').classList.toggle('busy', busy.has('estimate'));
    if (estimate && estimate.group !== group) { estimate = null; renderEstimate(); }
    const rec = get('recommend');
    rec.hidden = !recommendation;
    if (recommendation) {
      const max = maxTotal();
      const pct = recommendation.total !== null && max ? Math.round((recommendation.total / max) * 100) : null;
      rec.replaceChildren(
        h('div', 'dz-rg-top', h('span', { class: 'dz-ai-tag', text: 'AI' }), h('span', { class: 'dz-rg-k', text: 'Recommended grade' }), recommendation.confidence ? h('span', { class: 'dz-chip', text: `${recommendation.confidence} confidence` }) : null),
        h('div', 'dz-rg-v', h('strong', { class: 'num', text: recommendation.total === null ? '—' : fmtNum(recommendation.total) }), h('span', { text: `/ ${fmtNum(max)}` }), recommendation.band ? h('span', { class: 'dz-rg-band', text: recommendation.band }) : null, pct !== null ? h('small', { text: `${pct}%` }) : null),
        recommendation.rationale ? h('p', { text: recommendation.rationale }) : '',
        h('p', { class: 'dz-hint', text: 'Your marks decide the grade. This is a second opinion.' }));
    }
    const list = get('ai-parts');
    if (!r.length || !session) { list.replaceChildren(h('li', { class: 'dz-hint', text: session ? 'Add a marking scheme to get per-component help.' : 'Start the discussion to get suggestions.' })); return; }
    const items = r.map((c, i) => {
      const sug = suggestions.get(i);
      const draft = drafts.get(i);
      const qs = questions.get(i);
      const pol = polished.get(i);
      const saved = scoreFor(i);
      const valueRow = (label: string, value: number, note: string, source: string) => h('div', 'dz-ai-val',
        h('span', { class: 'dz-ai-src', 'data-src': source, text: label }), h('strong', { class: 'num', text: `${fmtNum(value)} / ${fmtNum(c.max)}` }),
        saved?.value === value ? h('span', { class: 'dz-hint', text: 'Applied' }) : h('button', { class: 'dz-link', text: saved ? 'Replace mine' : 'Apply', onclick: async () => {
          if (saved && !(await ask('Replace your mark?', `Your saved mark is ${fmtNum(saved.value)}. Replace it with ${fmtNum(value)}?`, 'Replace'))) return;
          applyMark(i, value);
        } }), note ? h('p', { class: 'dz-ai-note', text: note }) : null);
      const logQ = (q: string) => (e: Event) => {
        const box = get('marks').querySelector<HTMLTextAreaElement>(`[data-mark="${i}"] [data-answer]`);
        if (box) { box.value = [box.value.trimEnd(), `Q: ${q}`].filter(Boolean).join('\n'); partChanged(i); }
        const b = e.currentTarget as HTMLButtonElement; b.disabled = true; b.textContent = 'Logged';
      };
      return h('li', { class: 'dz-ai-part', 'data-ai-i': String(i), id: `dz-ai-part-${i}` },
        h('div', 'dz-ai-part-h', h('span', { class: 'dz-mark-i', text: String(i + 1) }), h('strong', { text: c.label, title: c.label }), isIndividual(i) ? h('span', { class: 'dz-scope', 'data-scope': 'individual', text: firstName(member) }) : null, saved ? h('span', { class: 'dz-chip', 'data-tone': 'done', text: `You: ${fmtNum(saved.value)}` }) : null),
        sug && sug.value !== null ? valueRow('Suggested', sug.value, [sug.reasoning, sug.evidence ? `“${sug.evidence}”` : ''].filter(Boolean).join(' '), 'ai')
          : sug ? h('p', { class: 'dz-ai-note', text: `Needs more evidence. ${sug.reasoning}` }) : null,
        draft && !(sug && sug.value !== null) ? valueRow(draft.source === 'ai' ? 'Auto-mark' : draft.source === 'ta' ? 'TA pattern' : 'Class median', draft.value, draft.note, draft.source) : null,
        qs?.length ? h('ul', 'dz-ai-q', ...qs.map((q) => h('li', {}, h('span', { text: q }), h('button', { class: 'dz-link', text: 'Asked', title: 'Log this question in the component answer', onclick: logQ(q) })))) : null,
        pol ? h('div', 'dz-ai-pol', h('span', { class: 'dz-ai-src', 'data-src': 'polish', text: 'Polished comment' }), h('p', { text: pol }),
          h('div', 'dz-row', h('button', { class: 'dz-link', text: 'Use this', onclick: () => { setComment(i, pol); polished.delete(i); savePending(); renderAi(); } }), h('button', { class: 'dz-link', text: 'Keep mine', onclick: () => { polished.delete(i); savePending(); renderAi(); } }))) : null,
        h('div', 'dz-ai-acts',
          h('button', { class: 'dz-chipbtn', type: 'button', text: i === page ? 'Open page ✓' : 'Open page', title: 'Turn the marking book to this component', onclick: () => { if (aiDialog.open) aiDialog.close(); goTo(i); } }),
          h('button', { class: 'dz-chipbtn', disabled: off || busy.has(`q${i}`), text: busy.has(`q${i}`) ? 'Thinking…' : qs ? 'More questions' : 'Suggest questions', onclick: () => run(() => withBusy(`q${i}`, async () => {
            const res = await send<{ questions: string[] }>({ action: 'questions', index: i, answer: answersOf(i), ...evidenceBody(await reviewed()) }, group);
            questions.set(i, res.questions);
          })) }),
          h('button', { class: 'dz-chipbtn', disabled: off || busy.has(`a${i}`) || !answersOf(i).trim(), title: answersOf(i).trim() ? '' : 'Record or type the answer first', text: busy.has(`a${i}`) ? 'Checking…' : 'Suggest a mark', onclick: () => run(() => withBusy(`a${i}`, async () => {
            const res = await send<{ suggestion: number | null; reasoning: string; evidence: string; followUps: string[] }>({ action: 'analyze-part', index: i, answer: answersOf(i), comment: commentOf(i), ...evidenceBody(await reviewed()) }, group);
            suggestions.set(i, { value: res.suggestion, reasoning: res.reasoning, evidence: res.evidence });
            if (res.followUps.length) questions.set(i, [...new Set([...(questions.get(i) ?? []), ...res.followUps])]);
          })) })));
    });
    // the components under their category headers, with the marker's subtotal
    list.replaceChildren(...groupsOf(r).flatMap((g) => g.indices.length === 1 && !r[g.indices[0]].group ? [items[g.indices[0]]] : [
      h('li', { class: 'dz-ai-cat', id: `dz-ai-cat-${g.indices[0]}`, 'data-ai-cat': g.name }, h('strong', { text: g.name }), h('span', { class: 'num', text: `${fmtNum(g.indices.reduce((a, i) => a + (scoreFor(i)?.value ?? 0), 0))} / ${fmtNum(g.max)}` })),
      ...g.indices.map((i) => items[i])]));
    aiNav();
    aiFilter();
    markAiCurrent();
  }
  /** the side panel shows only the AI help for the component open in the marking book */
  function markAiCurrent() {
    const zone = root.querySelector<HTMLElement>('.dz-ai-zone');
    if (!zone) return;
    zone.querySelectorAll<HTMLElement>('.dz-ai-parts > li').forEach((li) => li.classList.toggle('is-current', li.dataset.aiI === String(page)));
    const c = rubric()[page];
    const label = zone.querySelector<HTMLElement>('[data-ai-here]');
    if (label) label.textContent = zone.dataset.modal === 'true' ? `All components · ${rubric().length}` : c ? `This component · ${page + 1}/${rubric().length}` : 'Per component';
  }

  /* ---------------------- AI assistant: collapse, large window, search, jump */
  const aiZone = root.querySelector<HTMLElement>('.dz-ai-zone')!;
  const aiDialog = get<HTMLDialogElement>('ai-dialog');
  const aiHost = get('ai-host');
  const aiFind = get('ai-find');
  const aiSearch = get<HTMLInputElement>('ai-search');
  const aiCollapse = get<HTMLButtonElement>('ai-collapse');
  root.append(aiDialog);
  const aiHome = document.createComment('ai-zone');
  aiZone.before(aiHome);
  aiZone.querySelectorAll<HTMLElement>('.dz-tool').forEach((b) => { b.title = b.querySelector('small')?.textContent ?? ''; });
  /* the side panel's tabs: AI assistant (default), score, AI use & timing; one view at a time, no long scroll */
  const side = get('side');
  const SIDE_KEY = 'dz-side-tab';
  function setSide(next: string) {
    side.dataset.side = next;
    side.querySelectorAll<HTMLButtonElement>('[data-side-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.sideTab === next)));
    side.scrollTop = 0;
    try { localStorage.setItem(SIDE_KEY, next); } catch { /* private mode */ }
  }
  side.querySelectorAll<HTMLButtonElement>('[data-side-tab]').forEach((b) => b.addEventListener('click', () => setSide(b.dataset.sideTab!)));
  setSide(localStorage.getItem(SIDE_KEY) || 'ai');
  // the score tab shows the live total, so the grade is visible from any tab
  new MutationObserver(() => { get('side-score').textContent = `${get('total').textContent}${get('total-max').textContent?.replace(/\s/g, '')}`; })
    .observe(get('total'), { childList: true, characterData: true, subtree: true });
  const AI_COLLAPSED = 'dz-ai-collapsed';
  function setAiCollapsed(on: boolean) {
    aiZone.dataset.collapsed = String(on);
    aiCollapse.setAttribute('aria-expanded', String(!on));
    aiCollapse.title = on ? 'Expand' : 'Collapse';
    aiCollapse.setAttribute('aria-label', on ? 'Expand the AI assistant' : 'Collapse the AI assistant');
    try { localStorage.setItem(AI_COLLAPSED, on ? '1' : ''); } catch { /* private mode */ }
  }
  setAiCollapsed(false);
  aiCollapse.addEventListener('click', () => {
    if (aiDialog.open) { aiDialog.close(); return; }
    setAiCollapsed(aiZone.dataset.collapsed !== 'true');
  });
  get('ai-modal').addEventListener('click', () => {
    if (aiDialog.open) { aiDialog.close(); return; }
    aiHost.append(aiZone);
    aiZone.dataset.collapsed = 'false';
    aiZone.dataset.modal = 'true';
    aiFind.hidden = false;
    get('ai-modal').title = 'Back to the side panel';
    aiDialog.showModal();
    markAiCurrent();
    aiNav();
    // open at the component being marked
    aiZone.querySelector(`#dz-ai-part-${page}`)?.scrollIntoView({ block: 'center' });
    aiFilter();
    aiSearch.focus();
  });
  aiDialog.addEventListener('close', () => {
    aiHome.after(aiZone);
    delete aiZone.dataset.modal;
    aiFind.hidden = true;
    aiSearch.value = '';
    aiFilter();
    markAiCurrent();
    get('ai-modal').title = 'Open in a large window';
    setAiCollapsed(false);
  });
  aiDialog.addEventListener('click', (e) => { if (e.target === aiDialog) aiDialog.close(); });
  get('ai-all').addEventListener('click', () => get('ai-modal').click());
  aiSearch.addEventListener('input', () => aiFilter());
  aiSearch.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    aiZone.querySelector<HTMLElement>('.dz-ai-parts > li:not([hidden]), .dz-advice li:not([hidden])')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  });
  /** the section chips: summary, ask next, then one per category; a click scrolls there */
  function aiNav() {
    const nav = get('ai-nav');
    const jump = (el: Element | null | undefined) => () => {
      if (!el) return;
      el.scrollIntoView({ block: 'start', behavior: 'smooth' });
      el.classList.remove('dz-flash'); void (el as HTMLElement).offsetWidth; el.classList.add('dz-flash');
    };
    const chip = (label: string, el: Element | null | undefined, count?: number) => el ? h('button', { class: 'dz-ai-navbtn', type: 'button', onclick: jump(el) }, h('span', { text: label }), count ? h('small', { class: 'num', text: String(count) }) : null) : null;
    const advice = get('advice');
    const askNext = [...advice.querySelectorAll('h3, h4, strong, p')].find((e) => /ask next/i.test(e.textContent ?? ''));
    const r = rubric();
    const sections = [
      chip('Tools', aiZone.querySelector('.dz-tools')),
      chip('Recommended grade', get('recommend').hidden ? null : get('recommend')),
      chip('Summary', advice.childElementCount ? advice : null),
      chip('Ask next', askNext, askNext?.parentElement?.querySelectorAll('li').length || undefined),
    ].filter((x) => x !== null);
    // each category, then a numbered dot per component: filled = marked, ring = AI has something for it, bright = current page
    const cats = groupsOf(r).map((g) => h('div', 'dz-ai-navcat',
      chip(g.name, aiZone.querySelector(`#dz-ai-cat-${g.indices[0]}`) ?? aiZone.querySelector(`#dz-ai-part-${g.indices[0]}`), g.indices.length),
      h('div', 'dz-ai-navdots', ...g.indices.map((i) => {
        const b = h('button', { class: 'dz-ai-navdot', type: 'button', text: String(i + 1), title: `${i + 1}. ${r[i].label}`, onclick: jump(aiZone.querySelector(`#dz-ai-part-${i}`)) });
        if (scoreFor(i)) b.dataset.state = 'saved';
        else if (suggestions.has(i) || questions.has(i) || drafts.has(i)) b.dataset.state = 'ai';
        if (i === page) b.setAttribute('aria-current', 'step');
        return b;
      }))));
    nav.replaceChildren(
      h('p', { class: 'dz-ai-navk', text: 'Sections' }), h('div', 'dz-ai-navlist', ...sections),
      cats.length ? h('p', { class: 'dz-ai-navk', text: 'Components' }) : '', ...cats,
      h('button', { class: 'dz-ai-navcur', type: 'button', text: `Go to current page · ${page + 1}`, onclick: jump(aiZone.querySelector(`#dz-ai-part-${page}`)) }));
  }
  /** hide the components and questions that don't match the search; categories stay while any of theirs match */
  function aiFilter() {
    const q = aiSearch.value.trim().toLowerCase();
    const parts = [...aiZone.querySelectorAll<HTMLElement>('.dz-ai-parts > li')];
    let lastCat: HTMLElement | null = null;
    let catHits = 0;
    let hits = 0;
    const closeCat = () => { if (lastCat) lastCat.hidden = Boolean(q) && !catHits; };
    for (const li of parts) {
      if (li.classList.contains('dz-ai-cat')) { closeCat(); lastCat = li; catHits = 0; continue; }
      const match = !q || (li.textContent ?? '').toLowerCase().includes(q);
      li.hidden = !match;
      if (match) { catHits++; hits++; }
      li.querySelectorAll<HTMLElement>('.dz-ai-q li').forEach((qi) => { qi.hidden = Boolean(q) && !(qi.textContent ?? '').toLowerCase().includes(q) && !(li.querySelector('.dz-ai-part-h')?.textContent ?? '').toLowerCase().includes(q); });
    }
    closeCat();
    get('advice').querySelectorAll<HTMLElement>('li').forEach((li) => { li.hidden = Boolean(q) && !(li.textContent ?? '').toLowerCase().includes(q); });
    aiZone.dataset.searching = q ? 'true' : 'false';
    aiSearch.dataset.hits = q ? String(hits) : '';
  }

  async function analyze(force: boolean) {
    if (!session || !data?.ai) return;
    const r = rubric();
    const parts = r.map((c, i) => answersOf(i).trim() ? `[${i + 1}. ${c.label}]\n${answersOf(i).trim()}` : '').filter(Boolean).join('\n\n');
    const answer = [parts, transcript.value.trim()].filter(Boolean).join('\n\n');
    const n = group;
    const fingerprint = JSON.stringify([answer, evidence.value]);
    if (!answer) { if (force) throw new Error('Record or type at least one answer first.'); return; }
    if ((!force && fingerprint === lastAnalyzed) || analyzing) return;
    analyzing = true;
    await withBusy('analyze', async () => {
      const box = get('advice');
      box.replaceChildren(h('div', 'dz-thinking', h('i'), h('i'), h('i'), h('span', { text: 'Reading the answers and the submission…' })));
      try {
        type Result = { summary?: string; recommendation?: { total?: number; band?: string; confidence?: string; rationale?: string }; followUps?: string[]; components?: { index: number; suggestion: number | null; reasoning?: string; evidence?: string }[] };
        const rv = await reviewed();
        if (n !== group) return;
        const { result, at } = await send<{ result: Result; at?: string }>({ action: 'analyze', transcript: answer, evidence: evidence.value, ...evidenceBody(rv) }, n);
        if (n !== group) return;
        lastAnalyzed = fingerprint;
        showAnalysis(result, at ?? new Date().toISOString());
      } catch (error) {
        if (n === group) box.replaceChildren(h('p', { class: 'dz-hint', text: 'The analysis could not be generated. Try again.' }));
        throw error;
      } finally { analyzing = false; }
    });
  }
  type AnalysisResult = { summary?: string; recommendation?: { total?: number; band?: string; confidence?: string; rationale?: string }; followUps?: string[]; components?: { index: number; suggestion: number | null; reasoning?: string; evidence?: string }[] };
  /** the analysis on screen (fresh, or the saved one when the page loads) */
  let analysisShown = '';
  function showAnalysis(result: AnalysisResult, at: string) {
    analysisShown = at;
    const box = get('advice');
    const r = rubric();
    {
        if (Array.isArray(result.components)) for (const row of result.components.slice(0, 30)) {
          const c = r[row?.index];
          if (!c) continue;
          const valid = typeof row.suggestion === 'number' && row.suggestion >= 0 && row.suggestion <= c.max;
          suggestions.set(row.index, { value: valid ? row.suggestion : null, reasoning: typeof row.reasoning === 'string' ? row.reasoning : '', evidence: typeof row.evidence === 'string' ? row.evidence : '' });
        }
        const rc = result.recommendation;
        recommendation = rc ? { total: typeof rc.total === 'number' ? Math.min(maxTotal(), Math.max(0, rc.total)) : null, band: rc.band ?? '', confidence: rc.confidence ?? '', rationale: rc.rationale ?? '' } : null;
        const ups = Array.isArray(result.followUps) ? result.followUps.filter((x): x is string => typeof x === 'string').slice(0, 5) : [];
        box.replaceChildren(
          h('p', { class: 'dz-ai-meta', text: `Analysis · ${new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` }),
          typeof result.summary === 'string' ? h('p', { class: 'dz-ai-sum', text: result.summary }) : '',
          ups.length ? h('p', { class: 'dz-ai-h', text: 'Ask next' }) : '',
          ups.length ? h('ul', 'dz-ai-q', ...ups.map((q) => h('li', {}, h('span', { text: q })))) : '');
    }
    renderAi();
  }
  get('analyze').addEventListener('click', () => run(() => analyze(true)));
  auto.addEventListener('change', () => { if (auto.checked) run(() => analyze(false)); else window.clearTimeout(analysisTimer); });

  get('automark').addEventListener('click', () => run(async () => {
    if (!session) return;
    const ta = taOf(group);
    const others = data!.board.filter((b) => b.group !== group && b.scores && Object.keys(b.scores).length);
    const peers = others.filter((b) => ta && taOf(b.group) === ta).map((b) => b.scores!);
    const ai = new Map<number, number | null>([...suggestions].map(([i, s]) => [i, s.value]));
    const savedView: Record<number, Score> = Object.fromEntries(rubric().map((_, i) => [i, scoreFor(i)]).filter(([, v]) => v));
    const out = draftMarks(rubric(), savedView, ai, peers, others.map((b) => b.scores!), ta ? staffName(ta) : 'the TA');
    drafts.clear();
    for (const [i, d] of out) drafts.set(i, d);
    savePending();
    renderAi();
    const empty = rubric().filter((_, i) => !scoreFor(i)).length;
    toast(out.size ? `Drafted ${out.size} of ${empty} empty component${empty === 1 ? '' : 's'}. Apply the ones you agree with.` : empty ? 'Not enough evidence yet. Analyze the discussion or mark a few groups first.' : 'Every component already has your mark.', out.size ? 'ok' : 'info');
  }));

  get('polish').addEventListener('click', () => run(() => withBusy('polish', async () => {
    const comments = Object.fromEntries(rubric().map((_, i) => [i, commentOf(i)]).filter(([, v]) => String(v).trim()));
    if (!Object.keys(comments).length) throw new Error('Write a comment on at least one component first.');
    const res = await send<{ comments: Record<string, string> }>({ action: 'polish', comments }, group);
    polished.clear();
    for (const [k, v] of Object.entries(res.comments)) if (v.trim() && v.trim() !== commentOf(Number(k)).trim()) polished.set(Number(k), v);
    savePending();
    toast(polished.size ? `${polished.size} comment${polished.size > 1 ? 's' : ''} polished. Review them in the AI section.` : 'Your comments already read well.', 'ok');
  })));

  /* ---------------------------------------- communication & sentiment */
  const SENTI_TITLE = 'Communication & sentiment (from transcript and speech timing)';
  const SENTI_NOTE = 'Read from what was said and how it was timed, not emotion detection. Approximate; never changes marks; language mixing and accent are not penalised.';
  const mood = (tone: string) => /confident|enthusias|calm|clear|engaged/.test(tone) ? 'good' : /defensive|anxious|stress/.test(tone) ? 'bad' : tone ? 'mid' : 'none';
  const toneChip = (tone: string) => h('span', { class: 'dz-mood', 'data-mood': mood(tone), text: tone || 'not enough evidence' });
  const meter = (label: string, v: number | null) => h('div', { class: 'dz-meter', role: 'meter', 'aria-label': label, 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': v === null ? undefined : String(v) },
    h('span', { class: 'dz-meter-l', text: label }),
    h('span', { class: 'dz-meter-bar', 'aria-hidden': 'true' }, h('i', { style: `--v:${v ?? 0}`, 'data-level': v === null ? 'none' : v >= 70 ? 'high' : v >= 45 ? 'mid' : 'low' })),
    h('strong', { class: 'num', text: v === null ? '—' : String(v) }));
  const meters = (s: Sentiment) => h('div', 'dz-meters', meter('Confidence', s.confidence), meter('Clarity', s.clarity), meter('Engagement', s.engagement));
  const quotes = (xs: string[]) => xs.length ? h('ul', 'dz-quotes', ...xs.map((q) => h('li', { dir: 'auto', text: q }))) : null;
  const fmtDur = (sec: number) => sec >= 60 ? `${Math.floor(sec / 60)} min ${pad(Math.round(sec % 60))} s` : `${Math.round(sec)} s`;
  const voiceLine = (v: VoiceSummary | null | undefined) => v ? `${v.rate} wpm · ${v.pauses} pause${v.pauses === 1 ? '' : 's'} · ${v.fillers} filler${v.fillers === 1 ? '' : 's'}${v.clarity !== null ? ` · clarity ~${v.clarity}` : ''}` : '';
  function voiceGrid(v: VoiceSummary | null | undefined) {
    if (!v) return h('p', { class: 'dz-hint', text: 'No voice metrics: answers were typed, or clips were recorded before speech timing was added.' });
    const clarity = v.clarity ?? clarityOf(v.logprob);
    const tile = (k: string, val: string, sub: string, hint?: string) => h('div', { class: 'dz-vm', title: hint }, h('span', { class: 'dz-vm-k', text: k }), h('strong', { class: 'num', text: val }), h('small', { text: sub }));
    return h('div', 'dz-vgrid',
      tile('Speaking rate', String(v.rate), 'words / min', 'Typical conversation is about 110–170 wpm; technical, code-switched speech is often slower.'),
      tile('Pauses', String(v.pauses), `${fmtNum(v.pausesPerMin)} / min · ${fmtNum(v.pauseSeconds)} s`, 'Gaps over 1.2 s between recognised segments.'),
      tile('Long silences', String(v.longSilences), 'over 3 s'),
      tile('Fillers', String(v.fillers), `${fmtNum(v.fillersPerMin)} / min`, 'يعني، امم، اه، طيب، uh, um, like, you know…'),
      tile('Clarity', clarity === null ? '—' : `~${clarity}`, 'recognition certainty', 'From speech-to-text certainty: noise and language mixing lower it too.'),
      tile('Speech analysed', fmtDur(v.duration), `${v.clips} clip${v.clips === 1 ? '' : 's'} · ${v.words} words`));
  }
  function sentimentBlock(s: Sentiment | undefined | null, compact = false) {
    if (!s) return h('p', { class: 'dz-hint', text: 'Not enough evidence for a communication reading.' });
    return h('div', compact ? 'dz-senti dz-senti-compact' : 'dz-senti',
      h('div', 'dz-senti-top', h('span', { class: 'dz-rp-l', text: 'Tone' }), toneChip(s.tone)),
      meters(s),
      s.stress.length ? h('div', 'dz-senti-row', h('span', { class: 'dz-rp-l', text: 'Hesitation signals' }), h('ul', 'dz-senti-list', ...s.stress.map((x) => h('li', { text: x })))) : null,
      !compact && s.evidence.length ? h('div', 'dz-senti-row', h('span', { class: 'dz-rp-l', text: 'In their words' }), quotes(s.evidence)) : null,
      s.notes ? h('p', { class: 'dz-senti-note', text: s.notes }) : null);
  }

  get('sentiment').addEventListener('click', () => run(() => withBusy('sentiment', async () => {
    if (!session) throw new Error('Start the discussion first.');
    await flushNotes();
    const n = group;
    sentimentOut.hidden = false;
    sentimentOut.replaceChildren(h('div', 'dz-thinking', h('i'), h('i'), h('i'), h('span', { text: 'Reading how the group communicated…' })));
    try {
      const res = await send<{ overall: Sentiment | null; components: { index: number; sentiment: Sentiment }[]; voice: VoiceSummary | null }>({ action: 'sentiment' }, n);
      if (n !== group) return;
      showSentiment(res, new Date().toISOString());
    } catch (error) {
      if (n === group) sentimentOut.hidden = true;
      throw error;
    }
  })));
  let sentimentShown = '';
  function showSentiment(res: { overall: Sentiment | null; components: { index: number; sentiment: Sentiment }[]; voice: VoiceSummary | null }, at: string) {
    sentimentShown = at;
    sentimentOut.hidden = false;
    {
      const r = rubric();
      sentimentOut.replaceChildren(
        h('div', 'dz-senti-h', h('span', { class: 'dz-ai-tag', text: 'AI' }), h('strong', { text: SENTI_TITLE }),
          h('button', { class: 'dz-link', text: 'Close', onclick: () => { sentimentOut.hidden = true; } })),
        sentimentBlock(res.overall, true),
        res.voice ? h('p', { class: 'dz-senti-voice mono', text: voiceLine(res.voice) }) : '',
        res.components.length ? h('ul', 'dz-senti-parts', ...res.components.map(({ index, sentiment }) => h('li', {},
          h('span', { class: 'dz-mark-i', text: String(index + 1) }), h('span', { class: 'dz-senti-pl', text: r[index]?.label ?? '' }), toneChip(sentiment.tone),
          h('span', { class: 'num dz-muted', text: sentiment.confidence === null ? '' : `${sentiment.confidence}` })))) : '',
        h('p', { class: 'dz-hint', text: SENTI_NOTE }));
    }
  }

  /* --------------------------------------------------------------- reports */
  type ReportTab = 'human' | 'ai' | 'full';
  let reportTab: ReportTab = 'human';
  root.querySelectorAll<HTMLElement>('[data-report-tab]').forEach((b) => b.addEventListener('click', () => {
    reportTab = b.dataset.reportTab as ReportTab;
    root.querySelectorAll('[data-report-tab]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    renderReport();
  }));
  get('open-report').addEventListener('click', () => setTab('report'));
  get('print-report').addEventListener('click', () => { renderReport(); window.print(); });
  get('make-report').addEventListener('click', () => run(async () => {
    if (!session) throw new Error('Start the discussion first.');
    await flushNotes();
    const b = get<HTMLButtonElement>('make-report');
    b.disabled = true; b.lastChild!.textContent = 'Writing the AI report…';
    try {
      await changeSession('report', evidenceBody(await reviewed()));
      reportTab = 'full';
      root.querySelectorAll<HTMLElement>('[data-report-tab]').forEach((x) => x.setAttribute('aria-selected', String(x.dataset.reportTab === 'full')));
      renderReport();
      toast('Full analysis ready.', 'ok');
    } finally { b.disabled = !data?.ai; b.lastChild!.textContent = 'Generate AI report'; }
  }));

  function renderReport() {
    const box = get('report');
    get<HTMLButtonElement>('make-report').disabled = !session || !data?.ai;
    if (!session) { box.replaceChildren(h('div', 'dz-blank', h('strong', { text: 'No report yet' }), h('span', { text: 'Start the discussion, then mark and comment. The marker report builds itself.' }))); return; }
    const r = rubric();
    const scores = session.scores;
    const fin = finalOf(session);
    const mt = totalsOf(session);
    const total = mt.members.length ? mt.average ?? 0 : fin.total;
    const slot = slotOf(group);
    const ta = taOf(group);
    const course = root.querySelector('.dz-course-name, [data-course] option:checked')?.textContent ?? module;
    const head = (title: string, sub: string) => h('header', 'dz-rp-head',
      h('div', {}, h('p', { class: 'dz-rp-k mono', text: `${course} · Project discussion` }), h('h2', { text: `Group ${group} · ${title}` }), h('p', { class: 'dz-muted', text: sub })),
      h('div', 'dz-rp-total', h('strong', { class: 'num', text: fmtNum(total) }), h('span', { text: `/ ${fmtNum(maxTotal())}` }), h('small', { text: mt.members.length ? `Group average · ${mt.members.filter((m) => !m.absent).length} present` : fin.aiDeduction + fin.explainDeduction ? `Final grade · raw ${fmtNum(fin.raw)}` : 'Marker grade' })));
    /** per member: individual components per member column, group components once, deductions and totals */
    const memberTable = () => {
      const ms = mt.members;
      if (!ms.length) return '';
      const cols = ms.length;
      const val = (i: number, m: MemberRow) => { if (m.absent) return 'Absent'; const v = scoreFor(i, session, m.id); return v ? fmtNum(v.value) : '—'; };
      const comp = (i: number) => isIndividual(i)
        ? h('tr', {}, h('td', {}, h('strong', { text: r[i].label }), h('small', { class: 'dz-scope', 'data-scope': 'individual', text: 'Individual' })), ...ms.map((m) => h('td', { class: 'num dz-rp-mark', 'data-absent': m.absent ? 'true' : undefined, text: `${val(i, m)}${m.absent ? '' : ` / ${fmtNum(r[i].max)}`}` })))
        : h('tr', {}, h('td', {}, h('strong', { text: r[i].label }), h('small', { class: 'dz-scope', 'data-scope': 'group', text: 'Group' })), h('td', { class: 'num dz-rp-mark dz-rp-groupcell', colSpan: cols, text: `${session!.scores[i] ? fmtNum(session!.scores[i]!.value) : '—'} / ${fmtNum(r[i].max)}` }));
      const sumRow = (label: string, f: (m: MemberRow) => string) => h('tr', {}, h('td', { text: label }), ...ms.map((m) => h('td', { class: 'num dz-rp-mark', text: m.absent ? '—' : f(m) })));
      const notes = ms.filter((m) => session!.memberNotes?.[m.id]);
      return h('section', 'dz-rp-sec dz-rp-members', h('h3', { text: 'Marks per member' }),
        h('div', { class: 'dz-table-scroll', 'data-wide': '', 'aria-label': 'Marks per member' }, h('table', 'dz-rp-table dz-rp-mtable',
          h('thead', {}, h('tr', {}, h('th', { text: 'Component' }), ...ms.map((m) => h('th', { class: 'num' }, h('span', { text: m.name }), m.name !== m.id ? h('small', { class: 'mono', text: ` ${m.id}` }) : null, m.absent ? h('small', { text: ' · Absent' }) : null)))),
          h('tbody', {}, ...groupsOf(r).flatMap((g) => {
            const rows = g.indices.map(comp);
            if (g.indices.length === 1 && !r[g.indices[0]].group) return rows;
            return [h('tr', 'dz-rp-cat', h('td', {}, h('strong', { text: g.name })), ...ms.map((m) => h('td', { class: 'num dz-rp-mark', text: m.absent ? '—' : `${fmtNum(g.indices.reduce((a, i) => a + (scoreFor(i, session, m.id)?.value ?? 0), 0))} / ${fmtNum(g.max)}` }))), ...rows];
          })),
          h('tfoot', {},
            sumRow('Raw total', (m) => fmtNum(m.raw)),
            sumRow(`AI share deduction (${share ? `${fmtNum(share.value)}%` : 'not assessed'})`, (m) => m.aiDeduction ? `−${fmtNum(m.aiDeduction)}` : '0'),
            sumRow('Could not explain AI code', (m) => m.explainDeduction ? `−${fmtNum(m.explainDeduction)}` : '0'),
            h('tr', {}, h('td', {}, h('strong', { text: 'Final total' })), ...ms.map((m) => h('td', { class: 'num dz-rp-mark' }, h('strong', { text: m.absent ? 'Absent (0)' : `${fmtNum(m.total)} / ${fmtNum(maxTotal())}` })))),
            h('tr', {}, h('td', { text: 'Group average (members present)' }), h('td', { class: 'num dz-rp-mark', colSpan: cols, text: mt.average === null ? '—' : `${fmtNum(mt.average)} / ${fmtNum(maxTotal())}` }))))),
        notes.length ? h('ul', 'dz-fa-list', ...notes.map((m) => h('li', {}, h('strong', { text: `${m.name}: ` }), session!.memberNotes![m.id]))) : '');
    };
    const share = session.aiShare;
    const aiUse = h('section', 'dz-rp-sec dz-rp-aiuse', h('h3', { text: 'AI usage' }),
      h('dl', 'dz-rp-meta',
        h('div', {}, h('dt', { text: 'AI-generated code' }), h('dd', { text: share ? `${fmtNum(share.value)}% · ${share.source === 'ai' ? 'assistant estimate applied by' : 'set by'} ${share.by}` : 'Not assessed' })),
        h('div', {}, h('dt', { text: `AI deduction (over ${policy().threshold}%)` }), h('dd', { class: 'num', text: fin.aiDeduction ? `−${fmtNum(fin.aiDeduction)}` : '0' })),
        h('div', {}, h('dt', { text: 'Could not explain AI code' }), h('dd', { class: 'num', text: fin.explainDeduction ? `Yes · −${fmtNum(fin.explainDeduction)}` : 'No' })),
        h('div', {}, h('dt', { text: 'Final total' }), h('dd', { class: 'num', text: `${fmtNum(fin.raw)} − ${fmtNum(fin.aiDeduction + fin.explainDeduction)} = ${fmtNum(fin.total)} / ${fmtNum(maxTotal())}` }))),
      share?.note ? h('p', { class: 'dz-hint', text: share.note }) : '');
    const facts: [string, string][] = [['Leader', leaderOf(group) || '—'], ['Assigned TA', ta ? tasText(group) : '—'], ['Booked', slot ? `${dayOf(slot.start)}, ${timeOf(slot.start)}` : '—'],
      ['Started', session.startedAt ? `${timeOf(session.startedAt)}${slot ? ` (${signed(Math.round((Date.parse(session.startedAt) - Date.parse(slot.start)) / 60000))} min)` : ''}` : '—'],
      ['Ended', session.endedAt ? timeOf(session.endedAt) : session.status === 'live' ? 'In progress' : '—'],
      ['Planned', session.plannedMinutes ? `${session.plannedMinutes} min` : '—']];
    if (session.lateReason) facts.push(['Late reason', LATE_REASONS[session.lateReason] ?? session.lateReason]);
    const meta = h('dl', 'dz-rp-meta', ...facts.map(([k, v]) => h('div', {}, h('dt', { text: k }), h('dd', { text: v }))));
    const asked = (txt: string) => txt.split('\n').filter((l) => /^Q:/i.test(l.trim())).map((l) => l.trim().replace(/^Q:\s*/i, ''));
    const said = (txt: string) => txt.split('\n').filter((l) => l.trim() && !/^Q:/i.test(l.trim())).join(' ');
    const rowFor = (c: Criterion, i: number) => {
      const p = session!.parts?.[i];
      const sc = scores[i];
      const qs = asked(p?.answer ?? '');
      return h('tr', {}, h('td', { class: 'mono', text: String(i + 1) }), h('td', {}, h('strong', { text: c.label })),
        h('td', {}, qs.length ? h('ul', {}, ...qs.map((q) => h('li', { text: q }))) : h('span', { class: 'dz-muted', text: '—' })),
        h('td', { text: said(p?.answer ?? '') || '—' }), h('td', { text: p?.comment || '—' }),
        h('td', { class: 'num dz-rp-mark', text: isIndividual(i) ? `Per member · avg ${markerValue(i) === null ? '—' : fmtNum(markerValue(i)!)} / ${fmtNum(c.max)}` : `${sc ? fmtNum(sc.value) : '—'} / ${fmtNum(c.max)}` }));
    };
    /** marker and AI subtotals per category (AI and full reports) */
    const cats = groupsOf(r).filter((g) => g.indices.length > 1 || r[g.indices[0]].group);
    const catTable = (rep: NonNullable<Discussion['report']>) => cats.length ? h('section', 'dz-rp-sec', h('h3', { text: 'By category' }),
      h('table', 'dz-rp-table', h('thead', {}, h('tr', {}, ...['Category', 'Marker', 'AI'].map((t) => h('th', { text: t })))),
        h('tbody', {}, ...cats.map((g) => {
          const ai = g.indices.map((i) => rep.items.find((it) => it.index === i)?.score).filter((v): v is number => typeof v === 'number');
          const got = g.indices.map((i) => markerValue(i)).filter((v): v is number => v !== null);
          return h('tr', {}, h('td', {}, h('strong', { text: g.name })),
            h('td', { class: 'num dz-rp-mark', text: `${got.length ? fmtNum(got.reduce((a, v) => a + v, 0)) : '—'} / ${fmtNum(g.max)}` }),
            h('td', { class: 'num dz-rp-mark', text: `${ai.length ? fmtNum(ai.reduce((a, v) => a + v, 0)) : '—'} / ${fmtNum(g.max)}` }));
        })))) : '';
    const catOf = (i: number) => r[i]?.group ? `${r[i].group} · ` : '';
    if (reportTab === 'human') {
      box.replaceChildren(head('Marker report', `The marker's own marks and comments${session.by ? ` · ${session.by}` : ''}.`), meta,
        h('table', 'dz-rp-table', h('thead', {}, h('tr', {}, ...['#', 'Component', 'Asked', 'Answer', 'Comment', 'Mark'].map((t) => h('th', { text: t })))),
          h('tbody', {}, ...groupsOf(r).flatMap((g) => {
            const rows = g.indices.map((i) => rowFor(r[i], i));
            if (g.indices.length === 1 && !r[g.indices[0]].group) return rows;
            const got = g.indices.map((i) => markerValue(i)).filter((v): v is number => v !== null);
            return [h('tr', 'dz-rp-cat', h('td', { colSpan: 5 }, h('strong', { text: g.name })),
              h('td', { class: 'num dz-rp-mark', text: `${got.length ? fmtNum(got.reduce((a, v) => a + v, 0)) : '—'} / ${fmtNum(g.max)}` })), ...rows];
          })),
          mt.members.length ? h('tfoot', {}, h('tr', {}, h('td', { colSpan: 5, text: 'Group average (members present) · see marks per member below' }), h('td', { class: 'num dz-rp-mark', text: `${fmtNum(total)} / ${fmtNum(maxTotal())}` }))) : h('tfoot', {},
            ...(fin.aiDeduction || fin.explainDeduction ? [
              h('tr', {}, h('td', { colSpan: 5, text: 'Raw total' }), h('td', { class: 'num dz-rp-mark', text: `${fmtNum(fin.raw)} / ${fmtNum(maxTotal())}` })),
              ...(fin.aiDeduction ? [h('tr', {}, h('td', { colSpan: 5, text: `AI-generated code ${fmtNum(share?.value ?? 0)}% (over ${policy().threshold}%)` }), h('td', { class: 'num dz-rp-mark', text: `−${fmtNum(fin.aiDeduction)}` }))] : []),
              ...(fin.explainDeduction ? [h('tr', {}, h('td', { colSpan: 5, text: 'Could not explain AI-generated code' }), h('td', { class: 'num dz-rp-mark', text: `−${fmtNum(fin.explainDeduction)}` }))] : [])] : []),
            h('tr', {}, h('td', { colSpan: 5, text: fin.aiDeduction || fin.explainDeduction ? 'Final total' : 'Total' }), h('td', { class: 'num dz-rp-mark', text: `${fmtNum(total)} / ${fmtNum(maxTotal())}` })))),
        memberTable(),
        aiUse,
        session.evidence ? h('section', 'dz-rp-sec', h('h3', { text: 'Marker observations' }), h('p', { text: session.evidence })) : '',
        h('p', { class: 'dz-rp-foot dz-hint', text: `Built ${new Date().toLocaleString()} from the shared discussion record.` }));
      return;
    }
    const rep = session.report;
    const isFull = reportTab === 'full';
    if (!rep || (isFull && !rep.full)) {
      box.replaceChildren(head(isFull ? 'Full analysis' : 'AI report', isFull ? 'Timing, every component, communication and sentiment, risks and follow-up.' : 'A second opinion from the discussion and the submission.'),
        h('div', 'dz-blank', h('strong', { text: rep ? 'This AI report predates the full analysis' : isFull ? 'No full analysis yet' : 'No AI report yet' }),
          h('span', { text: data?.ai ? `Use “Generate AI report” above${rep ? ' again' : ''} once the components are discussed.` : 'The AI assistant is not configured on this server.' })));
      return;
    }
    if (isFull) { box.replaceChildren(...fullAnalysis(rep, head, meta, total, aiUse, catTable(rep), catOf, memberTable())); return; }
    box.replaceChildren(head('AI report', `Generated ${new Date(rep.at).toLocaleString()} for ${rep.by}. Advisory: the marker's grade stands.`), meta, memberTable(), aiUse, catTable(rep),
      h('section', 'dz-rp-rec', h('div', {}, h('span', { class: 'dz-ai-tag', text: 'AI' }), h('strong', { text: ` Recommended ${rep.recommendation.total === null ? '—' : fmtNum(rep.recommendation.total)} / ${fmtNum(maxTotal())}` }), rep.recommendation.band ? h('span', { class: 'dz-rg-band', text: rep.recommendation.band }) : ''),
        rep.recommendation.rationale ? h('p', { text: rep.recommendation.rationale }) : '', rep.summary ? h('p', { class: 'dz-muted', text: rep.summary }) : ''),
      ...rep.items.map((it) => {
        const c = r[it.index];
        const mv = markerValue(it.index);
        return h('section', 'dz-rp-item',
          h('header', {}, h('span', { class: 'dz-mark-i', text: String(it.index + 1) }), h('h3', { text: `${catOf(it.index)}${c?.label ?? ''}` }),
            h('span', { class: 'dz-rp-scores' }, h('span', { class: 'dz-chip', text: `Marker${isIndividual(it.index) ? ' avg' : ''} ${mv === null ? '—' : fmtNum(mv)} / ${fmtNum(c?.max ?? 0)}` }), h('span', { class: 'dz-chip', 'data-tone': 'ai', text: `AI ${it.score === null ? '—' : fmtNum(it.score)}` }))),
          it.asked.length ? h('div', 'dz-rp-qa', h('span', { class: 'dz-rp-l', text: 'Asked' }), h('ul', {}, ...it.asked.map((q) => h('li', { text: q })))) : '',
          h('div', 'dz-rp-qa', h('span', { class: 'dz-rp-l', text: 'Answer' }), h('p', { text: it.answer || '—' })),
          it.assessment ? h('div', 'dz-rp-qa', h('span', { class: 'dz-rp-l', text: 'Assessment' }), h('p', { text: it.assessment })) : '',
          it.modelAnswer ? h('div', 'dz-rp-qa dz-rp-model', h('span', { class: 'dz-rp-l', text: 'Model answer' }), h('p', { text: it.modelAnswer })) : '');
      }),
      rep.strengths.length || rep.improvements.length ? h('div', 'dz-rp-two',
        h('section', 'dz-rp-sec', h('h3', { text: 'Strengths' }), h('ul', {}, ...rep.strengths.map((x) => h('li', { text: x })))),
        h('section', 'dz-rp-sec', h('h3', { text: 'To improve' }), h('ul', {}, ...rep.improvements.map((x) => h('li', { text: x }))))) : '');
  }

  /** The "Full analysis" report tab: one document built from the full AI report and the live session. */
  function fullAnalysis(rep: NonNullable<Discussion['report']>, head: (title: string, sub: string) => HTMLElement, meta: HTMLElement, total: number, aiUse: HTMLElement, cats: HTMLElement | string, catOf: (i: number) => string, members: HTMLElement | string = ''): Node[] {
    const r = rubric();
    const max = maxTotal();
    const sec = (title: string, ...body: (Node | string | null | false)[]) => h('section', 'dz-fa-sec', h('h3', { class: 'dz-fa-h', text: title }), ...body);
    const list = (xs: string[] | undefined, empty: string) => xs?.length ? h('ul', 'dz-fa-list', ...xs.map((x) => h('li', { text: x }))) : h('p', { class: 'dz-muted', text: empty });
    const t = rep.timing;
    const at = (iso: string | null) => iso ? `${shortDay(iso)}, ${timeOf(iso)}` : '—';
    const timing = t ? h('div', 'dz-fa-timing',
      ...([['Booked', at(t.booked), ''], ['Started', at(t.started), t.booked && t.started ? startWords(t.booked, t.started) : ''],
        ['Ended', at(t.ended), t.actualMinutes === null ? '' : `${t.actualMinutes} min long`],
        ['Planned', t.plannedMinutes ? `${t.plannedMinutes} min` : '—', t.overrunMinutes === null ? '' : t.overrunMinutes > 0 ? overWords(t.overrunMinutes) : t.overrunMinutes < 0 ? `${-t.overrunMinutes} min under` : 'on time'],
        ['Delay reason', t.lateReason ?? '—', '']] as [string, string, string][]).map(([k, v, sub]) => h('div', { class: 'dz-fa-t', 'data-warn': /late|over/.test(sub) ? 'true' : undefined },
        h('span', { class: 'dz-rp-l', text: k }), h('strong', { text: v }), sub ? h('small', { text: sub }) : null))) : null;
    const items = rep.items.map((it) => {
      const c = r[it.index];
      const mk = markerValue(it.index) ?? it.markerScore ?? null;
      const diff = mk !== null && it.score !== null ? it.score - mk : null;
      const big = diff !== null && c && Math.abs(diff) >= c.max * 0.25;
      const pv = session?.parts?.[it.index]?.voice;
      return h('article', 'dz-fa-card',
        h('header', 'dz-fa-card-h', h('span', { class: 'dz-mark-i', text: String(it.index + 1) }), h('h4', { text: `${catOf(it.index)}${c?.label ?? `Component ${it.index + 1}`}` }),
          h('span', 'dz-rp-scores',
            h('span', { class: 'dz-chip', text: `Marker ${mk === null ? '—' : fmtNum(mk)} / ${fmtNum(c?.max ?? 0)}` }),
            h('span', { class: 'dz-chip', 'data-tone': 'ai', text: `AI ${it.score === null ? '—' : fmtNum(it.score)}` }),
            diff !== null ? h('span', { class: 'dz-chip dz-fa-diff', 'data-big': big ? 'true' : undefined, title: 'AI minus marker', text: `Δ ${diff > 0 ? '+' : ''}${fmtNum(diff)}` }) : null),
          it.sentiment ? toneChip(it.sentiment.tone) : null),
        it.asked.length ? h('div', 'dz-rp-qa', h('span', { class: 'dz-rp-l', text: 'Asked' }), h('ul', {}, ...it.asked.map((q) => h('li', { dir: 'auto', text: q })))) : null,
        h('div', 'dz-rp-qa', h('span', { class: 'dz-rp-l', text: 'Answer' }), h('p', { text: it.answer || '—' })),
        it.assessment ? h('div', 'dz-rp-qa', h('span', { class: 'dz-rp-l', text: 'Assessment' }), h('p', { text: it.assessment })) : null,
        it.modelAnswer ? h('div', 'dz-rp-qa dz-rp-model', h('span', { class: 'dz-rp-l', text: 'Model answer' }), h('p', { text: it.modelAnswer })) : null,
        it.sentiment || pv ? h('div', 'dz-fa-card-senti', it.sentiment ? sentimentBlock(it.sentiment, false) : null, pv ? h('p', { class: 'dz-senti-voice mono', text: voiceLine(pv) }) : null) : null);
    });
    const rec = rep.recommendation;
    return [
      head('Full analysis', `Generated ${new Date(rep.at).toLocaleString()} for ${rep.by}. Advisory: the marker's grade stands.`), meta,
      sec('Executive summary', h('p', { class: 'dz-fa-lead', text: rep.summary || '—' })),
      h('section', 'dz-rp-rec dz-fa-grades',
        h('div', 'dz-fa-grade', h('span', { class: 'dz-rp-l', text: membersOf(group).length ? 'Group average of members present (authoritative marks per member below)' : 'Marker grade (authoritative)' }), h('strong', { class: 'num', text: `${fmtNum(total)} / ${fmtNum(max)}` })),
        h('div', 'dz-fa-grade', h('span', { class: 'dz-rp-l', text: 'AI recommendation' }), h('strong', { class: 'num', text: `${rec.total === null ? '—' : fmtNum(rec.total)} / ${fmtNum(max)}` }), rec.band ? h('span', { class: 'dz-rg-band', text: rec.band }) : null),
        rec.rationale ? h('p', { class: 'dz-fa-span', text: rec.rationale }) : null),
      members || null,
      aiUse,
      cats || null,
      timing || rep.timingNote ? sec('Timing', timing, rep.timingNote ? h('p', { class: 'dz-muted', text: rep.timingNote }) : null) : null,
      sec('Components', h('div', 'dz-fa-cards', ...items)),
      sec(SENTI_TITLE, h('div', 'dz-fa-senti', sentimentBlock(rep.sentiment), voiceGrid(rep.voice)), h('p', { class: 'dz-hint', text: SENTI_NOTE })),
      rep.participation?.length ? sec('Participation', list(rep.participation, '')) : null,
      h('div', 'dz-rp-two',
        h('section', 'dz-rp-sec', h('h3', { text: 'Strengths' }), list(rep.strengths, '—')),
        h('section', 'dz-rp-sec', h('h3', { text: 'To improve' }), list(rep.improvements, '—'))),
      sec('Risk flags', rep.risks?.length ? h('ul', 'dz-fa-risks', ...rep.risks.map((x) => h('li', { text: x }))) : h('p', { class: 'dz-muted', text: 'None flagged.' })),
      sec('Recommended grade', h('p', {}, h('strong', { text: `${rec.total === null ? '—' : fmtNum(rec.total)} / ${fmtNum(max)}${rec.band ? ` · ${rec.band}` : ''}. ` }), rec.rationale || ''),
        h('p', { class: 'dz-hint', text: `The marker's grade of ${fmtNum(total)} / ${fmtNum(max)} is the grade of record.` })),
      sec('Suggested follow-up', list(rep.followUp, 'None suggested.')),
      h('p', { class: 'dz-rp-foot dz-hint', text: `AI analysis generated ${new Date(rep.at).toLocaleString()}. Scores, sentiment and voice metrics are advisory and approximate.` }),
    ].filter((x): x is HTMLElement => Boolean(x));
  }

  /* ---------------------------------------------------------------- clips */
  function renderClips() {
    const current = session;
    if (!current) return;
    seen.clips = 'x';
    get('clips-wrap').hidden = !current.clips.length && !retries.length;
    get('clip-count').textContent = String(current.clips.length);
    get('clips').replaceChildren(...current.clips.map((clip, index) => {
      const audio = h('audio', { controls: true, preload: 'none', src: `${groupURL(group)}&clip=${encodeURIComponent(clip.id)}` });
      const li = h('li', 'dz-clip', h('span', { class: 'dz-clip-n mono', text: pad(index + 1) }), h('span', { class: 'dz-clip-t', text: new Date(clip.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) }), audio);
      if (data!.stt) {
        const b = h('button', { class: 'dz-link', text: 'Transcribe' }) as HTMLButtonElement;
        b.onclick = () => run(async () => { b.disabled = true; b.textContent = 'Transcribing…'; try { await transcribeClip(group, clip.id, language.value); b.textContent = 'Added'; } catch (e) { b.disabled = false; b.textContent = 'Transcribe'; throw e; } });
        li.append(b);
      }
      return li;
    }));
  }
  /** clips of side talk in a row; after SIDE_STOP (about a minute) recording stops by itself */
  let sideRun = 0;
  const SIDE_STOP = 3;
  let movedToast = 0;
  async function transcribeClip(n: number, clip: string, lang: string, target = -1, kind: 'q' | 'a' = 'a', who = '', pinned = false) {
    // the target travels with the clip so the server can keep its voice metrics on that component
    const { transcript: answer, offTopic, routed } = await send<{ transcript: string; offTopic?: boolean; routed?: number | null }>({ action: 'transcribe', clip, language: lang.slice(0, 2), ...(target >= 0 ? { index: target, kind, pinned, ...(who ? { member: who } : {}) } : {}) }, n);
    if (n !== group || !root.isConnected) return;
    if (target >= 0) {
      // side talk is kept out of the transcript; a minute of it in a row stops the recording
      sideRun = offTopic ? sideRun + 1 : 0;
      if (offTopic && sideRun >= SIDE_STOP && recording) {
        sideRun = 0;
        stopRecording();
        toast('Recording stopped: about a minute of side talk, nothing about the questions. Press Record or Mic here to continue.', 'info');
      } else if (offTopic) get('speech').textContent = `${speechHint()} · side talk skipped`;
      // the assistant put this clip on another question it clearly answers
      if (!offTopic && typeof routed === 'number' && routed !== target && rubric()[routed] && Date.now() - movedToast > 8000) {
        movedToast = Date.now();
        toast(`That answer was about ${routed + 1}. ${rubric()[routed].label}: added there.`, 'info');
      }
    }
    // a component's answer is merged on the server (with the students' screen recording): just reload it
    if (target >= 0) await loadSession(n); else addAnswer(answer, target, kind);
  }

  /* ------------------------------------------------------------ recording */
  function uploadAudio(draft: AudioDraft) {
    uploads++;
    audioQueue = audioQueue.then(async () => {
      let id: string;
      let speaker: string | null = null;
      try {
        const meta = await clipMeta(draft.blob);
        // paid speech (OpenRouter) takes WAV, not the browser's webm: 16 kHz mono, about 640 KB for a 20 s clip
        const blob = data?.stt && paidOn() ? await toWav(draft.blob).catch(() => draft.blob) : draft.blob;
        ({ id, speaker = null } = await discussionRequest<{ id: string; speaker?: string | null }>(`${groupURL(draft.group)}&audio=${draft.id}${meta.query}`, blob, meta.headers));
      } catch (error) {
        retries.push(draft);
        get('retry-audio').hidden = false;
        if (isAdmin) get('clips-wrap').hidden = false;
        report(error);
        return;
      }
      if (!root.isConnected) return;
      // the voice says another student is answering: select them (individual components, detection on)
      if (speaker && draft.group === group && session?.autoSpeaker !== false && speaker !== member && membersOf(group).includes(speaker)
        && recordTarget >= 0 && isIndividual(recordTarget)) {
        toast(`Voice: ${nameOf(speaker)} is answering. Selected.`, 'info');
        await switchMember(speaker).catch(() => {});
      }
      await loadSession(draft.group);
      if (data!.stt) {
        // at the speech provider's rate limit: wait and try again (the clip is already saved on the server)
        for (let attempt = 0; ; attempt++) {
          try { await transcribeClip(draft.group, id, draft.language, draft.target, draft.kind, draft.selected || draft.member, draft.pinned); break; } catch (error) {
            if ((error as { status?: number })?.status !== 429 || attempt >= 3 || !root.isConnected) { report(error); break; }
            await new Promise((r) => setTimeout(r, 15000 * (attempt + 1)));
          }
        }
      }
    }).catch(report).finally(() => { uploads--; });
  }
  function segment(n: number, lang: string) {
    const mimeType = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find((type) => MediaRecorder.isTypeSupported(type));
    const current = new MediaRecorder(stream!, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 48000 });
    recorder = current;
    const parts: Blob[] = [];
    current.ondataavailable = (event) => { if (event.data.size) parts.push(event.data); };
    // the clip belongs to the component it was recorded for, even if the mic moved while it was being cut
    const clipTarget = recordTarget;
    const clipKind = recordKind;
    const clipMember = clipTarget >= 0 && isIndividual(clipTarget) ? member : '';
    const clipSelected = member;
    const clipPinned = micPinned;
    current.onstop = () => {
      recorder = undefined;
      if (parts.length) uploadAudio({ group: n, blob: new Blob(parts, { type: current.mimeType || parts[0].type }), language: lang, id: crypto.randomUUID(), target: clipTarget, kind: clipKind, member: clipMember, selected: clipSelected, pinned: clipPinned });
      if (recording) {
        try { segment(n, lang); } catch (error) { stopRecording(); report(error); }
      } else closeMic();
    };
    current.onerror = () => { stopRecording(); toast('Recording stopped: the microphone returned an error.', 'error'); };
    current.start();
    audioTimer = window.setTimeout(() => { if (current.state !== 'inactive') current.stop(); }, data!.stt ? 20000 : 120000);
  }
  function setRecordingUI(on: boolean) {
    root.classList.toggle('is-recording', on);
    pushStage();
    recordButton.setAttribute('aria-pressed', String(on));
    get('record-label').textContent = on ? 'Stop' : 'Live transcript';
    get('speech').textContent = on ? speechHint() : get('speech').textContent;
  }
  function speechHint() {
    const c = recordTarget >= 0 ? rubric()[recordTarget] : undefined;
    const where = c ? `Transcribing ${recordTarget + 1}. ${c.label}${micPinned ? ' (pinned: browsing other components does not move it)' : ' (follows the open component; press Mic here to pin)'}` : 'Transcribing into the general transcript';
    return `${where}${data?.stt ? ' · text every ~20 seconds' : ''}`;
  }
  function stopRecording() {
    const was = recording;
    recording = false;
    micPinned = false;
    window.clearTimeout(audioTimer);
    if (meterFrame !== undefined) window.cancelAnimationFrame(meterFrame);
    if (audioContext) void audioContext.close().catch(() => {});
    audioContext = undefined;
    for (const bar of bars) bar.style.removeProperty('--level');
    recognition?.stop();
    recognition = undefined;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    else if (!recorder) closeMic();
    setRecordingUI(false);
    if (was) get('speech').textContent = data?.stt ? 'Stopped. The last clip is being transcribed.' : 'Stopped. Review the answers below.';
    renderMarks();
  }
  function showMeter(source: MediaStream) {
    let analyzer: AnalyserNode | undefined;
    const samples = new Uint8Array(256);
    if (typeof AudioContext !== 'undefined') {
      try {
        audioContext = new AudioContext();
        analyzer = audioContext.createAnalyser();
        analyzer.fftSize = samples.length;
        audioContext.createMediaStreamSource(source).connect(analyzer);
        void audioContext.resume().catch(() => {});
      } catch { analyzer = undefined; }
    }
    recordStarted = performance.now();
    const clock = get('record-time');
    const size = Math.floor(samples.length / bars.length);
    const update = (now: number) => {
      const t = mmss(now - recordStarted);
      if (clock.textContent !== t) clock.textContent = t;
      if (analyzer) {
        analyzer.getByteTimeDomainData(samples);
        bars.forEach((bar, index) => {
          let level = 0;
          for (let k = index * size; k < (index + 1) * size; k++) level = Math.max(level, Math.abs(samples[k] - 128));
          bar.style.setProperty('--level', String(Math.min(1, 0.12 + level / 50)));
        });
      }
      meterFrame = window.requestAnimationFrame(update);
    };
    meterFrame = window.requestAnimationFrame(update);
  }
  async function toggleRecording(target = -1, kind: 'q' | 'a' = 'a') {
    if (target >= 0 && target !== page) goTo(target);
    if (recording) {
      if (target !== recordTarget || kind !== recordKind) { recordTarget = target; recordKind = kind; get('speech').textContent = speechHint(); renderMarks(); return; }
      stopRecording();
      return;
    }
    if (recorder || stream || !session) return;
    recordTarget = target;
    recordKind = kind;
    const n = group;
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw new Error('This browser cannot record audio here. Use a recent Chrome, Edge or Safari over HTTPS.');
    recordButton.disabled = true;
    try {
      try {
        mic = await speechInput();
        stream = mic.stream;
      } catch (error) {
        // say exactly why: the browser's own messages ("Permission denied") don't tell a marker what to do
        const name = (error as DOMException)?.name;
        throw new Error(name === 'NotAllowedError' ? 'The microphone is blocked. Click the lock icon left of the address bar, allow Microphone, then reload the page. On Windows also check Settings → Privacy & security → Microphone.'
          : name === 'NotFoundError' ? 'No microphone was found. Plug one in or choose it in Windows sound settings, then try again.'
          : name === 'NotReadableError' ? 'The microphone is in use by another app (Teams, Zoom…). Close it and try again.'
          : `The microphone could not start (${name || 'unknown error'}).`);
      }
      if (n !== group || !root.isConnected) { stopRecording(); return; }
      recording = true;
      segment(n, language.value);
      showMeter(stream);
      setRecordingUI(true);
      renderMarks();
      if (data!.stt) { get('speech').textContent = speechHint(); return; }
      const w = window as Window & { SpeechRecognition?: new () => Speech; webkitSpeechRecognition?: new () => Speech };
      const SR = w.SpeechRecognition ?? w.webkitSpeechRecognition;
      if (!SR) { get('speech').textContent = `${speechHint()} · no live captions in this browser, type as you go`; return; }
      recognition = new SR();
      recognition.continuous = true;
      recognition.lang = language.value === 'mixed' ? 'ar-EG' : language.value;
      recognition.onresult = (event) => { for (let i = event.resultIndex; i < event.results.length; i++) if (event.results[i].isFinal) addAnswer(event.results[i][0].transcript, recordTarget, recordKind); };
      recognition.onerror = () => { if (recording) get('speech').textContent = 'Live captions stopped · audio still recording'; };
      try { recognition.start(); get('speech').textContent = speechHint(); } catch { get('speech').textContent = `${speechHint()} · live captions unavailable`; }
    } catch (error) {
      stopRecording();
      throw error;
    } finally {
      recordButton.disabled = false;
    }
  }
  /** points the microphone at a component; the clip being recorded is cut so nothing spills into the wrong one */
  function moveMic(target: number, pin: boolean) {
    micPinned = pin;
    if (target === recordTarget) { renderMarks(); return; }
    recordTarget = target;
    recordKind = 'a';
    get('speech').textContent = speechHint();
    if (recorder && recorder.state !== 'inactive') { window.clearTimeout(audioTimer); recorder.stop(); } // onstop starts the next clip
    renderMarks();
    pushStage();
  }
  /** "Mic here": record this component's answer only, whatever page is open; again to follow the page */
  async function pinMic(i: number) {
    if (!recording) { await toggleRecording(i, 'a'); micPinned = true; renderMarks(); return; }
    if (micPinned && recordTarget === i) { micPinned = false; moveMic(page, false); return; }
    moveMic(i, true);
  }
  // one record button: it records into the component that is open (and follows the page); the students' screen
  // records the same answer at the same time and the server keeps the better transcription
  root.querySelector<HTMLButtonElement>('[data-separate-all]')?.addEventListener('click', (e) => run(async () => {
    const b = e.currentTarget as HTMLButtonElement;
    b.disabled = true;
    try {
      const first = data?.config.teams[0]?.number;
      if (!first) return;
      const r = await send<{ assigned: number; sessions: number }>({ action: 'separate', all: true }, first);
      toast(r.assigned ? `${r.assigned} clip${r.assigned === 1 ? '' : 's'} separated by student in ${r.sessions} group${r.sessions === 1 ? '' : 's'}.` : 'Nothing to separate.', r.assigned ? 'ok' : 'info');
      if (group) await loadSession(group);
    } finally { b.disabled = false; }
  }));
  recordButton.addEventListener('click', () => run(async () => { if (recording) stopRecording(); else await toggleRecording(rubric().length ? page : -1, 'a'); }));
  get('retry-audio').addEventListener('click', () => {
    for (const draft of retries.splice(0)) uploadAudio(draft);
    get('retry-audio').hidden = true;
  });

  /* -------------------------------------------------------------- project */
  async function refreshProject(force = false) {
    if (!group || !data) return;
    const source = data.config.source;
    get('project-refresh').hidden = !source;
    if (!source) {
      // no hand-in item (a module whose projects arrive outside the platform): show the files staff uploaded
      const n = group;
      const r = await send<{ uploads: UploadRow[] }>({ action: 'uploads' }, n).catch(() => null);
      if (n !== group) return;
      if (r?.uploads.length) {
        const sec = (title: string, items: string[]) => items.length ? h('div', 'dz-up-sec', h('h4', { text: title }), h('ul', {}, ...items.map((t) => h('li', { text: t })))) : null;
        projectHost.replaceChildren(h('ul', 'dz-up-list', ...r.uploads.map((u) => {
          const a = u.analysis;
          return h('li', 'dz-up',
            h('div', 'dz-up-head', h('strong', { text: u.name }), h('span', { class: 'dz-up-meta', text: `${size(u.size)}${u.files?.length ? ` · ${u.files.length} files` : ''}` }),
              u.url ? h('span', 'dz-row', h('a', { class: 'dz-link', href: u.url, target: '_blank', rel: 'noopener', text: 'Open' })) : null),
            a ? h('div', 'dz-up-body', h('p', { text: a.summary }),
              a.structure ? h('p', {}, h('b', { text: 'Structure: ' }), a.structure) : null,
              a.quality ? h('p', {}, h('b', { text: 'Quality: ' }), a.quality) : null,
              sec('Features', a.features), sec('Signs of AI-generated work', a.aiSignals), sec('Questions to ask', a.questions))
              : h('p', { class: 'dz-hint', text: u.error || 'Not analysed yet: open the Submission tab and choose Analyse again.' }),
            u.files?.length ? h('details', {}, h('summary', { text: `Files in the archive (${u.files.length})` }), archiveList(u.files)) : null);
        })));
        return;
      }
      projectHost.replaceChildren(h('div', 'dz-proj-empty', h('strong', { text: 'No submission linked' }), h('span', { text: isAdmin ? 'Choose the submission to review in Setup.' : 'A discussion admin links the submission in Setup.' }),
        isAdmin ? h('button', { class: 'dz-link', text: 'Open Setup', onclick: () => setView('setup') }) : null));
      return;
    }
    // the Submission tab's uploads are registered as this group's hand-ins (server side) before the panel reads them
    if (!handInsChecked.has(group)) {
      handInsChecked.add(group);
      const r = await send<{ uploads: { handIn?: string }[] }>({ action: 'uploads' }, group).catch(() => null);
      if (r?.uploads.some((u) => u.handIn)) force = true;
    }
    if (!force && projectHost.dataset.shown === `${group}:${source}`) return;
    projectHost.dataset.shown = `${group}:${source}`;
    await project.show(group, force);
  }
  const handInsChecked = new Set<number>();
  get('project-refresh').addEventListener('click', () => run(() => refreshProject(true)));

  /* ------------------------------------------------------------- schedule */
  /** an overflow day added because groups outnumber slots: hidden from students until staff give it a date */
  function draftHeader(list: Slot[]) {
    const from = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(list[0].start));
    const date = h('input', { type: 'date', class: 'input dz-mini-date', 'aria-label': 'Date for this extra day', min: new Date().toISOString().slice(0, 10) }) as HTMLInputElement;
    return h('header', 'dz-day-h dz-day-draft',
      h('div', {}, h('h2', { text: 'Extra day · date to be confirmed' }),
        h('small', { class: 'dz-hint', text: `Added automatically because there are more groups than slots. Students can already book it as "date to be announced"; set the date and their bookings move with it.` })),
      isAdmin ? h('span', 'dz-row', date, h('button', { class: 'btn btn-primary btn-sm', text: 'Set the date', onclick: () => run(async () => {
        if (!date.value) throw new Error('Choose the date first.');
        await adminAction('set-day', { from, to: date.value }, `Extra day set to ${date.value}. Its bookings moved with it.`);
      }) })) : h('span', { class: 'dz-count', text: 'Not published' }));
  }

  /** the day's room: editable by admins (saved when the field loses focus or on Enter), shown to TAs */
  function roomRow(list: Slot[]) {
    const day = cairoDay(list[0].start);
    const room = d0().config.locations?.[day] ?? '';
    if (!isAdmin) return room ? h('p', { class: 'dz-room', text: `📍 ${room}` }) : null;
    const input = h('input', { class: 'input dz-room-in', value: room, maxLength: 120, placeholder: 'Location, e.g. H - Lab 6 (H-012)', 'aria-label': `Location on ${dayOf(list[0].start)}` }) as HTMLInputElement;
    const save = () => run(async () => {
      const next = input.value.trim();
      if (next === (d0().config.locations?.[day] ?? '')) return;
      await adminAction('set-location', { day, location: next }, next ? `Location saved: ${next}.` : 'Location cleared.');
    });
    input.addEventListener('change', save);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } });
    return h('label', 'dz-room', h('span', { class: 'dz-room-k', text: '📍 Location' }), input);
  }
  const d0 = () => data!;

  /* ----------------------------------------------------- schedule management */
  /** where each group's discussion stands (started groups keep their slot) */
  const runStates = (): RunStates => new Map((data?.board ?? []).map((b) => [b.group, { status: b.status, startedAt: b.startedAt, endedAt: b.endedAt, plannedMinutes: b.plannedMinutes }]));
  const isStarted = (g?: number) => started(runStates(), g);
  const isOver = (s: Slot) => Date.parse(slotEnd(s)) <= Date.now();
  /** a datetime-local value for an ISO time */
  const localInput = (isoTime: string) => { const t = new Date(isoTime); return new Date(t.getTime() - t.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
  const hm = (t: number) => timeOf(new Date(t).toISOString());

  /* the form dialog: fields, a live preview, OK */
  const fdialog = get<HTMLDialogElement>('fdialog');
  const fform = get<HTMLFormElement>('fdialog-form');
  function formDialog(title: string, fields: Node[], ok: string, preview?: (f: HTMLFormElement, okBtn: HTMLButtonElement) => void): Promise<HTMLFormElement | null> {
    get('fdialog-title').textContent = title;
    get('fdialog-body').replaceChildren(...fields);
    const okBtn = get<HTMLButtonElement>('fdialog-ok');
    okBtn.textContent = ok;
    okBtn.disabled = false;
    const update = () => preview?.(fform, okBtn);
    fform.oninput = update;
    update();
    fdialog.returnValue = '';
    fdialog.showModal();
    return new Promise((resolve) => fdialog.addEventListener('close', () => resolve(fdialog.returnValue === 'ok' ? fform : null), { once: true }));
  }
  const field = (label: string, input: HTMLElement, hint?: string) => h('label', 'dz-ffield', h('span', { text: label }), input, hint ? h('small', { class: 'dz-hint', text: hint }) : null);
  const inp = (props: Record<string, unknown>) => h('input', { class: 'input', ...props }) as HTMLInputElement;
  const val = (f: HTMLFormElement, name: string) => (f.elements.namedItem(name) as HTMLInputElement | null);

  async function scheduleAction(action: string, fields: object, message: string) {
    await adminAction(action, fields, message);
    void loadLog();
  }

  /* drag and drop */
  type Drag = { kind: 'slot'; id: string; group: number } | { kind: 'group'; group: number };
  let drag: Drag | null = null;
  /** what dropping the dragged item on this slot would do ('' = not allowed) */
  function dropLabel(target: Slot): string {
    if (!drag || isBreak(target) || isOver(target)) return '';
    if (drag.kind === 'slot' && drag.id === target.id) return '';
    if (target.group && isStarted(target.group)) return '';
    if (target.group === drag.group) return '';
    if (target.group) return drag.kind === 'slot' ? `Swap with Group ${target.group}` : `Replace Group ${target.group}`;
    return drag.kind === 'slot' ? 'Move here' : 'Place here';
  }
  async function dropOn(target: Slot, d: Drag) {
    const at = `${shortDay(target.start)} ${timeOf(target.start)}`;
    if (d.kind === 'slot') {
      await scheduleAction('move-group', { slot: d.id, to: target.id }, target.group ? `Swapped Group ${d.group} and Group ${target.group}.` : `Group ${d.group} moved to ${at}.`);
    } else {
      if (target.group && !(await ask(`Replace Group ${target.group}?`, `Group ${d.group} takes ${at}. Group ${target.group} becomes unbooked and needs a new time.`, 'Replace', true))) return;
      await scheduleAction('place-group', { group: d.group, slot: target.id, replace: Boolean(target.group) }, `Group ${d.group} placed at ${at}.`);
    }
  }
  function dropTarget(el: HTMLElement, label: () => string, act: () => Promise<unknown>) {
    el.addEventListener('dragover', (e) => {
      const l = label();
      if (!l) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = 'move';
      el.dataset.drop = l;
    });
    el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget as Node)) delete el.dataset.drop; });
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      delete el.dataset.drop;
      if (label()) run(act);
    });
  }
  function draggable(el: HTMLElement, d: Drag) {
    el.draggable = true;
    el.addEventListener('dragstart', (e) => {
      drag = d;
      e.dataTransfer!.effectAllowed = 'move';
      e.dataTransfer!.setData('text/plain', `Group ${d.group}`);
      root.dataset.dragging = d.kind;
      el.classList.add('dz-dragging');
    });
    el.addEventListener('dragend', () => { drag = null; delete root.dataset.dragging; el.classList.remove('dz-dragging'); root.querySelectorAll<HTMLElement>('[data-drop]').forEach((x) => delete x.dataset.drop); });
  }

  /* dialogs for the day and slot tools */
  async function editDialog(s: Slot) {
    const fields = [
      field('Starts', inp({ type: 'datetime-local', name: 'start', value: localInput(s.start), required: true })),
      field('Length (min)', inp({ type: 'number', name: 'minutes', min: 5, max: 240, value: s.minutes, required: true })),
      ...(isBreak(s) ? [field('Break name', inp({ name: 'label', value: s.label ?? 'Break', maxLength: 60 }))] : []),
      field('Staff note', inp({ name: 'note', value: s.note ?? '', maxLength: 200, placeholder: 'Only staff see this' })),
    ];
    const f = await formDialog(isBreak(s) ? 'Edit break' : s.group ? `Edit Group ${s.group}’s slot` : 'Edit slot', fields, 'Save', (form) => {
      const t = Date.parse(val(form, 'start')!.value);
      const warn = s.group && Number.isFinite(t) && new Date(t).toISOString() !== s.start ? `Group ${s.group} will see that course staff moved their discussion.` : '';
      form.querySelector('[data-fwarn]')?.remove();
      if (warn) get('fdialog-body').append(h('p', { class: 'dz-hint', 'data-fwarn': '', text: warn }));
    });
    if (!f) return;
    await scheduleAction('edit-slot', { slot: s.id, start: new Date(val(f, 'start')!.value).toISOString(), minutes: Number(val(f, 'minutes')!.value), note: val(f, 'note')!.value, ...(isBreak(s) ? { label: val(f, 'label')!.value } : {}) }, 'Slot updated.');
  }
  async function breakDialog(s: Slot) {
    const f = await formDialog('Make this time a break', [
      field('Name', inp({ name: 'label', value: 'Break', maxLength: 60, required: true }), 'e.g. Lunch, Prayer, Discuss Group 12 offline. Students cannot book a break.'),
    ], 'Make break');
    if (f) await scheduleAction('set-break', { slot: s.id, label: val(f, 'label')!.value }, `${timeOf(s.start)} is now a break.`);
  }
  async function insertDialog(day: Slot[], after?: Slot) {
    const gap = usualGap(day);
    const startAt = after ? Date.parse(slotEnd(after)) + gap * 60000 : Math.max(...day.map((s) => Date.parse(slotEnd(s)))) + gap * 60000;
    const f = await formDialog('Insert a slot', [
      field('Starts', inp({ type: 'datetime-local', name: 'start', value: localInput(new Date(startAt).toISOString()), required: true })),
      field('Length (min)', inp({ type: 'number', name: 'minutes', min: 5, max: 240, value: after?.minutes ?? day[0].minutes, required: true })),
      h('label', 'dz-switch', inp({ type: 'checkbox', name: 'push', checked: true, class: '' }), h('span', { text: 'Push the later slots of the day to make room' })),
      field('Break before the next slot (min)', inp({ type: 'number', name: 'gap', min: 0, max: 120, value: gap })),
    ], 'Insert', (form, ok) => {
      const t = Date.parse(val(form, 'start')!.value);
      const m = Number(val(form, 'minutes')!.value);
      const later = day.filter((s) => Date.parse(s.start) >= t && !isStarted(s.group));
      const p = form.querySelector('[data-fprev]') ?? get('fdialog-body').appendChild(h('p', { class: 'dz-fprev', 'data-fprev': '' }));
      ok.disabled = !Number.isFinite(t) || t <= Date.now();
      p.textContent = ok.disabled ? 'Choose a future time.' : val(form, 'push')!.checked && later.length
        ? `${later.length} later slot${later.length > 1 ? 's' : ''} (${later.filter((s) => s.group).length} booked) move ${m + Number(val(form, 'gap')!.value || 0)} min later.`
        : 'Nothing else moves.';
    });
    if (!f) return;
    await scheduleAction('insert-slot', { start: new Date(val(f, 'start')!.value).toISOString(), minutes: Number(val(f, 'minutes')!.value), push: val(f, 'push')!.checked, gap: Number(val(f, 'gap')!.value || 0) }, 'Slot inserted.');
  }
  async function shiftDialog(day: Slot[], from?: Slot) {
    const first = from ?? day.find((s) => !isOver(s) && !isStarted(s.group)) ?? day[0];
    const f = await formDialog('Shift times', [
      field('From', inp({ type: 'datetime-local', name: 'from', value: localInput(first.start), required: true }), 'Every slot of this day starting at or after this time moves.'),
      field('By (min)', inp({ type: 'number', name: 'minutes', min: -600, max: 600, value: 10, required: true }), 'Positive = later (running late), negative = earlier.'),
      h('label', 'dz-switch', inp({ type: 'checkbox', name: 'keep', checked: true, class: '' }), h('span', { text: 'Keep breaks at their time' })),
      field('Reason (kept in the history)', inp({ name: 'reason', maxLength: 200, placeholder: 'e.g. Room was late to open' })),
    ], 'Shift', (form, ok) => {
      const t = Date.parse(val(form, 'from')!.value);
      const m = Number(val(form, 'minutes')!.value);
      const moving = day.filter((s) => Date.parse(s.start) >= t && !isStarted(s.group) && !(val(form, 'keep')!.checked && isBreak(s)));
      const p = form.querySelector('[data-fprev]') ?? get('fdialog-body').appendChild(h('p', { class: 'dz-fprev', 'data-fprev': '' }));
      ok.disabled = !moving.length || !m;
      const last = Math.max(...day.map((s) => Date.parse(slotEnd(s))));
      p.textContent = ok.disabled ? 'Nothing would move.' : `${moving.length} slot${moving.length > 1 ? 's' : ''} (${moving.filter((s) => s.group).length} booked) move ${Math.abs(m)} min ${m > 0 ? 'later' : 'earlier'}. The day ends about ${hm(last + (moving.some((s) => Date.parse(slotEnd(s)) === last) ? m * 60000 : 0))}.`;
    });
    if (!f) return;
    await scheduleAction('shift', { day: cairoDay(day[0].start), from: new Date(val(f, 'from')!.value).toISOString(), minutes: Number(val(f, 'minutes')!.value), keepBreaks: val(f, 'keep')!.checked, reason: val(f, 'reason')!.value }, 'Times shifted.');
  }
  async function compactDialog(day: Slot[]) {
    const dayId = cairoDay(day[0].start);
    const revision = data!.config.revision;
    const freedSel = h('select', { class: 'input', name: 'freed' }, h('option', { value: 'remove', text: 'Remove them: the day ends sooner' }), h('option', { value: 'end', text: 'Keep them open after the last group' }));
    const list = h('ol', 'dz-fmoves');
    const sum = h('p', 'dz-fprev');
    const f = await formDialog(`Compact ${dayOf(day[0].start)}`, [
      h('p', { class: 'dz-hint', text: 'Pulls waiting groups earlier into the free time (open slots and gaps). Breaks and started discussions stay; no group moves later.' }),
      field('Freed slots', freedSel),
      field('Minutes between discussions', inp({ type: 'number', name: 'gap', min: 0, max: 120, value: usualGap(day) })),
      field('Don’t move groups starting within (min)', inp({ type: 'number', name: 'lead', min: 0, max: 600, value: 30 }), 'They may already be on their way. Groups that move see the change on their booking page.'),
      field('Reason (kept in the history)', inp({ name: 'reason', maxLength: 200, placeholder: 'e.g. Two groups withdrew' })),
      sum, list,
    ], 'Apply', (form, ok) => {
      const r = compactDay(data!.config, dayId, runStates(), { freed: (form.elements.namedItem('freed') as HTMLSelectElement).value as 'remove' | 'end', gap: Number(val(form, 'gap')!.value), lead: Number(val(form, 'lead')!.value) });
      const saved = Math.round((r.endBefore - r.endAfter) / 60000);
      ok.disabled = !r.moves.length && !r.removed;
      sum.textContent = ok.disabled ? 'Nothing to compact: there is no free time that a waiting group can use.'
        : `${r.moves.length} group${r.moves.length === 1 ? '' : 's'} move earlier${r.removed ? ` · ${r.removed} open slot${r.removed > 1 ? 's' : ''} removed` : ''} · the day ends ${hm(r.endAfter)}${saved > 0 ? ` instead of ${hm(r.endBefore)} (${saved} min sooner)` : ''}.`;
      list.replaceChildren(...r.moves.map((m) => h('li', {}, h('strong', { text: `Group ${m.group}` }), h('span', { class: 'mono', text: `${timeOf(m.from)} → ${timeOf(m.to)}` }), h('small', { text: `${Math.round((Date.parse(m.from) - Date.parse(m.to)) / 60000)} min earlier` }))));
    });
    if (!f) return;
    await scheduleAction('compact', { day: dayId, revision, freed: (f.elements.namedItem('freed') as HTMLSelectElement).value, gap: Number(val(f, 'gap')!.value), lead: Number(val(f, 'lead')!.value), reason: val(f, 'reason')!.value }, 'Day compacted.');
  }

  /** the slot's menu: every move, also without dragging */
  function slotMenu(s: Slot, day: Slot[], free: number[]) {
    const sel = h('select', { class: 'dz-mini-select dz-slot-menu', 'aria-label': `Actions for ${timeOf(s.start)}${s.group ? `, Group ${s.group}` : ''}` }) as HTMLSelectElement;
    sel.add(new Option(s.group ? `Group ${s.group}` : isBreak(s) ? 'Break' : 'Actions', ''));
    const group = (label: string, options: [string, string][]) => { if (!options.length) return; const og = h('optgroup', { label }) as HTMLOptGroupElement; for (const [t, v] of options) og.append(new Option(t, v)); sel.append(og); };
    const slots = data!.config.slots;
    const locked = isStarted(s.group);
    if (s.group && !locked) {
      group('Swap with', slots.filter((o) => o.group && o.id !== s.id && !isStarted(o.group) && !isOver(o)).map((o) => [`Group ${o.group} · ${shortDay(o.start)} ${timeOf(o.start)}`, `move:${o.id}`]));
      group('Move to open time', slots.filter((o) => !o.group && !isBreak(o) && !isOver(o)).map((o) => [`${shortDay(o.start)} ${timeOf(o.start)} (${o.minutes} min)`, `move:${o.id}`]));
      group('Booking', [['Unbook this group', 'unbook']]);
    }
    if (!s.group && !isBreak(s) && !isOver(s)) group('Give this time to', free.map((g) => [`Group ${g}`, `place:${g}`]));
    group('This time', [
      ...(!s.group && !isBreak(s) ? [['Make it a break…', 'break'] as [string, string]] : []),
      ...(isBreak(s) ? [['Make it bookable again', 'unbreak'] as [string, string]] : []),
      ...(!locked ? [['Edit time, length, note…', 'edit'] as [string, string]] : [['Edit note…', 'edit'] as [string, string]]),
      ['Insert a slot after…', 'insert'], ['Shift from here…', 'shift'],
      ...(!s.group ? [['Remove this slot', 'remove'] as [string, string]] : []),
    ]);
    sel.onchange = () => {
      const v = sel.value;
      sel.value = '';
      run(async () => {
        if (v.startsWith('move:')) { const to = slots.find((o) => o.id === v.slice(5))!; drag = { kind: 'slot', id: s.id, group: s.group! }; try { await dropOn(to, drag); } finally { drag = null; } }
        else if (v.startsWith('place:')) await scheduleAction('place-group', { group: Number(v.slice(6)), slot: s.id }, `Group ${v.slice(6)} placed at ${timeOf(s.start)}.`);
        else if (v === 'unbook') { if (await ask(`Unbook Group ${s.group}?`, 'The slot stays open for another group. Tell the group so they can book again.', 'Unbook', true)) await scheduleAction('unbook', { group: s.group }, `Group ${s.group} unbooked.`); }
        else if (v === 'break') await breakDialog(s);
        else if (v === 'unbreak') await scheduleAction('set-break', { slot: s.id, label: null }, 'The break is a bookable slot again.');
        else if (v === 'edit') await editDialog(s);
        else if (v === 'insert') await insertDialog(day, s);
        else if (v === 'shift') await shiftDialog(day, s);
        else if (v === 'remove') await scheduleAction('remove-slot', { slot: s.id }, 'Slot removed.');
      });
    };
    return sel;
  }

  function renderSchedule() {
    const d = data!;
    const key = JSON.stringify([d.config.slots, d.config.teams, d.config.locations, d.board.map((b) => [b.group, b.status, b.startedAt, b.endedAt, b.plannedMinutes]), d.staff, Math.floor(Date.now() / 60000)]);
    if (key === seen.schedule) return;
    seen.schedule = key;
    const slots = d.config.slots;
    const bookable = slots.filter((s) => !isBreak(s));
    const booked = slots.filter((s) => s.group).length;
    const open = bookable.filter((s) => !s.group && !isOver(s)).length;
    const breaks = slots.length - bookable.length;
    const free = d.config.teams.filter((t) => !slotOf(t.number)).map((t) => t.number);
    get('schedule-summary').textContent = slots.length
      ? `${bookable.length} slots · ${booked} booked · ${open} open${breaks ? ` · ${breaks} break${breaks > 1 ? 's' : ''}` : ''}${free.length ? ` · ${free.length} group${free.length > 1 ? 's' : ''} not booked yet` : ''}`
      : 'No slots yet. Add a series of slots, then share the booking link with group leaders.';
    renderTray(free);
    renderFree();
    const days = new Map<string, Slot[]>();
    for (const s of slots) days.set(dayKey(s.start), [...(days.get(dayKey(s.start)) ?? []), s]);
    const box = get('schedule');
    if (!slots.length) {
      box.replaceChildren(h('div', 'dz-blank', h('div', { class: 'dz-blank-ic', 'aria-hidden': 'true' }), h('strong', { text: 'Nothing scheduled' }), h('span', { text: isAdmin ? 'Use “Add a series of slots” above to publish times.' : 'A discussion admin publishes the booking times.' })));
      return;
    }
    box.replaceChildren(...[...days].map(([, list]) => {
      const past = Date.parse(slotEnd(list[list.length - 1])) < Date.now();
      const first = Math.min(...list.map((s) => Date.parse(s.start)));
      const last = Math.max(...list.map((s) => Date.parse(slotEnd(s))));
      const dayOpen = list.filter((s) => !s.group && !isBreak(s) && !isOver(s)).length;
      const stats = h('span', { class: 'dz-day-stats mono', text: `${hm(first)} → ${hm(last)} · ${list.filter((s) => s.group).length}/${list.filter((s) => !isBreak(s)).length} booked${dayOpen ? ` · ${dayOpen} open` : ''}${list.some(isBreak) ? ` · ${list.filter(isBreak).length} break` : ''}` });
      const tools = isAdmin && !past ? h('span', 'dz-day-tools',
        h('button', { class: 'btn btn-ghost btn-sm', text: 'Compact', title: 'Pull groups earlier into free time so the day ends sooner', onclick: () => run(() => compactDialog(list)) }),
        h('button', { class: 'btn btn-ghost btn-sm', text: 'Shift…', title: 'Move the rest of the day earlier or later', onclick: () => run(() => shiftDialog(list)) }),
        h('button', { class: 'btn btn-ghost btn-sm', text: '+ Slot', title: 'Insert a slot', onclick: () => run(() => insertDialog(list)) })) : null;
      return h('section', { class: 'dz-day', 'data-past': String(past), 'data-key': dayKey(list[0].start) },
        list[0].draft ? draftHeader(list) : h('header', 'dz-day-h', h('h2', { text: dayOf(list[0].start) }), stats, h('span', 'dz-grow'), tools),
        roomRow(list),
        h('ol', 'dz-slots', ...list.map((s) => slotRow(s, list, free))));
    }));
  }

  function slotRow(s: Slot, day: Slot[], free: number[]) {
    const now = Date.now();
    const state = isOver(s) ? 'past' : Date.parse(s.start) <= now ? 'now' : 'future';
    const phase = s.group ? phaseOf(s.group) : null;
    const actions: Node[] = [];
    if (s.group) actions.push(h('button', { class: 'btn btn-ghost btn-sm', text: phase === 'live' ? 'Join' : 'Open', onclick: () => run(() => selectGroup(s.group!)) }));
    if (isAdmin) actions.push(slotMenu(s, day, free));
    const brk = isBreak(s);
    const li = h('li', { class: 'dz-slot', 'data-key': `${s.id}:${s.group ?? ''}`, 'data-state': state, 'data-booked': String(Boolean(s.group)), 'data-phase': phase ?? undefined, 'data-break': brk ? 'true' : undefined },
      h('span', { class: 'dz-slot-t mono' }, h('strong', { text: timeOf(s.start) }), h('small', { text: `${s.minutes} min` })),
      h('span', { class: 'dz-slot-rail', 'aria-hidden': 'true' }),
      h('span', 'dz-slot-m', brk
        ? h('span', {}, h('strong', { class: 'dz-break-l', text: s.label || 'Break' }), h('span', { class: 'dz-chip', text: 'Not bookable' }))
        : s.group
          ? h('span', {}, isAdmin && !isStarted(s.group) ? h('span', { class: 'dz-grip', 'aria-hidden': 'true', text: '⋮⋮' }) : null, h('strong', { text: `Group ${s.group}` }), phase === 'live' ? h('span', { class: 'dz-live', text: 'Live' }) : phase === 'finished' ? h('span', { class: 'dz-chip', 'data-tone': 'done', text: 'Done' }) : null,
            s.moved ? h('span', { class: 'dz-chip dz-moved', title: `Moved by staff ${new Date(s.moved.at).toLocaleString()}`, text: `moved from ${shortDay(s.moved.from) === shortDay(s.start) ? '' : `${shortDay(s.moved.from)} `}${timeOf(s.moved.from)}` }) : null)
          : h('span', { class: 'dz-slot-open', text: state === 'past' ? 'Not used' : 'Open' }),
        s.group && timingText(s.group) ? h('small', { class: 'dz-slot-delay', text: timingText(s.group) }) : null,
        isAdmin && s.group && taOf(s.group) ? h('small', { text: `TA ${tasText(s.group)}` }) : null,
        isAdmin && s.group && leaderOf(s.group) ? h('small', { text: `Leader ${leaderOf(s.group)}` }) : null,
        s.note ? h('small', { class: 'dz-slot-note', text: `✎ ${s.note}` }) : null),
      h('span', 'dz-slot-a', ...actions));
    if (isAdmin) {
      if (s.group && !isStarted(s.group)) draggable(li, { kind: 'slot', id: s.id, group: s.group });
      dropTarget(li, () => dropLabel(s), () => dropOn(s, drag!));
    }
    return li;
  }

  /* unbooked groups: drag them onto a time; drop a booked group here to unbook it */
  let trayReady = false;
  function renderTray(free: number[]) {
    const tray = $('[data-tray]');
    if (!tray) return;
    get('tray-count').textContent = String(free.length);
    get('tray-list').replaceChildren(...(free.length ? free.map((g) => {
      const chip = h('span', { class: 'dz-tray-chip', 'data-key': String(g), tabindex: '0', title: 'Drag onto a time' }, h('span', { class: 'dz-grip', 'aria-hidden': 'true', text: '⋮⋮' }), `Group ${g}`);
      draggable(chip, { kind: 'group', group: g });
      return chip;
    }) : [h('span', { class: 'dz-hint', text: 'Every group has a time.' })]));
    if (trayReady) return;
    trayReady = true;
    dropTarget(tray, () => drag?.kind === 'slot' ? `Unbook Group ${drag.group}` : '', async () => {
      const g = drag!.group;
      if (await ask(`Unbook Group ${g}?`, 'The slot stays open for another group. Tell the group so they can book again.', 'Unbook', true)) await scheduleAction('unbook', { group: g }, `Group ${g} unbooked.`);
    });
  }

  /* free time: open slots and gaps, with what can be done with each */
  const FREE_FIRST = 40, LOG_FIRST = 80, MOVES_FIRST = 12; // so many lines at first, the rest after "Show all"
  let freeWhole = false, logWhole = false;
  const movesWhole = new Set<string>(); // the changes whose moves are all shown
  function renderFree() {
    const list = $('[data-free]');
    if (!list) return;
    const every = freeTimes(data!.config);
    const items = freeWhole ? every : every.slice(0, FREE_FIRST);
    get('free-count').textContent = String(every.length);
    const free = data!.config.teams.filter((t) => !slotOf(t.number)).map((t) => t.number);
    // per day: how much sooner the day could end
    const days = [...new Set(every.map((i) => i.day))];
    get('free-days').replaceChildren(...days.map((day) => {
      const daySlots = data!.config.slots.filter((s) => cairoDay(s.start) === day);
      const r = compactDay(data!.config, day, runStates());
      const saved = Math.round((r.endBefore - r.endAfter) / 60000);
      if (saved <= 0 && !r.moves.length) return null;
      return h('button', { class: 'dz-free-day', 'data-key': day, onclick: () => run(() => compactDialog(daySlots)) },
        h('strong', { text: shortDay(daySlots[0].start) }), h('span', { text: saved > 0 ? `could end ${saved} min sooner (${hm(r.endAfter)})` : `${r.moves.length} group${r.moves.length > 1 ? 's' : ''} could start earlier` }), h('span', { class: 'dz-link', text: 'Compact →' }));
    }).filter(Boolean) as Node[]);
    list.replaceChildren(...(items.length ? items.map((f) => {
      const slot = f.slot ? data!.config.slots.find((s) => s.id === f.slot) : undefined;
      const when = `${shortDay(f.start)} · ${timeOf(f.start)}–${hm(Date.parse(f.start) + f.minutes * 60000)}`;
      const acts: Node[] = [];
      if (slot) {
        acts.push(h('button', { class: 'dz-link', text: 'Break', onclick: () => run(() => breakDialog(slot)) }));
        if (free.length) {
          const sel = h('select', { class: 'dz-mini-select', 'aria-label': `Give ${when} to a group` }) as HTMLSelectElement;
          sel.add(new Option('Give to…', ''));
          for (const g of free) sel.add(new Option(`Group ${g}`, String(g)));
          sel.onchange = () => run(() => scheduleAction('place-group', { group: Number(sel.value), slot: slot.id }, `Group ${sel.value} placed at ${timeOf(slot.start)}.`));
          acts.push(sel);
        }
      } else {
        const daySlots = data!.config.slots.filter((s) => cairoDay(s.start) === f.day);
        acts.push(h('button', { class: 'dz-link', text: 'Add slot', onclick: () => run(() => insertDialog(daySlots, [...daySlots].reverse().find((s) => Date.parse(slotEnd(s)) <= Date.parse(f.start) + 60000))) }));
      }
      const li = h('li', { class: 'dz-free-i', 'data-key': f.slot ?? f.start, 'data-kind': f.kind }, h('span', {}, h('strong', { class: 'mono', text: when }), h('small', { text: f.kind === 'open' ? `Open slot · ${f.minutes} min` : `Gap · ${f.minutes} min with no slot` })), h('span', 'dz-row', ...acts));
      if (slot) dropTarget(li, () => dropLabel(slot), () => dropOn(slot, drag!));
      return li;
    }) : [h('li', { class: 'dz-hint', text: 'No free time left: every upcoming slot is booked.' })]),
    ...(every.length > items.length ? [h('li', { 'data-key': 'all' }, restButton(`Show all ${every.length}`, 'btn btn-ghost btn-sm', list, items.length, () => { freeWhole = true; renderFree(); }))] : []));
  }

  /* history: every schedule change, who made it, and undo */
  type LogRow = LogEntry & { undoable: boolean };
  let log: LogRow[] = [];
  let logLoaded = 0;
  const ACTIONS: Record<string, string> = {
    'move-group': 'Moved', 'place-group': 'Placed', unbook: 'Unbooked', 'set-break': 'Break', 'edit-slot': 'Edited slot', 'insert-slot': 'Inserted slot',
    shift: 'Shifted times', compact: 'Compacted day', undo: 'Undo', 'assign-slot': 'Assigned', 'clear-booking': 'Cleared booking', 'add-slot': 'Added slot',
    'add-series': 'Added slots', 'remove-slot': 'Removed slot', 'set-day': 'Set extra day', 'student-book': 'Student booked', 'student-cancel': 'Student cancelled',
  };
  async function loadLog() {
    const res = await discussionRequest<{ entries: LogRow[] }>(`${endpoint}&schedule-log`);
    log = res.entries;
    logLoaded = Date.now();
    calmly(get('log'), renderLog);
  }
  function renderLog() {
    const q = get<HTMLInputElement>('log-filter').value.trim().replace(/^(?:group|g)\s*/i, '');
    const every = log.filter((e) => !q || e.moves.some((m) => String(m.group) === q));
    const rows = logWhole ? every : every.slice(0, LOG_FIRST);
    const by = (who: string) => who.startsWith('student ') ? who : staffName(who);
    const move = (m: LogMove) => m.from && m.to ? `${shortDay(m.from) === shortDay(m.to) ? timeOf(m.from) : `${shortDay(m.from)} ${timeOf(m.from)}`} → ${shortDay(m.from) === shortDay(m.to) ? '' : `${shortDay(m.to)} `}${timeOf(m.to)}`
      : m.to ? `booked ${shortDay(m.to)} ${timeOf(m.to)}` : `unbooked (was ${shortDay(m.from!)} ${timeOf(m.from!)})`;
    get('log').replaceChildren(...(rows.length ? rows.map((e) => {
      const c = e.counts;
      const extra = [c.added ? `+${c.added} slot${c.added > 1 ? 's' : ''}` : '', c.removed ? `−${c.removed} slot${c.removed > 1 ? 's' : ''}` : '', c.breaks ? `${c.breaks} break` : '', c.edited && !e.moves.length ? `${c.edited} edited` : ''].filter(Boolean).join(' · ');
      const moves = movesWhole.has(e.id) ? e.moves : e.moves.slice(0, MOVES_FIRST);
      const moveList = h('ul', 'dz-log-moves', ...moves.map((m) => h('li', {}, h('b', { text: `G${m.group}` }), h('span', { class: 'mono', text: move(m) }))));
      if (e.moves.length > moves.length) moveList.append(h('li', {}, restButton(`Show all ${e.moves.length} groups`, 'dz-link', moveList, moves.length, () => { moveList.replaceChildren(...e.moves.map((m) => h('li', {}, h('b', { text: `G${m.group}` }), h('span', { class: 'mono', text: move(m) })))); movesWhole.add(e.id); })));
      return h('li', { class: 'dz-log-i', 'data-key': e.id, 'data-undone': e.undone ? 'true' : undefined },
        h('div', 'dz-log-h', h('strong', { text: ACTIONS[e.action] ?? e.action }), h('time', { class: 'dz-hint', datetime: e.at, title: new Date(e.at).toLocaleString(), text: relative(e.at) }),
          isAdmin && e.undoable ? h('button', { class: 'dz-link', text: 'Undo', onclick: () => run(async () => {
            if (!(await ask('Undo this change?', `${ACTIONS[e.action] ?? e.action}${e.moves.length ? `: ${e.moves.map((m) => `Group ${m.group}`).join(', ')}` : ''} goes back to how it was.`, 'Undo'))) return;
            await scheduleAction('undo', { entry: e.id }, 'Change undone.');
          }) }) : null),
        e.moves.length ? moveList : null,
        extra ? h('small', { class: 'dz-hint', text: extra }) : null,
        e.note ? h('small', { class: 'dz-log-note', text: `“${e.note}”` }) : null,
        h('small', { class: 'dz-hint', text: `${by(e.by)}${e.undone ? ` · undone by ${staffName(e.undone.by)}` : ''}` }));
    }) : [h('li', { class: 'dz-hint', text: log.length ? 'No change for that group.' : 'No changes yet. Moves, swaps, breaks and bookings appear here.' })]),
    ...(every.length > rows.length ? [h('li', { 'data-key': 'all' }, restButton(`Show all ${every.length} changes`, 'btn btn-ghost btn-sm', get('log'), rows.length, () => { logWhole = true; renderLog(); }))] : []));
  }
  get('log-filter').addEventListener('input', renderLog);
  get('log-refresh').addEventListener('click', () => run(loadLog));
  /** the history follows other staff's changes while the schedule is open */
  window.setInterval(() => { if (view === 'schedule' && Date.now() - logLoaded > 20000 && document.visibilityState === 'visible') void loadLog().catch(() => {}); }, 5000);

  get('copy-booking').addEventListener('click', () => run(async () => {
    await navigator.clipboard.writeText(bookingURL);
    toast('Booking link copied. Share it with group leaders.', 'ok');
  }));

  const seriesForm = $<HTMLFormElement>('[data-series-form]');
  if (seriesForm) {
    const preview = () => {
      const f = new FormData(seriesForm);
      const start = Date.parse(String(f.get('start')));
      const count = Number(f.get('count')), minutes = Number(f.get('minutes')), gap = Number(f.get('gap'));
      if (!Number.isFinite(start) || !count || !minutes) { get('series-preview').textContent = 'Times are in your local time zone.'; return; }
      const last = start + (count - 1) * (minutes + gap) * 60000;
      get('series-preview').textContent = `Creates ${count} slot${count > 1 ? 's' : ''} on ${new Date(start).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })}: ${timeOf(new Date(start).toISOString())} → ends ${timeOf(new Date(last + minutes * 60000).toISOString())} (your local time).`;
    };
    seriesForm.addEventListener('input', preview);
    seriesForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const f = new FormData(seriesForm);
      run(async () => {
        const count = Number(f.get('count'));
        await adminAction('add-series', { start: new Date(String(f.get('start'))).toISOString(), count, minutes: Number(f.get('minutes')), gap: Number(f.get('gap')) }, `${count} slot${count > 1 ? 's' : ''} added.`);
        const last = new Date(Date.parse(String(f.get('start'))) + count * (Number(f.get('minutes')) + Number(f.get('gap'))) * 60000);
        const local = new Date(last.getTime() - last.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
        (seriesForm.elements.namedItem('start') as HTMLInputElement).value = local;
        preview();
      });
    });
  }

  /* ---------------------------------------------------------------- setup */
  async function adminAction(action: string, fields: object = {}, message = 'Saved.') {
    const { config } = await send<{ config: Config }>({ action, ...fields });
    if (data && config.revision >= data.config.revision) data.config = config;
    seen.board = seen.schedule = seen.ready = '';
    seen.setup = -1;
    if (action === 'rubric') { rubricDirty = false; loadRubric(); }
    renderAll();
    if (session) renderMarks();
    toast(message, 'ok');
  }

  /** marks are saved against the scheme: its components then keep label, order and maximum */
  const anyScored = () => Boolean(data?.board.some((b) => b.count > 0));
  function categoryList() {
    let list = root.querySelector<HTMLDataListElement>('#dz-categories');
    if (!list) { list = h('datalist', { id: 'dz-categories' }) as HTMLDataListElement; root.append(list); }
    const names = new Set([...root.querySelectorAll<HTMLInputElement>('[data-rubric] [data-category]')].map((i) => i.value.trim()).filter(Boolean));
    for (const c of data?.config.rubric ?? []) if (c.group) names.add(c.group);
    list.replaceChildren(...[...names].map((n) => h('option', { value: n })));
  }
  /** A text box as tall as its text, also in browsers that cannot do that by themselves (`field-sizing`). */
  function growing(box: HTMLTextAreaElement) {
    if (CSS.supports('field-sizing', 'content')) return box;
    let width = 0;
    const fit = () => { box.style.height = 'auto'; box.style.height = `${box.scrollHeight + 2}px`; };
    box.addEventListener('input', fit);
    new ResizeObserver(() => { if (box.clientWidth && box.clientWidth !== width) { width = box.clientWidth; fit(); } }).observe(box);
    return box;
  }
  function rubricRow(c: Criterion = { label: '', max: 0, guidance: '' }, saved = false) {
    const existing = saved && anyScored();
    const category = h('input', { class: 'input', value: c.group ?? '', maxLength: 80, list: 'dz-categories', 'data-category': '', 'aria-label': 'Category', placeholder: 'e.g. Demo presentation', onchange: categoryList });
    const label = growing(h('textarea', { class: 'input', 'data-label': '', value: c.label, required: true, maxLength: 160, rows: 1, readOnly: existing, 'aria-label': 'Component', placeholder: 'e.g. Code walkthrough', onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') e.preventDefault(); } }));
    const max = h('input', { class: 'input num', 'data-max': '', type: 'number', min: '0.01', max: '1000', step: 'any', value: c.max ? String(c.max) : '', readOnly: existing, required: true, 'aria-label': 'Maximum marks', placeholder: '10' });
    const guidance = growing(h('textarea', { class: 'input', 'data-guidance': '', value: c.guidance, maxLength: 2000, rows: 1, 'aria-label': 'Guidance for markers', placeholder: 'Guidance for markers: what a full mark looks like' }));
    const scope = h('select', { class: 'input dz-scope-sel', 'data-scope': '', 'aria-label': 'Scope: one mark for the group, or one per member' }, h('option', { value: 'group', text: 'Group' }), h('option', { value: 'individual', text: 'Individual' })) as HTMLSelectElement;
    scope.value = c.label ? scopeOf(c) : 'group';
    const row = h('div', { class: 'dz-rubric-row', 'data-existing': String(existing) }, category, label, max, scope, guidance,
      existing ? h('span', { class: 'dz-lock', role: 'img', title: 'Saved: marks are stored against this component', 'aria-label': 'Saved component', text: '🔒' })
        : h('button', { class: 'dz-icon dz-icon-sm', 'aria-label': 'Remove component', title: 'Remove', text: '×', onclick: () => { row.remove(); rubricDirty = true; updateRubricTotal(); } }));
    return row;
  }
  function updateRubricTotal() {
    const box = $('[data-rubric]');
    if (!box) return;
    const sum = [...box.querySelectorAll<HTMLInputElement>('input[type=number]')].reduce((s, i) => s + (i.valueAsNumber || 0), 0);
    const cats = new Map<string, number>();
    box.querySelectorAll<HTMLElement>('.dz-rubric-row').forEach((row) => {
      const name = row.querySelector<HTMLInputElement>('[data-category]')?.value.trim();
      if (name) cats.set(name, (cats.get(name) ?? 0) + (row.querySelector<HTMLInputElement>('[data-max]')?.valueAsNumber || 0));
    });
    const note = get('step-note="rubric"');
    note.textContent = box.children.length ? `${cats.size ? `${cats.size} categories (${[...cats].map(([k, v]) => `${k} ${fmtNum(v)}`).join(' · ')}) · ` : ''}${box.children.length} components · ${fmtNum(sum)} marks${rubricDirty ? ' · unsaved changes' : ''}` : 'Not set yet';
  }
  function loadRubric() {
    if (!data) return;
    rubricRevision = data.config.rubricRevision ?? 0;
    const box = get('rubric');
    box.replaceChildren(...data.config.rubric.map((c) => rubricRow(c, true)));
    if (!data.config.rubric.length) box.append(rubricRow());
    categoryList();
    updateRubricTotal();
  }

  function renderSetup() {
    const d = data!;
    if (rubricRevision < 0 || (!rubricDirty && rubricRevision !== (d.config.rubricRevision ?? 0))) loadRubric();
    if (seen.setup === d.config.revision) return;
    seen.setup = d.config.revision;
    const ready = readiness();
    for (const k of ['rubric', 'teams', 'source']) $(`[data-step="${k}"]`)?.setAttribute('data-done', String(ready.find((r) => r.key === k)?.ok));
    updateRubricTotal();
    const noLeader = d.config.teams.filter((t) => !t.leader).length;
    get('step-note="teams"').textContent = d.config.teams.length ? `${d.config.teams.length} groups${noLeader ? ` · ${noLeader} need a leader` : ''}` : 'No groups yet';
    get('step-note="source"').textContent = d.config.source ? (d.files.find((f) => f.id === d.config.source)?.title ?? 'Linked') : 'Not linked yet';
    const source = get<HTMLSelectElement>('source');
    if (!source.dataset.changed) {
      source.replaceChildren(new Option(d.files.length ? 'Choose a submission item' : 'No submission items in this course', ''), ...d.files.map((f) => new Option(f.title, f.id)));
      source.value = d.config.source;
    }
    const pf = get<HTMLFormElement>('policy-form');
    if (!pf.dataset.changed) {
      const p = policy();
      for (const k of ['threshold', 'step', 'perStep', 'cap'] as const) (pf.elements.namedItem(k) as HTMLInputElement).value = String(p[k]);
      policyPreview();
    }
    const table = get<HTMLTableElement>('teams');
    renderDistribute(table);
    const cap = table.querySelector('caption');
    if (!d.config.teams.length) { table.replaceChildren(...(cap ? [cap] : [])); return; }
    table.replaceChildren(...(cap ? [cap] : []),
      // the roles keep it a table for screen readers when it is drawn as blocks (discussion.css)
      h('thead', { role: 'rowgroup' }, h('tr', { role: 'row' }, ...['Group', 'Leader ID', 'TAs (1st + 2nd)', 'Booking', 'Status', 'Remove'].map((t, i) => h('th', { scope: 'col', role: 'columnheader' }, i === 5 ? h('span', { class: 'sr-only', text: t }) : t)))),
      h('tbody', { role: 'rowgroup' }, ...d.config.teams.map((t) => {
        const slot = slotOf(t.number);
        const leader = h('input', { class: 'dz-cell-input mono', value: t.leader, placeholder: 'Add leader ID', maxLength: 20, 'aria-label': `Leader ID for group ${t.number}`, 'data-invalid': t.leader ? undefined : 'true' }) as HTMLInputElement;
        leader.addEventListener('change', () => run(async () => {
          const v = leader.value.trim().toUpperCase();
          if (v === t.leader) return;
          await adminAction('team', { group: t.number, leader: v }, `Group ${t.number}’s leader saved.`);
        }));
        const taSel = h('select', { class: 'dz-mini-select', 'aria-label': `Assigned TA for group ${t.number}` }) as HTMLSelectElement;
        taSel.add(new Option('—', ''));
        for (const s of d.staff) taSel.add(new Option(s.name || s.email, s.email));
        if (t.ta && !d.staff.some((s) => s.email === t.ta)) taSel.add(new Option(t.ta, t.ta));
        taSel.value = t.ta ?? '';
        taSel.addEventListener('change', () => run(() => adminAction('assign-ta', { groups: [t.number], ta: taSel.value }, taSel.value ? `Group ${t.number} assigned to ${staffName(taSel.value)}.` : `Group ${t.number} unassigned.`)));
        // the second TA on the same discussion (final discussions have two)
        const ta2Sel = h('select', { class: 'dz-mini-select', 'aria-label': `Second TA for group ${t.number}`, title: 'Second TA (optional)' }) as HTMLSelectElement;
        ta2Sel.add(new Option('+ 2nd TA', ''));
        for (const s of d.staff) ta2Sel.add(new Option(s.name || s.email, s.email));
        if (t.ta2 && !d.staff.some((s) => s.email === t.ta2)) ta2Sel.add(new Option(t.ta2, t.ta2));
        ta2Sel.value = t.ta2 ?? '';
        ta2Sel.addEventListener('change', () => run(() => adminAction('assign-ta', { groups: [t.number], ta: ta2Sel.value, which: 2 }, ta2Sel.value ? `${staffName(ta2Sel.value)} is the second TA of group ${t.number}.` : `Second TA removed from group ${t.number}.`)));
        const phase = phaseOf(t.number);
        return h('tr', { role: 'row' },
          h('td', { role: 'cell' }, h('strong', { text: `Group ${t.number}` })),
          h('td', { role: 'cell' }, leader),
          h('td', { role: 'cell' }, h('div', 'dz-ta-pair', taSel, ta2Sel)),
          h('td', { role: 'cell', class: 'dz-muted', text: slot ? `${shortDay(slot.start)} · ${timeOf(slot.start)}` : '—' }),
          h('td', { role: 'cell' }, h('span', { class: 'dz-chip', 'data-tone': phase === 'live' ? 'live' : phase === 'finished' ? 'done' : undefined, text: phase === 'waiting' ? 'Waiting' : phase === 'live' ? 'Live' : 'Done' })),
          h('td', { role: 'cell', class: 'dz-td-a' }, h('button', { class: 'dz-icon dz-icon-sm', 'aria-label': `Remove group ${t.number}`, title: 'Remove group', text: '×', onclick: () => run(async () => {
            if (await ask(`Remove Group ${t.number}?`, 'The group leaves the list. Groups with a booking or a discussion record cannot be removed.', 'Remove group', true)) await adminAction('remove-team', { group: t.number }, `Group ${t.number} removed.`);
          }) })));
      })));
  }

  function renderDistribute(table: HTMLElement) {
    const d = data!;
    const wrap = table.closest('.dz-table-wrap') ?? table;
    let row = root.querySelector<HTMLElement>('.dz-distribute');
    if (!row) {
      row = h('div', 'dz-row dz-distribute',
        h('button', { class: 'btn btn-ghost btn-sm', 'data-distribute-btn': '', text: 'Distribute unassigned groups evenly', onclick: () => run(() => adminAction('distribute', {}, 'Groups distributed among TAs.')) }),
        h('span', { class: 'dz-hint', 'data-distribute-hint': '' }));
      wrap.before(row);
    }
    const unassigned = d.config.teams.filter((t) => !t.ta).length;
    row.querySelector<HTMLButtonElement>('[data-distribute-btn]')!.disabled = !d.staff.length || !unassigned;
    row.querySelector('[data-distribute-hint]')!.textContent = d.staff.length
      ? `${d.staff.map((s) => `${(s.name || s.email).split(/\s+/)[0]} ${d.config.teams.filter((t) => tasOf(t).includes(s.email)).length}`).join(' · ')}${unassigned ? ` · ${unassigned} unassigned` : ''}`
      : 'No TAs on this course yet.';
  }

  function policyForm() {
    const pf = get<HTMLFormElement>('policy-form');
    const v = (k: string) => (pf.elements.namedItem(k) as HTMLInputElement).valueAsNumber;
    return { threshold: v('threshold'), step: v('step'), perStep: v('perStep'), cap: v('cap') };
  }
  function policyPreview() {
    const p = policyForm();
    const ok = Object.values(p).every(Number.isFinite) && p.step > 0;
    get('policy-preview').textContent = ok ? `Examples: ${[p.threshold + 1, p.threshold + p.step + 1, 75, 100].filter((x) => x <= 100).map((x) => `${fmtNum(x)}% → −${fmtNum(aiDeduction(x, p))}`).join(' · ')}. Not being able to explain AI-generated code costs ${fmtNum(policyOf(data?.config).explain ?? 2)} more.` : '';
  }

  if (isAdmin) {
    const pf = get<HTMLFormElement>('policy-form');
    pf.addEventListener('input', () => { pf.dataset.changed = 'true'; policyPreview(); });
    pf.addEventListener('submit', (e) => {
      e.preventDefault();
      run(async () => { await adminAction('ai-policy', { policy: policyForm() }, 'AI usage policy saved.'); delete pf.dataset.changed; renderMarks(); });
    });
    const source = get<HTMLSelectElement>('source');
    source.addEventListener('change', () => { source.dataset.changed = 'true'; });
    get<HTMLFormElement>('source-form').addEventListener('submit', (e) => {
      e.preventDefault();
      run(async () => { await adminAction('source', { source: source.value }, 'Submission linked.'); delete source.dataset.changed; projectHost.dataset.shown = ''; });
    });
    get('import-teams').addEventListener('click', () => run(() => adminAction('import-teams', {}, 'Numbered groups added. Add their leader IDs below.')));
    const teamsForm = get<HTMLFormElement>('teams-form');
    const rowsField = teamsForm.elements.namedItem('rows') as HTMLTextAreaElement;
    rowsField.addEventListener('input', () => {
      const { rows, errors } = parseTeams(rowsField.value);
      get('teams-preview').textContent = rowsField.value.trim() ? `${rows.length} group${rows.length === 1 ? '' : 's'} ready${errors.length ? ` · not understood: ${errors.slice(0, 3).join(', ')}${errors.length > 3 ? '…' : ''}` : ''}` : '';
      get('teams-preview').dataset.tone = errors.length ? 'error' : '';
    });
    teamsForm.addEventListener('submit', (e) => {
      e.preventDefault();
      run(async () => {
        const { rows, errors } = parseTeams(rowsField.value);
        if (errors.length) throw new Error(`Fix these lines first: ${errors.slice(0, 3).join(', ')}`);
        await adminAction('teams', { teams: rows.map((r) => ({ group: r.number, leader: r.leader })) }, `${rows.length} group${rows.length === 1 ? '' : 's'} saved.`);
        rowsField.value = '';
        get('teams-preview').textContent = '';
      });
    });
    const rubricForm = get<HTMLFormElement>('rubric-form');
    rubricForm.addEventListener('input', () => { rubricDirty = true; updateRubricTotal(); });
    rubricForm.addEventListener('submit', (e) => {
      e.preventDefault();
      run(async () => {
        const rows = [...get('rubric').children].map((row) => {
          const v = (k: string) => row.querySelector<HTMLInputElement>(`[data-${k}]`)!;
          return { group: v('category').value.trim(), label: v('label').value.replace(/\s*\n\s*/g, ' '), max: v('max').valueAsNumber, scope: v('scope').value, guidance: v('guidance').value };
        });
        await adminAction('rubric', { rubric: rows, revision: rubricRevision }, 'Marking scheme saved.');
      });
    });
    get('add-component').addEventListener('click', () => { const r = rubricRow(); get('rubric').append(r); rubricDirty = true; updateRubricTotal(); r.querySelector('input')?.focus(); });
    get('reload-rubric').addEventListener('click', () => run(async () => {
      if (rubricDirty && !(await ask('Discard scheme changes?', 'Your unsaved edits to the marking scheme are lost.', 'Discard', true))) return;
      rubricDirty = false;
      await refresh();
      loadRubric();
    }));
    const file = get<HTMLInputElement>('import');
    file.addEventListener('change', () => run(async () => {
      if (!file.files?.[0]) return;
      const drop = file.closest('.dz-drop')!;
      drop.classList.add('busy');
      try {
        const { importDiscussionRubric } = await import('./discussion-import');
        const imported = await importDiscussionRubric(file.files[0], async (document) => (await send<{ rubric: Criterion[] }>({ action: 'draft-rubric', document })).rubric);
        const box = get('rubric');
        [...box.querySelectorAll('.dz-rubric-row[data-existing="false"]')].forEach((r) => { if (!(r.querySelector('[data-label]') as HTMLTextAreaElement).value) r.remove(); });
        box.append(...imported.map((c) => rubricRow(c)));
        categoryList();
        rubricDirty = true;
        updateRubricTotal();
        toast(`${imported.length} components imported. Review them, then save.`, 'ok');
      } finally {
        drop.classList.remove('busy');
        file.value = '';
      }
    }));
  }

  /* ---------------------------------------------------------------- export */
  /* ------------------------------------------- coursework sheet (live, read only) */
  const sheetApi = `/api/coursework-sheet?module=${encodeURIComponent(module)}`;
  const sheetPage = (token?: string | null) => `${location.origin}/coursework-sheet?module=${encodeURIComponent(module)}${token ? `&token=${encodeURIComponent(token)}` : ''}`;
  /* OneDrive (personal account): the sheet is uploaded over the same file after every change */
  type Drive = { configured: boolean; connected: boolean; account?: string; name?: string; lastSync?: string; shareUrl?: string; webUrl?: string; lastError?: string; queued?: boolean };
  const driveApi = `/api/onedrive?module=${encodeURIComponent(module)}`;
  const cloud = () => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 16'); s.setAttribute('width', '20'); s.setAttribute('height', '14'); s.setAttribute('aria-hidden', 'true'); s.innerHTML = '<path d="M9.5 4.2A5.5 5.5 0 0 1 19.6 6a4.4 4.4 0 0 1-.6 8.8H6.2A4.2 4.2 0 0 1 5.4 6.5a5.3 5.3 0 0 1 4.1-2.3z" fill="#0078D4"/><path d="M9.5 4.2a5.5 5.5 0 0 1 10.1 1.8 4.4 4.4 0 0 1 3.4 6.3L13 8.4z" fill="#28A8EA" opacity=".9"/>'; return s; };
  function driveBadge(s: Drive) {
    const state = !s.connected ? 'off' : s.lastError ? 'error' : s.queued ? 'syncing' : 'ok';
    const text = !s.connected ? 'OneDrive not connected' : s.lastError ? 'OneDrive sync failed' : s.queued ? 'Syncing to OneDrive…' : s.lastSync ? `Synced to OneDrive · ${relative(s.lastSync)}` : 'OneDrive connected';
    return h('span', { class: 'dz-od-badge', 'data-state': state, title: s.lastError || (s.account ? `OneDrive: ${s.account}` : '') }, cloud(), h('span', { text }));
  }
  async function refreshDriveBadge() {
    const btn = get('sheet-open');
    try {
      const s = await discussionRequest<Drive>(driveApi);
      btn.querySelector('.dz-od-mini')?.remove();
      if (s.connected) { const m = h('span', { class: 'dz-od-mini', title: s.lastError ? 'OneDrive sync failed' : 'Synced to OneDrive', 'data-state': s.lastError ? 'error' : 'ok' }, cloud()); btn.append(m); }
    } catch { /* staff without access, or no database */ }
  }
  void refreshDriveBadge();
  // back from Microsoft's sign-in
  const odNote = new URLSearchParams(location.search).get('onedrive');
  if (odNote) {
    toast(odNote.startsWith('connected:') ? `OneDrive connected (${odNote.slice(10)}). The sheet is uploaded and will follow every change.` : odNote, odNote.startsWith('connected:') ? 'ok' : 'error');
    const clean = new URL(location.href); clean.searchParams.delete('onedrive'); history.replaceState(history.state, '', clean);
  }

  /* changes made from the coursework sheet (edit link or admins): the admin is notified, with who and what */
  type SheetChange = { id: string; at: string; editor: string; via: string; part: string; group: number; member: string | null; component: string; from: number | null; to: number | null; reason: string };
  const seenKey = `dz-sheet-seen:${module}`;
  let sheetChanges: SheetChange[] = [];
  const changeText = (c: SheetChange) => `Group ${c.group}${c.member ? ` · ${c.member}` : ''} · ${c.part} · ${c.component}: ${c.from ?? '—'} → ${c.to ?? '—'}`;
  function paintSheetBell() {
    const seen = localStorage.getItem(seenKey) ?? '';
    const fresh = sheetChanges.filter((c) => c.at > seen).length;
    const btn = get('sheet-open');
    btn.querySelector('.dz-sheet-bell')?.remove();
    if (fresh) btn.append(h('span', { class: 'dz-sheet-bell', title: `${fresh} change${fresh === 1 ? '' : 's'} from the sheet`, text: String(fresh) }));
  }
  async function pollSheetChanges(first = false) {
    if (!isAdmin) return;
    try {
      const before = new Set(sheetChanges.map((c) => c.id));
      sheetChanges = (await discussionRequest<{ changes: SheetChange[] }>(`${sheetApi}&format=changes`)).changes;
      const seen = localStorage.getItem(seenKey);
      if (seen === null && first) localStorage.setItem(seenKey, sheetChanges[0]?.at ?? new Date(0).toISOString());
      const news = first ? [] : sheetChanges.filter((c) => !before.has(c.id));
      if (news.length === 1) toast(`Sheet change by ${news[0].editor}: ${changeText(news[0])}`, 'ok');
      else if (news.length > 1) toast(`${news.length} sheet changes (latest by ${news[0].editor}). Open Coursework sheet → Change history.`, 'ok');
      if (news.length) void refresh();
      paintSheetBell();
    } catch { /* no access or offline: try later */ }
  }
  void pollSheetChanges(true);
  window.setInterval(() => { if (!document.hidden) void pollSheetChanges(); }, 120000);
  async function openSheetChanges() {
    await pollSheetChanges();
    const dlg = h('dialog', { class: 'dz-dialog dz-sheet-dialog' }) as HTMLDialogElement;
    const seen = localStorage.getItem(seenKey) ?? '';
    dlg.append(h('h2', { text: 'Changes from the coursework sheet' }),
      h('p', { class: 'dz-muted', text: 'Every mark changed from the sheet (edit link or admins), newest first, with who made it.' }),
      h('ol', 'dz-sheet-changes', ...(sheetChanges.length ? sheetChanges.map((c) => h('li', { class: c.at > seen ? 'is-new' : '' },
        h('div', 'dz-sc-top', h('strong', { text: c.editor }), h('span', { class: 'dz-chip', text: c.via }), h('time', { text: `${relative(c.at)} · ${new Date(c.at).toLocaleString()}` })),
        h('div', { text: changeText(c) }), c.reason ? h('small', { class: 'dz-hint', text: c.reason }) : null)) : [h('li', { class: 'dz-hint', text: 'No changes from the sheet yet.' })])),
      h('div', 'dz-sheet-acts dz-sheet-close', h('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Close', onclick: () => dlg.close() })));
    root.append(dlg);
    dlg.addEventListener('close', () => dlg.remove());
    dlg.showModal();
    if (sheetChanges[0]) localStorage.setItem(seenKey, sheetChanges[0].at);
    paintSheetBell();
  }

  get('sheet-open').addEventListener('click', () => run(async () => {
    const link = isAdmin ? await discussionRequest<{ token: string | null; at: string | null; editToken: string | null; editAt: string | null }>(`${sheetApi}&format=link`) : { token: null, at: null, editToken: null, editAt: null };
    let edit = { token: link.editToken, at: link.editAt };
    let drive: Drive = await discussionRequest<Drive>(driveApi).catch(() => ({ configured: false, connected: false }));
    const driveBox = h('div', 'dz-sheet-link dz-od');
    const paintDrive = () => {
      driveBox.replaceChildren(...present(
        h('div', 'dz-od-h', h('h3', { text: 'OneDrive copy' }), driveBadge(drive)),
        !drive.configured ? h('p', { class: 'dz-hint', text: 'Not set up on the server yet: add MS_CLIENT_ID and MS_CLIENT_SECRET (an app registration for personal Microsoft accounts) in Vercel.' })
          : !drive.connected ? h('p', { class: 'dz-hint', text: 'Connect your Microsoft account: the sheet is saved to OneDrive/LabVerse and re-uploaded about 15 seconds after any mark changes. Share its view-only link with the doctor.' })
          : h('p', { class: 'dz-hint', text: `${drive.name || drive.account}${drive.account && drive.name ? ` (${drive.account})` : ''} · OneDrive/LabVerse${drive.lastError ? ` · ${drive.lastError}` : ''}` }),
        drive.connected && drive.shareUrl ? h('div', 'dz-sheet-url', h('input', { class: 'input mono', readOnly: true, value: drive.shareUrl, 'aria-label': 'OneDrive view-only link', onfocus: (e: Event) => (e.target as HTMLInputElement).select() }),
          h('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Copy', onclick: () => { void navigator.clipboard?.writeText(drive.shareUrl!); toast('OneDrive view-only link copied.', 'ok'); } })) : null,
        isAdmin && drive.configured ? h('div', 'dz-sheet-acts',
          !drive.connected ? h('a', { class: 'btn btn-primary btn-sm', href: `${driveApi}&connect`, text: 'Connect OneDrive' }) : null,
          drive.connected ? h('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Sync now', onclick: () => run(async () => { drive = await discussionRequest<Drive>(driveApi, { action: 'sync' }); paintDrive(); void refreshDriveBadge(); toast(drive.lastError ? drive.lastError : 'Uploaded to OneDrive.', drive.lastError ? 'error' : 'ok'); }) }) : null,
          drive.connected && drive.webUrl ? h('a', { class: 'btn btn-ghost btn-sm', href: drive.webUrl, target: '_blank', rel: 'noopener', text: 'Open in OneDrive ↗' }) : null,
          drive.connected ? h('button', { class: 'btn btn-ghost btn-sm dz-reset', type: 'button', text: 'Disconnect', onclick: () => run(async () => {
            if (!(await ask('Disconnect OneDrive?', 'Uploads stop. The file and its link stay in your OneDrive until you delete them there.', 'Disconnect'))) return;
            drive = await discussionRequest<Drive>(driveApi, { action: 'disconnect' }); paintDrive(); void refreshDriveBadge();
          }) }) : null) : null));
    };
    paintDrive();
    const dialog = h('dialog', { class: 'dz-dialog dz-sheet-dialog' }) as HTMLDialogElement;
    const body = h('div', 'dz-sheet-body');
    const paint = (token: string | null, at: string | null) => {
      const url = token ? sheetPage(token) : '';
      body.replaceChildren(...present(
        h('p', { class: 'dz-muted', text: 'Every student’s Phase 1 (/30), Phase 2 (/50) and Presentation & demo (/20), combined into the coursework mark (/100) and its 60% share of the module. Built from the saved marks every time it is opened, so it is always current.' }),
        h('div', 'dz-sheet-acts',
          h('a', { class: 'btn btn-primary btn-sm', href: `${sheetApi}&format=xlsx`, text: 'Download Excel' }),
          h('a', { class: 'btn btn-ghost btn-sm', href: sheetPage(), target: '_blank', rel: 'noopener', text: 'Open live sheet ↗' })),
        isAdmin ? h('div', 'dz-sheet-link',
          h('h3', { text: 'Read-only link for the doctor' }),
          token ? h('div', 'dz-sheet-url', h('input', { class: 'input mono', readOnly: true, value: url, 'aria-label': 'Read-only link', onfocus: (e: Event) => (e.target as HTMLInputElement).select() }),
            h('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Copy', onclick: () => { void navigator.clipboard?.writeText(url); toast('Read-only link copied.', 'ok'); } })) : h('p', { class: 'dz-hint', text: 'No link yet. Anyone with the link can view (not change) the marks, updating live.' }),
          token && at ? h('p', { class: 'dz-hint', text: `Created ${relative(at)}. Excel: Data → From Web with the CSV link on the sheet page, refreshes on demand.` }) : null,
          h('div', 'dz-sheet-acts',
            h('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: token ? 'Replace link' : 'Create link', onclick: () => run(async () => {
              if (token && !(await ask('Replace the link?', 'The current link stops working. Send the new one to whoever should see the sheet.', 'Replace link'))) return;
              const r = await discussionRequest<{ token: string; at: string }>(sheetApi, { action: 'link' });
              paint(r.token, r.at); toast('Read-only link ready.', 'ok');
            }) }),
            token ? h('button', { class: 'btn btn-ghost btn-sm dz-reset', type: 'button', text: 'Switch link off', onclick: () => run(async () => {
              await discussionRequest(sheetApi, { action: 'revoke' }); paint(null, null); toast('The link no longer works.', 'ok');
            }) }) : null)) : null,
        isAdmin ? h('div', 'dz-sheet-link dz-sheet-edit',
          h('h3', { text: 'Edit link (read and write)' }),
          edit.token ? h('div', 'dz-sheet-url', h('input', { class: 'input mono', readOnly: true, value: sheetPage(edit.token), 'aria-label': 'Edit link', onfocus: (e: Event) => (e.target as HTMLInputElement).select() }),
            h('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Copy', onclick: () => { void navigator.clipboard?.writeText(sheetPage(edit.token!)); toast('Edit link copied. Anyone with it can change marks.', 'ok'); } }))
            : h('p', { class: 'dz-hint', text: 'Lets the holder change any grading component from the sheet. Each change asks for their name, is recorded with it, and notifies you here.' }),
          edit.token && edit.at ? h('p', { class: 'dz-hint', text: `Created ${relative(edit.at)}. Share it only with people who should change marks.` }) : null,
          h('div', 'dz-sheet-acts',
            h('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: edit.token ? 'Replace edit link' : 'Create edit link', onclick: () => run(async () => {
              if (!(await ask(edit.token ? 'Replace the edit link?' : 'Create an edit link?', edit.token ? 'The current edit link stops working at once.' : 'Anyone holding it can change marks (each change is recorded with the name they enter). Share it only with the doctor or staff.', edit.token ? 'Replace' : 'Create'))) return;
              const r = await discussionRequest<{ editToken: string; editAt: string }>(sheetApi, { action: 'edit-link' });
              edit = { token: r.editToken, at: r.editAt }; paint(token, at); toast('Edit link ready.', 'ok');
            }) }),
            edit.token ? h('button', { class: 'btn btn-ghost btn-sm dz-reset', type: 'button', text: 'Switch edit link off', onclick: () => run(async () => {
              await discussionRequest(sheetApi, { action: 'edit-revoke' }); edit = { token: null, at: null }; paint(token, at); toast('The edit link no longer works.', 'ok');
            }) }) : null,
            h('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Change history', onclick: () => void openSheetChanges() }))) : null,
        driveBox,
        h('div', 'dz-sheet-acts dz-sheet-close', h('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Close', onclick: () => dialog.close() }))));
    };
    dialog.append(h('h2', { text: 'Coursework sheet' }), body);
    paint(link.token, link.at);
    root.append(dialog);
    dialog.addEventListener('close', () => dialog.remove());
    dialog.showModal();
  }));

  get('export').addEventListener('click', () => {
    if (!data) return;
    const r = rubric();
    const csvCats = groupsOf(r).filter((g) => g.indices.length > 1 || r[g.indices[0]].group);
    const cell = (v: unknown) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    // one row per member (individual marking); a group without a member list keeps one row
    const head = ['Group', 'Member ID', 'Member name', 'Absent', ...(isAdmin ? ['Leader ID'] : []), 'Assigned TA', 'Slot', 'Scheduled start', 'Started', 'Ended', 'Late (min)', 'Late reason', 'Planned (min)', 'Status', 'Marker', ...r.map((c) => `${c.group ? `${c.group}: ` : ''}${c.label} (/${c.max})`), ...csvCats.map((g) => `${g.name} subtotal (/${fmtNum(g.max)})`), `Raw total (/${fmtNum(maxTotal())})`, 'AI share %', 'AI share source', 'AI deduction', 'Explain deduction', `Final total (/${fmtNum(maxTotal())})`];
    const lines = ordered().sort((a, b) => a - b).flatMap((n) => {
      const row = rowOf(n);
      const slot = slotOf(n);
      const late = slot && row?.startedAt ? Math.round((Date.parse(row.startedAt) - Date.parse(slot.start)) / 60000) : '';
      const ids = membersOf(n);
      const valueOf = (i: number, id: string) => {
        if (id && scopeOf(r[i]) === 'individual') return row?.memberScores?.[id]?.[i] ?? row?.scores?.[i];
        return row?.scores?.[i];
      };
      return (ids.length ? ids : ['']).map((id) => {
        const m = id ? row?.members?.find((x) => x.id === id) : undefined;
        const absent = Boolean(m?.absent);
        const has = Boolean(row?.count);
        return [n, id, id ? (data!.names?.[id] ?? m?.name ?? '') : '', absent ? 'yes' : id ? 'no' : '', ...(isAdmin ? [leaderOf(n)] : []), tasText(n), slot ? new Date(slot.start).toLocaleString() : '', slot ? timeOf(slot.start) : '',
        row?.startedAt ? new Date(row.startedAt).toLocaleString() : '', row?.endedAt ? new Date(row.endedAt).toLocaleString() : '', late,
        row?.lateReason ? LATE_REASONS[row.lateReason] ?? row.lateReason : '', row?.plannedMinutes ?? '', row?.status ?? 'not started', row?.by ?? '',
        ...r.map((_, i) => absent ? '' : valueOf(i, id) ?? ''),
        ...csvCats.map((g) => { const v = g.indices.map((i) => valueOf(i, id)).filter((x): x is number => typeof x === 'number'); return !absent && v.length ? fmtNum(v.reduce((a, x) => a + x, 0)) : ''; }),
        m ? fmtNum(m.raw) : has ? fmtNum(row!.raw ?? row!.total) : '',
        row?.aiShare ?? '', row?.aiSource ?? '',
        m ? fmtNum(m.aiDeduction ?? 0) : row?.aiDeduction ? fmtNum(row.aiDeduction) : row ? 0 : '',
        m ? fmtNum(m.explainDeduction ?? 0) : row?.explainDeduction ? fmtNum(row.explainDeduction) : row ? 0 : '',
        m ? (has || absent ? fmtNum(m.total) : '') : has ? fmtNum(row!.total) : ''];
      });
    });
    const csv = [head, ...lines].map((l) => l.map(cell).join(',')).join('\r\n');
    const a = h('a', { href: URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv' })), download: `${module}-discussion-marks.csv` }) as HTMLAnchorElement;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast('Marks exported.', 'ok');
  });

  /* ----------------------------------------------------- chrome + keyboard */
  const actAs = $<HTMLSelectElement>('[data-act-as]');
  actAs?.addEventListener('change', () => location.assign(actAs.value));
  const course = $<HTMLSelectElement>('[data-course]');
  course?.addEventListener('change', () => { location.assign(`${location.pathname}?module=${encodeURIComponent(course.value)}`); });
  // phones: the header's tools (view as, question bank, booking page, theme) fold into one menu
  const more = get<HTMLButtonElement>('more');
  const setMore = (open: boolean) => { more.setAttribute('aria-expanded', String(open)); if (open) root.dataset.menuOpen = 'true'; else delete root.dataset.menuOpen; };
  more.addEventListener('click', () => setMore(more.getAttribute('aria-expanded') !== 'true'));
  // the tap that closes the menu only closes it: it does not also press whatever was under it
  const swallow = (e: Event) => { e.stopPropagation(); e.preventDefault(); };
  const onOutside = (e: Event) => {
    if (!root.dataset.menuOpen || (e.target as HTMLElement).closest('[data-more], [data-topmenu]')) return;
    setMore(false);
    document.addEventListener('click', swallow, { capture: true, once: true });
    window.setTimeout(() => document.removeEventListener('click', swallow, { capture: true }), 600);
  };
  document.addEventListener('pointerdown', onOutside);
  get('topmenu').addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('a, button')) setMore(false); });
  const fullscreen = get<HTMLButtonElement>('fullscreen');
  const fsChanged = () => fullscreen.setAttribute('aria-pressed', String(document.fullscreenElement === root));
  if (document.fullscreenEnabled && root.requestFullscreen) {
    fullscreen.hidden = false;
    document.addEventListener('fullscreenchange', fsChanged);
    fullscreen.addEventListener('click', () => run(async () => { if (document.fullscreenElement === root) await document.exitFullscreen(); else await root.requestFullscreen(); }));
  }
  const onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    const typing = t.closest('input, textarea, select, [contenteditable]');
    if (dialog.open) return;
    if (e.key === 'Escape' && root.dataset.menuOpen) { setMore(false); more.focus(); return; }
    if (e.key === '/' && !typing) { e.preventDefault(); setView('sessions'); search.focus(); return; }
    if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
    if (view === 'sessions' && group && (e.key === 'j' || e.key === 'k')) step(e.key === 'j' ? 1 : -1);
    if (view === 'sessions' && group && (e.key === '[' || e.key === ']')) { e.preventDefault(); stepMember(e.key === ']' ? 1 : -1); }
    if (view === 'sessions' && group && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); flip(e.key === 'ArrowRight' ? 1 : -1); }
    if (e.key === 'Escape' && group && view === 'sessions') run(closeGroup);
    else if (e.key === 'Escape') closeMissing();
  };
  document.addEventListener('keydown', onKey);
  const onUnload = (e: BeforeUnloadEvent) => { if (dirty || recording || uploads) { e.preventDefault(); e.returnValue = ''; } };
  window.addEventListener('beforeunload', onUnload);

  /* ----------------------------------------------------------------- boot */
  const initial = location.hash.slice(1);
  run(async () => {
    await refresh();
    const m = /^group-(\d+)$/.exec(initial);
    if (initial === 'schedule' || initial === 'setup') setView(initial as View, false);
    else if (m && data?.config.teams.some((t) => t.number === Number(m[1]))) await selectGroup(Number(m[1]));
    else if (initial === 'missing') await openMissing();
    else if (isAdmin && data && !readiness().filter((r) => r.key !== 'slots').some((r) => r.ok)) setView('setup');
  });
  const ticker = window.setInterval(() => { if (!document.hidden) void refresh().catch(() => {}); }, 15000);
  document.addEventListener('astro:before-swap', () => {
    clearInterval(ticker);
    clearInterval(clockTimer);
    clearTimeout(analysisTimer);
    clearTimeout(notesTimer);
    document.removeEventListener('fullscreenchange', fsChanged);
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('pointerdown', onOutside);
    window.removeEventListener('beforeunload', onUnload);
    stopRecording();
  }, { once: true });
}

/** A recording as 16 kHz mono 16-bit WAV (what the paid speech model takes); throws when the browser cannot decode it. */
async function toWav(blob: Blob): Promise<Blob> {
  const ctx = new OfflineAudioContext(1, 1, 16000);
  const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
  const rate = 16000;
  const length = Math.max(1, Math.ceil(decoded.duration * rate));
  const off = new OfflineAudioContext(1, length, rate);
  const src = off.createBufferSource();
  src.buffer = decoded;
  src.connect(off.destination);
  src.start();
  const pcm = (await off.startRendering()).getChannelData(0);
  const out = new DataView(new ArrayBuffer(44 + pcm.length * 2));
  const str = (o: number, t: string) => { for (let i = 0; i < t.length; i++) out.setUint8(o + i, t.charCodeAt(i)); };
  str(0, 'RIFF'); out.setUint32(4, 36 + pcm.length * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true); out.setUint32(24, rate, true);
  out.setUint32(28, rate * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true); str(36, 'data'); out.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 0x7fff, true);
  return new Blob([out.buffer], { type: 'audio/wav' });
}
