import { WIRELESS_AI_POLICY, WIRELESS_MODULE, WIRELESS_RUBRIC } from '../wireless/project.ts';
/**
 * group: the category (big component) this sub-component belongs to, e.g. "Demo presentation".
 * scope: whether one mark covers the whole group or each member gets their own (see scopeOf for the default).
 */
export type Criterion = { label: string; max: number; guidance: string; group?: string; scope?: Scope };
export type Scope = 'group' | 'individual';
/** The criterion's scope: as saved, else "individual" when its label or category says individual, else "group". */
export function scopeOf(c: Pick<Criterion, 'label' | 'group' | 'scope'>): Scope {
  if (c.scope === 'group' || c.scope === 'individual') return c.scope;
  const text = `${c.group ?? ''} ${c.label}`.toLowerCase();
  if (/individual/.test(text)) return 'individual';
  return 'group';
}
export type CriterionGroup = { name: string; indices: number[]; max: number };
/** Categories in order of first appearance; a criterion without a category forms its own one-item group. */
export function groupsOf(rubric: Criterion[]): CriterionGroup[] {
  const out: CriterionGroup[] = [];
  const byName = new Map<string, CriterionGroup>();
  rubric.forEach((c, i) => {
    const name = c.group?.trim();
    const g = name ? byName.get(name) : undefined;
    if (g) { g.indices.push(i); g.max = Math.round((g.max + c.max) * 100) / 100; return; }
    const ng = { name: name || c.label, indices: [i], max: c.max };
    out.push(ng);
    if (name) byName.set(name, ng);
  });
  return out;
}
/**
 * Whether a new rubric may be saved over the current one: a full replacement only while no session has a score;
 * otherwise saved components keep their position, label and maximum (category and guidance may change).
 */
export function rubricChangeAllowed(current: Criterion[], next: Criterion[], anyScores: boolean): boolean {
  if (!anyScores) return true;
  return !current.some((c, i) => next[i]?.label !== c.label || next[i]?.max !== c.max);
}
/**
 * by: the student who booked it. draft: a day still waiting for its real date, hidden from students.
 * kind 'break': staff turned this time into a break (never bookable; `label` names it, e.g. "Lunch").
 * note: a staff note on the slot. moved: staff moved the group here from another time (shown to the group).
 */
export type Slot = {
  id: string; start: string; minutes: number; group?: number; by?: string; draft?: boolean;
  kind?: 'break'; label?: string; note?: string; moved?: { from: string; at: string };
  /** sent to clients only: the day's room */ location?: string;
};
export const isBreak = (s: Pick<Slot, 'kind'>) => s.kind === 'break';
/** `ta`: the email of the TA assigned to run this group's discussion */
/** members: student IDs of the group from the submissions; any of them may book for the group, like the leader */
/** `ta2`: a second TA on the same discussion (final discussions are run by two TAs) */
export type Team = { number: number; leader: string; ta?: string; ta2?: string; members?: string[] };
/** Every TA on the group's discussion: the assigned TA, then the second one. */
export const tasOf = (t: Pick<Team, 'ta' | 'ta2'> | null | undefined) => [t?.ta, t?.ta2].filter((x): x is string => Boolean(x));
/** The student may book for this group: its leader or one of its members. */
export const canBook = (t: Team, id: string) => Boolean(id) && (t.leader === id || Boolean(t.members?.includes(id)));
export type StaffMember = { email: string; name: string };
/** AI usage rule: above `threshold`% AI-generated code, `perStep` marks off per started `step`%, at most `cap`. */
export type AiPolicy = { threshold: number; step: number; perStep: number; cap: number; /** marks lost when a student cannot explain AI-generated code (default 2) */ explain?: number };
export const DEFAULT_AI_POLICY: AiPolicy = { threshold: 40, step: 10, perStep: 1, cap: 5, explain: 2 };
/** Marks lost when a student cannot explain AI-generated code (brief 26CSCI38H). */
export const EXPLAIN_PENALTY = 2;
/** locations: the room of each discussion day, by Cairo date (YYYY-MM-DD) */
/** proposals: modules with a marked proposal (wireless): group number → proposal grade, out of the module's proposal scale */
export type Config = { /** paid AI first (OpenRouter, for analysis and speech); on unless switched off */ paidAi?: boolean; rubric: Criterion[]; teams: Team[]; slots: Slot[]; source: string; revision: number; rubricRevision: number; aiPolicy?: AiPolicy; locations?: Record<string, string>; proposals?: Record<string, number> };
export type Score = { value: number; by: string; at: string; version: string };
export type Discussion = {
  status: 'live' | 'finished'; by: string; at: string; transcript: string; evidence: string;
  scores: Record<number, Score>; clips: Clip[]; revision: number; notesRevision: number;
  /** per marking component: the student's answer (transcript) and the marker's own comment */
  parts?: Record<number, Part>;
  /** live transcript pieces from both microphones (TA laptop and students' screen); see mergeLive */
  live?: LiveEntry[];
  /** the whole discussion in a few bullet points (the general transcript), written by the assistant */
  overview?: { bullets: string[]; at: string };
  /** the last AI analysis and communication reading, kept so they survive reloads and other laptops see them */
  analysis?: { result: Record<string, unknown>; at: string; by: string; /** fingerprint of what it was made from */ hash?: string; /** made without seeing the entered marks */ blind?: boolean };
  /** the Tapes tab: every recording analysed into numbered questions and answers, and a podcast script */
  tapes?: { result: TapesResult; at: string; by: string; hash: string };
  /** auto-mark drafts and polished comments not yet applied or dismissed */
  aiPending?: { drafts: Record<string, Draft>; polished: Record<string, string>; at: string };
  sentimentSaved?: { overall: Sentiment | null; components: { index: number; sentiment: Sentiment }[]; voice: unknown; at: string; by: string };
  /** pick the student on individual components from their voice (default on; acts only with voice samples) */
  autoSpeaker?: boolean;
  /** individual components: each student's own answer, transcript and comment (parts holds group components) */
  memberParts?: Record<string, Record<number, Part>>;
  /** the generated AI report (the marker report is built from the marker's own data) */
  report?: AiReport;
  /** timing: first start, planned length, end, why it started late, and every event */
  startedAt?: string; endedAt?: string; plannedMinutes?: number; lateReason?: string;
  timeline?: { at: string; by: string; event: string; note?: string }[];
  /** share (0–100) of the implementation that is AI-generated: set by staff, or an assistant estimate staff applied */
  aiShare?: AiShare;
  /** the students could not explain AI-generated code (−EXPLAIN_PENALTY); a member's own flag in memberAi overrides it */
  explainPenalty?: boolean;
  /** individual-scope marks: student ID → component index → score (group-scope marks stay in `scores`) */
  memberScores?: Record<string, Record<number, Score>>;
  /** the marker's comment on one member */
  memberNotes?: Record<string, string>;
  /** per member: could not explain AI-generated code (the AI share itself stays group-level) */
  memberAi?: Record<string, { explainPenalty?: boolean }>;
  /** student IDs absent from the discussion: their total is 0 */
  absent?: string[];
};
export type MemberTotal = { raw: number; aiDeduction: number; explainDeduction: number; deductions: number; total: number; absent: boolean };
type MemberSession = Pick<Discussion, 'scores' | 'aiShare' | 'explainPenalty' | 'memberScores' | 'memberAi' | 'absent'>;
/**
 * One member's discussion total: the group-scope marks plus that member's individual-scope marks, minus the group's
 * AI share deduction and the member's own explain penalty. An individual component the member has no mark for falls
 * back to a group-level mark saved there before scopes existed. Absent members get 0.
 */
