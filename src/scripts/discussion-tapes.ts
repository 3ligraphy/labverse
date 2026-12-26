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
/** why the last recording could not be played, for the message the marker sees */
/** sound samples in ordinary memory (what the Web Audio API takes) */
type Samples = Float32Array<ArrayBuffer>;
let failure: 'fetch' | 'decode' | '' = '';
const whyFailed = () => failure; // read through a function: loading changes it while play() waits

/**
 * Call synchronously inside the tap/click that starts playback. Phones (iOS Safari above all) only let sound start
 * during a user gesture: preparing the audio takes seconds, so the engine is woken here, before that work begins.
 * On iPhone, Web Audio also follows the silent switch unless the page asks for "playback", like a music app.
 */
export function unlockAudio(speech = false) {
  try { (navigator as Navigator & { audioSession?: { type: string } }).audioSession!.type = 'playback'; } catch { /* not supported */ }
  const c = audioCtx();
  void c.resume().catch(() => {});
  try {
    const src = c.createBufferSource();
    src.buffer = c.createBuffer(1, 1, 22050);
    src.connect(c.destination);
    src.start(0);
  } catch { /* nothing to unlock */ }
  // iOS only speaks later utterances if one was started during the tap
  if (speech && 'speechSynthesis' in window) {
    try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); } catch { /* no speech */ }
  }
}

function fetchClip(url: string, id: string) {
  if (!decoded.has(id)) {
    decoded.set(id, fetch(url, { cache: 'force-cache' })
      .then(async (r) => {
        if (!r.ok) { failure = 'fetch'; return null; }
        const bytes = await r.arrayBuffer();
        // Safari still has the old callback form; some versions never settle the promise form on a format they cannot read
        return await new Promise<AudioBuffer>((resolve, reject) => {
          const p = audioCtx().decodeAudioData(bytes, resolve, reject) as Promise<AudioBuffer> | undefined;
          p?.then(resolve, reject);
        }).catch(() => { failure = 'decode'; return null; });
      })
      .catch(() => { failure = 'fetch'; return null; })
      .then((b) => { if (!b) decoded.delete(id); return b; }));
  }
  return decoded.get(id)!;
}

const yieldUI = () => new Promise((r) => setTimeout(r, 0));
/** for tests */
export const audioInternals = { denoise: (x: Samples, level: NoiseLevel = 'normal') => denoise(x, level), trimSilence: (x: Samples) => trimSilence(x), RATE };

