import { discussionRequest } from './discussion-booking';
import { calmly } from './redraw';
import { speechInput, type SpeechInput } from './voice-chain';
import { clipMeta, sampleVoice } from './voiceprint';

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

const POLL_MS = 5000;
/** with the WebSocket open the server says when something changed; the poll is only a safety net */
const POLL_LIVE_MS = 30000;
const ID_KEY = 'discussion-stage-id';
const MODE_KEY = 'discussion-stage-mode';
/** the students' microphone: clips of this length while the TA records the answer */
const CLIP_MS = 20000;
const pad = (n: number) => String(n).padStart(2, '0');
const clock = (ms: number) => {
  const s = Math.floor(Math.abs(ms) / 1000);
  const h = Math.floor(s / 3600);
  return `${h ? `${h}:` : ''}${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
};
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('') || '#';

/** a microphone can be used here (needs https and a browser that records) */
const canRecord = () => typeof navigator.mediaDevices?.getUserMedia === 'function' && typeof MediaRecorder !== 'undefined';

export function initStage() {
  const found = document.querySelector<HTMLElement>('[data-stage]');
  if (!found || found.dataset.ready) return;
  const root = found; // never null in the functions below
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
  /** staff opening the screen: 'ro' watches only (no joining, no microphone); 'rw' acts fully as the students; '' a student */
  let mode: '' | 'ro' | 'rw' = (sessionStorage.getItem(MODE_KEY) as '' | 'ro' | 'rw' | null) ?? '';
  const readOnly = () => mode === 'ro';

  /* ------------------------------------------------- staff: act as a group */
  void discussionRequest<{ staff: boolean; role?: string; groups: { number: number; id: string; members: string[] }[] }>(`${endpoint}&staff`).then((r) => {
    if (!r.staff || !r.groups.length) return;
    const box = document.createElement('div');
    box.className = 'st-staff';
    const title = document.createElement('p');
    title.className = 'st-staff-k';
    title.textContent = `Signed in as ${r.role === 'admin' ? 'a discussion admin' : 'a TA'} · open a group's screen`;
    const pick = document.createElement('select');
    pick.className = 'st-staff-sel';
    pick.setAttribute('aria-label', 'Group');
    for (const g of r.groups) {
      const o = document.createElement('option');
      o.value = g.id;
      o.textContent = `Group ${g.number}${g.members.length ? ` · ${g.members.slice(0, 4).join(', ')}` : ''}`;
      pick.append(o);
    }
    const how = document.createElement('select');
    how.className = 'st-staff-sel';
    how.setAttribute('aria-label', 'Access');
    for (const [v, t] of [['ro', 'Read only (watch)'], ['rw', 'Read and write (join, microphone)']]) {
      const o = document.createElement('option');
      o.value = v; o.textContent = t; how.append(o);
    }
    how.value = mode || 'ro';
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'st-btn st-btn-primary';
    open.textContent = 'Open as student';
    open.addEventListener('click', () => {
      mode = how.value as 'ro' | 'rw';
      sessionStorage.setItem(MODE_KEY, mode);
      id = pick.value;
      void load(true);
    });
    box.append(title, pick, how, open);
    get('st-enter').append(box);
  }).catch(() => {});

  /* ------------------------------------------------------------ enter */
  const form = get<HTMLFormElement>('st-form');
  const idIn = get<HTMLInputElement>('st-id');
  const error = get('st-error');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const value = idIn.value.trim().toUpperCase();
    if (!value) return;
    id = value;
    mode = '';
    sessionStorage.removeItem(MODE_KEY);
    void load(true);
  });
  get('st-leave').addEventListener('click', () => {
    localStorage.removeItem(ID_KEY);
    sessionStorage.removeItem(MODE_KEY);
    mode = '';
    stopMic();
    closeLive();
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
      calmly(root, render);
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
    ensureLive();
    const every = liveOpen ? POLL_LIVE_MS : POLL_MS;
    pollTimer = window.setTimeout(() => void load(), document.hidden ? every * 4 : every);
  }

  /* --------------------------------------------- realtime (WebSocket) */
  let liveSock: WebSocket | undefined;
  let liveFor = '';
  let liveOpen = false;
  let liveRetry = 0;
  let livePing: number | undefined;
  function closeLive() {
    liveFor = '';
    const ws = liveSock;
    liveSock = undefined;
    liveOpen = false;
    window.clearInterval(livePing);
    ws?.close();
  }
  function ensureLive() {
    if (!id || typeof WebSocket === 'undefined') return;
    if (liveSock && liveFor === id) return;
    closeLive();
    liveFor = id;
    const forId = id;
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/discussion-live?module=${encodeURIComponent(module)}&stage&id=${encodeURIComponent(forId)}`);
    liveSock = ws;
    ws.onopen = () => { liveOpen = true; liveRetry = 0; livePing = window.setInterval(() => { if (ws.readyState === ws.OPEN) ws.send('ping'); }, 25000); };
    ws.onmessage = (e) => { try { if (JSON.parse(String(e.data)).t === 'changed' && forId === id) void load(); } catch { /* ignore */ } };
    ws.onclose = () => {
      if (liveSock !== ws) return;
      liveSock = undefined;
      liveOpen = false;
      window.clearInterval(livePing);
      const wait = Math.min(30000, 500 * 2 ** liveRetry++);
      window.setTimeout(() => { if (liveFor === forId && !liveSock && id === forId) { liveFor = ''; ensureLive(); } }, wait);
    };
  }

  /* ------------------------------------------------ the students' microphone */
  // records the answer at the same time as the TA's laptop; the server keeps the better transcription of each moment
  let micStream: MediaStream | undefined;
  let micInput: SpeechInput | undefined;
  let micRec: MediaRecorder | undefined;
  let micTimer: number | undefined;
  let micWanted = false;
  let uploadChain: Promise<unknown> = Promise.resolve();
  const micButton = document.createElement('button');
  micButton.type = 'button';
  micButton.className = 'st-btn st-btn-mic';
  micButton.hidden = true;
  micButton.addEventListener('click', () => void enableMic());
  get('st-voice').append(micButton);
  async function enableMic() {
    if (micStream) { micWanted = false; stopMic(); renderMic(); return; }
    try {
      // voice isolation, speech band and compressor: the student speaking stands out over the room
      micInput = await speechInput();
      micStream = micInput.stream;
      micWanted = true;
      syncMic();
    } catch (e) {
      const name = (e as DOMException)?.name;
      micButton.title = name === 'NotAllowedError' ? 'The microphone is blocked: allow it from the lock icon in the address bar.' : 'The microphone could not start.';
      micButton.textContent = 'Microphone blocked · try again';
    }
    renderMic();
  }
  function stopMic() {
    window.clearTimeout(micTimer);
    if (micRec && micRec.state !== 'inactive') micRec.stop();
    micRec = undefined;
    micInput?.close();
    micInput = undefined;
    micStream = undefined;
  }
  /** records while the TA records an answer; idle otherwise */
  function syncMic() {
    const want = Boolean(micStream && micWanted && !readOnly() && state?.status === 'live' && state.stage?.rec === 'a');
    if (want && !micRec) segment();
    if (!want && micRec) { window.clearTimeout(micTimer); if (micRec.state !== 'inactive') micRec.stop(); }
  }
  function segment() {
    if (!micStream) return;
    const type = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find((t) => MediaRecorder.isTypeSupported(t));
    const rec = new MediaRecorder(micStream, { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: 48000 });
    micRec = rec;
    const parts: Blob[] = [];
    rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    rec.onstop = () => {
      if (micRec === rec) micRec = undefined;
      if (parts.length) upload(new Blob(parts, { type: rec.mimeType || parts[0].type }));
      syncMic(); // the next clip, if the TA is still recording
      renderMic();
    };
    rec.start();
    micTimer = window.setTimeout(() => { if (rec.state !== 'inactive') rec.stop(); }, CLIP_MS);
    renderMic();
  }
  function upload(blob: Blob) {
    const forId = id;
    // with its mic level (the server prefers the laptop nearer the speaker) and voiceprints (who is speaking)
    uploadChain = uploadChain.then(() => clipMeta(blob)).then((meta) => discussionRequest(`${endpoint}&id=${encodeURIComponent(forId)}&audio=${crypto.randomUUID()}&language=ar${meta.query}`, blob, meta.headers))
      .then(() => { if (forId === id) void load(); }).catch(() => { /* the TA laptop's recording still covers this moment */ });
  }
  function renderMic() {
    const s = state;
    const show = Boolean(s && s.status === 'live' && !readOnly() && canRecord());
    micButton.hidden = !show;
    if (!show) return;
    micButton.dataset.on = micStream ? 'true' : 'false';
    micButton.textContent = !micStream ? '🎙 Turn on this laptop’s microphone' : micRec ? '● Recording on this laptop · tap to turn off' : '🎙 Microphone on · records when the TA records';
  }

  /** a 5-second voice sample, so the TA's laptop can tell who is answering */
  const voiceKey = 'discussion-voice-sampled';
  const sampled = () => new Set<string>(JSON.parse(sessionStorage.getItem(voiceKey) ?? '[]'));
  function voiceButton(member: string) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'st-btn st-btn-voice';
    const done = sampled().has(member);
    b.textContent = done ? 'Voice saved ✓' : '🎤 Record voice sample';
    b.title = 'Speak normally for 5 seconds (say your name and what you built). It lets the TA see who is answering.';
    b.addEventListener('click', async () => {
      b.disabled = true;
      b.textContent = '● Speak now… 5 s';
      const input = await speechInput().catch(() => null);
      try {
        if (!input) throw new Error('The microphone is blocked.');
        const print = await sampleVoice(input.stream, 5);
        if (!print) throw new Error('Too quiet: try again closer to the laptop.');
        await discussionRequest(endpoint, { action: 'voice', id: member, print });
        sessionStorage.setItem(voiceKey, JSON.stringify([...sampled(), member]));
        b.textContent = 'Voice saved ✓';
      } catch (e) {
        b.textContent = 'Try the voice sample again';
        b.title = (e as Error).message;
      } finally { input?.close(); b.disabled = false; }
    });
    return b;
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
      li.dataset.key = m.id;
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
        if (!readOnly() && s.status !== 'finished' && canRecord()) li.append(voiceButton(m.id));
      } else if (s.status !== 'finished' && !readOnly()) {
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
      b.textContent = 'Join all present';
    } catch (e) {
      b.textContent = 'Not everyone joined · try again';
      b.title = (e as Error).message;
    }
    b.disabled = false;
  });

  function render() {
    const s = state!;
    const waiting = s.members.filter((m) => !m.joined && !m.absent);
    get('st-join-all').hidden = s.status === 'finished' || waiting.length < 2 || readOnly();
    root.dataset.mode = mode;
    let badge = root.querySelector<HTMLElement>('[data-st-staffmode]');
    if (mode && !badge) {
      badge = document.createElement('span');
      badge.className = 'st-staffmode';
      badge.dataset.stStaffmode = '';
      get('st-status').after(badge);
    }
    if (badge) { badge.hidden = !mode; badge.textContent = mode === 'ro' ? 'Staff view · read only' : 'Staff view · read and write'; }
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
      get('st-voice-text').textContent = st.rec === 'a' ? 'Recording your answer on both laptops… speak clearly.' : st.rec === 'q' ? 'The TA is asking the question…' : 'Your answer is transcribed while the TA records.';
      // follow the TA: the question tab while asking, the answer tab while answering
      if (st.rec !== lastRec) { lastRec = st.rec; if (st.rec) setTab(st.rec); }
    }
    if (!st) { root.dataset.rec = ''; get('st-now').hidden = true; }
    syncMic();
    renderMic();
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