export function memberTotal(session: Partial<MemberSession> | null | undefined, rubric: Criterion[], policy: AiPolicy = DEFAULT_AI_POLICY, studentId: string): MemberTotal {
  const absent = Boolean(session?.absent?.includes(studentId));
  const own = session?.memberScores?.[studentId] ?? {};
  const scores = session?.scores ?? {};
  let raw = 0;
  rubric.forEach((c, i) => {
    const s = scopeOf(c) === 'individual' ? own[i] ?? scores[i] : scores[i];
    raw += Number(s?.value) || 0;
  });
  const flag = session?.memberAi?.[studentId]?.explainPenalty;
  const explain = (typeof flag === 'boolean' ? flag : Boolean(session?.explainPenalty)) ? policy.explain ?? EXPLAIN_PENALTY : 0;
  const ai = aiDeduction(session?.aiShare?.value, policy);
  const r = (v: number) => Math.round(v * 100) / 100;
  if (absent) return { raw: 0, aiDeduction: 0, explainDeduction: 0, deductions: 0, total: 0, absent };
  return { raw: r(raw), aiDeduction: ai, explainDeduction: explain, deductions: ai + explain, total: r(Math.max(0, raw - ai - explain)), absent };
}
/** The grade on the coursework sheet as staff read it: the letter, "Not complete" once the discussion is over but a mark is missing, else a dash. */
export const gradeText = (r: { grade: string; status: string }) => r.grade || (r.status === 'Done' || r.status === 'Absent' ? 'Not complete' : '—');
/** The group's figure: the average total of the members present (absent members are left out); null when none is present. */
export function groupAverage(totals: { total: number; absent: boolean }[]): number | null {
  const present = totals.filter((t) => !t.absent);
  return present.length ? Math.round((present.reduce((a, t) => a + t.total, 0) / present.length) * 100) / 100 : null;
}
export type AiShare = { value: number; by: string; at: string; source: 'ta' | 'ai'; note?: string };

/** The course's AI usage policy, with defaults for anything missing or invalid. */
export function policyOf(config: Pick<Config, 'aiPolicy'> | null | undefined): AiPolicy {
  const p = (config?.aiPolicy ?? {}) as Partial<AiPolicy>;
  const ok = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
  return {
    threshold: ok(p.threshold, 0, 100) ? p.threshold : DEFAULT_AI_POLICY.threshold,
    step: ok(p.step, 0.01, 100) ? p.step : DEFAULT_AI_POLICY.step,
    perStep: ok(p.perStep, 0, 100) ? p.perStep : DEFAULT_AI_POLICY.perStep,
    cap: ok(p.cap, 0, 1000) ? p.cap : DEFAULT_AI_POLICY.cap,
    explain: ok(p.explain, 0, 100) ? p.explain : DEFAULT_AI_POLICY.explain,
  };
}
/** Validates a policy sent by an admin. */
export function aiPolicyFrom(v: unknown): AiPolicy {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const n = (x: unknown) => typeof x === 'number' && Number.isFinite(x);
  if (!n(o.threshold) || (o.threshold as number) < 0 || (o.threshold as number) > 100) return fail('The threshold must be 0 to 100%.');
  if (!n(o.step) || (o.step as number) < 1 || (o.step as number) > 100) return fail('The step must be 1 to 100%.');
  if (!n(o.perStep) || (o.perStep as number) < 0 || (o.perStep as number) > 100) return fail('Marks per step must be 0 to 100.');
  if (!n(o.cap) || (o.cap as number) < 0 || (o.cap as number) > 1000) return fail('The cap must be 0 to 1000 marks.');
  const explain = n(o.explain) && (o.explain as number) >= 0 && (o.explain as number) <= 100 ? o.explain as number : DEFAULT_AI_POLICY.explain;
  return { threshold: o.threshold as number, step: o.step as number, perStep: o.perStep as number, cap: o.cap as number, explain };
}
/** Marks deducted for an AI share: 0 up to the threshold, then perStep per started step, capped. */
export function aiDeduction(share: number | null | undefined, policy: AiPolicy = DEFAULT_AI_POLICY): number {
  if (typeof share !== 'number' || !Number.isFinite(share) || share <= policy.threshold) return 0;
  // a tiny epsilon keeps 50.0000001 (float noise) in the 41–50 band
  return Math.min(policy.cap, Math.ceil((share - policy.threshold) / policy.step - 1e-9) * policy.perStep);
}
export type FinalTotal = { raw: number; aiDeduction: number; explainDeduction: number; total: number };
/** The discussion total after the AI usage deductions (never below zero). */
export function finalTotal(scores: Record<number, { value: number }> | null | undefined, rubric: Criterion[], session: Pick<Discussion, 'aiShare' | 'explainPenalty'> | null | undefined, policy: AiPolicy = DEFAULT_AI_POLICY): FinalTotal {
  const raw = Object.entries(scores ?? {}).filter(([i]) => !rubric.length || rubric[Number(i)]).reduce((a, [, s]) => a + (Number(s?.value) || 0), 0);
  const ai = aiDeduction(session?.aiShare?.value, policy);
  const explain = session?.explainPenalty ? policy.explain ?? EXPLAIN_PENALTY : 0;
  const r = (v: number) => Math.round(v * 100) / 100;
  return { raw: r(raw), aiDeduction: ai, explainDeduction: explain, total: r(Math.max(0, raw - ai - explain)) };
}
export const LATE_REASONS: Record<string, string> = { 'group-late': 'Group arrived late', overrun: 'Previous discussion ran over', staff: 'Staff delay', technical: 'Technical problem', other: 'Other' };

/**
 * Expected start of each booked group today given delays: a group cannot start before the previous discussion in
 * the same run ends. Uses actual start/end where known, planned length otherwise.
 */
export function projectStarts(slots: Slot[], state: Map<number, { startedAt?: string; endedAt?: string; plannedMinutes?: number }>, now = Date.now()): Map<number, { scheduled: number; expected: number; actual?: number; ended?: number }> {
  const out = new Map<number, { scheduled: number; expected: number; actual?: number; ended?: number }>();
  let free = 0;
  for (const s of [...slots].filter((x) => x.group).sort((a, b) => a.start.localeCompare(b.start))) {
    const scheduled = Date.parse(s.start);
    const st = state.get(s.group!);
    const actual = st?.startedAt ? Date.parse(st.startedAt) : undefined;
    const ended = st?.endedAt ? Date.parse(st.endedAt) : undefined;
    const length = (st?.plannedMinutes ?? s.minutes) * 60000;
    // a new day or a long gap resets the chain
    if (free && scheduled - free > 3 * 3600000) free = 0;
    const expected = actual ?? Math.max(scheduled, free, actual === undefined && scheduled < now && !ended ? now : 0);
    out.set(s.group!, { scheduled, expected, actual, ended });
    free = ended ?? Math.max(expected + length, actual !== undefined && !ended ? now : 0);
  }
  return out;
}
/** voice: speech-timing signals of the answer clips recorded into this component (approximate) */
export type Part = { answer: string; comment: string; by: string; at: string; voice?: VoiceSummary;
  /** the transcript cleaned by the assistant: only the TA–student exchange, "TA:"/"Student:" lines, with a summary.
   *  rawLen: how much of `answer` it covers (newer speech is shown after it until the next clean) */
  clean?: { text: string; summary: string; at: string; rawLen: number; removed?: number } };