/* radix-2 FFT, in place */
function fft(re: Float32Array, im: Float32Array, inverse = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

export type NoiseLevel = 'off' | 'normal' | 'strong';
const NOISE: Record<Exclude<NoiseLevel, 'off'>, { over: number; floor: number }> = { normal: { over: 1.8, floor: 0.1 }, strong: { over: 2.8, floor: 0.04 } };

/**
 * Background noise remover: spectral subtraction with a noise profile that follows the room. Every ~4 s block
 * gets the noise spectrum of the quietest 15% of frames within ±8 s (fans, hum, chatter in the room), which is
 * subtracted from each frame with a floor so speech does not sound watery; overlap-added with a Hann window.
 */
async function denoise(x: Samples, level: NoiseLevel = 'normal'): Promise<Samples> {
  const N = 1024, H = N / 4;
  if (level === 'off' || x.length < N * 4) return x;
  const { over, floor } = NOISE[level];
  const win = new Float32Array(N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const frames = Math.floor((x.length - N) / H) + 1;
  const re = new Float32Array(N), im = new Float32Array(N);
  // magnitudes of every frame (kept: one pass of FFTs)
  const mags: Float32Array[] = new Array(frames);
  const energy = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < N; i++) { re[i] = x[f * H + i] * win[i]; im[i] = 0; }
    fft(re, im);
    const m = new Float32Array(N / 2 + 1);
    let e = 0;
    for (let k = 0; k <= N / 2; k++) { m[k] = Math.hypot(re[k], im[k]); e += m[k] * m[k]; }
    mags[f] = m; energy[f] = e;
    if (f % 500 === 0) await yieldUI();
  }
  // a noise profile per block from the quiet frames around it
  const per = Math.max(1, Math.round((4 * RATE) / H));
  const reach = Math.round((8 * RATE) / H);
  const profiles: Float32Array[] = [];
  for (let b = 0; b * per < frames; b++) {
    const lo = Math.max(0, b * per - reach), hi = Math.min(frames, (b + 1) * per + reach);
    const idx = [];
    for (let f = lo; f < hi; f++) idx.push(f);
    idx.sort((a, c) => energy[a] - energy[c]);
    const quiet = idx.slice(0, Math.max(4, Math.floor(idx.length * 0.15)));
    const prof = new Float32Array(N / 2 + 1);
    for (const f of quiet) for (let k = 0; k <= N / 2; k++) prof[k] += mags[f][k] / quiet.length;
    profiles.push(prof);
  }
  const out = new Float32Array(x.length);
  const norm = new Float32Array(x.length);
  let prevG = new Float32Array(N / 2 + 1).fill(1);
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < N; i++) { re[i] = x[f * H + i] * win[i]; im[i] = 0; }
    fft(re, im);
    const noise = profiles[Math.min(profiles.length - 1, Math.floor(f / per))];
    const g = new Float32Array(N / 2 + 1);
    for (let k = 0; k <= N / 2; k++) {
      const mag = mags[f][k];
      const raw = mag > 0 ? Math.max(floor, (mag - over * noise[k]) / mag) : 0;
      g[k] = 0.6 * raw + 0.4 * prevG[k]; // smoothed over time: no "musical" chirps
      re[k] *= g[k]; im[k] *= g[k];
      if (k > 0 && k < N / 2) { re[N - k] = re[k]; im[N - k] = -im[k]; }
    }
    prevG = g;
    fft(re, im, true);
    for (let i = 0; i < N; i++) { out[f * H + i] += re[i] * win[i]; norm[f * H + i] += win[i] * win[i]; }
    if (f % 400 === 0) await yieldUI();
  }
  for (let i = 0; i < out.length; i++) out[i] = norm[i] > 1e-3 ? out[i] / norm[i] : 0;
  return out;
}

/** Cuts every silence longer than 0.4 s down to a short natural pause. */
function trimSilence(x: Samples): Samples {
  const frame = Math.round(RATE * 0.02);
  const n = Math.ceil(x.length / frame);
  const rms = new Float32Array(n);
  for (let f = 0; f < n; f++) { let e = 0; const end = Math.min(x.length, (f + 1) * frame); for (let j = f * frame; j < end; j++) e += x[j] * x[j]; rms[f] = Math.sqrt(e / Math.max(1, end - f * frame)); }
  const sorted = [...rms].sort((a, b) => a - b);
  const speech = sorted[Math.floor(n * 0.9)] || 0;
  const gate = Math.max(sorted[Math.floor(n * 0.2)] * 2.5, speech * 0.06); // about -24 dB under the speech level
  const keep = new Uint8Array(n);
  for (let f = 0; f < n; f++) if (rms[f] > gate) keep[f] = 1;
  // keep 0.12 s around speech so words are not clipped; bridge pauses up to 0.4 s; longer ones become 0.25 s
  const pad = 6, bridge = 20, pause = 12;
  const grow = keep.slice();
  for (let f = 0; f < n; f++) if (keep[f]) for (let d = -pad; d <= pad; d++) if (f + d >= 0 && f + d < n) grow[f + d] = 1;
  const parts: Float32Array[] = [];
  let f = 0;
  while (f < n) {
    if (grow[f]) { const s0 = f; while (f < n && grow[f]) f++; parts.push(x.subarray(s0 * frame, Math.min(x.length, f * frame))); continue; }
    const s0 = f; while (f < n && !grow[f]) f++;
    const len = f - s0;
    const keepLen = len <= bridge ? len : pause;
    if (s0 > 0 && f < n) parts.push(x.subarray(s0 * frame, Math.min(x.length, (s0 + keepLen) * frame)));
  }
  const total = parts.reduce((a, p) => a + p.length, 0);
  const out = new Float32Array(total);
  let at = 0;
  // 5 ms fades at every cut: no clicks
  const fade = Math.round(RATE * 0.005);
  for (const p of parts) {
    out.set(p, at);
    for (let i = 0; i < Math.min(fade, p.length); i++) { out[at + i] *= i / fade; out[at + p.length - 1 - i] *= i / fade; }
    at += p.length;
  }
  return out;
}

