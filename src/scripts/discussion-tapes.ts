/**
 * The Tapes tab: every recording of a discussion analysed into numbered questions and answers (who said what), hot
 * spots, an enhanced recording and a podcast that walks through the questions.
 *
 * Audio is enhanced in the browser: recordings are stitched in time order, filtered to the speech band, given a
 * presence lift, compressed, gated between words (room noise lowered) and normalised. Only admins can fetch audio.
 */
import type { Hotspot, TapeQA, TapesResult } from '@/lib/discussion/core';

type Saved = { result: TapesResult; at: string; by: string; hash: string };
type Deps = {
  host: HTMLElement;
  group: () => number;
  groupURL: (n: number) => string;
  send: <T>(body: object, n?: number) => Promise<T>;
  saved: () => Saved | undefined;
  /** clip ids in time order with their component (for "everything") */
  allClips: () => string[];
  isAdmin: boolean;
  label: (i: number) => string;
  toast: (m: string, tone?: 'ok' | 'error' | 'info') => void;
  run: (f: () => Promise<void>) => void;
};

const RATE = 24000;
const GAP_S = 0.35;
const KIND: Record<Hotspot['kind'], { label: string; icon: string }> = {
  'red-flag': { label: 'Red flag', icon: '⚑' },
  struggle: { label: 'Struggle', icon: '…' },
  contradiction: { label: 'Contradiction', icon: '⇄' },
  strong: { label: 'Strong', icon: '★' },
  'key-claim': { label: 'Key claim', icon: '◎' },
};
const mmss = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string | null | false | undefined)[]) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'text') e.textContent = String(v);
    else if (k === 'class') e.className = String(v);
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v as EventListener);
    else e.setAttribute(k, String(v));
  }
  for (const k of kids) if (k !== null && k !== false && k !== undefined) e.append(k);
  return e;
}

/* ------------------------------------------------------------------ audio */
let ctx: AudioContext | null = null;
const audioCtx = () => (ctx ??= new AudioContext());
const decoded = new Map<string, Promise<AudioBuffer | null>>();

function fetchClip(url: string, id: string) {
  if (!decoded.has(id)) {
    decoded.set(id, fetch(url, { cache: 'force-cache' }).then(async (r) => (r.ok ? audioCtx().decodeAudioData(await r.arrayBuffer()) : null)).catch(() => null));
  }
  return decoded.get(id)!;
}

/** Stitches clips (in the order given) and enhances them for speech. */
async function enhance(buffers: AudioBuffer[]): Promise<AudioBuffer | null> {
  const parts = buffers.filter((b) => b.duration > 0.2);
  if (!parts.length) return null;
  const total = parts.reduce((a, b) => a + b.duration + GAP_S, 0);
  const off = new OfflineAudioContext(1, Math.ceil(total * RATE), RATE);
  // speech chain: rumble and hiss out, a little less boom, consonants lifted, levels evened
  const high = off.createBiquadFilter(); high.type = 'highpass'; high.frequency.value = 90; high.Q.value = 0.7;
  const low = off.createBiquadFilter(); low.type = 'lowpass'; low.frequency.value = 7600; low.Q.value = 0.7;
  const mud = off.createBiquadFilter(); mud.type = 'lowshelf'; mud.frequency.value = 220; mud.gain.value = -3;
  const presence = off.createBiquadFilter(); presence.type = 'peaking'; presence.frequency.value = 3200; presence.Q.value = 0.9; presence.gain.value = 4;
  const comp = off.createDynamicsCompressor();
  comp.threshold.value = -30; comp.knee.value = 10; comp.ratio.value = 4; comp.attack.value = 0.004; comp.release.value = 0.18;
  high.connect(low).connect(mud).connect(presence).connect(comp).connect(off.destination);
  let at = 0;
  for (const b of parts) {
    const src = off.createBufferSource();
    src.buffer = b;
    src.connect(high);
    src.start(at);
    at += b.duration + GAP_S;
  }
  const out = await off.startRendering();
  const x = out.getChannelData(0);
  // gate: frames well under the speech level are turned down (room noise between words), smoothly
  const frame = Math.round(RATE * 0.02);
  const rms: number[] = [];
  for (let i = 0; i < x.length; i += frame) {
    let e = 0;
    const end = Math.min(x.length, i + frame);
    for (let j = i; j < end; j++) e += x[j] * x[j];
    rms.push(Math.sqrt(e / Math.max(1, end - i)));
  }
  const sorted = [...rms].sort((a, b) => a - b);
  const floor = sorted[Math.floor(sorted.length * 0.15)] || 0;
  let g = 1;
  for (let f = 0; f < rms.length; f++) {
    const target = rms[f] < floor * 3 ? 0.25 : 1;
    for (let j = f * frame; j < Math.min(x.length, (f + 1) * frame); j++) {
      g += (target - g) * (target > g ? 0.02 : 0.0015); // fast open, slow close
      x[j] *= g;
    }
  }
  // normalise to -1 dBFS
  let peak = 0;
  for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]));
  if (peak > 0) { const k = 0.89 / peak; for (let i = 0; i < x.length; i++) x[i] *= k; }
  return out;
}