/** A recorded clip. `index`/`kind`: the component and side (question or answer) it was recorded into, when known. */
export type Clip = { id: string; at: string; index?: number; kind?: 'q' | 'a'; voice?: VoiceMetrics; /** which microphone: the TA's laptop (default) or the students' screen */ source?: 'ta' | 'student'; /** individual components: the student being asked when the clip started */ member?: string; /** speech-to-noise ratio (dB) at the microphone */ snr?: number; /** the student the voice matched, when speaker detection decided */ speaker?: string };

/**
 * One transcribed clip of a component's answer. Both laptops record the same conversation at the same time; where a
 * TA clip and a student clip overlap in time, only the better transcription (recognition certainty, then length) is
 * kept in the answer: `used` marks the pieces that are in it.
 */
export type LiveEntry = { clip: string; index: number; /** individual components: whose answer */ member?: string; /** side talk: kept out of every answer */ offTopic?: boolean; /** speech-to-noise ratio (dB) at this microphone: the nearer one hears the speaker louder */ snr?: number; source: 'ta' | 'student'; /** ms since epoch */ start: number; end: number; text: string; clarity: number | null; words: number; used: boolean };

/** Appends transcribed speech to an answer: a new line after a "Q:" line, otherwise it continues the last line. */
export function appendAnswer(prev: string, text: string) {
  const t = text.trim();
  if (!t) return prev;
  const p = prev.trimEnd();
  const last = p.split('\n').pop() ?? '';
  return (!p || /^Q:/i.test(last.trim()) ? [p, t].filter(Boolean).join('\n') : `${p} ${t}`).slice(0, 8000);
}

const overlap = (a: Pick<LiveEntry, 'start' | 'end'>, b: Pick<LiveEntry, 'start' | 'end'>) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
/**
 * How good a transcription is: recognition certainty, how much speech it caught compared with the other, and (when
 * both laptops measured it) which microphone was nearer the speaker: a higher speech-to-noise ratio.
 */
const quality = (e: LiveEntry, words: number, withSnr = false) => {
  const share = words ? Math.min(1, e.words / words) : 0;
  if (!withSnr) return (e.clarity ?? 50) * 0.7 + share * 30;
  const near = Math.min(1, Math.max(0, ((e.snr ?? 0) - 5) / 25)); // 5 dB (far, noisy) … 30 dB (close, clean)
  return (e.clarity ?? 50) * 0.45 + share * 20 + near * 35;
};

/**
 * Adds a transcribed clip to the component's answer. A clip that overlaps (by half the shorter clip or more) a used
 * clip from the OTHER microphone competes with it: the better one stays in the answer, replacing the other's text
 * where it still appears unchanged; the worse one is kept unused. Returns the new answer and live list.
 */
export function mergeLive(answer: string, live: LiveEntry[], entry: LiveEntry): { answer: string; live: LiveEntry[]; used: boolean } {
  const list = live.filter((e) => e.clip !== entry.clip);
  if (!entry.text.trim()) return { answer, live: [...list, { ...entry, used: false }].slice(-800), used: false };
  const rivals = list.filter((e) => e.used && e.index === entry.index && (e.member ?? '') === (entry.member ?? '') && e.source !== entry.source
    && overlap(e, entry) >= 0.5 * Math.min(e.end - e.start, entry.end - entry.start));
  if (!rivals.length) return { answer: appendAnswer(answer, entry.text), live: [...list, { ...entry, used: true }].slice(-800), used: true };
  const words = Math.max(entry.words, ...rivals.map((r) => r.words));
  const withSnr = typeof entry.snr === 'number' && rivals.every((r) => typeof r.snr === 'number');
  const best = Math.max(...rivals.map((r) => quality(r, words, withSnr)));
  // a small margin so the two laptops don't swap text back and forth on near-equal clips
  if (quality(entry, words, withSnr) <= best + 3) return { answer, live: [...list, { ...entry, used: false }].slice(-800), used: false };
  let next = answer;
  let placed = false;
  for (const r of rivals) {
    const at = next.lastIndexOf(r.text.trim());
    if (at < 0) continue; // the marker edited that text: leave it
    next = next.slice(0, at) + (placed ? '' : entry.text.trim()) + next.slice(at + r.text.trim().length);
    placed = true;
  }
  if (!placed) return { answer, live: [...list, { ...entry, used: false }].slice(-800), used: false };
  next = next.replace(/ {2,}/g, ' ').slice(0, 8000);
  return { answer: next, live: [...list.map((e) => rivals.includes(e) ? { ...e, used: false } : e), { ...entry, used: true }].slice(-800), used: true };
}
/** Measurable speech signals of one clip, from the speech-to-text segments. Approximate, never a mark. */
export type VoiceMetrics = {
  /** seconds */ duration: number; words: number; /** words per minute */ rate: number;
  /** gaps over PAUSE_S between segments, their total seconds, and gaps over LONG_SILENCE_S */ pauses: number; pauseSeconds: number; longSilences: number;
  /** mean avg_logprob of the segments (recognition certainty, a clarity proxy) */ logprob: number | null;
  /** share (0–1) of the clip in segments the recogniser judged to be no speech */ noSpeech: number;
  fillers: number;
};
export type VoiceSummary = VoiceMetrics & { clips: number; fillersPerMin: number; pausesPerMin: number; /** 0–100 from logprob */ clarity: number | null };
/** Communication signals (not emotion detection): from the transcript and speech timing. Never changes marks. */
export type Sentiment = {
  confidence: number | null; clarity: number | null; engagement: number | null;
  tone: string; stress: string[]; evidence: string[]; notes: string;
};
export type ReportTiming = {
  booked: string | null; started: string | null; ended: string | null; plannedMinutes: number | null;
  actualMinutes: number | null; delayMinutes: number | null; overrunMinutes: number | null; lateReason: string | null;
};
export type AiReport = {
  at: string; by: string; summary: string; recommendation: { total: number | null; band: string; rationale: string };
  items: { index: number; asked: string[]; answer: string; score: number | null; assessment: string; modelAnswer: string; sentiment?: Sentiment; markerScore?: number | null }[];
  strengths: string[]; improvements: string[];
  /** full analysis (reports generated before it existed lack these) */
  full?: boolean; timing?: ReportTiming; timingNote?: string; sentiment?: Sentiment; voice?: VoiceSummary | null;
  participation?: string[]; risks?: string[]; followUp?: string[];
};

/* ------------------------------------------------------------ voice signals */

