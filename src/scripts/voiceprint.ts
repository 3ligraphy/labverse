/**
 * A lightweight voice fingerprint computed in the browser, for telling the students of a group apart.
 *
 * A clip is decoded, cut into 2-second windows, and each window with enough speech becomes a 26-number print:
 * the mean and spread of 13 MFCCs (the classic speech features: a mel filterbank, log, DCT) over its voiced frames.
 * Prints of the same person sit close together, different people (above all different pitch and timbre) apart.
 * It is a heuristic, not biometrics: it works best in a quiet room with distinct voices, and the server only acts
 * on a clear majority of windows.
 */
const RATE = 16000;
const FRAME = 400; // 25 ms
const HOP = 160; // 10 ms
const FFT = 512;
const MELS = 26;
const CEPS = 13;
const WINDOW_S = 2;

let melBank: Float32Array[] | null = null;
function mel() {
  if (melBank) return melBank;
  const toMel = (f: number) => 2595 * Math.log10(1 + f / 700);
  const toHz = (m: number) => 700 * (10 ** (m / 2595) - 1);
  const lo = toMel(80);
  const hi = toMel(7600);
  const points = Array.from({ length: MELS + 2 }, (_, i) => Math.floor(((FFT + 1) * toHz(lo + ((hi - lo) * i) / (MELS + 1))) / RATE));
  melBank = Array.from({ length: MELS }, (_, m) => {
    const f = new Float32Array(FFT / 2 + 1);
    for (let k = points[m]; k < points[m + 1]; k++) f[k] = (k - points[m]) / Math.max(1, points[m + 1] - points[m]);
    for (let k = points[m + 1]; k < points[m + 2]; k++) f[k] = (points[m + 2] - k) / Math.max(1, points[m + 2] - points[m + 1]);
    return f;
  });
  return melBank;
}

/** in-place radix-2 FFT; returns the power spectrum (FFT/2+1 bins) */
function power(frame: Float32Array) {
  const re = new Float32Array(FFT);
  const im = new Float32Array(FFT);
  for (let i = 0; i < FRAME; i++) re[i] = frame[i] * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (FRAME - 1)));
  for (let i = 1, j = 0; i < FFT; i++) {
    let bit = FFT >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= FFT; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    for (let i = 0; i < FFT; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const wr = Math.cos(ang * k), wi = Math.sin(ang * k);
        const xr = re[i + k + len / 2] * wr - im[i + k + len / 2] * wi;
        const xi = re[i + k + len / 2] * wi + im[i + k + len / 2] * wr;
        re[i + k + len / 2] = re[i + k] - xr; im[i + k + len / 2] = im[i + k] - xi;
        re[i + k] += xr; im[i + k] += xi;
      }
    }
  }
  const p = new Float32Array(FFT / 2 + 1);
  for (let k = 0; k <= FFT / 2; k++) p[k] = (re[k] * re[k] + im[k] * im[k]) / FFT;
  return p;
}

function mfcc(frame: Float32Array) {
  const p = power(frame);
  const logs = mel().map((f) => { let e = 0; for (let k = 0; k < f.length; k++) e += f[k] * p[k]; return Math.log(e + 1e-10); });
  return Array.from({ length: CEPS }, (_, c) => logs.reduce((a, v, m) => a + v * Math.cos((Math.PI * c * (m + 0.5)) / MELS), 0));
}

/** 16 kHz mono samples of a recorded clip */
async function samples(blob: Blob): Promise<Float32Array | null> {
  try {
    const ctx = new OfflineAudioContext(1, 1, RATE);
    const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
    const length = Math.ceil(decoded.duration * RATE);
    const off = new OfflineAudioContext(1, length, RATE);
    const src = off.createBufferSource();
    src.buffer = decoded;
    src.connect(off.destination);
    src.start();
    return (await off.startRendering()).getChannelData(0);
  } catch { return null; }
}