function wav(b: AudioBuffer): Blob {
  const x = b.getChannelData(0);
  const data = new DataView(new ArrayBuffer(44 + x.length * 2));
  const w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) data.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); data.setUint32(4, 36 + x.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, 1, true); data.setUint32(24, b.sampleRate, true);
  data.setUint32(28, b.sampleRate * 2, true); data.setUint16(32, 2, true); data.setUint16(34, 16, true); w(36, 'data'); data.setUint32(40, x.length * 2, true);
  for (let i = 0; i < x.length; i++) data.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x[i])) * 0x7fff, true);
  return new Blob([data], { type: 'audio/wav' });
}

function download(blob: Blob, name: string) {
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

/* ------------------------------------------------------------------ narration */
function say(text: string, signal: { stop: boolean }) {
  return new Promise<void>((resolve) => {
    if (!text || signal.stop || !('speechSynthesis' in window)) return resolve();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-US';
    u.rate = 1.02;
    const voice = speechSynthesis.getVoices().find((v) => /en[-_]/i.test(v.lang) && /natural|neural|google|online/i.test(v.name)) ?? speechSynthesis.getVoices().find((v) => /^en/i.test(v.lang));
    if (voice) u.voice = voice;
    u.onend = u.onerror = () => resolve();
    speechSynthesis.speak(u);
  });
}

export function createTapes(d: Deps) {
  let busy = '';
  let playing: { stop: boolean; node?: AudioBufferSourceNode } | null = null;
  let current = 0; // the question playing (1-based), 0 when none
  let filter: Hotspot['kind'] | '' = '';

  const result = () => d.saved()?.result;
  const clipURL = (id: string) => `${d.groupURL(d.group())}&clip=${encodeURIComponent(id)}`;

  async function enhanced(ids: string[]) {
    const bufs = (await Promise.all(ids.map((id) => fetchClip(clipURL(id), id)))).filter((b): b is AudioBuffer => Boolean(b));
    return enhance(bufs);
  }

  function stop() {
    if (!playing) return;
    playing.stop = true;
    try { playing.node?.stop(); } catch { /* already stopped */ }
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    playing = null;
    current = 0;
    render();
  }

  function playBuffer(b: AudioBuffer, p: { stop: boolean; node?: AudioBufferSourceNode }) {
    return new Promise<void>((resolve) => {
      if (p.stop) return resolve();
      const c = audioCtx();
      void c.resume();
      const src = c.createBufferSource();
      src.buffer = b;
      src.connect(c.destination);
      src.onended = () => resolve();
      p.node = src;
      src.start();
    });
  }

  /** the podcast: host intro, then each question (narration, then the enhanced answer), then the outro */
  async function podcast(from = 1) {
    const r = result();
    if (!r) return;
    stop();
    const p: { stop: boolean; node?: AudioBufferSourceNode } = { stop: false };
    playing = p;
    render();
    if (from === 1) await say(r.intro, p);
    for (const q of r.qa.filter((x) => x.n >= from)) {
      if (p.stop) return;
      current = q.n;
      render();
      host().querySelector(`[data-qa="${q.n}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      await say(q.narration || `Question ${q.n}: ${q.question}`, p);
      if (p.stop) return;
      const audio = d.isAdmin && q.clips.length ? await enhanced(q.clips) : null;
      if (audio) await playBuffer(audio, p);
      else await say(`Answer: ${q.answer}`, p); // TAs without audio access hear the summary
    }
    if (!p.stop) await say(r.outro, p);
    if (playing === p) { playing = null; current = 0; render(); }
  }

  async function playOne(ids: string[], n = 0) {
    stop();
    const p: { stop: boolean; node?: AudioBufferSourceNode } = { stop: false };
    playing = p;
    current = n;
    render();
    const audio = await enhanced(ids);
    if (!audio) { d.toast('These recordings could not be loaded.', 'error'); stop(); return; }
    await playBuffer(audio, p);
    if (playing === p) { playing = null; current = 0; render(); }
  }

  function markdown(r: TapesResult) {
    const lines = [`# Discussion tapes · group ${d.group()}`, '', r.summary, ''];
    if (r.strengths.length) lines.push('## Strengths', ...r.strengths.map((s) => `- ${s}`), '');
    if (r.gaps.length) lines.push('## Gaps', ...r.gaps.map((s) => `- ${s}`), '');
    if (r.hotspots.length) lines.push('## Hot spots', ...r.hotspots.map((h) => `- **${KIND[h.kind].label}** [${mmss(h.at)}] ${h.title}${h.speaker ? ` (${h.speaker})` : ''}: ${h.detail}${h.quote ? ` "${h.quote}"` : ''}`), '');
    lines.push('## Questions and answers', '');
    for (const q of r.qa) {
      lines.push(`### ${q.n}. ${q.question}`, `*${q.component === null ? '' : d.label(q.component)}${q.student ? ` · ${q.student}` : ''} · ${mmss(q.start)}–${mmss(q.end)}${q.quality ? ` · ${q.quality}` : ''}*`, '');
      if (q.turns.length) lines.push(...q.turns.map((t) => `> **${t.speaker}:** ${t.text}`), '');
      lines.push(`**Answer:** ${q.answer}`, '', `**Assessment:** ${q.assessment}`, '');
    }
    return new Blob([lines.join('\n')], { type: 'text/markdown' });
  }

  const host = () => d.host;

  async function analyse(force: boolean) {
    busy = 'analyse';
    render();
    try {
      await d.send({ action: 'tapes', force }, d.group());
      d.toast('Recordings analysed.', 'ok');
    } finally { busy = ''; render(); }
  }

  async function downloadAudio(ids: string[], name: string) {
    busy = 'audio';
    render();
    try {
      const b = await enhanced(ids);
      if (!b) throw new Error('No recording could be loaded.');
      download(wav(b), name);
    } finally { busy = ''; render(); }
  }

  function render() {
    const r = result();
    const saved = d.saved();
    const head = el('div', { class: 'tp-head' },
      el('div', {}, el('h3', { text: 'Tapes' }), el('p', { class: 'dz-hint', text: r ? `${r.qa.length} questions · ${r.hotspots.length} hot spots · about ${r.minutes} min · analysed ${new Date(saved!.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })} by ${saved!.by}` : 'Every recording of this discussion as numbered questions and answers, who said what, hot spots, an enhanced recording and a podcast.' })),
      el('div', { class: 'tp-acts' },
        el('button', { class: 'btn btn-primary btn-sm', type: 'button', disabled: Boolean(busy), text: busy === 'analyse' ? 'Analysing all recordings…' : r ? 'Re-analyse' : 'Analyse all recordings', onclick: () => d.run(() => analyse(Boolean(r))) }),
        r ? el('button', { class: 'btn btn-sm', type: 'button', text: playing && !current ? '■ Stop' : playing ? '■ Stop podcast' : '▶ Play podcast', onclick: () => (playing ? stop() : d.run(() => podcast())) }) : null,
        r && d.isAdmin ? el('button', { class: 'btn btn-sm', type: 'button', disabled: Boolean(busy), text: busy === 'audio' ? 'Enhancing audio…' : '⤓ Enhanced audio (WAV)', title: 'All recordings in order, voice-enhanced',
          onclick: () => d.run(() => downloadAudio(r.qa.flatMap((q) => q.clips).filter((c, i, a) => a.indexOf(c) === i).length ? [...new Set(r.qa.flatMap((q) => q.clips))] : d.allClips(), `group-${d.group()}-discussion.wav`)) }) : null,
        r ? el('button', { class: 'btn btn-sm', type: 'button', text: '⤓ Q&A (.md)', onclick: () => download(markdown(r), `group-${d.group()}-tapes.md`) }) : null));
    if (!r) { host().replaceChildren(head); return; }

    // timeline with hot spot markers
    const length = Math.max(1, r.minutes * 60, ...r.qa.map((q) => q.end));
    const timeline = el('div', { class: 'tp-line', role: 'img', 'aria-label': 'Timeline of the discussion with hot spots' },
      ...r.qa.map((q) => el('span', { class: 'tp-seg', 'data-quality': q.quality || 'none', 'data-on': q.n === current ? 'true' : undefined, style: `left:${(q.start / length) * 100}%;width:${Math.max(0.6, ((q.end - q.start) / length) * 100)}%`, title: `${q.n}. ${q.question}` })),
      ...r.hotspots.map((h) => el('button', { class: 'tp-pin', type: 'button', 'data-kind': h.kind, style: `left:${(h.at / length) * 100}%`, title: `${KIND[h.kind].label}: ${h.title}`, text: KIND[h.kind].icon,
        onclick: () => host().querySelector(`[data-hot="${r.hotspots.indexOf(h)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }) })));

    const kinds = [...new Set(r.hotspots.map((h) => h.kind))];
    const hot = r.hotspots.length ? el('section', { class: 'tp-sec' },
      el('div', { class: 'tp-sub' }, el('h4', { text: 'Hot spots' }),
        el('div', { class: 'tp-filters' }, el('button', { class: 'tp-chip', type: 'button', 'aria-pressed': String(!filter), text: 'All', onclick: () => { filter = ''; render(); } }),
          ...kinds.map((k) => el('button', { class: 'tp-chip', type: 'button', 'data-kind': k, 'aria-pressed': String(filter === k), text: `${KIND[k].icon} ${KIND[k].label} · ${r.hotspots.filter((h) => h.kind === k).length}`, onclick: () => { filter = filter === k ? '' : k; render(); } })))),
      el('ol', { class: 'tp-hots' }, ...r.hotspots.map((h, i) => ({ h, i })).filter(({ h }) => !filter || h.kind === filter).map(({ h, i }) => el('li', { 'data-kind': h.kind, 'data-hot': i },
        el('span', { class: 'tp-kind', text: `${KIND[h.kind].icon} ${KIND[h.kind].label}` }),
        el('div', {}, el('strong', { text: h.title }), el('p', { text: h.detail }), h.quote ? el('blockquote', { text: `${h.speaker ? `${h.speaker}: ` : ''}“${h.quote}”` }) : null),
        el('div', { class: 'tp-hot-acts' }, el('span', { class: 'mono dz-muted', text: mmss(h.at) }), h.qa ? el('button', { class: 'dz-link', type: 'button', text: `Q${h.qa}`, onclick: () => host().querySelector(`[data-qa="${h.qa}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }) }) : null,
          d.isAdmin && h.clips.length ? el('button', { class: 'dz-link', type: 'button', text: '▶ Play', onclick: () => d.run(() => playOne(h.clips)) }) : null))))) : null;

    const overview = el('section', { class: 'tp-sec tp-overview' }, el('p', { text: r.summary }),
      el('div', { class: 'tp-cols' },
        r.strengths.length ? el('div', {}, el('h4', { text: 'Strengths' }), el('ul', {}, ...r.strengths.map((s) => el('li', { text: s })))) : null,
        r.gaps.length ? el('div', {}, el('h4', { text: 'Gaps' }), el('ul', {}, ...r.gaps.map((s) => el('li', { text: s })))) : null));

    const qa = el('section', { class: 'tp-sec' }, el('div', { class: 'tp-sub' }, el('h4', { text: 'Questions and answers' })),
      el('ol', { class: 'tp-qa' }, ...r.qa.map((q: TapeQA) => el('li', { 'data-qa': q.n, 'data-on': q.n === current ? 'true' : undefined },
        el('div', { class: 'tp-qa-h' }, el('span', { class: 'tp-n', text: String(q.n) }),
          el('div', { class: 'tp-qa-t' }, el('strong', { text: q.question }),
            el('span', { class: 'dz-hint', text: [q.component === null ? '' : d.label(q.component), q.student, `${mmss(q.start)}–${mmss(q.end)}`].filter(Boolean).join(' · ') })),
          q.quality ? el('span', { class: 'tp-q', 'data-quality': q.quality, text: q.quality }) : null,
          el('div', { class: 'tp-qa-acts' },
            el('button', { class: 'dz-link', type: 'button', text: current === q.n && playing ? '■' : '▶ From here', title: 'Play the podcast from this question', onclick: () => (current === q.n && playing ? stop() : d.run(() => podcast(q.n))) }),
            d.isAdmin && q.clips.length ? el('button', { class: 'dz-link', type: 'button', text: '♪ Answer', title: 'Play this answer (enhanced)', onclick: () => d.run(() => playOne(q.clips, q.n)) }) : null)),
        q.turns.length ? el('div', { class: 'tp-turns' }, ...q.turns.map((t) => el('p', { 'data-ta': /^ta$/i.test(t.speaker) ? 'true' : undefined }, el('b', { text: t.speaker }), el('span', { text: t.text })))) : null,
        el('p', { class: 'tp-ans' }, el('b', { text: 'Answer · ' }), q.answer),
        q.assessment ? el('p', { class: 'tp-assess' }, el('b', { text: 'Assessment · ' }), q.assessment) : null))));

    host().replaceChildren(head, timeline, overview, hot ?? '', qa);
  }

  return { render, stop };
}