/** Stitches clips (in the order given) and enhances them: noise reduction, speech EQ, compression, silences cut, loudness evened. */
type Step = (value: number, label: string) => void;
async function enhance(buffers: AudioBuffer[], level: NoiseLevel = 'normal', step: Step = () => {}): Promise<AudioBuffer | null> {
  const parts = buffers.filter((b) => b.duration > 0.2);
  if (!parts.length) return null;
  // 1. stitch at 24 kHz mono
  const total = parts.reduce((a, b) => a + b.duration, 0);
  const mix = new OfflineAudioContext(1, Math.ceil(total * RATE), RATE);
  let at = 0;
  for (const b of parts) { const src = mix.createBufferSource(); src.buffer = b; src.connect(mix.destination); src.start(at); at += b.duration; }
  let x = (await mix.startRendering()).getChannelData(0).slice();
  // 2. noise reduction
  step(0.55, level === 'off' ? 'Clarifying voices' : 'Removing background noise');
  await yieldUI();
  x = await denoise(x, level);
  step(0.8, 'Clarifying voices');
  await yieldUI();
  // 3. speech chain: rumble and hiss out, less boom, consonants lifted, two-stage compression
  const off = new OfflineAudioContext(1, x.length, RATE);
  const inBuf = off.createBuffer(1, x.length, RATE);
  inBuf.copyToChannel(x, 0);
  const src = off.createBufferSource(); src.buffer = inBuf;
  const high = off.createBiquadFilter(); high.type = 'highpass'; high.frequency.value = 95; high.Q.value = 0.7;
  const low = off.createBiquadFilter(); low.type = 'lowpass'; low.frequency.value = 8000; low.Q.value = 0.7;
  const mud = off.createBiquadFilter(); mud.type = 'peaking'; mud.frequency.value = 300; mud.Q.value = 1; mud.gain.value = -3;
  const presence = off.createBiquadFilter(); presence.type = 'peaking'; presence.frequency.value = 3000; presence.Q.value = 0.9; presence.gain.value = 4;
  const air = off.createBiquadFilter(); air.type = 'highshelf'; air.frequency.value = 6000; air.gain.value = 1.5;
  const comp = off.createDynamicsCompressor(); comp.threshold.value = -28; comp.knee.value = 8; comp.ratio.value = 3.5; comp.attack.value = 0.005; comp.release.value = 0.2;
  const limit = off.createDynamicsCompressor(); limit.threshold.value = -6; limit.knee.value = 0; limit.ratio.value = 20; limit.attack.value = 0.001; limit.release.value = 0.05;
  src.connect(high).connect(low).connect(mud).connect(presence).connect(air).connect(comp).connect(limit).connect(off.destination);
  src.start();
  x = (await off.startRendering()).getChannelData(0).slice();
  // 4. silences cut down to short pauses
  step(0.92, 'Cutting silences');
  await yieldUI();
  x = trimSilence(x);
  // 5. even loudness: speech at about -18 dBFS RMS, peaks under -1 dBFS
  let e = 0, cnt = 0;
  for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > 0.01) { e += x[i] * x[i]; cnt++; } }
  const rms = cnt ? Math.sqrt(e / cnt) : 0;
  let k = rms ? 0.125 / rms : 1;
  let peak = 0;
  for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]));
  if (peak * k > 0.89) k = 0.89 / peak;
  for (let i = 0; i < x.length; i++) x[i] *= k;
  const out = new AudioBuffer({ length: Math.max(1, x.length), numberOfChannels: 1, sampleRate: RATE });
  out.copyToChannel(x, 0);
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

/** phones (iOS above all) only save or share a file from a tap: work that takes seconds ends outside it */
const touch = () => window.matchMedia('(hover: none) and (pointer: coarse)').matches;

/** Save a file the browser made. Inside a tap on a phone: the share sheet (Save to Files), else a normal download. */
async function saveFile(blob: Blob, name: string) {
  const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
  if (touch() && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (e) { if ((e as Error).name === 'AbortError') return; }
  }
  download(blob, name);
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
    // iOS can drop an utterance without ever calling onend: give up when it has not started, or has run far too long
    let started = false;
    const done = () => { window.clearTimeout(guard); window.clearTimeout(limit); resolve(); };
    const guard = window.setTimeout(() => { if (!started) { speechSynthesis.cancel(); done(); } }, 4000);
    const limit = window.setTimeout(() => { speechSynthesis.cancel(); done(); }, 8000 + text.length * 120);
    u.onstart = () => { started = true; };
    u.onend = u.onerror = done;
    speechSynthesis.speak(u);
  });
}