/** One print per 2-second window with enough speech (empty when the clip cannot be decoded or is silent). */
export async function voiceprints(blob: Blob): Promise<number[][]> {
  return (await analyseClip(blob)).prints;
}

/**
 * The clip's voiceprints and how close the speaker was to this microphone: the speech-to-noise ratio in dB (speech
 * frames against the quiet floor). The laptop nearer the person speaking hears them louder over the room noise.
 */
export async function analyseClip(blob: Blob): Promise<{ prints: number[][]; snr: number | null }> {
  const x = await samples(blob);
  if (!x) return { prints: [], snr: null };
  const frames: { e: number; c: number[] }[] = [];
  for (let at = 0; at + FRAME <= x.length; at += HOP) {
    const f = x.subarray(at, at + FRAME);
    let e = 0;
    for (let i = 0; i < f.length; i++) e += f[i] * f[i];
    frames.push({ e: e / FRAME, c: [] });
  }
  if (!frames.length) return { prints: [], snr: null };
  // speech frames: well above the clip's quiet floor
  const sorted = frames.map((f) => f.e).sort((a, b) => a - b);
  const floor = sorted[Math.floor(sorted.length * 0.2)];
  const gate = Math.max(floor * 6, 1e-6);
  const speech = frames.filter((f) => f.e >= gate);
  const snr = speech.length >= 20 ? Math.round(10 * Math.log10(speech.reduce((a, f) => a + f.e, 0) / speech.length / Math.max(floor, 1e-9)) * 10) / 10 : null;
  const per = Math.round((WINDOW_S * RATE) / HOP);
  const prints: number[][] = [];
  for (let w = 0; w * per < frames.length; w++) {
    const cs: number[][] = [];
    for (let i = w * per; i < Math.min(frames.length, (w + 1) * per); i++) {
      if (frames[i].e < gate) continue;
      cs.push(mfcc(x.subarray(i * HOP, i * HOP + FRAME)));
    }
    if (cs.length < per * 0.3) continue; // too little speech in this window
    const mean = Array.from({ length: CEPS }, (_, c) => cs.reduce((a, v) => a + v[c], 0) / cs.length);
    const sd = Array.from({ length: CEPS }, (_, c) => Math.sqrt(cs.reduce((a, v) => a + (v[c] - mean[c]) ** 2, 0) / cs.length));
    // c0 is loudness: left out so distance to the microphone matters less
    prints.push([...mean.slice(1), ...sd.slice(1)].map((v) => Math.round(v * 100) / 100));
  }
  return { prints: prints.slice(0, 15), snr };
}

/** The average of several prints (an enrolment sample). */
export function centroid(prints: number[][]): number[] | null {
  if (!prints.length) return null;
  return prints[0].map((_, i) => Math.round((prints.reduce((a, p) => a + p[i], 0) / prints.length) * 100) / 100);
}

/** what goes with a clip upload: its mic level in the query, its voiceprints in a header */
export async function clipMeta(blob: Blob): Promise<{ query: string; headers: Record<string, string> }> {
  try {
    const { prints, snr } = await analyseClip(blob);
    return { query: snr === null ? '' : `&snr=${snr}`, headers: prints.length ? { 'x-voiceprints': JSON.stringify(prints) } : {} };
  } catch { return { query: '', headers: {} }; }
}

/** Records a short voice sample from a stream and returns its print (null when too quiet or short). */
export async function sampleVoice(stream: MediaStream, seconds = 5): Promise<number[] | null> {
  const parts: Blob[] = [];
  const rec = new MediaRecorder(stream);
  rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
  const done = new Promise<void>((resolve) => { rec.onstop = () => resolve(); });
  rec.start();
  await new Promise((r) => setTimeout(r, seconds * 1000));
  rec.stop();
  await done;
  return centroid(await voiceprints(new Blob(parts, { type: rec.mimeType || parts[0]?.type })));
}
