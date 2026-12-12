import { discussionRequest } from './discussion-booking';

type Member = { id: string; name: string; joined: boolean; absent: boolean };
type StageState = {
  now: string; you: string; group: number; members: Member[];
  slot: { start: string; minutes: number; tbd: boolean; location?: string } | null;
  status: 'waiting' | 'live' | 'finished'; startedAt: string | null; endedAt: string | null; plannedMinutes: number; total: number;
  stage: null | {
    index: number; category: string; label: string; brief: string; scope: 'group' | 'individual';
    member: string; question: string; askedAt: string; rec: '' | 'q' | 'a'; answer: string;
  };
};

const POLL_MS = 2000;
const ID_KEY = 'discussion-stage-id';
const pad = (n: number) => String(n).padStart(2, '0');
const clock = (ms: number) => {
  const s = Math.floor(Math.abs(ms) / 1000);
  const h = Math.floor(s / 3600);
  return `${h ? `${h}:` : ''}${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
};
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('') || '#';

export function initStage() {
  const root = document.querySelector<HTMLElement>('[data-stage]');
  if (!root || root.dataset.ready) return;
  root.dataset.ready = 'true';
  const module = root.dataset.stage!;
  const endpoint = `/api/discussion?module=${encodeURIComponent(module)}&stage`;
  const get = <T extends HTMLElement = HTMLElement>(name: string) => root.querySelector<T>(`[data-${name}]`)!;

  let id = (localStorage.getItem(ID_KEY) ?? '').toUpperCase();
  let state: StageState | null = null;
  let skew = 0; // server clock minus this device's clock
  let pollTimer: number | undefined;
  let tickTimer: number | undefined;
  let tab: 'q' | 'a' = 'q';
  let lastRec = '';
  let lastQuestionKey = '';
  const now = () => Date.now() + skew;

  /* ------------------------------------------------------------ enter */
  const form = get<HTMLFormElement>('st-form');
  const idIn = get<HTMLInputElement>('st-id');
  const error = get('st-error');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const value = idIn.value.trim().toUpperCase();
    if (!value) return;
    id = value;
    void load(true);
  });
  get('st-leave').addEventListener('click', () => {
    localStorage.removeItem(ID_KEY);
    id = '';
    state = null;
    window.clearTimeout(pollTimer);
    show('enter');
    idIn.value = '';
    idIn.focus();
  });
  get('st-full').addEventListener('click', () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void root.requestFullscreen?.().catch(() => {});
  });
  root.querySelectorAll<HTMLButtonElement>('[data-st-tab]').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.stTab as 'q' | 'a')));

  function show(view: 'enter' | 'app') {
    root.dataset.view = view;
    get('st-enter').hidden = view !== 'enter';
    get('st-app').hidden = view !== 'app';
  }
  function setTab(next: 'q' | 'a') {
    tab = next;
    root.querySelectorAll<HTMLButtonElement>('[data-st-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.stTab === tab)));
    root.querySelectorAll<HTMLElement>('[data-st-pane]').forEach((p) => { p.hidden = p.dataset.stPane !== tab; });
  }

  async function load(first = false) {
    window.clearTimeout(pollTimer);
    if (!id) return;
    try {
      const next = await discussionRequest<StageState>(`${endpoint}&id=${encodeURIComponent(id)}`);
      skew = Date.parse(next.now) - Date.now();
      state = next;
      localStorage.setItem(ID_KEY, id);
      error.hidden = true;
      show('app');
      render();
    } catch (e) {
      if (first || !state) {
        show('enter');
        idIn.value = id;
        error.textContent = (e as Error).message;
        error.hidden = false;
        return;
      }
      // keep the last screen on a network blip
    }
    pollTimer = window.setTimeout(() => void load(), document.hidden ? POLL_MS * 4 : POLL_MS);
  }

  async function join(member: string, button: HTMLButtonElement) {
    button.disabled = true;
    button.textContent = 'Joining…';
    try {
      await discussionRequest(`${endpoint}`, { action: 'join', id: member });
      await load();
    } catch (e) {
      button.disabled = false;
      button.textContent = 'Try again';
      button.title = (e as Error).message;
    }
  }

  /* ----------------------------------------------------------- render */
  function asked(m: Member) {
    const st = state?.stage;
    if (!st || state?.status !== 'live' || m.absent) return false;
    return st.scope === 'group' ? true : st.member === m.id;
  }

  function renderTeam() {
    const s = state!;
    const list = get('st-team');
    list.replaceChildren(...s.members.map((m) => {
      const li = document.createElement('li');
      li.className = 'st-card';
      if (m.joined) li.dataset.joined = 'true';
      if (m.absent) li.dataset.absent = 'true';
      if (asked(m)) li.dataset.asked = s.stage?.scope === 'group' ? 'group' : 'true';
      const av = document.createElement('span');
      av.className = 'st-av';
      av.textContent = initials(m.name || m.id);
      const who = document.createElement('div');
      who.className = 'st-card-who';
      const name = document.createElement('strong');
      name.textContent = m.name || m.id;
      const sub = document.createElement('span');
      sub.className = 'mono';
      sub.textContent = m.id;
      who.append(name, sub);
      li.append(av, who);
      if (m.absent) {
        const tag = document.createElement('span');
        tag.className = 'st-tag';
        tag.textContent = 'Absent';
        li.append(tag);
      } else if (m.joined) {
        const tag = document.createElement('span');
        tag.className = 'st-tag st-tag-ok';
        tag.textContent = asked(m) ? (s.stage?.scope === 'group' ? 'Group question' : 'Your turn') : 'Joined';
        li.append(tag);
      } else if (s.status !== 'finished') {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'st-btn st-btn-join';
        b.textContent = 'Join discussion';
        b.addEventListener('click', () => void join(m.id, b));
        li.append(b);
      }
      return li;
    }));
  }

  /** one laptop, the whole group: every present member who has not joined yet joins at once */
  get('st-join-all').addEventListener('click', async () => {
    const s = state;
    if (!s) return;
    const b = get<HTMLButtonElement>('st-join-all');
    b.disabled = true;
    b.textContent = 'Joining…';
    try {
      for (const m of s.members.filter((x) => !x.joined && !x.absent)) await discussionRequest(endpoint, { action: 'join', id: m.id });
      await load();
    } catch (e) { b.title = (e as Error).message; }
    b.disabled = false;
    b.textContent = 'Join all present';
  });

  function render() {
    const s = state!;
    const waiting = s.members.filter((m) => !m.joined && !m.absent);
    get('st-join-all').hidden = s.status === 'finished' || waiting.length < 2;
    get('st-team-k').textContent = `Group members · ${s.members.filter((m) => m.joined).length}/${s.members.filter((m) => !m.absent).length} joined on this screen`;
    get('st-group').textContent = String(s.group);
    const room = get('st-room');
    room.hidden = !s.slot;
    room.textContent = s.slot ? `📍 ${s.slot.location || 'Location to be announced'}` : '';
    root.dataset.status = s.status;
    const status = get('st-status');
    status.textContent = s.status === 'live' ? 'Live' : s.status === 'finished' ? 'Finished' : 'Waiting';
    renderTeam();

    const st = s.status === 'live' ? s.stage : null;
    const idle = get('st-idle');
    const q = get('st-q');
    idle.hidden = Boolean(st);
    q.hidden = !st;
    get('st-qclock').hidden = !st;
    if (!st) {
      const joinedAll = s.members.filter((m) => !m.absent).every((m) => m.joined);
      get('st-idle-title').textContent = s.status === 'finished' ? 'Discussion complete. Thank you!'
        : s.status === 'live' ? 'The discussion has started' : 'Waiting for your discussion to start';
      get('st-idle-text').textContent = s.status === 'finished' ? 'Your answers have been recorded. You can close this screen.'
        : s.status === 'live' ? 'The first question will appear here in a moment.'
        : joinedAll ? 'Everyone has joined. The TA will start shortly.'
        : 'Each member: press Join discussion on your card. The questions appear here when the TA starts.';
    } else {
      const qKey = `${st.index}|${st.member}|${st.question}`;
      if (qKey !== lastQuestionKey) {
        lastQuestionKey = qKey;
        q.classList.remove('is-new');
        void q.offsetWidth;
        q.classList.add('is-new');
      }
      get('st-cat').textContent = st.category || 'Discussion';
      get('st-count').textContent = `Part ${st.index + 1} of ${s.total}`;
      get('st-scope').textContent = st.scope === 'group' ? 'Whole group' : 'Individual';
      get('st-scope').dataset.scope = st.scope;
      get('st-title').textContent = st.label;
      get('st-brief').textContent = st.brief;
      get('st-brief').hidden = !st.brief;
      const target = s.members.find((m) => m.id === st.member);
      // the big banner: who should speak now (everyone on a group question)
      get('st-now').hidden = false;
      get('st-now').dataset.scope = st.scope;
      get('st-now-name').textContent = st.scope === 'group' ? 'Whole group' : target ? target.name || target.id : 'Listen to the TA';
      get('st-who').textContent = st.scope === 'group' ? 'Question for the whole group' : target ? `Question for ${target.name || target.id}` : 'Question';
      const question = get('st-question');
      question.textContent = st.question || 'Listen to the TA’s question…';
      question.dataset.empty = st.question ? 'false' : 'true';
      const answer = get('st-answer');
      answer.textContent = st.answer || 'The answer transcript appears here.';
      answer.dataset.empty = st.answer ? 'false' : 'true';
      answer.scrollTop = answer.scrollHeight;
      root.dataset.rec = st.rec;
      get('st-recdot').hidden = st.rec !== 'a';
      get('st-voice-text').textContent = st.rec === 'a' ? 'Recording your answer… speak clearly.' : st.rec === 'q' ? 'The TA is asking the question…' : 'Your answer is transcribed while the TA records.';
      // follow the TA: the question tab while asking, the answer tab while answering
      if (st.rec !== lastRec) { lastRec = st.rec; if (st.rec) setTab(st.rec); }
    }
    if (!st) { root.dataset.rec = ''; get('st-now').hidden = true; }
    tick();
  }

  function tick() {
    window.clearTimeout(tickTimer);
    const s = state;
    if (!s) return;
    const t = now();
    const label = get('st-mlabel');
    const time = get('st-mtime');
    const bar = get('st-mbar');
    const main = get('st-mclock');
    delete main.dataset.tone;
    if (s.status === 'live' && s.startedAt) {
      const total = s.plannedMinutes * 60000;
      const left = Date.parse(s.startedAt) + total - t;
      label.textContent = left >= 0 ? 'Time left' : 'Over time';
      time.textContent = `${left < 0 ? '+' : ''}${clock(left)}`;
      bar.style.width = `${Math.max(0, Math.min(100, (left / total) * 100))}%`;
      if (left < 0) main.dataset.tone = 'over';
      else if (left < 5 * 60000) main.dataset.tone = 'low';
    } else if (s.status === 'finished') {
      label.textContent = 'Finished';
      time.textContent = s.startedAt && s.endedAt ? clock(Date.parse(s.endedAt) - Date.parse(s.startedAt)) : '--:--';
      bar.style.width = '0%';
    } else if (s.slot && !s.slot.tbd) {
      const until = Date.parse(s.slot.start) - t;
      label.textContent = until > 0 ? 'Starts in' : 'Scheduled';
      time.textContent = until > 0 ? clock(until) : new Date(s.slot.start).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      bar.style.width = '100%';
    } else {
      label.textContent = s.slot?.tbd ? 'Date' : 'Slot';
      time.textContent = s.slot?.tbd ? 'Soon' : '--:--';
      bar.style.width = '100%';
    }
    const qc = get('st-qclock');
    const st = s.status === 'live' ? s.stage : null;
    if (st) {
      const spent = t - Date.parse(st.askedAt);
      get('st-qtime').textContent = clock(Math.max(0, spent));
      qc.dataset.tone = spent > 5 * 60000 ? 'over' : spent > 3 * 60000 ? 'low' : '';
    }
    tickTimer = window.setTimeout(tick, 1000 - (t % 1000) + 5);
  }

  document.addEventListener('visibilitychange', () => { if (!document.hidden && id) void load(); });
  if (id) void load(true);
  else { show('enter'); idIn.focus(); }
}