export const PAUSE_S = 1.2;
export const LONG_SILENCE_S = 3;
export type Segment = { start: number; end: number; text?: string; avg_logprob?: number; no_speech_prob?: number };
const FILLERS = new Set(['يعني', 'اه', 'آه', 'اها', 'امم', 'اممم', 'ممم', 'مم', 'ام', 'طيب', 'uh', 'uhm', 'um', 'umm', 'erm', 'hmm', 'like', 'ah', 'eh']);
const tokens = (text: string) => text.toLowerCase().split(/[\s.,!?؟،؛;:"'()[\]{}…\-–—]+/u).filter(Boolean);
/** Arabic and English filler words ("يعني", "امم", "uh", "like", "you know"…) in a transcript. */
export function countFillers(text: string) {
  const t = tokens(text);
  let n = 0;
  t.forEach((w, i) => { if (FILLERS.has(w)) n++; else if (w === 'you' && t[i + 1] === 'know') n++; });
  return n;
}
const round = (v: number, d = 1) => Math.round(v * 10 ** d) / 10 ** d;

/** Per-clip voice metrics from Whisper verbose_json segments. */
export function voiceMetrics(segments: Segment[], text: string, duration?: number): VoiceMetrics {
  const segs = segments.filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end)).sort((a, b) => a.start - b.start);
  const length = Number.isFinite(duration) && duration! > 0 ? duration! : segs.length ? Math.max(...segs.map((s) => s.end)) : 0;
  const words = tokens(text).length;
  let pauses = 0, pauseSeconds = 0, longSilences = 0;
  for (let i = 1; i < segs.length; i++) {
    const gap = segs[i].start - segs[i - 1].end;
    if (gap > PAUSE_S) { pauses++; pauseSeconds += gap; }
    if (gap > LONG_SILENCE_S) longSilences++;
  }
  const scored = segs.filter((s) => typeof s.avg_logprob === 'number');
  const span = (s: Segment) => Math.max(0, s.end - s.start);
  const scoredTime = scored.reduce((a, s) => a + span(s), 0);
  const logprob = scored.length ? (scoredTime ? scored.reduce((a, s) => a + s.avg_logprob! * span(s), 0) / scoredTime : scored.reduce((a, s) => a + s.avg_logprob!, 0) / scored.length) : null;
  const silent = segs.filter((s) => (s.no_speech_prob ?? 0) > 0.5).reduce((a, s) => a + span(s), 0);
  const speech = segs.reduce((a, s) => a + span(s), 0);
  return {
    duration: round(length), words, rate: length > 0 ? Math.round(words / (length / 60)) : 0,
    pauses, pauseSeconds: round(pauseSeconds), longSilences, logprob: logprob === null ? null : round(logprob, 3),
    noSpeech: speech ? round(silent / speech, 2) : 0, fillers: countFillers(text),
  };
}

/** Recognition certainty (mean avg_logprob, about −1.2 … 0) mapped to 0–100. */
export const clarityOf = (logprob: number | null) => logprob === null ? null : Math.round(Math.min(100, Math.max(0, (1 + logprob / 1.2) * 100)));

/** Aggregates the students' answer clips (question clips are the marker's voice and are left out). */
export function voiceSummary(clips: { kind?: 'q' | 'a'; voice?: VoiceMetrics }[]): VoiceSummary | null {
  const vs = clips.filter((c) => c.kind !== 'q' && c.voice && c.voice.duration > 0).map((c) => c.voice!);
  if (!vs.length) return null;
  const sum = (f: (v: VoiceMetrics) => number) => vs.reduce((a, v) => a + f(v), 0);
  const duration = sum((v) => v.duration);
  const words = sum((v) => v.words);
  const withLp = vs.filter((v) => v.logprob !== null);
  const lpTime = withLp.reduce((a, v) => a + v.duration, 0);
  const logprob = withLp.length && lpTime ? round(withLp.reduce((a, v) => a + v.logprob! * v.duration, 0) / lpTime, 3) : null;
  const minutes = duration / 60;
  const fillers = sum((v) => v.fillers);
  const pauses = sum((v) => v.pauses);
  return {
    clips: vs.length, duration: round(duration), words, rate: minutes ? Math.round(words / minutes) : 0,
    pauses, pauseSeconds: round(sum((v) => v.pauseSeconds)), longSilences: sum((v) => v.longSilences),
    logprob, clarity: clarityOf(logprob), noSpeech: round(sum((v) => v.noSpeech * v.duration) / duration, 2), fillers,
    fillersPerMin: minutes ? round(fillers / minutes) : 0, pausesPerMin: minutes ? round(pauses / minutes) : 0,
  };
}

/** Booked vs started vs ended, from the session and its slot. Minutes are rounded; null when unknown. */
export function reportTiming(s: Pick<Discussion, 'startedAt' | 'endedAt' | 'plannedMinutes' | 'lateReason'>, slot?: { start: string } | null): ReportTiming {
  const mins = (a?: string | null, b?: string | null) => a && b ? Math.round((Date.parse(b) - Date.parse(a)) / 60000) : null;
  const actual = mins(s.startedAt, s.endedAt);
  return {
    booked: slot?.start ?? null, started: s.startedAt ?? null, ended: s.endedAt ?? null, plannedMinutes: s.plannedMinutes ?? null,
    actualMinutes: actual, delayMinutes: mins(slot?.start, s.startedAt),
    overrunMinutes: actual !== null && s.plannedMinutes ? actual - s.plannedMinutes : null,
    lateReason: s.lateReason ? LATE_REASONS[s.lateReason] ?? s.lateReason : null,
  };
}

/** Normalises an AI sentiment object (scores clamped to 0–100, strings trimmed). */
export function sentimentFrom(v: unknown): Sentiment | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  const pct = (x: unknown) => typeof x === 'number' && Number.isFinite(x) ? Math.round(Math.min(100, Math.max(0, x))) : null;
  const str = (x: unknown, max = 600) => typeof x === 'string' ? x.trim().slice(0, max) : '';
  const list = (x: unknown) => Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string' && Boolean(s.trim())).map((s) => s.trim().slice(0, 300)).slice(0, 5) : [];
  return { confidence: pct(o.confidence), clarity: pct(o.clarity), engagement: pct(o.engagement), tone: str(o.tone, 40).toLowerCase(), stress: list(o.stress), evidence: list(o.evidence), notes: str(o.notes) };
}
export const defaultModule = 'mobile-development';
/** Modules that run project discussions without a catalogue card (open modules), with their display titles. */
export const OPEN_DISCUSSION_COURSES: { slug: string; title: string }[] = [{ slug: WIRELESS_MODULE, title: 'Wireless Networks' }];
/** The course title for a discussion page: its catalogue card, else an open module, else the slug in words. */
export const discussionTitle = (module: string, cards: { slug: string; title: string }[] = []) =>
  cards.find((c) => c.slug === module)?.title ?? OPEN_DISCUSSION_COURSES.find((c) => c.slug === module)?.title ?? module.replaceAll('-', ' ');
/** A leader can cancel or change their own reservation until this long before it starts. */
export const CHANGE_WINDOW_MS = 2 * 60 * 60 * 1000;
export const MAX_SLOTS = 500;
export const MAX_TEAMS = 500;
export const emptyConfig = (): Config => ({ rubric: [], teams: [], slots: [], source: '', revision: 0, rubricRevision: 0 });
/**
 * A module's saved discussion config with its shipped defaults filled in: Wireless Networks starts from its final
 * project marking scheme (src/lib/wireless/project.ts) and its no-deduction AI policy until staff save their own.
 */