export function createTapes(d: Deps) {
  let busy = '';
  let playing: { stop: boolean; node?: AudioBufferSourceNode } | null = null;
  let current = 0; // the question playing (1-based), 0 when none
  let filter: Hotspot['kind'] | '' = '';
  const levelKey = 'discussion-tapes-noise';
  let level: NoiseLevel = (() => { try { const v = localStorage.getItem(levelKey); return v === 'off' || v === 'strong' ? v : 'normal'; } catch { return 'normal'; } })();

  const result = () => d.saved()?.result;
  /** the recordings of a question's answer (analyses made before answers were told apart: all its recordings) */
  const answerOf = (q: TapeQA) => (q.answerClips?.length ? q.answerClips : q.clips);
  const clipURL = (id: string) => `${d.groupURL(d.group())}&clip=${encodeURIComponent(id)}`;

  /** enhanced audio of a set of clips, kept in time order and cached */
  const memo = new Map<string, Promise<AudioBuffer | null>>();
  /** trimFirst: skip this share (0-1) of the first recording (the question before the answer) */
  function enhanced(ids: string[], step: Step = () => {}, trimFirst = 0) {
    const order = d.allClips();
    const sorted = [...new Set(ids)].sort((a, b) => order.indexOf(a) - order.indexOf(b));
    const key = `${d.group()}:${level}:${trimFirst.toFixed(3)}:${sorted.join(',')}`;
    if (!memo.has(key)) {
      let loaded = 0;
      step(0.02, `Loading recordings 0/${sorted.length}`);
      memo.set(key, Promise.all(sorted.map((id) => fetchClip(clipURL(id), id).then((b) => { loaded++; step(0.02 + 0.5 * (loaded / sorted.length), `Loading recordings ${loaded}/${sorted.length}`); return b; })))
        .then((bufs) => {
          const list = bufs.filter((b): b is AudioBuffer => Boolean(b));
          if (trimFirst > 0 && list[0] && bufs[0]) {
            // start a little before the answer's first words
            const from = Math.max(0, Math.floor((trimFirst * list[0].duration - 0.6) * list[0].sampleRate));
            if (from > 0 && from < list[0].length - list[0].sampleRate) {
              const cut = new AudioBuffer({ length: list[0].length - from, numberOfChannels: 1, sampleRate: list[0].sampleRate });
              cut.copyToChannel(list[0].getChannelData(0).slice(from), 0);
              list[0] = cut;
            }
          }
          return enhance(list, level, step);
        })
        .catch(() => null));
      memo.get(key)!.then((b) => { if (!b) memo.delete(key); });
    }
    return memo.get(key)!;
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

  async function playBuffer(b: AudioBuffer, p: { stop: boolean; node?: AudioBufferSourceNode }) {
    const c = audioCtx();
    if (c.state !== 'running') await c.resume().catch(() => {});
    if (c.state !== 'running' && !p.stop) d.toast('The browser held the sound back. Tap play again.', 'error');
    return new Promise<void>((resolve) => {
      if (p.stop) return resolve();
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
    unlockAudio(true);
    const p: { stop: boolean; node?: AudioBufferSourceNode } = { stop: false };
    playing = p;
    render();
    if (from === 1) await say(r.intro, p);
    for (const q of r.qa.filter((x) => x.n >= from)) {
      if (p.stop) return;
      current = q.n;
      render();
      host().querySelector(`[data-qa="${q.n}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      // the answer is prepared while the host speaks
      const ready = d.isAdmin && answerOf(q).length ? enhanced(answerOf(q), () => {}, q.answerAt ?? 0) : Promise.resolve(null);
      await say(q.narration || `Question ${q.n}: ${q.question}`, p);
      if (p.stop) return;
      const audio = await ready;
      if (audio) await playBuffer(audio, p);
      else await say(`Answer: ${q.answer}`, p); // TAs without audio access hear the summary
    }
    if (!p.stop) await say(r.outro, p);
    if (playing === p) { playing = null; current = 0; render(); }
  }

  async function playOne(ids: string[], n = 0, trimFirst = 0, kind = `answer-${n}`) {
    stop();
    unlockAudio();
    failure = '';
    const p: { stop: boolean; node?: AudioBufferSourceNode } = { stop: false };
    playing = p;
    current = n;
    prog = null;
    render();
    const audio = await enhanced(ids, step(kind), trimFirst);
    prog = null;
    render();
    if (!audio) {
      d.toast(whyFailed() === 'decode'
        ? 'This browser cannot read these recordings (they were made in another format). Download the enhanced WAV on a computer, or play them from a laptop.'
        : 'These recordings could not be loaded. Check the connection and try again.', 'error');
      stop();
      return;
    }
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
    // one request: the progress is an estimate from the number of recordings, and jumps to 100% when it lands
    const expected = Math.min(150, 15 + d.allClips().length * 0.25) * 1000;
    const started = Date.now();
    const labels: [number, string][] = [[0.15, 'Reading recordings'], [0.55, 'Finding the questions'], [0.8, 'Spotting hot spots'], [1, 'Writing the summary']];
    const tick = () => {
      const v = 0.95 * (1 - Math.exp((-2.2 * (Date.now() - started)) / expected));
      setProg('analyse', v, labels.find(([at]) => v < at)?.[1] ?? 'Finishing');
    };
    prog = null;
    render();
    tick();
    const timer = window.setInterval(tick, 250);
    try {
      await d.send({ action: 'tapes', force }, d.group());
      window.clearInterval(timer);
      setProg('analyse', 1, 'Done');
      d.toast('Recordings analysed.', 'ok');
    } finally { window.clearInterval(timer); busy = ''; prog = null; render(); }
  }

  /** a file made on a phone, waiting for the tap that saves it */
  let ready: { blob: Blob; name: string; group: number } | null = null;
  async function downloadAudio(ids: string[], name: string) {
    ready = null;
    busy = 'audio';
    prog = null;
    render();
    try {
      const b = await enhanced(ids, step('audio'));
      if (!b) throw new Error('No recording could be loaded.');
      setProg('audio', 1, 'Saving');
      if (touch()) { ready = { blob: wav(b), name, group: d.group() }; d.toast('The WAV is ready. Tap “Save WAV” to keep it.', 'ok'); }
      else download(wav(b), name);
    } finally { busy = ''; prog = null; render(); }
  }

  let moreSummary = false;

  /** progress shown inside the button doing the work */
  let prog: { kind: string; value: number; label: string } | null = null;
  function paint(b: HTMLElement) {
    if (!prog || b.dataset.prog !== prog.kind) { b.removeAttribute('data-busy'); b.style.removeProperty('--p'); return; }
    b.dataset.busy = 'true';
    b.style.setProperty('--p', `${Math.round(prog.value * 100)}%`);
    b.textContent = `${prog.label}… ${Math.round(prog.value * 100)}%`;
    b.setAttribute('aria-valuenow', String(Math.round(prog.value * 100)));
  }
  function setProg(kind: string, value: number, label: string) {
    prog = { kind, value: Math.max(prog?.kind === kind ? prog.value : 0, Math.min(1, value)), label };
    host().querySelectorAll<HTMLElement>(`[data-prog="${kind}"]`).forEach(paint);
  }
  const progButton = (kind: string, props: Record<string, unknown>) => {
    const b = el('button', { ...props, 'data-prog': kind, role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100 }) as HTMLButtonElement;
    paint(b);
    return b;
  };
  const step = (kind: string): Step => (v, l) => setProg(kind, v, l);

  /** Off / Normal / Strong as a segmented switch */
  function noiseControl() {
    const names: Record<NoiseLevel, string> = { off: 'Off', normal: 'Normal', strong: 'Strong' };
    return el('div', { class: 'tp-seg-ctl', role: 'radiogroup', 'aria-label': 'Background noise remover', title: 'Removes room noise (fans, hum, chatter) from the tape, the answers and the podcast' },
      ...(['off', 'normal', 'strong'] as NoiseLevel[]).map((v) => el('button', { type: 'button', role: 'radio', 'aria-checked': String(v === level), text: names[v],
        onclick: () => { level = v; try { localStorage.setItem(levelKey, level); } catch { /* private mode */ } render(); } })));
  }

  /** the timeline: only the stretch with questions, numbered blocks, a time scale and a hot spot lane that stacks */
  function timeline(r: TapesResult) {
    const spans = r.qa.filter((q) => q.end > q.start);
    const from = spans.length ? Math.min(...spans.map((q) => q.start), ...r.hotspots.map((h) => h.at)) : 0;
    const to = spans.length ? Math.max(...spans.map((q) => q.end), ...r.hotspots.map((h) => h.at + 1)) : Math.max(1, r.minutes * 60);
    const len = Math.max(1, to - from);
    const pos = (t: number) => `${((t - from) / len) * 100}%`;
    // hot spots: a new row when one would sit on top of the previous in that row
    const rows: number[] = [];
    const pins = [...r.hotspots.map((h, i) => ({ h, i }))].sort((x, y) => x.h.at - y.h.at).map(({ h, i }) => {
      const x = (h.at - from) / len;
      let row = rows.findIndex((end) => x - end > 0.045);
      if (row < 0) { row = rows.length; rows.push(x); } else rows[row] = x;
      return { h, i, row };
    });
    const lanes = Math.max(1, Math.min(4, rows.length));
    const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => from + f * len);
    return el('div', { class: 'tp-tl' },
      el('div', { class: 'tp-tl-q' }, ...spans.map((q) => el('button', { type: 'button', class: 'tp-tl-seg', 'data-quality': q.quality || 'none', 'data-on': q.n === current ? 'true' : undefined,
        style: `left:${pos(q.start)};width:max(22px, ${((q.end - q.start) / len) * 100}%)`, title: `Q${q.n} · ${q.question}`, text: String(q.n),
        onclick: () => host().querySelector(`[data-qa="${q.n}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }) }))),
      r.hotspots.length ? el('div', { class: 'tp-tl-hot', style: `height:${lanes * 24}px` }, ...pins.map(({ h, i, row }) => el('button', { type: 'button', class: 'tp-tl-pin', 'data-kind': h.kind,
        style: `left:${pos(h.at)};top:${Math.min(row, lanes - 1) * 24}px`, title: `${KIND[h.kind].label} · ${mmss(h.at)} · ${h.title}`, text: KIND[h.kind].icon,
        onclick: () => { filter = ''; render(); host().querySelector(`[data-hot="${i}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }); } }))) : null,
      el('div', { class: 'tp-tl-axis' }, ...ticks.map((t) => el('span', { text: mmss(t) }))),
      el('div', { class: 'tp-tl-legend' },
        el('span', { 'data-quality': 'strong', text: 'Strong answer' }), el('span', { 'data-quality': 'ok', text: 'OK' }), el('span', { 'data-quality': 'weak', text: 'Weak' }),
        ...[...new Set(r.hotspots.map((h) => h.kind))].map((k) => el('span', { class: 'tp-tl-lk', 'data-kind': k, text: `${KIND[k].icon} ${KIND[k].label}` }))));
  }

  /** while the podcast plays: what is on, previous / stop / next */
  function nowPlaying(r: TapesResult) {
    if (!playing) return null;
    const q = r.qa.find((x) => x.n === current);
    return el('div', { class: 'tp-now', role: 'status' },
      el('span', { class: 'tp-now-dot', 'aria-hidden': 'true' }),
      el('div', { class: 'tp-now-t' }, el('small', { text: q ? `Now playing · question ${q.n} of ${r.qa.length}` : 'Now playing' }), el('strong', { text: q?.question ?? 'Introduction' })),
      el('div', { class: 'tp-now-acts' },
        el('button', { class: 'tp-icon', type: 'button', 'aria-label': 'Previous question', text: '⏮', disabled: !q || q.n <= 1, onclick: () => q && d.run(() => podcast(Math.max(1, q.n - 1))) }),
        el('button', { class: 'tp-icon tp-icon-main', type: 'button', 'aria-label': 'Stop', text: '■', onclick: () => stop() }),
        el('button', { class: 'tp-icon', type: 'button', 'aria-label': 'Next question', text: '⏭', disabled: !q || q.n >= r.qa.length, onclick: () => q && d.run(() => podcast(q.n + 1)) })));
  }

  function render() {
    const r = result();
    const saved = d.saved();
    const analyseBtn = progButton('analyse', { class: `${r ? 'btn btn-sm tp-ghost' : 'btn btn-primary'} tp-prog`, type: 'button', disabled: Boolean(busy),
      text: r ? '↻ Re-analyse' : 'Analyse all recordings', onclick: () => d.run(() => analyse(Boolean(r))) });
    if (!r) {
      host().replaceChildren(el('div', { class: 'tp-empty' },
        el('h3', { text: 'Tapes' }),
        el('p', { text: 'Turn every recording of this discussion into numbered questions and answers with who said what, hot spots, a clean enhanced recording and a podcast.' }),
        analyseBtn));
      return;
    }
    const allIds = r.qa.some((q) => q.clips.length) ? r.qa.flatMap((q) => q.clips) : d.allClips();
    const head = el('header', { class: 'tp-hero' },
      el('div', { class: 'tp-hero-t' },
        el('h3', { text: 'Tapes' }),
        el('div', { class: 'tp-stats' },
          el('span', { text: `${r.qa.length} questions` }), el('span', { text: `${r.hotspots.length} hot spots` }), el('span', { text: `~${r.minutes} min` }),
          el('span', { class: 'tp-stat-quiet', text: `analysed ${new Date(saved!.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })} · ${saved!.by}` }))),
      el('div', { class: 'tp-hero-acts' },
        el('button', { class: 'btn btn-primary tp-play', type: 'button', text: playing ? '■ Stop podcast' : '▶ Play podcast', onclick: () => (playing ? stop() : d.run(() => podcast())) }),
        analyseBtn));
    const tools = el('div', { class: 'tp-tools' },
      d.isAdmin ? el('div', { class: 'tp-tool' }, el('span', { class: 'tp-tool-k', text: 'Noise remover' }), noiseControl()) : null,
      el('div', { class: 'tp-tool' }, el('span', { class: 'tp-tool-k', text: 'Download' }),
        d.isAdmin ? progButton('audio', { class: 'tp-dl tp-prog', type: 'button', disabled: Boolean(busy), text: '♪ Enhanced audio · WAV', title: 'Only the questions and answers, in order: noise removed, silences cut, voices evened',
          onclick: () => d.run(() => downloadAudio(allIds, `group-${d.group()}-discussion.wav`)) }) : null,
        d.isAdmin && ready && ready.group === d.group() ? el('button', { class: 'tp-dl tp-save', type: 'button', text: '⬇ Save WAV', onclick: () => { const f = ready!; void saveFile(f.blob, f.name); } }) : null,
        el('button', { class: 'tp-dl', type: 'button', text: '≡ Q&A · Markdown', onclick: () => download(markdown(r), `group-${d.group()}-tapes.md`) })));

    const kinds = [...new Set(r.hotspots.map((h) => h.kind))];
    const hot = r.hotspots.length ? el('section', { class: 'tp-sec' },
      el('div', { class: 'tp-sub' }, el('h4', { text: `Hot spots · ${r.hotspots.length}` }),
        el('div', { class: 'tp-filters' }, el('button', { class: 'tp-chip', type: 'button', 'aria-pressed': String(!filter), text: 'All', onclick: () => { filter = ''; render(); } }),
          ...kinds.map((k) => el('button', { class: 'tp-chip', type: 'button', 'data-kind': k, 'aria-pressed': String(filter === k), text: `${KIND[k].icon} ${KIND[k].label} · ${r.hotspots.filter((h) => h.kind === k).length}`, onclick: () => { filter = filter === k ? '' : k; render(); } })))),
      el('ol', { class: 'tp-hots' }, ...r.hotspots.map((h, i) => ({ h, i })).filter(({ h }) => !filter || h.kind === filter).map(({ h, i }) => el('li', { 'data-kind': h.kind, 'data-hot': i },
        el('span', { class: 'tp-kind', text: `${KIND[h.kind].icon} ${KIND[h.kind].label}` }),
        el('div', { class: 'tp-hot-b' }, el('strong', { text: h.title }), el('p', { text: h.detail }), h.quote ? el('blockquote', { text: `${h.speaker ? `${h.speaker}: ` : ''}“${h.quote}”` }) : null),
        el('div', { class: 'tp-hot-acts' }, el('span', { class: 'mono dz-muted', text: mmss(h.at) }),
          h.qa ? el('button', { class: 'tp-link', type: 'button', text: `Q${h.qa}`, onclick: () => host().querySelector(`[data-qa="${h.qa}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }) }) : null,
          d.isAdmin && h.clips.length ? el('button', { class: 'tp-link', type: 'button', text: '▶ Play', onclick: () => d.run(() => playOne(h.clips)) }) : null))))) : null;

    const summary = el('p', { class: 'tp-summary', 'data-open': moreSummary ? 'true' : undefined, text: r.summary });
    const overview = el('section', { class: 'tp-sec tp-overview' },
      el('div', { class: 'tp-sub' }, el('h4', { text: 'Summary' })),
      summary,
      r.summary.length > 260 ? el('button', { class: 'tp-link', type: 'button', text: moreSummary ? 'Show less' : 'Show more', onclick: () => { moreSummary = !moreSummary; render(); } }) : null,
      el('div', { class: 'tp-cols' },
        r.strengths.length ? el('div', { class: 'tp-card', 'data-tone': 'good' }, el('h5', { text: `Strengths · ${r.strengths.length}` }), el('ul', {}, ...r.strengths.map((s) => el('li', { text: s })))) : null,
        r.gaps.length ? el('div', { class: 'tp-card', 'data-tone': 'bad' }, el('h5', { text: `Gaps · ${r.gaps.length}` }), el('ul', {}, ...r.gaps.map((s) => el('li', { text: s })))) : null));

    const qa = el('section', { class: 'tp-sec' }, el('div', { class: 'tp-sub' }, el('h4', { text: `Questions and answers · ${r.qa.length}` })),
      el('ol', { class: 'tp-qa' }, ...r.qa.map((q: TapeQA) => el('li', { 'data-qa': q.n, 'data-on': q.n === current ? 'true' : undefined, 'data-quality': q.quality || undefined },
        el('div', { class: 'tp-qa-h' }, el('span', { class: 'tp-n', text: String(q.n) }),
          el('div', { class: 'tp-qa-t' }, el('strong', { text: q.question }),
            el('span', { class: 'dz-hint', text: [q.component === null ? '' : d.label(q.component), q.student, `${mmss(q.start)}–${mmss(q.end)}`].filter(Boolean).join(' · ') })),
          q.quality ? el('span', { class: 'tp-q', 'data-quality': q.quality, text: q.quality }) : null),
        q.turns.length ? el('div', { class: 'tp-turns' }, ...q.turns.map((t) => el('p', { 'data-ta': /^ta$/i.test(t.speaker) ? 'true' : undefined }, el('b', { text: t.speaker }), el('span', { text: t.text })))) : null,
        el('p', { class: 'tp-ans' }, el('b', { text: 'Answer · ' }), q.answer),
        q.assessment ? el('p', { class: 'tp-assess' }, el('b', { text: 'Assessment · ' }), q.assessment) : null,
        el('div', { class: 'tp-qa-acts' },
          el('button', { class: 'tp-link', type: 'button', text: current === q.n && playing ? '■ Stop' : '▶ Podcast from here', onclick: () => (current === q.n && playing ? stop() : d.run(() => podcast(q.n))) }),
          d.isAdmin && answerOf(q).length ? progButton(`answer-${q.n}`, { class: 'tp-link tp-prog', type: 'button', text: '♪ Play answer', title: 'The student\'s answer only, from where they start answering', onclick: () => d.run(() => playOne(answerOf(q), q.n, q.answerAt ?? 0)) }) : null,
          d.isAdmin && q.clips.length ? progButton(`qa-${q.n}`, { class: 'tp-link tp-prog', type: 'button', text: '♪ Q&A', title: 'The question and the answer', onclick: () => d.run(() => playOne(q.clips, q.n, 0, `qa-${q.n}`)) }) : null)))));

    host().replaceChildren(...[nowPlaying(r), head, tools, el('section', { class: 'tp-sec' }, el('div', { class: 'tp-sub' }, el('h4', { text: 'Timeline' })), timeline(r)), overview, hot, qa].filter((x): x is HTMLElement => Boolean(x)));
  }

  return { render, stop };
}
