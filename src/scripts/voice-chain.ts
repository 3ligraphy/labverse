/**
 * The microphone, prepared for speech: the browser's own voice processing (voice isolation where supported,
 * noise suppression, echo cancellation, automatic gain), then a speech-band filter (85 Hz high-pass for hum and
 * desk thumps, 7.5 kHz low-pass for hiss and clatter) and a gentle compressor so the person speaking stands out
 * over the room. Recorders use `stream` (processed); stop everything with `close()`.
 */
export type SpeechInput = { stream: MediaStream; raw: MediaStream; close: () => void };

export async function speechInput(): Promise<SpeechInput> {
  const constraints: MediaTrackConstraints & { voiceIsolation?: boolean } = {
    echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1,
    // Chrome 135+: isolates the voice nearest the microphone; ignored where unsupported
    voiceIsolation: true,
  };
  const raw = await navigator.mediaDevices.getUserMedia({ audio: constraints });
  let ctx: AudioContext | undefined;
  try {
    ctx = new AudioContext();
    const src = ctx.createMediaStreamSource(raw);
    const high = ctx.createBiquadFilter();
    high.type = 'highpass'; high.frequency.value = 85; high.Q.value = 0.7;
    const low = ctx.createBiquadFilter();
    low.type = 'lowpass'; low.frequency.value = 7500; low.Q.value = 0.7;
    // presence lift: consonants (and so recognition) live around 2-4 kHz
    const presence = ctx.createBiquadFilter();
    presence.type = 'peaking'; presence.frequency.value = 3000; presence.Q.value = 1; presence.gain.value = 3;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -28; comp.knee.value = 12; comp.ratio.value = 3; comp.attack.value = 0.005; comp.release.value = 0.2;
    const out = ctx.createMediaStreamDestination();
    src.connect(high).connect(low).connect(presence).connect(comp).connect(out);
    void ctx.resume().catch(() => {});
    const close = () => { raw.getTracks().forEach((t) => t.stop()); void ctx?.close().catch(() => {}); };
    return { stream: out.stream, raw, close };
  } catch {
    // no Web Audio: record the browser-processed microphone as it is
    void ctx?.close().catch(() => {});
    return { stream: raw, raw, close: () => raw.getTracks().forEach((t) => t.stop()) };
  }
}