export function withDefaults(module: string, value: unknown): Config {
  const config = (value as Config | null) ?? emptyConfig();
  if (module !== WIRELESS_MODULE) return config;
  return { ...config, rubric: config.rubric?.length ? config.rubric : WIRELESS_RUBRIC.map((c) => ({ ...c })), aiPolicy: config.aiPolicy ?? { ...WIRELESS_AI_POLICY } };
}
export const moduleSlug = (s: string) => /^[a-z0-9][a-z0-9-]{0,79}$/.test(s);
export const groupId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= 9999;
export const studentId = (s: unknown): s is string => typeof s === 'string' && /^[A-Z0-9-]{3,20}$/.test(s);
export const fail = (message: string, status = 400): never => { throw new DiscussionError(message, status); };
export class DiscussionError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export function rubricFrom(input: unknown): Criterion[] {
  if (!Array.isArray(input) || !input.length || input.length > 30) return fail('Enter 1 to 30 marking components.');
  return input.map((row) => {
    const label = typeof row?.label === 'string' ? row.label.trim() : '';
    const guidance = typeof row?.guidance === 'string' ? row.guidance.trim() : '';
    const max = row?.max;
    const group = typeof row?.group === 'string' ? row.group.trim().slice(0, 80) : '';
    if (!label || label.length > 160 || guidance.length > 2000 || !Number.isFinite(max) || max <= 0 || max > 1000) {
      return fail('Every component needs a label and a maximum between 0 and 1000, excluding zero.');
    }
    const scope = row?.scope === 'group' || row?.scope === 'individual' ? row.scope as Scope : undefined;
    return { ...(group ? { group } : {}), label, max, guidance, ...(scope ? { scope } : {}) };
  });
}

const sortSlots = (slots: Slot[]) => slots.sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
/** The slot emptied: who booked it and any "moved by staff" stamp go; the time, day state and staff note stay. */
export const withoutGroup = ({ id, start, minutes, draft, note }: Slot): Slot => ({ id, start, minutes, ...(draft ? { draft } : {}), ...(note ? { note } : {}) });

export function reserve(config: Config, group: number, leader: string, id: string, now = Date.now()): Config {
  if (!config.teams.some((t) => t.number === group && canBook(t, leader))) return fail('Your student ID is not in this group.', 403);
  const slot = config.slots.find((s) => s.id === id);
  // an extra day still waiting for its date can be booked: the time is kept, the date is announced later
  if (!slot || Date.parse(slot.start) <= now) return fail('Select an upcoming slot.', 409);
  if (isBreak(slot)) return fail('This time is no longer available. Choose another time.', 409);
  if (slot.group === group) return config;
  if (slot.group) return fail('Another group reserved this slot a moment ago. Choose another time.', 409);
  const held = config.slots.find((s) => s.group === group);
  // one booking per group: a teammate cannot book again or move it; only the member who booked can change it
  if (held && held.by && held.by !== leader) return fail(`Your group already has a booking, made by ${held.by}. Only they can change it.`, 409);
  // Changing time is a cancel plus a reserve, so it follows the same window as cancelling.
  if (held && Date.parse(held.start) - now < CHANGE_WINDOW_MS) return fail('Your discussion starts within 2 hours. Ask course staff to move it.', 409);
  return { ...config, revision: config.revision + 1, slots: config.slots.map((s) => s.id === id ? { ...s, group, by: leader } : s.id === held?.id ? withoutGroup(s) : s) };
}

/** A leader cancels their own reservation (not inside the change window). */
export function release(config: Config, group: number, leader: string, id: string, now = Date.now()): Config {
  if (!config.teams.some((t) => t.number === group && canBook(t, leader))) return fail('Your student ID is not in this group.', 403);
  const slot = config.slots.find((s) => s.id === id);
  if (!slot || slot.group !== group) return config;
  if (slot.by && slot.by !== leader) return fail(`This booking was made by ${slot.by}. Only they can cancel it.`, 409);
  if (Date.parse(slot.start) - now < CHANGE_WINDOW_MS) return fail('Your discussion starts within 2 hours. Ask course staff to change it.', 409);
  return { ...config, revision: config.revision + 1, slots: config.slots.map((s) => s.id === id ? withoutGroup(s) : s) };
}

/** Staff place a group in a slot (moving it from any other slot), or empty the slot with group null. */
export function assign(config: Config, id: string, group: number | null): Config {
  const slot = config.slots.find((s) => s.id === id);
  if (!slot) return fail('This slot no longer exists.', 404);
  if (group === null) return { ...config, slots: config.slots.map((s) => s.id === id ? withoutGroup(s) : s) };
  if (isBreak(slot)) return fail('This time is a break. Make it a slot again first.', 409);
  if (!config.teams.some((t) => t.number === group)) return fail('Add this group before assigning it a slot.', 404);
  if (slot.group && slot.group !== group) return fail(`Group ${slot.group} holds this slot. Clear it first.`, 409);
  return { ...config, slots: config.slots.map((s) => s.id === id ? { ...s, group } : s.group === group ? withoutGroup(s) : s) };
}

export function addSlot(config: Config, start: string, minutes: number, id: string, now = Date.now()): Config {
  const time = Date.parse(start);
  if (!Number.isFinite(time) || time <= now || !Number.isInteger(minutes) || minutes < 5 || minutes > 180) {
    return fail('Enter a future slot lasting 5 to 180 minutes.');
  }
  if (config.slots.length >= MAX_SLOTS) return fail('Remove an existing slot before adding another.');
  return { ...config, slots: sortSlots([...config.slots, { id, start: new Date(time).toISOString(), minutes }]) };
}

/** A run of back-to-back slots: `count` slots of `minutes`, with `gap` minutes between them. */
export function addSeries(config: Config, start: string, count: number, minutes: number, gap: number, id: () => string, now = Date.now()): Config {
  if (!Number.isInteger(count) || count < 1 || count > 60) return fail('Create 1 to 60 slots at a time.');
  if (!Number.isInteger(gap) || gap < 0 || gap > 120) return fail('Use a break of 0 to 120 minutes.');
  if (config.slots.length + count > MAX_SLOTS) return fail(`A course can hold up to ${MAX_SLOTS} slots.`);
  const first = Date.parse(start);
  let next = config;
  for (let i = 0; i < count; i++) next = addSlot(next, new Date(first + i * (minutes + gap) * 60_000).toISOString(), minutes, id(), now);
  return next;
}

/** Parses pasted "group, leader ID" lines (comma, tab, semicolon or spaces between). */
export function parseTeams(text: string): { rows: Team[]; errors: string[] } {
  const rows: Team[] = [];
  const errors: string[] = [];
  text.split(/\r?\n/).forEach((line, index) => {
    const clean = line.trim();
    if (!clean || /^(group|team|#)/i.test(clean)) return;
    const [g, leader = ''] = clean.split(/[\s,;\t]+/);
    const number = Number(g.replace(/^g/i, ''));
    const id = leader.toUpperCase();
    if (!groupId(number) || !studentId(id)) errors.push(`Line ${index + 1}: “${clean.slice(0, 40)}”`);
    else rows.push({ number, leader: id });
  });
  return { rows, errors };
}

/** Adds or updates group leaders; groups already registered keep their number and take the new leader. */
export function mergeTeams(config: Config, rows: Team[]): Config {
  if (!rows.length) return fail('Enter at least one group and leader ID.');
  const byNumber = new Map(config.teams.map((t) => [t.number, t]));
  for (const row of rows) {
    if (!groupId(row.number) || !studentId(row.leader)) return fail('Every row needs a group number and a valid leader ID.');
    byNumber.set(row.number, { ...byNumber.get(row.number), number: row.number, leader: row.leader });
  }
  if (byNumber.size > MAX_TEAMS) return fail(`A course can hold up to ${MAX_TEAMS} groups.`);
  return { ...config, teams: [...byNumber.values()].sort((a, b) => a.number - b.number) };
}

export function removeTeam(config: Config, group: number): Config {
  if (config.slots.some((s) => s.group === group)) return fail('Clear this group’s reservation before removing it.', 409);
  return { ...config, teams: config.teams.filter((t) => t.number !== group) };
}

/** Assigns (or with '' unassigns) a TA to the listed groups. `roster` is the set of TA emails allowed. */
export function assignTa(config: Config, groups: number[], ta: string, roster: Set<string>, which: 1 | 2 = 1): Config {
  if (!groups.length || groups.some((g) => !config.teams.some((t) => t.number === g))) return fail('Choose groups that exist.');
  if (ta && !roster.has(ta)) return fail('Choose a TA who is on this course.');
  const chosen = new Set(groups);
  const field = which === 2 ? 'ta2' : 'ta';
  return { ...config, teams: config.teams.map((t) => {
    if (!chosen.has(t.number)) return t;
    const other = which === 2 ? t.ta : t.ta2;
    if (ta && ta === other) return fail(`${ta} is already the ${which === 2 ? 'first' : 'second'} TA of group ${t.number}.`, 409);
    const { [field]: _old, ...rest } = t;
    return ta ? { ...rest, [field]: ta } : rest;
  }) };
}

/** Spreads the groups that have no TA across `tas`, keeping counts as even as possible. */
export function distribute(config: Config, tas: string[]): Config {
  if (!tas.length) return fail('Add TAs to this course first.');
  const load = new Map(tas.map((t) => [t, config.teams.filter((g) => g.ta === t).length]));
  return { ...config, teams: config.teams.map((t) => {
    if (t.ta && load.has(t.ta)) return t;
    const [pick] = [...load].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))[0];
    load.set(pick, load.get(pick)! + 1);
    return { ...t, ta: pick };
  }) };
}

/* ------------------------------------------------------------------ auto-mark */

export type Draft = { value: number; source: 'ai' | 'ta' | 'class'; note: string };
const snapTo = (max: number, v: number) => Math.round(Math.min(max, Math.max(0, v)) * 4) / 4;
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null;
};
export const MIN_PEERS = 3;

/**
 * A first draft of a group's EMPTY marks (nothing is saved; markers accept or change each one):
 *   1. the assistant's evidence-based suggestion for the component,
 *   2. otherwise the assigned TA's usual mark for it (median of the groups they already marked, needs MIN_PEERS),
 *   3. otherwise the class median.
 * `peers`/`cls` are other groups' saved scores keyed by component index.
 */
export function draftMarks(rubric: Criterion[], saved: Record<number, unknown>, ai: Map<number, number | null>, peers: Partial<Record<string, number>>[], cls: Partial<Record<string, number>>[], taName = 'the TA'): Map<number, Draft> {
  const out = new Map<number, Draft>();
  rubric.forEach((c, i) => {
    if (saved[i] !== undefined) return;
    const fromAi = ai.get(i);
    if (typeof fromAi === 'number') { out.set(i, { value: snapTo(c.max, fromAi), source: 'ai', note: 'From the assistant’s reading of the answers and the submission' }); return; }
    const own = peers.map((p) => p[i]).filter((v): v is number => typeof v === 'number');
    if (own.length >= MIN_PEERS) { out.set(i, { value: snapTo(c.max, median(own)!), source: 'ta', note: `${taName}’s usual mark (${own.length} groups)` }); return; }
    const all = cls.map((p) => p[i]).filter((v): v is number => typeof v === 'number');
    if (all.length >= MIN_PEERS) out.set(i, { value: snapTo(c.max, median(all)!), source: 'class', note: `Class median (${all.length} groups)` });
  });
  return out;
}


/* ----------------------------------------------------------- overflow days */
const CAIRO = 'Africa/Cairo';
/** "YYYY-MM-DD" of a moment, in Cairo. */
export const cairoDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: CAIRO, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
/** A real start beside its booking, in words. When it was another day the minutes say nothing ("4600 min late"). */
export function startWords(booked: string, started: string): string {
  if (cairoDay(booked) !== cairoDay(started)) return 'on another day than booked';
  const min = Math.round((Date.parse(started) - Date.parse(booked)) / 60000);
  return min > 1 ? `${min} min late` : min < -1 ? `${-min} min early` : 'on time';
}
/** Minutes past the plan, in words. Hours past it means nobody pressed Finish, not that the group talked that long. */
export function overWords(over: number): string {
  return over <= 0 ? '' : over > 120 ? `Finish pressed ${Math.round(over / 60)} h later` : `${over} min over`;
}
/** Cairo's UTC offset in minutes on that day (120 in winter). */
function cairoOffset(day: string) {
  const at = new Date(`${day}T12:00:00Z`);
  const local = new Date(at.toLocaleString('en-US', { timeZone: CAIRO }));
  const utc = new Date(at.toLocaleString('en-US', { timeZone: 'UTC' }));
  return Math.round((local.getTime() - utc.getTime()) / 60000);
}
/** A Cairo wall-clock time on a day, as an ISO instant. */
export const cairoTime = (day: string, hm: string) => new Date(Date.parse(`${day}T${hm}:00Z`) - cairoOffset(day) * 60000).toISOString();

/**
 * When the groups outnumber the slots, adds hidden "date to be confirmed" days, each copying the times of the
 * latest real day (its own day's pattern), until every group has a slot. Staff give each one a date to publish it.
 */
export function ensureCapacity(config: Config, id: () => string): Config {
  // breaks are not capacity: only bookable slots count, and an extra day copies the bookable times only
  const bookable = (c: Config) => c.slots.filter((s) => !isBreak(s)).length;
  const real = config.slots.filter((s) => !s.draft && !isBreak(s));
  if (!real.length || config.teams.length <= bookable(config)) return config;
  const lastDay = cairoDay(real[real.length - 1].start);
  const pattern = real.filter((s) => cairoDay(s.start) === lastDay)
    .map((s) => ({ hm: new Intl.DateTimeFormat('en-GB', { timeZone: CAIRO, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(s.start)), minutes: s.minutes }));
  let next = config;
  let day = lastDay;
  while (next.teams.length > bookable(next) && next.slots.length + pattern.length <= MAX_SLOTS) {
    // placeholder date: the first day after every existing slot (staff change it before publishing)
    const latest = cairoDay(next.slots[next.slots.length - 1].start);
    day = new Date(Date.parse(`${latest > day ? latest : day}T12:00:00Z`) + 864e5).toISOString().slice(0, 10);
    const added = pattern.map((p) => ({ id: id(), start: cairoTime(day, p.hm), minutes: p.minutes, draft: true }));
    next = { ...next, revision: next.revision + 1, slots: sortSlots([...next.slots, ...added]) };
  }
  return next;
}

/** Staff give an extra day its real date: its slots (and any bookings on them) move to that date at the same Cairo times. */
export function setDayDate(config: Config, from: string, to: string, now = Date.now()): Config {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(to)) return fail('Choose a date.');
  const moving = config.slots.filter((s) => s.draft && cairoDay(s.start) === from);
  if (!moving.length) return fail('That day has no unpublished slots.', 409);
  const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: CAIRO, hour: '2-digit', minute: '2-digit', hour12: false });
  const moved = new Map(moving.map((s) => [s.id, cairoTime(to, fmt.format(new Date(s.start)))]));
  if ([...moved.values()].some((t) => Date.parse(t) <= now)) return fail('Choose a future date.');
  const taken = new Set(config.slots.filter((s) => !moved.has(s.id)).map((s) => s.start));
  if ([...moved.values()].some((t) => taken.has(t))) return fail('That date already has slots at the same times.', 409);
  // the day's room moves with it (unless the new date already has one)
  const locations = { ...config.locations };
  if (locations[from] && !locations[to]) { locations[to] = locations[from]; delete locations[from]; }
  return { ...config, revision: config.revision + 1, locations, slots: sortSlots(config.slots.map((s) => { if (!moved.has(s.id)) return s; const { draft: _d, ...rest } = s; return { ...rest, start: moved.get(s.id)! }; })) };
}

/** The room of the day a slot is on ('' when not set). */
export const locationOf = (config: Pick<Config, 'locations'> | null | undefined, start: string) => config?.locations?.[cairoDay(start)] ?? '';
/** Sets (or, with an empty text, clears) one day's room. `day` is a Cairo date that has slots. */
export function setLocation(config: Config, day: string, location: string): Config {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !config.slots.some((s) => cairoDay(s.start) === day)) return fail('Choose a day that has slots.');
  const text = location.replace(/\s+/g, ' ').trim().slice(0, 120);
  const locations = { ...config.locations };
  if (text) locations[day] = text; else delete locations[day];
  return { ...config, locations, revision: config.revision + 1 };
}

/**
 * Re-weights the scheme per category (e.g. Demo presentation → 20, the rest → 50 in all) keeping every component's
 * share inside its category. Maxima are rounded to quarter marks and the rounding remainder goes to the category's
 * largest component, so every category adds up exactly. `factors[i]` scales the saved marks of component i.
 * `targets` maps a category name to its new total; a criterion of a category not listed keeps its maximum.
 */
export function rescaleRubric(rubric: Criterion[], targets: Record<string, number>): { rubric: Criterion[]; factors: number[] } {
  const next = rubric.map((c) => ({ ...c }));
  const factors = rubric.map(() => 1);
  const q = (v: number) => Math.round(v * 4) / 4;
  for (const g of groupsOf(rubric)) {
    const target = targets[g.name];
    if (target === undefined) continue;
    if (!Number.isFinite(target) || target <= 0 || target > 1000) return fail(`Invalid total for ${g.name}.`);
    if (!(g.max > 0)) return fail(`${g.name} has no marks to scale.`);
    const k = target / g.max;
    for (const i of g.indices) next[i].max = Math.max(0.25, q(rubric[i].max * k));
    const diff = Math.round((target - g.indices.reduce((a, i) => a + next[i].max, 0)) * 100) / 100;
    if (diff) {
      const big = g.indices.reduce((b, i) => (next[i].max > next[b].max ? i : b), g.indices[0]);
      next[big].max = Math.round((next[big].max + diff) * 100) / 100;
    }
    for (const i of g.indices) factors[i] = next[i].max / rubric[i].max;
  }
  return { rubric: next, factors };
}
/** A saved mark moved onto a rescaled component: scaled, two decimals, never above the new maximum. */
export const rescaleScore = (value: number, factor: number, max: number) => Math.min(max, Math.round(value * factor * 100) / 100);

/** The answer a component shows: the student's own for individual components, the group's otherwise. */
export function partOf(s: Pick<Discussion, 'parts' | 'memberParts'> | null | undefined, index: number, member?: string): Part | undefined {
  if (member) return s?.memberParts?.[member]?.[index];
  return s?.parts?.[index];
}

/** Returns the session fields with one part replaced (a student's own for individual components). */
export function withPart<T extends Pick<Discussion, 'parts' | 'memberParts'>>(s: T, index: number, member: string | undefined, part: Part): Pick<Discussion, 'parts' | 'memberParts'> {
  if (member) return { parts: s.parts, memberParts: { ...s.memberParts, [member]: { ...s.memberParts?.[member], [index]: part } } };
  return { parts: { ...s.parts, [index]: part }, memberParts: s.memberParts };
}

/**
 * Separates transcripts recorded before answers were kept per student. On an individual component the TA marks
 * one student after the other, and each mark is timestamped: a clip recorded after the previous student's mark
 * and up to a student's own mark is that student's answer. Clips after the last mark stay with the group answer.
 * Returns each student's rebuilt answer per component and the student of every assigned clip; nothing is removed.
 */
export function separateByStudent(
  session: Pick<Discussion, 'clips' | 'memberScores' | 'memberParts'>,
  individual: number[],
  transcriptOf: (clipId: string) => string,
): { memberParts: Record<string, Record<number, Part>>; clipMember: Record<string, string>; assigned: number } {
  const memberParts: Record<string, Record<number, Part>> = {};
  const clipMember: Record<string, string> = {};
  let assigned = 0;
  for (const index of individual) {
    const marks = Object.entries(session.memberScores ?? {})
      .map(([m, scores]) => ({ m, at: Date.parse(scores?.[index]?.at ?? '') }))
      .filter((x) => Number.isFinite(x.at))
      .sort((a, b) => a.at - b.at);
    if (!marks.length) continue;
    const clips = session.clips.filter((c) => c.index === index && !c.member).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    for (const c of clips) {
      const end = Date.parse(c.at);
      // the clip upload time is its end; 15 s of slack for a mark entered while the last clip was still uploading
      const owner = marks.find((x) => end <= x.at + 15_000);
      if (!owner) continue;
      const text = transcriptOf(c.id).trim();
      clipMember[c.id] = owner.m;
      if (!text) continue;
      const own = memberParts[owner.m]?.[index] ?? session.memberParts?.[owner.m]?.[index] ?? { answer: '', comment: '', by: 'separated', at: new Date().toISOString() };
      // skip text the student's answer already has (a re-run, or typed by the marker)
      const answer = own.answer.includes(text) ? own.answer : appendAnswer(own.answer, text);
      memberParts[owner.m] = { ...memberParts[owner.m], [index]: { ...own, answer } };
      assigned++;
    }
  }
  return { memberParts, clipMember, assigned };
}

/** What the assistant said about one clip: which component it answers, or side talk. */
export type ClipClass = { component: number | null; offTopic: boolean; confidence: number };
/**
 * Where a transcribed clip goes. The open (or pinned) component wins unless the assistant is clearly sure: side talk
 * (confidence 0.6+) goes nowhere; another component (confidence 0.75+) only when the microphone is not pinned.
 * Returns the component index, or null for side talk.
 */
export function routeClip(target: number, pinned: boolean, c: ClipClass | null, count: number): number | null {
  if (!c) return target;
  if (c.offTopic && c.confidence >= 0.6) return null;
  const other = c.component;
  if (!pinned && other !== null && Number.isInteger(other) && other >= 0 && other < count && other !== target && c.confidence >= 0.75) return other;
  return target;
}

/** One numbered question of the Tapes analysis, with the recordings it came from. */
/** who said what, turn by turn (speaker: "TA" or the student's name) */
export type TapeTurn = { speaker: string; text: string };
export type TapeQA = { n: number; component: number | null; student: string; question: string; answer: string; assessment: string; quality: 'strong' | 'ok' | 'weak' | ''; clips: string[]; start: number; end: number; narration: string; turns: TapeTurn[];
  /** the recordings with the student's answer (not the question), and how far into the first one the answer starts (0-1) */
  answerClips: string[]; answerAt: number };
export const HOTSPOT_KINDS = ['red-flag', 'struggle', 'contradiction', 'strong', 'key-claim'] as const;
export type HotspotKind = typeof HOTSPOT_KINDS[number];
/** a key moment of the tapes */
export type Hotspot = { kind: HotspotKind; title: string; detail: string; speaker: string; quote: string; qa: number | null; clips: string[]; at: number };
export type TapesResult = { summary: string; strengths: string[]; gaps: string[]; qa: TapeQA[]; hotspots: Hotspot[]; intro: string; outro: string; minutes: number };

/** The recordings to analyse: one transcript per moment (the better of the two laptops), side talk left out, in time order. */
export function tapeMoments(live: LiveEntry[] | undefined) {
  const kept = (live ?? []).filter((e) => !e.offTopic && e.text.trim());
  const used = kept.filter((e) => e.used);
  const rest = kept.filter((e) => !e.used && !used.some((u) => Math.min(u.end, e.end) - Math.max(u.start, e.start) > 0.5 * Math.min(u.end - u.start, e.end - e.start)));
  return [...used, ...rest].sort((a, b) => a.start - b.start);
}

/** Cleans the assistant's Tapes answer against the clips that exist. */
export function tapesFrom(raw: Record<string, unknown> | null, moments: LiveEntry[], components: number): TapesResult | null {
  if (!raw) return null;
  const str = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
  const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => str(x, 400)).filter(Boolean).slice(0, 10) : []);
  const ids = new Set(moments.map((m) => m.clip));
  const t0 = moments[0]?.start ?? 0;
  const qa: TapeQA[] = (Array.isArray(raw.qa) ? raw.qa : []).slice(0, 60).map((q: Record<string, unknown>, i: number) => {
    const clips = (Array.isArray(q?.clips) ? q.clips : []).filter((c: unknown): c is string => typeof c === 'string' && ids.has(c)).slice(0, 30);
    const ms = moments.filter((m) => clips.includes(m.clip));
    const component = Number.isInteger(q?.component) && (q.component as number) >= 0 && (q.component as number) < components ? q.component as number : null;
    const quality = ['strong', 'ok', 'weak'].includes(String(q?.quality)) ? q.quality as TapeQA['quality'] : '';
    // where the answer starts: its recordings, and the first words found in the first one's transcript
    const answerClips = (Array.isArray(q?.answerClips) ? q.answerClips : []).filter((c: unknown): c is string => typeof c === 'string' && ids.has(c)).slice(0, 30);
    const firstText = moments.find((m) => m.clip === answerClips[0])?.text ?? '';
    const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const startWords = norm(str(q?.answerStart, 200)).split(' ').slice(0, 4).join(' ');
    const at = startWords && firstText ? norm(firstText).indexOf(startWords) : -1;
    const answerAt = at > 0 ? Math.min(0.9, at / Math.max(1, norm(firstText).length)) : 0;
    const turns = (Array.isArray(q?.turns) ? q.turns : []).slice(0, 40).map((t: Record<string, unknown>) => ({ speaker: str(t?.speaker, 60) || 'Unknown', text: str(t?.text, 800) })).filter((t: TapeTurn) => t.text);
    return { n: i + 1, component, student: str(q?.student, 80), question: str(q?.question, 600), answer: str(q?.answer, 1500), assessment: str(q?.assessment, 600), quality, clips,
      start: ms.length ? Math.round((Math.min(...ms.map((m) => m.start)) - t0) / 1000) : 0, end: ms.length ? Math.round((Math.max(...ms.map((m) => m.end)) - t0) / 1000) : 0, narration: str(q?.narration, 300), turns, answerClips: answerClips.length ? answerClips : clips, answerAt: answerClips.length ? answerAt : 0 };
  }).filter((q: TapeQA) => q.question || q.answer);
  const hotspots: Hotspot[] = (Array.isArray(raw.hotspots) ? raw.hotspots : []).slice(0, 30).map((h: Record<string, unknown>) => {
    const clips = (Array.isArray(h?.clips) ? h.clips : []).filter((c: unknown): c is string => typeof c === 'string' && ids.has(c)).slice(0, 6);
    const ms = moments.filter((m) => clips.includes(m.clip));
    const n = Number(h?.qa);
    return { kind: (HOTSPOT_KINDS as readonly string[]).includes(String(h?.kind)) ? h.kind as HotspotKind : 'key-claim', title: str(h?.title, 140), detail: str(h?.detail, 500), speaker: str(h?.speaker, 60), quote: str(h?.quote, 400),
      qa: Number.isInteger(n) && n >= 1 && n <= qa.length ? n : null, clips, at: ms.length ? Math.round((Math.min(...ms.map((m) => m.start)) - t0) / 1000) : (qa[n - 1]?.start ?? 0) };
  }).filter((h: Hotspot) => h.title);
  if (!qa.length && !str(raw.summary, 10)) return null;
  const minutes = moments.length ? Math.round((moments[moments.length - 1].end - t0) / 60000) : 0;
  return { summary: str(raw.summary, 2000), strengths: list(raw.strengths), gaps: list(raw.gaps), qa, hotspots, intro: str(raw.intro, 600), outro: str(raw.outro, 600), minutes };
}

/* ------------------------------------------------------------ recordings */

/** File extension of a discussion recording's MIME type. */
export const audioExt = (mime: string) => ({ 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/wav': 'wav' } as Record<string, string>)[mime] ?? 'bin';
/** Where a recording's bytes live in Blob: <folder>/discussion-audio/<module>/<group>/<clip id>.<ext> */
export const audioPath = (folder: string, module: string, group: number, clipId: string, mime: string) =>
  `${folder}/discussion-audio/${module}/${group}/${clipId}.${audioExt(mime)}`;
/**
 * A recording's group-data row. New rows keep the bytes in Blob (url, pathname) and only metadata here; older rows
 * (and laptops without Blob) hold the bytes inline as base64.
 */
export type AudioRow = { mime: string; base64?: string; url?: string; pathname?: string; snr?: number; prints?: number[][]; speaker?: unknown; transcript?: string; voice?: VoiceMetrics | null };
/** The Blob files of recording rows (inline base64 rows have none). */
export const audioBlobs = (rows: readonly (Partial<AudioRow> | null | undefined)[]) =>
  rows.filter((r): r is AudioRow & { url: string; pathname: string } => typeof r?.url === 'string' && typeof r?.pathname === 'string' && Boolean(r.url) && Boolean(r.pathname))
    .map(({ url, pathname }) => ({ url, pathname }));
