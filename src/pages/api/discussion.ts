import type { APIRoute } from 'astro';
import { createHash, randomUUID } from 'node:crypto';
import { access } from '@/lib/accounts/access';
import { defaultSource, loadMarking, markGroups, prepared, staffList } from '@/lib/marking/server';
import { getFilesStore } from '@/lib/project-files/server';
import { canonFor, itemGroups, loadCanon } from '@/lib/project-files/course-groups';
import { json } from '@/lib/progress/server';
import { isBreak, locationOf, setLocation, rescaleRubric, rescaleScore, rubricChangeAllowed, aiPolicyFrom, finalTotal, memberTotal, groupAverage, scopeOf, policyOf, canBook, ensureCapacity, setDayDate, LATE_REASONS, addSeries, addSlot, assign, assignTa, distribute, CHANGE_WINDOW_MS, defaultModule, DiscussionError, fail, withDefaults, groupId, mergeTeams, moduleSlug, release, removeTeam, reportTiming, reserve, rubricFrom, sentimentFrom, studentId, voiceSummary, mergeLive, partOf, withPart, separateByStudent, routeClip, type ClipClass, type Criterion, type LiveEntry, type Part, type Draft, tapeMoments, tapesFrom, type AudioRow, type Config, type Discussion, type Score, type Sentiment, type Team, type VoiceMetrics } from '@/lib/discussion/core';
import { paidKeyStatus, withAiMode, advise, paidAvailable, PATIENT_MS, analysisAvailable, configFor, staffRoster, discussionKey, discussionRole, transcribe, transcriptionAvailable, type Store } from '@/lib/discussion/server';
import { submissionCode } from '@/lib/discussion/evidence';
import { appendLog, compactDay, diffSlots, editSlot, insertSlot, moveGroup, placeGroup, setBreak, shiftFrom, undoChange, unbook, type LogEntry, type RunStates, type ScheduleLog } from '@/lib/discussion/schedule';
import { syncSoon } from '@/lib/discussion/onedrive';
import { pulse } from '@/lib/discussion/live';
import { ANALYSIS_TASK, analysisFrom, readUpload, uploadFolder, type Upload } from '@/lib/discussion/uploads';
import { del, head } from '@vercel/blob';
import { blobToken } from '@/lib/project-files/server';
import { audioBytes, deleteAudio, storeAudio } from '@/lib/discussion/audio';

/** where each TA on a group stands (component, student, question), shown to the other TAs; stale after 45 s */
type Presence = Record<string, { name: string; page: number; member: string; question: string; at: string }>;
const PRESENCE_MS = 45_000;
import { waitUntil } from '@vercel/functions';
import { identify, learn, studentWindows, cleanPrints, cleanPrint, type Speaker, type Voices } from '../../lib/discussion/voices';

export const prerender = false;
const audioTypes = ['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/wav'];
const maxAudio = 3 * 1024 * 1024;
/** what the students' stage screen shows: the component being asked, who is asked, the question; and who joined */
type Stage = { index: number; member: string; question: string; askedAt: string; rec: '' | 'q' | 'a'; /** the TA pinned the microphone to this component */ pinned?: boolean };
type StageData = { stage?: Stage; joined?: Record<string, string> };
/** the brief a student sees: the marking guidance without the marker-only "Full:" wording and deductions */
const briefOf = (guidance: string) => guidance.replace(/^(Full|Inferred):\s*/i, '').split(/(?<=\.)\s/)[0].slice(0, 220);
const lastQuestion = (answer: string) => answer.split('\n').reverse().find((l) => /^Q:/i.test(l.trim()))?.trim().replace(/^Q:\s*/i, '') ?? '';
const afterQuestion = (answer: string) => { const lines = answer.split('\n'); let i = lines.length; while (i > 0 && !/^Q:/i.test(lines[i - 1].trim())) i--; return lines.slice(i).join('\n').trim().slice(-1500); };
const text = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : '';
type Session = Discussion & { group: number };
/** a recording's row: metadata, with the bytes in Blob (url) or, in older rows, inline (base64); see audio.ts */
type Audio = AudioRow & { speaker?: Speaker | null };
/** what the browser measured about a clip: mic level (query snr) and voiceprints (header x-voiceprints) */
function clipMeta(request: Request, url: URL) {
  const n = Number(url.searchParams.get('snr'));
  const snr = url.searchParams.has('snr') && Number.isFinite(n) ? Math.max(-10, Math.min(60, n)) : undefined;
  let prints: number[][] = [];
  try { prints = cleanPrints(JSON.parse(request.headers.get('x-voiceprints') ?? '[]')); } catch { /* none */ }
  return { snr, prints };
}
/** a group's voice profiles plus the module's TA calibrations */
async function voicesOf(store: Store, key: string, group: number): Promise<Voices> {
  const [g, t] = await Promise.all([store.getGroupData<Voices>(`${key}:voices:${group}`), store.getGroupData<Voices>(`${key}:voices:tas`)]);
  return { members: g?.members ?? {}, tas: t?.tas ?? {} };
}
async function teachVoice(store: Store, key: string, group: number, member: string, prints: number[][], enrol = false) {
  if (!prints.length || !member) return;
  await store.updateGroupData<Voices>(`${key}:voices:${group}`, (v) => {
    const cur = (v as Voices | null) ?? {};
    const old = cur.members?.[member];
    const next = learn(old, prints);
    if (!next) return cur;
    // a deliberate sample counts as several clips so passing clips don't pull it away
    if (enrol) next.n = Math.max(next.n, 6);
    return { ...cur, members: { ...cur.members, [member]: next } };
  });
}
const OVERVIEW_TASK = 'You summarise an oral project discussion between a TA and a student group (Egyptian Arabic mixed with English technical terms) from the transcripts of each marking component. Return JSON {bullets:[...]}: 5 to 12 short bullet points in English, in the order things were discussed: what was asked, what each student showed or explained (name them when the transcript says who), strong points, gaps, things they could not explain. No marks, no filler; skip side talk.';
async function writeOverview(store: Store, sessionKey: string, rubric: Criterion[], names: Record<string, string> = {}) {
  const s = await store.getGroupData<Session>(sessionKey);
  if (!s || !analysisAvailable()) return null;
  const text = (p?: Part) => (p?.clean?.text || p?.answer || '').slice(-1800);
  const components = rubric.map((c, i) => ({
    component: `${i + 1}. ${c.label}`,
    ...(text(s.parts?.[i]) ? { transcript: text(s.parts?.[i]) } : {}),
    students: Object.entries(s.memberParts ?? {}).filter(([, p]) => text(p?.[i])).map(([m, p]) => ({ student: names[m] || m, transcript: text(p[i]) })),
  })).filter((c) => c.transcript || c.students.length);
  if (!components.length) return null;
  const r = await advise(OVERVIEW_TASK, { components }, { maxTokens: 1500, timeoutMs: 30000, small: true });
  const bullets = Array.isArray(r?.bullets) ? (r!.bullets as unknown[]).filter((b): b is string => typeof b === 'string' && b.trim().length > 0).map((b) => b.trim().slice(0, 400)).slice(0, 14) : [];
  if (!bullets.length) return null;
  const overview = { bullets, at: new Date().toISOString() };
  await store.updateGroupData<Session>(sessionKey, (v) => ({ ...(v as Session), overview, revision: (v as Session).revision + 1 }));
  return overview;
}
const OVERVIEW_EVERY_MS = 90_000;

async function sourceGroups(store: Store, module: string, source: string) {
  const files = await store.list();
  const file = files.find((f) => f.id === source && f.module === module);
  if (!file) return fail('Select a submission item in this module.');
  return itemGroups(store, file, canonFor(file, module === defaultModule ? await loadCanon(store, files) : null));
}

/**
 * The groups that may book: every Phase 1 group (Admin → Marking's groups, with their members) plus any group that
 * handed in the submission item chosen in Setup (the final phase). Any member may book. A group already on the list
 * keeps the leader and TA staff gave it; members follow the submissions. Runs at most once a minute per instance.
 */
const lastSync = new Map<string, number>();
async function syncTeams(store: Store, module: string, key: string, config: Config): Promise<Config> {
  if (Date.now() - (lastSync.get(module) ?? 0) < 60_000) return config;
  lastSync.set(module, Date.now());
  try {
    const ids = (list: (string | undefined)[]) => [...new Set(list.map((x) => String(x ?? '').trim().toUpperCase()).filter((x) => studentId(x)))].sort();
    const byNumber = new Map<number, Team>();
    const put = (number: number, leader: string, members: string[]) => {
      if (!groupId(number) || !members.length) return;
      const old = byNumber.get(number);
      byNumber.set(number, { number, leader: old?.leader || leader || members[0], members: ids([...(old?.members ?? []), ...members]) });
    };
    if (module === defaultModule) {
      const doc = await loadMarking(store);
      const phase1 = doc.source ?? await defaultSource(store);
      if (phase1) for (const g of await markGroups(store, phase1)) put(g.number, '', ids(g.members.map((m) => m.id)));
    }
    if (config.source) {
      const { groups, entries } = await sourceGroups(store, module, config.source);
      const byId = new Map(entries.map((e) => [e.id, e]));
      for (const g of groups) {
        const first = g.entries.map((id) => byId.get(id)).filter((e) => e && studentId(String(e.student_id).toUpperCase()))
          .sort((x, y) => String(x!.created_at).localeCompare(String(y!.created_at)))[0];
        put(Number(/^G(\d+)$/.exec(g.key)?.[1]), first ? String(first.student_id).toUpperCase() : '', ids([...g.members.map((m) => m.id), ...g.entries.map((id) => byId.get(id)?.student_id)]));
      }
    }
    const found = [...byNumber.values()];
    // TAs follow the Phase 1 marking load (Admin → Marking); a TA set here by hand is kept
    const load = module === defaultModule ? prepared(await loadMarking(store), await staffList()).tas : [];
    const taOf = new Map(load.flatMap((t) => t.email ? t.groups.map((g) => [g, t.email!.toLowerCase()] as const) : []));
    for (const f of found) if (taOf.has(f.number)) f.ta = taOf.get(f.number);
    const missing = (c: Config) => found.filter((f) => {
      const t = c.teams.find((x) => x.number === f.number);
      // members only grow: a student already on the team keeps their individual marks even if a submission drops them
      return !t || !t.leader || (!t.ta && f.ta) || (f.members ?? []).some((m) => !(t.members ?? []).includes(m));
    });
    const short = (c: Config) => c.slots.some((s) => !s.draft) && c.teams.length + missing(c).filter((f) => !c.teams.some((t) => t.number === f.number)).length > c.slots.filter((s) => !isBreak(s)).length;
    if (!missing(config).length && !short(config)) return config;
    return await store.updateGroupData<Config>(key, (value) => {
      const current = withDefaults(module, value);
      const add = missing(current);
      const teams = new Map(current.teams.map((t) => [t.number, t]));
      for (const f of add) {
        const old = teams.get(f.number);
        teams.set(f.number, { ...old, number: f.number, leader: old?.leader || f.leader, members: [...new Set([...(old?.members ?? []), ...(f.members ?? [])])].sort(), ...(old?.ta || f.ta ? { ta: old?.ta || f.ta } : {}) });
      }
      const next = add.length ? { ...current, revision: current.revision + 1, teams: [...teams.values()].sort((x, y) => x.number - y.number) } : current;
      return ensureCapacity(next, randomUUID);
    });
  } catch (error) {
    console.error('[discussion] could not sync groups from submissions', error);
    return config;
  }
}

/** Student ID → display name from the Phase 1 marking groups (mobile-development), cached for a minute. */
const nameCache = new Map<string, { at: number; names: Record<string, string> }>();
async function memberNames(store: Store, module: string): Promise<Record<string, string>> {
  const hit = nameCache.get(module);
  if (hit && Date.now() - hit.at < 60_000) return hit.names;
  const names: Record<string, string> = {};
  try {
    if (module === defaultModule) {
      const doc = await loadMarking(store);
      const phase1 = doc.source ?? await defaultSource(store);
      if (phase1) for (const g of await markGroups(store, phase1)) for (const m of g.members) {
        const id = String(m.id ?? '').trim().toUpperCase();
        if (studentId(id) && m.name?.trim()) names[id] = m.name.trim();
      }
    }
    const config = await configFor(store, module);
    if (config.source) for (const g of (await sourceGroups(store, module, config.source)).groups) for (const m of g.members) {
      const id = String(m.id ?? '').trim().toUpperCase();
      if (studentId(id) && m.name?.trim() && m.name.trim().toUpperCase() !== id && !names[id]) names[id] = m.name.trim();
    }
  } catch (error) { console.error('[discussion] could not load member names', error); }
  nameCache.set(module, { at: Date.now(), names });
  return names;
}

/**
 * Placeholder IDs (hex codes like 0FD7090 from hand-ins with no real student ID) are not students: a member is
 * listed when the course knows their name or their ID is a real (all-digit) student ID.
 */
const realId = (id: string) => /^\d{4,}$/.test(id);
/**
 * One entry per student: real (all-digit) IDs first; a placeholder ID is kept only when it has a name that no member
 * listed before it shares (same full name or same first name), so "Yahia Waleed 0FD7090" goes when "Yahia 242805" is there.
 */
function realMembers(ids: string[], names: Record<string, string>): string[] {
  const key = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ');
  const kept: string[] = [];
  const full = new Set<string>();
  const first = new Set<string>();
  for (const id of [...ids.filter(realId), ...ids.filter((i) => !realId(i))]) {
    const name = key(names[id] ?? '');
    if (!realId(id) && (!name || full.has(name) || first.has(name.split(' ')[0]))) continue;
    if (kept.includes(id)) continue;
    kept.push(id);
    if (name) { full.add(name); first.add(name.split(' ')[0]); }
  }
  return ids.filter((id) => kept.includes(id));
}
const withRealMembers = (config: Config, names: Record<string, string>): Config =>
  ({ ...config, teams: config.teams.map((t) => t.members ? { ...t, members: realMembers(t.members, names) } : t) });

const CLEAN_TASK = 'Clean a raw speech-to-text transcript of ONE part of an oral project discussion between a TA and students (Egyptian Arabic mixed with English technical terms). Keep ONLY the exchange between the TA and the students about the project and the question asked: the TA\'s questions and the students\' answers. Remove background talk, other people\'s conversations, off-topic chatter, greetings, filler words, false starts, repeated phrases and recognition garbage. Fix obvious recognition errors of technical terms (write them in Latin letters). Do not translate: keep the students\' own words and language. Do not invent anything. Return JSON {clean, summary, removed}. clean: the cleaned exchange, one turn per line, each line starting with "TA: " or "Student: " (use "Q: " lines in the input as TA turns). summary: 2 or 3 sentences in English on what the students explained and how well. removed: how many off-topic or background passages you dropped (integer).';
/** background cleaning: at most every 2 minutes per answer, and only with enough new speech */
const CLEAN_EVERY_MS = 120_000;
const CLEAN_MIN_NEW = 150;
/** Cleans one component's transcript with the assistant and saves it on the part. */
async function cleanPart(store: Store, sessionKey: string, index: number, label: string, member?: string) {
  const session = await store.getGroupData<Session>(sessionKey);
  const raw = partOf(session, index, member)?.answer ?? '';
  if (!raw.trim() || !analysisAvailable()) return null;
  const result = await advise(CLEAN_TASK, { component: label, rawTranscript: raw.slice(-7000) }, { maxTokens: 2500, timeoutMs: 30000, small: true });
  const clean = typeof result?.clean === 'string' ? result.clean.trim().slice(0, 8000) : '';
  if (!clean && !result?.summary) return null;
  const value = { text: clean, summary: typeof result?.summary === 'string' ? result.summary.slice(0, 800) : '', at: new Date().toISOString(), rawLen: raw.length, removed: Number.isInteger(result?.removed) ? result!.removed as number : undefined };
  await store.updateGroupData<Session>(sessionKey, (v) => {
    const s = v as Session;
    const part = partOf(s, index, member);
    if (!part) return s;
    return { ...s, revision: s.revision + 1, ...withPart(s, index, member, { ...part, clean: value }) };
  });
  return value;
}

/**
 * Transcribes a saved clip and merges it into its component's answer. The TA laptop and the students' screen record
 * at the same time; mergeLive keeps the better transcription where their clips overlap.
 */
type Route = { rubric: Criterion[]; pinned: boolean; /** the student selected / on stage (used only on individual components) */ asked?: string };
const CLASSIFY_TASK = 'Decide where ONE short speech-to-text clip from an oral project discussion belongs. Students speak Egyptian Arabic mixed with English technical terms. You get the marking components (index, label, hint), the component the TA has open and the question being asked there. Return JSON {component, offTopic, confidence}. component: the index of the component this speech answers or asks about; prefer the open component when it plausibly fits. offTopic: true only for side talk that is about none of them (chatting, logistics, someone else in the room, noise). confidence: 0 to 1 for your decision.';
/** Asks a small model where a clip belongs; null when it cannot tell (the open component is kept). */
async function classifyClip(text: string, route: Route, target: number, question: string): Promise<ClipClass | null> {
  if (!analysisAvailable() || text.split(/\s+/).filter(Boolean).length < 5 || route.rubric.length < 2) return null;
  try {
    const r = await advise(CLASSIFY_TASK, {
      components: route.rubric.map((c, i) => ({ index: i, label: c.label, hint: (c.guidance ?? '').slice(0, 140) })),
      openComponent: target, questionBeingAsked: question.slice(0, 300), clip: text.slice(0, 1500),
    }, { maxTokens: 400, timeoutMs: 9000, small: true });
    if (!r) return null;
    const component = Number.isInteger(r.component) ? r.component as number : null;
    const confidence = typeof r.confidence === 'number' ? Math.max(0, Math.min(1, r.confidence)) : 0.5;
    return { component, offTopic: r.offTopic === true, confidence };
  } catch { return null; }
}

/** fresh: the row and bytes just saved by the upload, so they are not read back from the database and Blob */
async function transcribeInto(store: Store, sessionKey: string, id: string, language: string, source: 'ta' | 'student', index?: number, kind?: 'q' | 'a', member?: string, route?: Route, fresh?: { row: Audio; bytes: Uint8Array }) {
  const audio = fresh?.row ?? await store.getGroupData<Audio>(`${sessionKey}:audio:${id}`);
  const heard = audio?.speaker?.member;
  if (!audio) return fail('Recording not found.', 404);
  if (audio.transcript !== undefined) return { transcript: audio.transcript, voice: audio.voice ?? null, merged: false, offTopic: false, routed: index ?? null };
  const bytes = fresh ? new Uint8Array(fresh.bytes) : await audioBytes(audio);
  if (!bytes) return fail('Recording not found.', 404);
  const { text: transcript, voice } = await transcribe(bytes, audio.mime, language);
  await store.setGroupData(`${sessionKey}:audio:${id}`, { ...audio, transcript, voice });
  // which question it answers: the open one unless the assistant is clearly sure; side talk goes nowhere.
  // Both laptops record the same moment, so a clip overlapping one already decided reuses that decision.
  let routed: number | null = index ?? null;
  let offTopic = false;
  if (route && index !== undefined && transcript.trim()) {
    const before = await store.getGroupData<Session>(sessionKey);
    const end = Date.parse(before?.clips.find((c) => c.id === id)?.at ?? new Date().toISOString());
    const start = end - (voice?.duration || 20) * 1000;
    const twin = (before?.live ?? []).find((e) => e.source !== source && Math.min(e.end, end) - Math.max(e.start, start) >= 0.5 * Math.min(e.end - e.start, end - start));
    if (twin) { routed = twin.offTopic ? null : twin.index; }
    else {
      const open = partOf(before, index, scopeOf(route.rubric[index]) === 'individual' ? route.asked : undefined)?.answer ?? '';
      const question = open.split('\n').reverse().find((l) => /^Q:/i.test(l.trim()))?.replace(/^\s*Q:\s*/i, '') ?? '';
      routed = routeClip(index, route.pinned, await classifyClip(transcript, route, index, question), route.rubric.length);
    }
    offTopic = routed === null;
    if (routed !== null) {
      index = routed;
      // individual components: the student whose voice it is, when detection decided; else the one selected
      member = scopeOf(route.rubric[routed]) === 'individual' ? (heard || route.asked) : undefined;
    }
  }
  let merged = false;
  await store.updateGroupData<Session>(sessionKey, (value) => {
    const s = value as Session;
    const clips = s.clips.map((c) => c.id === id ? { ...c, ...(index !== undefined ? { index } : {}), ...(kind ? { kind } : {}), ...(voice ? { voice } : {}), ...(member ? { member } : {}), source } : c);
    const next: Session = { ...s, clips, revision: s.revision + 1 };
    const clip = clips.find((c) => c.id === id);
    const target = clip?.index;
    if (target === undefined) return next;
    // individual components: the answer of the student being asked when the clip started
    const who = clip?.member || undefined;
    const old = partOf(s, target, who);
    const end = Date.parse(clip!.at);
    const seconds = voice?.duration || 20;
    if (offTopic) {
      next.live = [...(s.live ?? []).filter((e) => e.clip !== id), { clip: id, index: target, offTopic: true, source, start: Date.parse(clip!.at) - (voice?.duration || 20) * 1000, end: Date.parse(clip!.at), text: transcript, clarity: voice ? clarityOfVoice(voice) : null, words: 0, used: false }].slice(-800);
      return next;
    }
    const entry: LiveEntry = { clip: id, index: target, ...(who ? { member: who } : {}), ...(typeof audio.snr === 'number' ? { snr: audio.snr } : {}), source, start: end - seconds * 1000, end, text: transcript, clarity: voice ? clarityOfVoice(voice) : null, words: transcript.split(/\s+/).filter(Boolean).length, used: false };
    const result = mergeLive(old?.answer ?? '', s.live ?? [], entry);
    merged = result.used;
    next.live = result.live;
    const pv = voiceSummary(clips.filter((c) => c.index === target && (c.member || undefined) === who));
    Object.assign(next, withPart(s, target, who, { ...old, answer: result.answer, comment: old?.comment ?? '', by: old?.by ?? (source === 'student' ? 'Students’ screen' : ''), at: new Date().toISOString(), ...(pv ? { voice: pv } : old?.voice ? { voice: old.voice } : {}) }));
    return next;
  });
  // the cleaned transcript follows the live one, at most every 2 minutes per component (one AI call)
  const after = await store.getGroupData<Session>(sessionKey);
  const sk = /^(discussion:v1:.+):group:(\d+)$/.exec(sessionKey);
  // the student's voice profile learns from clips that are clearly theirs: detection agreed, or (no profile yet,
  // the TA's voice known so their windows can be dropped) the student the TA selected
  const owner = after?.clips.find((c) => c.id === id)?.member;
  if (sk && owner && audio.prints?.length && route) {
    const voices = await voicesOf(store, sk[1], Number(sk[2]));
    const own = voices.members?.[owner];
    if (heard === owner || ((!own || own.n < 3) && Object.keys(voices.tas ?? {}).length)) {
      await teachVoice(store, sk[1], Number(sk[2]), owner, studentWindows(audio.prints, voices).slice(0, 6)).catch(() => {});
    }
  }
  // the general summary follows too, at most every 90 s
  if (merged && route && (!after?.overview || Date.now() - Date.parse(after.overview.at) > OVERVIEW_EVERY_MS) && sk) {
    const mod = /^discussion:v1:(.+)$/.exec(sk[1])?.[1] ?? '';
    waitUntil(memberNames(store, mod).then((names) => writeOverview(store, sessionKey, route.rubric, names)).then((o) => (o && mod ? pulse(store, mod, Number(sk[2])) : undefined)).catch((e) => console.warn('[discussion] overview failed', e instanceof Error ? e.message : e)));
  }
  const ti = index ?? after?.clips.find((c) => c.id === id)?.index;
  const who = after?.clips.find((c) => c.id === id)?.member || undefined;
  const part = ti !== undefined ? partOf(after, ti, who) : undefined;
  if (merged && ti !== undefined && part && (!part.clean || (Date.now() - Date.parse(part.clean.at) > CLEAN_EVERY_MS && part.answer.length - part.clean.rawLen >= CLEAN_MIN_NEW))) {
    const m = /^discussion:v1:(.+):group:(\d+)$/.exec(sessionKey);
    const module = m?.[1] ?? '';
    const g = Number(m?.[2] ?? 0);
    waitUntil(cleanPart(store, sessionKey, ti, `component ${ti + 1}`, who).then((c) => (c && module ? pulse(store, module, g) : undefined)).catch((e) => console.warn('[discussion] transcript clean failed', e instanceof Error ? e.message : e)));
  }
  return { transcript, voice, merged, offTopic, routed };
}
/** recognition certainty of one clip, 0–100 (from Whisper's mean log-probability) */
const clarityOfVoice = (v: VoiceMetrics) => v.logprob === null ? null : Math.round(Math.min(100, Math.max(0, (1 + v.logprob / 1.2) * 100)));

const handleRequest: APIRoute = async ({ request, url, cookies }) => {
  try {
    const module = url.searchParams.get('module') ?? defaultModule;
    if (!moduleSlug(module)) return fail('Invalid module.');
    if (request.method !== 'GET' && request.headers.get('origin') !== url.origin) return fail('Invalid origin.', 403);
    const a = await access(cookies);
    const realRole = discussionRole(a, module);
    // ?as=ta lets an admin act as a TA: the role can only go down, never up
    const role = realRole === 'admin' && url.searchParams.get('as') === 'ta' ? 'ta' : realRole;
    const booking = url.searchParams.has('booking');
    const onStage = url.searchParams.has('stage');
    if (!booking && !onStage && !role) return fail('Staff sign-in required.', 401);
    const store = getFilesStore();
    if (!store) return fail('Project discussion requires a connected database.', 503);
    const key = discussionKey(module);
    // the config was read once already for the AI mode (handle below); reuse it
    const preread = preloaded.get(request);
    let config = await syncTeams(store, module, key, preread !== undefined ? withDefaults(module, preread) : await configFor(store, module));
    const group = Number(url.searchParams.get('group'));
    const sessionKey = `${key}:group:${group}`;
    const known = config.teams.some((t) => t.number === group);

    if (onStage) {
      // staff on the students' screen: the groups they may open (as a student, read-only or read and write)
      if (url.searchParams.has('staff')) {
        if (!realRole) return json({ staff: false, groups: [] });
        const names = await memberNames(store, module);
        return json({ staff: true, role: realRole, groups: config.teams.map((t) => {
          const ids = realMembers([...new Set([t.leader, ...(t.members ?? [])].filter(Boolean))], names);
          return { number: t.number, id: ids[0] ?? t.leader, members: ids.map((m) => names[m] || m) };
        }).filter((g) => g.id) });
      }
      // the students' screen: by student ID, no marks, no comments, no staff notes
      // its microphone: a clip of the answer being given now, transcribed here and merged with the TA's recording
      if (request.method !== 'GET' && url.searchParams.has('audio')) {
        const sid = (url.searchParams.get('id') ?? '').trim().toUpperCase();
        const team = studentId(sid) ? config.teams.find((t) => canBook(t, sid)) : undefined;
        if (!team) return fail('This student ID is not in a discussion group for this module.', 404);
        const clipId = url.searchParams.get('audio') ?? '';
        if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(clipId)) return fail('Invalid recording ID.');
        const mime = request.headers.get('content-type')?.split(';')[0] ?? '';
        if (!audioTypes.includes(mime)) return fail('Unsupported recording format.');
        const gKey = `${key}:group:${team.number}`;
        const [before, stageData] = await Promise.all([store.getGroupData<Session>(gKey), store.getGroupData<StageData>(`${key}:stage:${team.number}`)]);
        const st = stageData?.stage;
        // only while the TA is recording an answer in a live discussion
        if (!before || before.status !== 'live' || !st || st.rec !== 'a' || !config.rubric[st.index]) return json({ skipped: true });
        if (before.clips.some((c) => c.id === clipId)) return json({ id: clipId });
        const bytes = await readLimited(request, maxAudio);
        if (!bytes.length) return json({ skipped: true });
        const at = new Date().toISOString();
        const meta = clipMeta(request, url);
        const speaker = before.autoSpeaker !== false && meta.prints.length ? identify(meta.prints, await voicesOf(store, key, team.number), [team.leader, ...(team.members ?? [])].filter(Boolean)) : null;
        const row: Audio = { mime, ...(await storeAudio(module, team.number, clipId, mime, bytes)), snr: meta.snr, prints: meta.prints, speaker };
        await store.updateGroupData<Session>(gKey, (value) => {
          const session = value as Session;
          if (session.clips.some((clip) => clip.id === clipId)) return session;
          if (session.clips.length >= 1200) return fail('This discussion has reached its recording limit.', 409);
          return { ...session, clips: [...session.clips, { id: clipId, at, index: st.index, kind: 'a', source: 'student', ...(meta.snr !== undefined ? { snr: meta.snr } : {}), ...(speaker ? { speaker: speaker.member } : {}) }], revision: session.revision + 1 };
        }, 8, { key: `${gKey}:audio:${clipId}`, data: row }).catch(async (e) => { await deleteAudio([row]); throw e; });
        await pulse(store, module, team.number);
        if (!transcriptionAvailable()) return json({ id: clipId });
        const asked = scopeOf(config.rubric[st.index]) === 'individual' && st.member ? st.member : undefined;
        const { merged } = await transcribeInto(store, gKey, clipId, (url.searchParams.get('language') ?? 'ar').slice(0, 2), 'student', st.index, 'a', asked,
          { rubric: config.rubric, pinned: st.pinned === true, asked: st.member || undefined }, { row, bytes });
        await pulse(store, module, team.number);
        return json({ id: clipId, merged });
      }
      const body = request.method === 'GET' ? null : await smallJson(request);
      const id = (request.method === 'GET' ? url.searchParams.get('id') ?? '' : text(body?.id, 21)).trim().toUpperCase();
      if (!studentId(id)) return fail('Enter your student ID.');
      const team = config.teams.find((t) => canBook(t, id));
      if (!team) return fail('This student ID is not in a discussion group for this module.', 404);
      const gKey = `${key}:group:${team.number}`;
      const stageKey = `${key}:stage:${team.number}`;
      if (request.method !== 'GET') {
        if (body?.action === 'voice') {
          const print = cleanPrint(body.print);
          if (!print) return fail('The voice sample was too short or silent. Try again and speak for a few seconds.');
          await teachVoice(store, key, team.number, id, [print], true);
          return json({ ok: true });
        }
        if (body?.action !== 'join') return fail('Unknown action.');
        const saved = await store.updateGroupData<StageData>(stageKey, (v) => {
          const cur = (v as StageData | null) ?? {};
          return { ...cur, joined: { ...cur.joined, [id]: cur.joined?.[id] ?? new Date().toISOString() } };
        });
        await pulse(store, module, team.number);
        return json({ joined: Object.keys(saved.joined ?? {}) });
      }
      const [session, stageData, names] = await Promise.all([store.getGroupData<Session>(gKey), store.getGroupData<StageData>(stageKey), memberNames(store, module)]);
      const ids = [...new Set([team.leader, ...(team.members ?? [])].filter(Boolean))];
      const shown = realMembers(ids, names);
      const slot = config.slots.find((s) => s.group === team.number);
      const st = stageData?.stage;
      const c = st && session?.status === 'live' ? config.rubric[st.index] : undefined;
      const part = c ? partOf(session, st!.index, scopeOf(c) === 'individual' && st!.member ? st!.member : undefined) : undefined;
      const raw = part?.answer ?? '';
      // the cleaned exchange, then the speech that arrived after the last clean
      const answer = part?.clean?.text ? `${part.clean.text}\n${raw.slice(part.clean.rawLen)}`.trim() : raw;
      return json({
        now: new Date().toISOString(), you: id, group: team.number,
        members: shown.map((m) => ({ id: m, name: names[m] ?? '', joined: Boolean(stageData?.joined?.[m]), absent: Boolean(session?.absent?.includes(m)) })),
        slot: slot ? { start: slot.start, minutes: slot.minutes, tbd: Boolean(slot.draft), location: locationOf(config, slot.start) } : null,
        status: session?.status ?? 'waiting', startedAt: session?.startedAt ?? null, endedAt: session?.endedAt ?? null, plannedMinutes: session?.plannedMinutes ?? slot?.minutes ?? 30,
        total: config.rubric.length,
        stage: c && st ? {
          index: st.index, category: c.group ?? '', label: c.label, brief: briefOf(c.guidance ?? ''), scope: scopeOf(c),
          member: scopeOf(c) === 'individual' ? st.member : '', question: st.question || lastQuestion(answer), askedAt: st.askedAt, rec: st.rec,
          answer: afterQuestion(answer),
        } : null,
      });
    }

    if (booking) {
      const leader = a.user?.studentId?.toUpperCase() ?? null;
      const ownGroups = leader ? config.teams.filter((t) => canBook(t, leader)).map((t) => t.number) : [];
      if (request.method === 'GET') {
        return json({
          signedIn: Boolean(a.user), leader, groups: ownGroups, changeWindowMs: CHANGE_WINDOW_MS,
          slots: config.slots.filter((s) => !s.group && !isBreak(s) && Date.parse(s.start) > Date.now()).map(({ id, start, minutes, draft }) => ({ id, start, minutes, ...(draft ? { tbd: true } : {}), location: locationOf(config, start) })),
          reservations: config.slots.filter((s) => s.group && ownGroups.includes(s.group)).map(({ note: _n, ...s }) => ({ ...s, location: locationOf(config, s.start) })),
        });
      }
      if (!leader || !studentId(leader)) return fail('Sign in with your student account to book a slot.', 401);
      const body = await smallJson(request);
      if (!groupId(body.group) || !ownGroups.includes(body.group)) return fail('Your student ID is not in this group.', 403);
      const slot = text(body.slot, 40);
      let prev: Config = config;
      const saved = await store.updateGroupData<Config>(key, (value) => { prev = withDefaults(module, value); return body.action === 'cancel'
        ? release(prev, body.group, leader, slot)
        : reserve(prev, body.group, leader, slot); });
      await logChange(store, key, prev, saved, `student ${leader}`, body.action === 'cancel' ? 'student-cancel' : 'student-book');
      const mine = saved.slots.find((s) => s.group === body.group);
      return json({ slot: mine ? { ...mine, location: locationOf(saved, mine.start) } : null });
    }

    if (request.method === 'GET' && url.searchParams.has('schedule-log')) {
      const log = await store.getGroupData<ScheduleLog>(`${key}:schedule-log`);
      // snapshots stay on the server: the page needs only whether a change can still be undone
      return json({ entries: (log?.entries ?? []).map(({ before, after, ...e }) => ({ ...e, undoable: Boolean(before && after && !e.undone && !e.undoes) })) });
    }

    if (request.method === 'GET') {
      if (group) {
        if (!known) return fail('Unknown group.', 404);
        const clip = url.searchParams.get('clip');
        const session = await store.getGroupData<Session>(sessionKey);
        if (clip) {
          // recordings are evidence for course admins only (not TAs, not admins acting as a TA)
          if (role !== 'admin') return fail('Only course admins can play discussion recordings.', 403);
          if (!session?.clips.some((c) => c.id === clip)) return fail('Recording not found.', 404);
          const audio = await store.getGroupData<Audio>(`${sessionKey}:audio:${clip}`);
          if (!audio) return fail('Recording not found.', 404);
          const headers = { 'content-type': audio.mime, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' };
          // older rows hold the bytes inline; newer ones are streamed from Blob (same origin, so fetch() keeps working)
          if (audio.base64) return new Response(Uint8Array.from(Buffer.from(audio.base64, 'base64')), { headers });
          const res = audio.url ? await fetch(audio.url).catch(() => null) : null;
          if (!res?.ok || !res.body) return fail('Recording not found.', 404);
          return new Response(res.body, { headers: { ...headers, ...(res.headers.get('content-length') ? { 'content-length': res.headers.get('content-length')! } : {}) } });
        }
        const [stageData, presence] = await Promise.all([store.getGroupData<StageData>(`${key}:stage:${group}`), store.getGroupData<Presence>(`${key}:presence:${group}`)]);
        const joined = Object.keys(stageData?.joined ?? {});
        const me = (a.user?.email ?? '').toLowerCase();
        const others = Object.entries(presence ?? {}).filter(([email, p]) => email !== me && Date.now() - Date.parse(p.at) < PRESENCE_MS).map(([email, p]) => ({ email, ...p }));
        const voices = await voicesOf(store, key, group);
        return json({ session: session && role !== 'admin' ? { ...session, clips: [] } : session, joined, presence: others,
          voiced: Object.keys(voices.members ?? {}), taVoiced: Boolean(me && voices.tas?.[me]) });
      }
      const sessions = await store.listGroupData<Pick<Session, 'group' | 'status' | 'by' | 'at' | 'scores' | 'startedAt' | 'endedAt' | 'plannedMinutes' | 'lateReason' | 'aiShare' | 'explainPenalty' | 'memberScores' | 'memberAi' | 'absent'>>(
        config.teams.map((t) => `${key}:group:${t.number}`), ['group', 'status', 'by', 'at', 'scores', 'startedAt', 'endedAt', 'plannedMinutes', 'lateReason', 'aiShare', 'explainPenalty', 'memberScores', 'memberAi', 'absent'],
      );
      const names = await memberNames(store, module);
      config = withRealMembers(config, names);
      const policy = policyOf(config);
      const staff = await staffRoster(module);
      // acting as a TA: "me" is the chosen TA, so their assigned groups show as "My groups"
      const actingAs = role !== realRole ? (url.searchParams.get('ta') ?? '').toLowerCase() : '';
      const me = actingAs && staff.some((s) => s.email === actingAs) ? actingAs : (a.user?.email ?? '').toLowerCase();
      return json({
        role, me, staff, ai: analysisAvailable(), stt: transcriptionAvailable(), config: role === 'admin' ? { ...config, aiPolicy: policyOf(config) } : { source: config.source, rubric: config.rubric, aiPolicy: policyOf(config), teams: config.teams.map(({ number, ta, ta2, members }) => ({ number, ta, ta2, members })), slots: config.slots, locations: config.locations ?? {}, proposals: config.proposals ?? {} },
        files: role === 'admin' ? (await store.list()).filter((f) => f.module === module && ['submission', 'proposal'].includes(f.kind)).map(({ id, title }) => ({ id, title })) : [],
        names, board: sessions.map((s) => {
          const { group, status, by, at, scores, startedAt, endedAt, plannedMinutes, lateReason, aiShare, explainPenalty, memberScores, absent } = s;
          // raw/total without members: the group's sum and final mark after the AI usage deductions.
          // With members (individual marking): each member's own total (group-scope marks + their individual marks −
          // group AI deduction − their explain penalty), and the group total is the AVERAGE of the members present.
          const final = finalTotal(scores, config.rubric, { aiShare, explainPenalty }, policy);
          const ids = config.teams.find((t) => t.number === group)?.members ?? [];
          const members = ids.map((id) => { const m = memberTotal(s, config.rubric, policy, id); return { id, ...(names[id] ? { name: names[id] } : {}), total: m.total, raw: m.raw, absent: m.absent, aiDeduction: m.aiDeduction, explainDeduction: m.explainDeduction }; });
          const avg = members.length ? groupAverage(members) : null;
          const memberCount = Object.values(memberScores ?? {}).reduce((a, m) => a + Object.keys(m ?? {}).length, 0);
          return {
            group, status, by, at, startedAt, endedAt, plannedMinutes, lateReason, count: Object.keys(scores).length + memberCount,
            total: members.length ? avg ?? 0 : final.total, raw: final.raw,
            aiShare: aiShare?.value ?? null, aiSource: aiShare?.source ?? null, aiDeduction: final.aiDeduction, explainDeduction: final.explainDeduction,
            scores: Object.fromEntries(Object.entries(scores).map(([index, score]) => [index, score.value])),
            members, absent: absent ?? [],
            memberScores: Object.fromEntries(Object.entries(memberScores ?? {}).map(([id, m]) => [id, Object.fromEntries(Object.entries(m ?? {}).map(([i, sc]) => [i, sc.value]))])),
          };
        }),
      });
    }

    if (url.searchParams.has('audio')) {
      if (!known) return fail('Unknown group.', 404);
      const before = await store.getGroupData<Session>(sessionKey);
      if (!before) return fail('Start the discussion before recording.');
      const id = url.searchParams.get('audio') ?? '';
      if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return fail('Invalid recording ID.');
      if (before.clips.some((clip) => clip.id === id)) return json({ id });
      const mime = request.headers.get('content-type')?.split(';')[0] ?? '';
      if (!audioTypes.includes(mime)) return fail('Unsupported recording format.');
      const bytes = await readLimited(request, maxAudio);
      if (!bytes.length) return fail('The recording is empty.');
      const at = new Date().toISOString();
      const meta = clipMeta(request, url);
      const team = config.teams.find((t) => t.number === group);
      const speaker = before.autoSpeaker !== false && meta.prints.length && team ? identify(meta.prints, await voicesOf(store, key, group), [team.leader, ...(team.members ?? [])].filter(Boolean)) : null;
      const row: Audio = { mime, ...(await storeAudio(module, group, id, mime, bytes)), snr: meta.snr, prints: meta.prints, speaker };
      await store.updateGroupData<Session>(sessionKey, (value) => {
        const session = value as Session;
        if (session.clips.some((clip) => clip.id === id)) return session;
        if (session.clips.length >= 1200) return fail('This discussion has reached its recording limit (about 3 hours).', 409);
        return { ...session, clips: [...session.clips, { id, at, ...(meta.snr !== undefined ? { snr: meta.snr } : {}), ...(speaker ? { speaker: speaker.member } : {}) }], revision: session.revision + 1 };
      }, 8, { key: `${sessionKey}:audio:${id}`, data: row }).catch(async (e) => { await deleteAudio([row]); throw e; });
      return json({ id, speaker: speaker?.member ?? null });
    }

    const body = await smallJson(request);
    const action = body.action;
    const requireAdmin = () => { if (role !== 'admin') fail('Only discussion administrators can change this.', 403); };
    if (action === 'draft-rubric') {
      requireAdmin();
      const document = text(body.document, 24000);
      const result = await advise(['This document is a coursework brief or marking scheme. Extract the marking scheme for the ORAL PROJECT DISCUSSION /',
        'presentation / demo / viva part only (not the written report or the phase deliverables): markers use it live during the discussion.',
        'Return JSON {rubric:[{group,label,max,guidance}]}: one entry per SUB-component. group is the category (the big component the document',
        'gives for the discussion, with its exact name); split each category into 3 to 6 detailed, observable sub-components (label, max 160',
        'characters) whose marks, in steps of 0.25 or 0.5, add up EXACTLY to the category total the document gives. Keep the exact categories and',
        'marks the document gives for the discussion; list the sub-components of a category together. In each guidance',
        '(max 400 characters) say what a full mark looks like, whether it is individual or group, and every deduction rule from the document that',
        'applies during the discussion (e.g. cannot explain AI-generated code), with its marks. If the document has no discussion scheme, draft a',
        'fair one from its learning outcomes and start each guidance with "Inferred:".'].join(' '), { document });
      if (!result) return fail('AI rubric drafting is unavailable. Import explicit marks or enter them in the editor.', 503);
      return json({ rubric: rubricFrom(result.rubric) });
    }

    if (action === 'assign-ta' || action === 'distribute') {
      requireAdmin();
      const roster = await staffRoster(module);
      const emails = roster.map((s) => s.email);
      const ta = text(body.ta, 200).toLowerCase();
      const groups: number[] = Array.isArray(body.groups) ? body.groups.filter(groupId).slice(0, 600) : [];
      const pool: string[] = Array.isArray(body.tas) ? body.tas.map((t: unknown) => text(t, 200).toLowerCase()).filter((t: string) => emails.includes(t)) : emails;
      const saved = await store.updateGroupData<Config>(key, (value) => {
        const current = withDefaults(module, value);
        const next = action === 'distribute' ? distribute(current, pool) : assignTa(current, groups, ta, new Set(emails), body.which === 2 ? 2 : 1);
        return { ...next, revision: current.revision + 1 };
      });
      return json({ config: saved });
    }

    if (['move-group', 'place-group', 'unbook', 'set-break', 'edit-slot', 'insert-slot', 'shift', 'compact', 'undo'].includes(action)) {
      requireAdmin();
      const states = await runStates(store, key, config);
      const slotId = text(body.slot, 40);
      let entry: LogEntry | undefined;
      if (action === 'undo') {
        const log = await store.getGroupData<ScheduleLog>(`${key}:schedule-log`);
        entry = log?.entries.find((e) => e.id === text(body.entry, 40));
        if (!entry) return fail('That change is not in the history.', 404);
      }
      let prev: Config = config;
      const saved = await store.updateGroupData<Config>(key, (value) => {
        prev = withDefaults(module, value);
        // the preview the admin confirmed was computed on this revision
        if (action === 'compact' && Number.isInteger(body.revision) && body.revision !== prev.revision) return fail('The schedule changed while you were looking. Review the new preview.', 409);
        switch (action) {
          case 'move-group': return moveGroup(prev, slotId, text(body.to, 40), states);
          case 'place-group': return groupId(body.group) ? placeGroup(prev, body.group, slotId, states, body.replace === true) : fail('Choose a group.');
          case 'unbook': return groupId(body.group) ? unbook(prev, body.group, states) : fail('Choose a group.');
          case 'set-break': return setBreak(prev, slotId, body.label === null ? null : text(body.label, 60) || 'Break');
          case 'edit-slot': return editSlot(prev, slotId, {
            ...(typeof body.start === 'string' ? { start: body.start } : {}), ...(Number.isInteger(body.minutes) ? { minutes: body.minutes } : {}),
            ...(typeof body.note === 'string' ? { note: body.note } : {}), ...(typeof body.label === 'string' ? { label: body.label } : {}) }, states);
          case 'insert-slot': return insertSlot(prev, text(body.start, 40), body.minutes, randomUUID(), body.push === true, Number.isInteger(body.gap) ? body.gap : 0, states);
          case 'shift': return shiftFrom(prev, text(body.day, 10), text(body.from, 40), body.minutes, states, body.keepBreaks !== false);
          case 'compact': return compactDay(prev, text(body.day, 10), states, { gap: Number.isInteger(body.gap) ? body.gap : undefined, freed: body.freed === 'end' ? 'end' : 'remove', lead: Number.isInteger(body.lead) ? body.lead : 30 }).config;
          default: return undoChange(prev, entry!, states);
        }
      });
      await logChange(store, key, prev, saved, a.by, action, text(body.reason, 200), entry);
      return json({ config: saved });
    }

    if (action === 'set-location') {
      requireAdmin();
      const day = text(body.day, 10);
      const saved = await store.updateGroupData<Config>(key, (value) => setLocation(withDefaults(module, value), day, text(body.location, 200)));
      return json({ config: saved });
    }

    if (action === 'reset') {
      // a test or a false start: the group's discussion goes back to "not started" (marks, notes, transcript,
      // recordings and the student screen are deleted); its booking and team stay
      requireAdmin();
      if (!known) return fail('Unknown group.', 404);
      const current = await store.getGroupData<Session>(sessionKey);
      if (current?.status === 'live' && body.confirm !== 'live') return fail('This discussion is live. Finish it first, or confirm resetting a live discussion.', 409);
      const files = current?.clips.length ? await store.listGroupData<Partial<AudioRow>>(current.clips.map((c) => `${sessionKey}:audio:${c.id}`), ['url', 'pathname']).catch(() => []) : [];
      const removed = await store.deleteGroupData([sessionKey, `${key}:stage:${group}`], [`${sessionKey}:audio:`]);
      waitUntil(deleteAudio(files));
      console.info('[discussion] reset', module, group, 'by', a.by, `(${removed} records)`);
      return json({ session: null, removed });
    }

    if (action === 'rescale-rubric') {
      // re-weight the scheme per category and move every saved mark with it (each session once per rescale)
      requireAdmin();
      const targets = body.targets && typeof body.targets === 'object' ? body.targets as Record<string, number> : {};
      if (!Object.keys(targets).length) return fail('Give the new total of at least one category.');
      const id = randomUUID();
      let factors: number[] = [];
      const oldTotal = config.rubric.reduce((a, c) => a + c.max, 0);
      const saved = await store.updateGroupData<Config>(key, (value) => {
        const current = withDefaults(module, value);
        if ((current.rubricRevision ?? 0) !== body.revision) return fail('The rubric changed. Reload and try again.', 409);
        const out = rescaleRubric(current.rubric, targets);
        factors = out.factors;
        const newTotal = out.rubric.reduce((a, c) => a + c.max, 0);
        const k = oldTotal > 0 ? newTotal / oldTotal : 1;
        const p = policyOf(current);
        // the AI deductions follow the total (they were set for the old one)
        const r2 = (v: number) => Math.round(v * 100) / 100;
        const aiPolicy = body.scalePolicy === false ? current.aiPolicy : { ...p, perStep: r2(p.perStep * k), cap: r2(p.cap * k), explain: r2((p.explain ?? 2) * k) };
        return { ...current, rubric: out.rubric, rubricRevision: (current.rubricRevision ?? 0) + 1, revision: current.revision + 1, ...(aiPolicy ? { aiPolicy } : {}) };
      });
      const scale = (m: Record<number, Score> | undefined) => Object.fromEntries(Object.entries(m ?? {}).map(([i, sc]) => [i, saved.rubric[Number(i)] ? { ...sc, value: rescaleScore(sc.value, factors[Number(i)] ?? 1, saved.rubric[Number(i)].max) } : sc]));
      let sessions = 0;
      for (const t of saved.teams) {
        const sKey = `${key}:group:${t.number}`;
        if (!(await store.getGroupData(sKey))) continue;
        await store.updateGroupData<Session & { rescaled?: string[] }>(sKey, (value) => {
          const cur = value as Session & { rescaled?: string[] };
          if (cur.rescaled?.includes(id)) return cur;
          return { ...cur, scores: scale(cur.scores), memberScores: Object.fromEntries(Object.entries(cur.memberScores ?? {}).map(([mid, m]) => [mid, scale(m)])), rescaled: [...(cur.rescaled ?? []), id].slice(-10), revision: cur.revision + 1 };
        });
        sessions++;
      }
      return json({ config: saved, sessions });
    }

    if (action === 'paid-status') {
      requireAdmin();
      return json({ paid: await paidKeyStatus() });
    }
    if (action === 'paid-ai') {
      requireAdmin();
      const saved = await store.updateGroupData<Config>(key, (value) => {
        const current = withDefaults(module, value);
        return { ...current, paidAi: body.on !== false, revision: current.revision + 1 };
      });
      return json({ config: saved });
    }
    if (action === 'ai-policy') {
      requireAdmin();
      const aiPolicy = aiPolicyFrom(body.policy);
      const saved = await store.updateGroupData<Config>(key, (value) => {
        const current = withDefaults(module, value);
        return { ...current, aiPolicy, revision: current.revision + 1 };
      });
      return json({ config: saved });
    }

    if (['team', 'teams', 'remove-team', 'add-slot', 'add-series', 'assign-slot', 'remove-slot', 'clear-booking', 'rubric', 'source', 'import-teams', 'set-day'].includes(action)) {
      requireAdmin();
      if (action === 'remove-team' && groupId(body.group) && await store.getGroupData(`${key}:group:${body.group}`)) {
        return fail('This group already has a discussion record, so it stays on the list.', 409);
      }
      const teamRows: Team[] = action === 'teams' && Array.isArray(body.teams) ? body.teams.slice(0, 600).map((row: { group?: unknown; leader?: unknown }) => ({
        number: Number(row?.group), leader: text(row?.leader, 21).toUpperCase(),
      })) : [];
      const source = action === 'source' ? text(body.source, 100) : config.source;
      if (action === 'source' && source) {
        if (!(await store.list()).some((f) => f.id === source && f.module === module && ['submission', 'proposal'].includes(f.kind))) return fail('Choose an item in this module.');
      }
      // a full rubric replacement is allowed only while no group of this module has a saved score
      const anyScores = action === 'rubric' ? (await store.listGroupData<Pick<Session, 'scores'>>(config.teams.map((t) => `${key}:group:${t.number}`), ['scores']))
        .some((s) => s && Object.keys(s.scores ?? {}).length > 0) : false;
      const imported = action === 'import-teams' ? (await sourceGroups(store, module, source)).groups
        .map((g) => Number(/^G(\d+)$/.exec(g.key)?.[1])).filter(groupId) : [];
      if (action === 'import-teams' && !imported.length) return fail('The selected item has no numbered groups.');
      let prevConfig: Config = config;
      const saved = await store.updateGroupData<Config>(key, (value) => {
        const current = withDefaults(module, value);
        prevConfig = current;
        let next = { ...current, revision: current.revision + 1 };
        if (action === 'rubric') {
          if ((current.rubricRevision ?? 0) !== body.revision) return fail('The rubric changed. Reload before saving your draft.', 409);
          const rubric = rubricFrom(body.rubric);
          // Component positions are the saved-score keys: once any group has a score, existing components keep their position,
          // label and maximum (category and guidance may still change). Before that, the scheme can be replaced entirely.
          if (!rubricChangeAllowed(current.rubric, rubric, anyScores)) {
            return fail('Marks are already saved against this scheme, so components keep their labels, order and maxima. You can edit categories and guidance or append components.', 409);
          }
          next.rubric = rubric;
          next.rubricRevision = (current.rubricRevision ?? 0) + 1;
        } else if (action === 'source') next.source = source;
        else if (action === 'import-teams') {
          if (current.source !== source) return fail('The submission item changed. Try the import again.', 409);
          const knownNumbers = new Set(current.teams.map((t) => t.number));
          next.teams = [...current.teams, ...imported.filter((n) => !knownNumbers.has(n)).map((number) => ({ number, leader: '' }))];
        } else if (action === 'team') {
          const leader = text(body.leader, 21).toUpperCase();
          if (!groupId(body.group) || !studentId(leader)) return fail('Enter a group number and a valid leader ID.');
          const old = current.teams.find((t) => t.number === body.group);
          next.teams = [...current.teams.filter((t) => t.number !== body.group), { ...old, number: body.group, leader }];
        } else if (action === 'teams') next = mergeTeams(next, teamRows);
        else if (action === 'remove-team') {
          if (!groupId(body.group)) return fail('Choose a group to remove.');
          next = removeTeam(next, body.group);
        } else if (action === 'add-slot') next = addSlot(next, text(body.start, 40), body.minutes, randomUUID());
        else if (action === 'add-series') next = addSeries(next, text(body.start, 40), body.count, body.minutes, body.gap ?? 0, randomUUID);
        else if (action === 'assign-slot') next = assign(next, text(body.slot, 40), body.group === null ? null : groupId(body.group) ? body.group : fail('Choose a group.'));
        else if (action === 'clear-booking') next = assign(next, text(body.slot, 40), null);
        else if (action === 'set-day') next = setDayDate(next, text(body.from, 10), text(body.to, 10));
        else {
          if (current.slots.some((s) => s.id === body.slot && s.group)) return fail('Clear the reservation before removing this slot.', 409);
          next.slots = current.slots.filter((s) => s.id !== body.slot);
        }
        if (next.teams.length > 500) return fail('This module supports up to 500 groups.');
        next.teams.sort((x, y) => x.number - y.number);
        return next;
      });
      await logChange(store, key, prevConfig, saved, a.by, action);
      return json({ config: saved });
    }

    if (!known) return fail('Unknown group.', 404);
    if (action === 'voice') {
      // a voice sample: the TA's own calibration, or a student's recorded on the TA laptop
      const print = cleanPrint(body.print);
      if (!print) return fail('The voice sample was too short or silent. Try again and speak for a few seconds.');
      const who = text(body.member, 21).toUpperCase();
      if (who) {
        const team = config.teams.find((t) => t.number === group);
        if (!team || ![team.leader, ...(team.members ?? [])].includes(who)) return fail('Unknown student.', 404);
        await teachVoice(store, key, group, who, [print], true);
        return json({ ok: true });
      }
      const email = (a.user?.email ?? '').toLowerCase();
      if (!email) return fail('Sign in again to save your voice.', 401);
      await store.updateGroupData<Voices>(`${key}:voices:tas`, (v) => {
        const cur = (v as Voices | null) ?? {};
        const next = learn(cur.tas?.[email], [print])!;
        next.n = Math.max(next.n, 6);
        return { ...cur, tas: { ...cur.tas, [email]: next } };
      });
      return json({ ok: true });
    }
    if (action === 'ai-pending') {
      // auto-mark drafts and polished comments, kept until applied or dismissed
      const drafts: Record<string, Draft> = {};
      for (const [k, d] of Object.entries((body.drafts ?? {}) as Record<string, Draft>)) {
        const i = Number(k);
        if (!config.rubric[i] || typeof d?.value !== 'number' || !['ai', 'ta', 'class'].includes(d.source)) continue;
        drafts[i] = { value: Math.max(0, Math.min(config.rubric[i].max, d.value)), source: d.source, note: text(d.note, 400) };
      }
      const polished: Record<string, string> = {};
      for (const [k, v] of Object.entries((body.polished ?? {}) as Record<string, unknown>)) if (config.rubric[Number(k)] && typeof v === 'string') polished[k] = text(v, 2000);
      await store.updateGroupData<Session>(sessionKey, (v) => v ? { ...(v as Session), aiPending: { drafts, polished, at: new Date().toISOString() }, revision: (v as Session).revision + 1 } : v as Session);
      return json({ ok: true });
    }
    if (action === 'auto-speaker') {
      const on = body.on === true;
      await store.updateGroupData<Session>(sessionKey, (v) => v ? { ...(v as Session), autoSpeaker: on, revision: (v as Session).revision + 1 } : v as Session);
      return json({ on });
    }
    if (action === 'tapes') {
      // every recording of the discussion as numbered questions and answers, with a podcast script (saved)
      const s = await store.getGroupData<Session>(sessionKey);
      if (!s) return fail('Start the discussion first.');
      const moments = tapeMoments(s.live);
      if (!moments.length) return fail('No transcribed recordings yet. Record the discussion first.');
      const hash = createHash('sha256').update(JSON.stringify([config.rubric.map((c) => c.label), moments.map((m) => [m.clip, m.index, m.member ?? '', m.text])])).digest('hex').slice(0, 32);
      if (s.tapes?.hash === hash && body.force !== true) return json({ tapes: s.tapes });
      if (!analysisAvailable()) return fail('The assistant is not configured on this server.', 503);
      const names = await memberNames(store, module);
      // Groq's free tier allows ~8000 tokens a minute per model: the recordings go in batches that fit, the request
      // waits out the minute limit when needed, and a last small call writes the summary
      const t0 = moments[0].start;
      const rows = moments.map((m) => {
        const heard = s.clips.find((c) => c.id === m.clip)?.speaker;
        return { clip: m.clip, at: Math.round((m.start - t0) / 1000), component: m.index, student: m.member ? names[m.member] || m.member : undefined, ...(heard ? { voice: names[heard] || heard } : {}), text: m.text.slice(0, 1200) };
      });
      const batches: typeof rows[] = [];
      for (const r of rows) {
        const last = batches[batches.length - 1];
        // paid models take the whole discussion at once (up to ~60k characters a part); Groq's free tier a small part
        if (last && JSON.stringify(last).length + JSON.stringify(r).length < (paidAvailable() ? 12000 : 7500)) last.push(r); else batches.push([r]);
      }
      const until = Date.now() + PATIENT_MS;
      const components = config.rubric.map((c, i) => ({ index: i, label: c.label, scope: scopeOf(c) }));
      const qaRaw: Record<string, unknown>[] = [];
      const hotRaw: Record<string, unknown>[] = [];
      // paid models have no minute limit: every part runs at the same time (the wait is about one part's);
      // Groq's free tier: one part after another
      const parallel = paidAvailable();
      const runPart = async (k: number, batch: typeof rows) => {
        const left = until - Date.now();
        if (left < 25000) return null;
        return advise([
          'You get the recordings of PART ' + (k + 1) + ' of ' + batches.length + ' of an oral project discussion in time order: clip id, seconds from the start, the marking component it was filed under, the student asked (for individual components), voice (the student the voice matched, when known) and its speech-to-text (Egyptian Arabic mixed with English technical terms; the TA asks, students answer).',
          'Return JSON {qa:[{component, student, question, answer, assessment, quality, clips:[clip id], answerClips:[clip id], answerStart, narration, turns:[{speaker, text}]}], hotspots:[{kind, title, detail, speaker, quote, qa, clips:[clip id]}]} for THIS PART only; hotspot qa is the 1-based number of the question within this part.',
          'qa: every question the TA asked, in order, each ONCE (merge follow-ups into the same question when they are about the same point): component is the zero-based index it belongs to; student the name of who answered (or \"Group\"); question in clear English; answer a faithful English summary of what was said (2-4 sentences); assessment one sentence on correctness and depth; quality \"strong\", \"ok\" or \"weak\"; clips the ids of the recordings that contain this question and answer; narration one short sentence a podcast host says before playing it (e.g. \"Question 3: Ahmed explains how the app stores reports offline.\").',
          'turns: who said what in that question, at most 6 short turns (condense long answers): speaker is \"TA\" for the examiner (the one asking) or the student\'s name (use the student field and, when given, voice: the student the voice matched); text is that turn cleaned of recognition noise, in the language spoken.',
          'hotspots: the key moments (up to 12): kind is \"red-flag\" (could not explain their own code, signs of copied or AI-written work), \"struggle\" (hesitation, vague or wrong answer), \"contradiction\" (contradicts the submission or an earlier answer), \"strong\" (clear, insightful answer) or \"key-claim\" (a claim worth checking in the code); title short; detail one sentence; speaker who; quote their exact words; qa the question number (1-based) it belongs to; clips its recording ids.',
          'answerClips: only the recordings where the STUDENT answers (leave out recordings that only hold the TA asking); answerStart: the first 4-6 words of the student\'s answer copied exactly as they appear in the transcript of the first answer clip (so the audio can start there, after the question).',
          'Skip side talk. Never invent content that is not in the recordings.',
        ].join(' '), { components, recordings: batch }, { maxTokens: parallel ? 5000 : 3000, timeoutMs: 40000, stable: true, deadlineMs: left }).catch((e) => { console.warn('[discussion] tapes batch failed', e instanceof Error ? e.message : e); return null; });
      };
      const parts: (Record<string, unknown> | null)[] = [];
      if (parallel) parts.push(...await Promise.all(batches.map((b, k) => runPart(k, b))));
      else for (const [k, b] of batches.entries()) parts.push(await runPart(k, b));
      for (const part of parts) {
        const offset = qaRaw.length;
        if (Array.isArray(part?.qa)) qaRaw.push(...(part!.qa as Record<string, unknown>[]));
        if (Array.isArray(part?.hotspots)) hotRaw.push(...(part!.hotspots as Record<string, unknown>[]).map((h) => ({ ...h, qa: Number.isInteger(h?.qa) ? (h.qa as number) + offset : null })));
      }
      if (!qaRaw.length) return fail('The assistant could not analyse the recordings (the free AI quota is used up for now). Try again in a few minutes.', 503);
      const overview = await advise('You get the numbered questions and answers of an oral project discussion (already analysed). Return JSON {summary, strengths:[string], gaps:[string], intro, outro}: summary 4-6 sentences on the whole discussion; strengths and gaps up to 5 each, concrete; intro and outro 2-3 sentences each for a podcast host (no marks).',
        { components, qa: qaRaw.map((q, i) => ({ n: i + 1, component: q.component, student: q.student, question: q.question, answer: String(q.answer ?? '').slice(0, 400), quality: q.quality })) },
        { maxTokens: 1500, timeoutMs: 30000, stable: true, deadlineMs: Math.max(30000, until - Date.now() + 30000) }).catch(() => null);
      const result = tapesFrom({ ...(overview ?? {}), qa: qaRaw, hotspots: hotRaw }, moments, config.rubric.length);
      if (!result) return fail('The assistant could not analyse the recordings. Try again in a minute.', 503);
      const tapes = { result, at: new Date().toISOString(), by: a.by, hash };
      await store.updateGroupData<Session>(sessionKey, (v) => v ? { ...(v as Session), tapes, revision: (v as Session).revision + 1 } : v as Session);
      return json({ tapes });
    }
    if (action === 'overview') {
      const o = await writeOverview(store, sessionKey, config.rubric, await memberNames(store, module));
      if (!o) return fail('Nothing to summarise yet, or the assistant is busy. Try again in a moment.', 503);
      return json({ overview: o });
    }
    if (action === 'presence') {
      const email = (a.user?.email ?? '').toLowerCase();
      if (!email) return json({ ok: true });
      const entry = { name: a.by.split(' ')[0] || email.split('@')[0], page: Number.isInteger(body.page) ? body.page : 0, member: text(body.member, 21).toUpperCase(), question: text(body.question, 300), at: new Date().toISOString() };
      // a heartbeat, not a change: open pages are not told to reload, and the sheet does not sync
      quiet.add(request);
      await store.updateGroupData<Presence>(`${key}:presence:${group}`, (v) => {
        const cur = { ...((v as Presence | null) ?? {}) };
        for (const [k, p] of Object.entries(cur)) if (Date.now() - Date.parse(p.at) > PRESENCE_MS) delete cur[k];
        if (body.leave === true) delete cur[email]; else cur[email] = entry;
        return cur;
      });
      return json({ ok: true });
    }
    const uploadsKey = `${key}:uploads:${group}`;
    /** reads the file and asks the assistant for its analysis; saved on the upload */
    const analyseUpload = async (u: Upload) => {
      let next: Upload;
      try {
        const read = await readUpload(u.url, u.name);
        next = { ...u, ...read, error: read.error };
        if (analysisAvailable() && (read.code?.length || read.text || read.files?.length)) {
          next.analysis = analysisFrom(await advise(ANALYSIS_TASK, { file: u.name, files: (read.files ?? []).slice(0, 300), documents: (read.text ?? '').slice(0, 14000), code: (read.code ?? []).slice(0, 10) }, { maxTokens: 2500, timeoutMs: 45000 }));
        }
      } catch (error) {
        next = { ...u, error: error instanceof Error ? error.message.slice(0, 300) : 'Could not analyse this file.' };
      }
      await store.updateGroupData<Upload[]>(uploadsKey, (v) => ((v as Upload[] | null) ?? []).map((x) => (x.id === u.id ? next : x)));
      return next;
    };
    const lean = (list: Upload[]) => list.map(({ code: _c, text: _t, ...u }) => ({ ...u, readFiles: _c?.length ?? 0, hasText: Boolean(_t) }));
    /**
     * A staff upload becomes a real hand-in of the course item, under a group member's student ID (one with no hand-in
     * of their own, or one an earlier staff upload used), so the Project tab, the emulator and the hand-ins list read it.
     */
    const STAFF_NOTE = 'Uploaded by staff (discussion)';
    const registerHandIns = async (g: number) => {
      const list = (await store.getGroupData<Upload[]>(`${key}:uploads:${g}`)) ?? [];
      const todo = list.filter((u) => !u.handIn && /\.(zip|pdf|docx)$/i.test(u.name));
      if (!todo.length || !config.source) return 0;
      const item = await store.get(config.source);
      const team = config.teams.find((t) => t.number === g);
      if (!item || !team) return 0;
      const ids = [...new Set([team.leader, ...(team.members ?? [])].filter(Boolean))];
      const entries = await store.listEntries(item.id);
      const taken = new Map(entries.filter((e) => ids.includes(e.student_id)).map((e) => [e.student_id, e]));
      const used = new Set(list.map((u) => u.handIn).filter(Boolean));
      const names = await memberNames(store, module);
      const done = new Map<string, string>();
      // zips first: the app's code (the emulator builds it)
      for (const u of [...todo].sort((x, y) => Number(/\.zip$/i.test(y.name)) - Number(/\.zip$/i.test(x.name)))) {
        const sid = ids.find((m) => !taken.has(m)) ?? ids.find((m) => taken.get(m)?.note === STAFF_NOTE && !used.has(taken.get(m)!.id));
        if (!sid) break;
        const { entry } = await store.saveEntry(item.id, { name: names[sid] || sid, studentId: sid, group: String(g), note: STAFF_NOTE, deviceKey: 'staff' }, { url: u.url, pathname: u.pathname, size: u.size });
        taken.set(sid, entry);
        used.add(entry.id);
        done.set(u.id, entry.id);
      }
      if (done.size) await store.updateGroupData<Upload[]>(`${key}:uploads:${g}`, (v) => ((v as Upload[] | null) ?? []).map((x) => (done.has(x.id) ? { ...x, handIn: done.get(x.id) } : x)));
      return done.size;
    };
    if (action === 'uploads') {
      await registerHandIns(group).catch((e) => console.warn('[discussion] hand-in registration failed', e instanceof Error ? e.message : e));
      return json({ folder: uploadFolder(module, group), uploads: lean((await store.getGroupData<Upload[]>(uploadsKey)) ?? []) });
    }
    if (action === 'register-handins') {
      // every group's staff uploads (those made before uploads were registered as hand-ins)
      let n = 0;
      for (const t of config.teams) n += await registerHandIns(t.number).catch(() => 0);
      return json({ registered: n });
    }
    if (action === 'upload-add') {
      const url = text(body.url, 1000);
      const pathname = text(body.pathname, 600);
      if (!pathname.startsWith(`${uploadFolder(module, group)}/`)) return fail('Invalid upload.');
      const blob = await head(url, { token: blobToken() }).catch(() => null);
      if (!blob || blob.pathname !== pathname) return fail('The uploaded file was not found.');
      const u: Upload = { id: randomUUID(), name: text(body.name, 200) || pathname.split('/').pop()!, url: blob.url, pathname, size: blob.size, by: a.by, at: new Date().toISOString(), analysis: null };
      await store.updateGroupData<Upload[]>(uploadsKey, (v) => [...((v as Upload[] | null) ?? []), u].slice(-30));
      await registerHandIns(group).catch((e) => console.warn('[discussion] hand-in registration failed', e instanceof Error ? e.message : e));
      await pulse(store, module, group);
      const done = await analyseUpload(u);
      return json({ upload: lean([done])[0] });
    }
    if (action === 'upload-analyze') {
      const u = ((await store.getGroupData<Upload[]>(uploadsKey)) ?? []).find((x) => x.id === body.id);
      if (!u) return fail('Upload not found.', 404);
      return json({ upload: lean([await analyseUpload(u)])[0] });
    }
    if (action === 'upload-remove') {
      let gone: Upload | undefined;
      await store.updateGroupData<Upload[]>(uploadsKey, (v) => ((v as Upload[] | null) ?? []).filter((x) => { if (x.id === body.id) { gone = x; return false; } return true; }));
      if (gone?.handIn) await store.removeEntry(gone.handIn).catch(() => {});
      if (gone) await del(gone.url, { token: blobToken() }).catch(() => {});
      return json({ ok: true });
    }
    /** the student an individual component's answer belongs to (undefined for group components) */
    const memberFor = (index: unknown) => {
      const c = Number.isInteger(index) ? config.rubric[index as number] : undefined;
      const m = text(body.member, 21).toUpperCase();
      const ids = config.teams.find((t) => t.number === group)?.members ?? [];
      return c && scopeOf(c) === 'individual' && m && ids.includes(m) ? m : undefined;
    };
    if (action === 'separate') {
      // past transcripts recorded before answers were kept per student: split them by the marking order
      if (role !== 'admin') return fail('Only a discussion admin can separate transcripts.', 403);
      const individual = config.rubric.map((c, i) => (scopeOf(c) === 'individual' ? i : -1)).filter((i) => i >= 0);
      const groups = body.all === true ? config.teams.map((t) => t.number) : [group];
      let assigned = 0;
      let sessions = 0;
      for (const g of groups) {
        const gKey = `${key}:group:${g}`;
        const s = await store.getGroupData<Session>(gKey);
        if (!s?.clips.some((c) => c.index !== undefined && individual.includes(c.index) && !c.member)) continue;
        const ids = s.clips.filter((c) => c.index !== undefined && individual.includes(c.index) && !c.member).map((c) => c.id);
        // only the transcripts: the rows may still hold the bytes (older recordings)
        const rows = await store.groupDataFields<{ transcript?: string | null }>(ids.map((id) => `${gKey}:audio:${id}`), ['transcript']);
        const audio = new Map(ids.map((id) => [id, rows.get(`${gKey}:audio:${id}`)?.transcript ?? '']));
        await store.updateGroupData<Session>(gKey, (v) => {
          const cur = v as Session;
          const r = separateByStudent(cur, individual, (id) => audio.get(id) ?? cur.live?.find((e) => e.clip === id && e.used)?.text ?? '');
          if (!Object.keys(r.clipMember).length) return cur;
          assigned += r.assigned;
          sessions++;
          const memberParts = { ...cur.memberParts };
          for (const [m, byIndex] of Object.entries(r.memberParts)) memberParts[m] = { ...memberParts[m], ...byIndex };
          return { ...cur, revision: cur.revision + 1, memberParts,
            clips: cur.clips.map((c) => (r.clipMember[c.id] ? { ...c, member: r.clipMember[c.id] } : c)),
            timeline: [...(cur.timeline ?? []), { at: new Date().toISOString(), by: a.by, event: 'transcripts separated', note: `${r.assigned} clip${r.assigned === 1 ? '' : 's'} given to the students marked` }].slice(-200) };
        });
        await pulse(store, module, g);
      }
      return json({ assigned, sessions, groups: groups.length });
    }
    if (action === 'clean-part') {
      const index = body.index;
      if (!Number.isInteger(index) || !config.rubric[index]) return fail('Unknown marking component.');
      if (!analysisAvailable()) return fail('The assistant is not configured on this server.', 503);
      const clean = await cleanPart(store, sessionKey, index, config.rubric[index].label, memberFor(index));
      if (!clean) return fail('There is no transcript to clean yet.');
      return json({ clean });
    }
    if (action === 'transcribe') {
      if (!transcriptionAvailable()) return fail('Cloud transcription is unavailable.', 503);
      const session = await store.getGroupData<Session>(sessionKey);
      const id = text(body.clip, 36);
      if (!session?.clips.some((c) => c.id === id)) return fail('Recording not found.', 404);
      // clips into the general transcript (no component) are still returned for the page to add itself
      // where the clip was recorded (a component's question or answer); clips into the general transcript carry no index
      const index = Number.isInteger(body.index) && config.rubric[body.index] ? body.index as number : undefined;
      const kind = body.kind === 'q' || body.kind === 'a' ? body.kind as 'q' | 'a' : undefined;
      const selected = text(body.member, 21).toUpperCase();
      const known = (config.teams.find((t) => t.number === group)?.members ?? []).includes(selected) ? selected : undefined;
      const { transcript, voice, merged, offTopic, routed } = await transcribeInto(store, sessionKey, id, text(body.language, 2), 'ta', index, kind, memberFor(index),
        index !== undefined ? { rubric: config.rubric, pinned: body.pinned === true, asked: known } : undefined);
      return json({ transcript, voice, merged, index: index ?? null, offTopic, routed });
    }
    const submissionEvidence = async () => {
      const source = config.source ? await sourceGroups(store, module, config.source) : null;
      const entryIds = new Set(source?.groups.find((g) => g.key === `G${group}`)?.entries ?? []);
      const entries = source?.entries.filter((e) => entryIds.has(e.id)).slice(0, 8) ?? [];
      const code = (await Promise.all(entries.filter((e) => /\.zip$/i.test(e.pathname)).slice(0, 2).map(submissionCode))).flat();
      // submissions the TA uploaded on this page: their analysis, documents and code excerpts
      const uploads = ((await store.getGroupData<Upload[]>(`${key}:uploads:${group}`)) ?? []).slice(-3);
      if (uploads.length) code.push(...uploads.flatMap((u) => u.code ?? []).slice(0, 10).map((c) => ({ path: c.path, excerpt: c.excerpt.slice(0, 1500) })));
      return { uploadedByTa: uploads.map((u) => ({ file: u.name, analysis: u.analysis, documents: (u.text ?? '').slice(0, 4000), fileList: (u.files ?? []).slice(0, 120) })), notes: entries.map((entry) => ({ note: entry.note.slice(0, 1000), extractedProjectIdeas: source?.plan.scans[entry.id]?.ideas.slice(0, 8) ?? [] })), code,
        reviewedReport: text(body.report, 12000), reviewedFiles: text(body.files, 3500), reviewedProjectCode: text(body.code, 7000) };
    };
    const needAi = () => { if (!analysisAvailable()) fail('The assistant is not configured on this server.', 503); if (!config.rubric.length) fail('Save a marking scheme first.'); };
    const component = () => { const i = body.index; const c = Number.isInteger(i) ? config.rubric[i] : undefined; return c ? { index: i as number, ...c } : fail('Unknown marking component.'); };
    if (action === 'questions') {
      needAi();
      const c = component();
      const result = await advise('Suggest 3 to 5 short oral questions for ONE marking component of a project discussion, from easy to probing, grounded in this group\'s actual submission (name their files, screens or choices). Return JSON {questions:[string]}. If an answer so far is given, ask follow-ups that test the gaps in it.',
        { component: c, answerSoFar: text(body.answer, 6000), submission: await submissionEvidence() });
      return json({ questions: Array.isArray(result?.questions) ? result!.questions.filter((q: unknown) => typeof q === 'string').slice(0, 6) : [] });
    }
    if (action === 'analyze-part') {
      needAi();
      const c = component();
      const answer = text(body.answer, 8000);
      if (!answer) return fail('Record or type the student’s answer for this component first.');
      const result = await advise(`Mark ONE component of an oral project discussion from the student's answer and the submission. Return JSON {suggestion, reasoning, evidence, followUps:[string]}. suggestion is a number from 0 to ${c.max} in steps of 0.25, or null when there is too little evidence. reasoning: two sentences on what was right, wrong or missing. evidence: a short quote from the answer or a file path. followUps: up to 3 questions that would settle the mark. Never invent evidence.`,
        { component: c, answer, markerComment: text(body.comment, 2000), submission: await submissionEvidence() });
      const suggestion = typeof result?.suggestion === 'number' && result.suggestion >= 0 && result.suggestion <= c.max ? result.suggestion : null;
      return json({ suggestion, reasoning: typeof result?.reasoning === 'string' ? result.reasoning : '', evidence: typeof result?.evidence === 'string' ? result.evidence : '',
        followUps: Array.isArray(result?.followUps) ? result!.followUps.filter((q: unknown) => typeof q === 'string').slice(0, 3) : [] });
    }
    if (action === 'polish') {
      needAi();
      const comments = body.comments && typeof body.comments === 'object' ? Object.fromEntries(Object.entries(body.comments as Record<string, unknown>)
        .filter(([i, v]) => config.rubric[Number(i)] && typeof v === 'string' && v.trim()).map(([i, v]) => [i, text(v, 2000)])) : {};
      if (!Object.keys(comments).length) return fail('Write at least one comment to polish.');
      const result = await advise('Rewrite each marker comment as clear, professional, constructive English feedback to a student group. Keep every judgement, fact and mark exactly as the marker meant it: improve language only, translate any Arabic, do not add new praise or criticism, keep each under 60 words. Return JSON {comments:{"<index>": string}} with the same keys.',
        { rubric: config.rubric.map((c) => c.label), comments });
      const out = result?.comments && typeof result.comments === 'object' ? result.comments as Record<string, unknown> : {};
      return json({ comments: Object.fromEntries(Object.keys(comments).filter((k) => typeof out[k] === 'string').map((k) => [k, text(out[k], 2000)])) });
    }
    if (action === 'estimate-ai-share') {
      needAi();
      const session = await store.getGroupData<Session>(sessionKey);
      const policy = policyOf(config);
      const answers = session ? Object.fromEntries(Object.entries(session.parts ?? {}).map(([i, p]) => [config.rubric[Number(i)]?.label ?? i, p.answer.slice(0, 3000)])) : {};
      const submission = await submissionEvidence();
      if (!submission.code.length && !submission.reviewedReport && !submission.reviewedProjectCode) return fail('Open the group’s submission (report and code) first, so there is evidence to estimate from.');
      const result = await advise([
        'Estimate the share (0-100 %) of this group\'s project implementation that was AI-generated. This is an ESTIMATE to help a human marker:',
        'it never decides a mark or a penalty on its own, and the marker may ignore it. Course rule: AI may write up to 30% of the implementation;',
        `above ${policy.threshold}% a deduction applies. Use three sources: (1) the submitted code excerpts (signs such as uniform boilerplate style,`,
        'generic comments that narrate the code, unused scaffolding, inconsistent naming between files, sudden jumps in quality, idioms unusual for',
        'the rest of the codebase); (2) the AI engineering log in the report: compare the prompts and AI-assisted parts the students list with the code',
        'that is actually present, and estimate how much code those prompts would have produced; (3) the discussion answers: could they explain the',
        'parts that look generated? Return JSON {percent, confidence, signals:[string], undocumented:[string]}. percent: integer 0-100.',
        'confidence: "high", "medium" or "low" (low when the evidence is thin). signals: up to 8 concrete observations, each naming a file, a',
        'function, a report section or a quote. undocumented: up to 6 code parts that look AI-generated but are not covered by any prompt in the AI',
        'log ([] if none). Never invent evidence; if there is too little evidence, say so in signals and use low confidence.'].join(' '),
        { policy, submission, discussionAnswers: answers, generalTranscript: session?.transcript.slice(0, 6000) ?? '' }, { maxTokens: 2000, timeoutMs: 45000 });
      const arr = (v: unknown, n: number) => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && Boolean(x.trim())).map((x) => x.trim().slice(0, 400)).slice(0, n) : [];
      const pct = typeof result?.percent === 'number' && Number.isFinite(result.percent) ? Math.round(Math.min(100, Math.max(0, result.percent))) : null;
      if (pct === null) return fail('The assistant could not estimate an AI share from this evidence.', 502);
      const confidence = ['high', 'medium', 'low'].includes(result?.confidence as string) ? result!.confidence as string : 'low';
      return json({ percent: pct, confidence, signals: arr(result?.signals, 8), undocumented: arr(result?.undocumented, 6) });
    }
    // communication signals for the sentiment action and the full report: transcript per component + voice metrics
    const communication = (session: Session) => ({
      components: config.rubric.map((c, index) => ({ index, label: c.label, answer: session.parts?.[index]?.answer ?? '',
        ...(scopeOf(c) === 'individual' ? { answersByStudent: Object.fromEntries(Object.entries(session.memberParts ?? {}).filter(([, p]) => p?.[index]?.answer).map(([m, p]) => [m, p[index].clean?.text || p[index].answer])) } : {}),
        voice: voiceSummary(session.clips.filter((clip) => clip.index === index)) ?? session.parts?.[index]?.voice ?? null })),
      generalTranscript: session.transcript,
      voiceOverall: voiceSummary(session.clips) ?? voiceSummary(Object.values(session.parts ?? {}).filter((p) => p.voice).map((p) => ({ voice: p.voice }))),
      voiceMetricsGuide: `duration/pauseSeconds in seconds; rate in words per minute (typical conversational 110-170; code-switched technical speech is often slower); pauses are gaps over 1.2 s between recognised segments, longSilences over 3 s; clarity 0-100 is recognition certainty, which drops with noise, accent and language mixing as well as mumbling; fillers counts words like يعني/امم/uh/um/like.`,
    });
    const SENTIMENT_RULES = 'Assess COMMUNICATION only (how the students explained: confidence, clarity, engagement, hesitation), never emotion, personality or technical correctness. Never penalise Egyptian Arabic/English code-switching, Arabizi, dialect, accent or grammar. Sentiment never changes, raises or lowers marks. Voice metrics come from speech-to-text timing of short clips, are approximate (background noise and the marker\'s voice can leak in) and are weak supporting signals only, never sole evidence. confidence, clarity and engagement are integers 0-100 or null when there is too little evidence. tone is one word such as confident, hesitant, defensive, enthusiastic, uncertain, calm or mixed. stress: up to 3 short observed hesitation or stress signals (e.g. long silences, many restarts, deflecting a question). evidence: up to 3 short quotes from the transcript in the students\' original words and language (do not translate). notes: one or two sentences in English.';
    const SENTIMENT_SHAPE = '{confidence, clarity, engagement, tone, stress:[string], evidence:[string], notes}';
    const sentimentItems = (v: unknown) => new Map((Array.isArray(v) ? v as Record<string, unknown>[] : [])
      .filter((x) => config.rubric[x?.index as number]).map((x) => [x.index as number, sentimentFrom(x.sentiment)] as const)
      .filter((x): x is readonly [number, Sentiment] => Boolean(x[1])));
    if (action === 'sentiment') {
      needAi();
      const session = await store.getGroupData<Session>(sessionKey);
      if (!session) return fail('Start the discussion first.');
      const input = communication(session);
      if (!input.generalTranscript.trim() && !input.components.some((c) => c.answer.trim())) return fail('Record or type the students’ answers first.');
      const result = await advise(`Read the communication of a group in an oral project discussion. ${SENTIMENT_RULES} Return JSON {overall:${SENTIMENT_SHAPE}, components:[{index, sentiment:${SENTIMENT_SHAPE}}]} with one entry per component that has an answer (zero-based index).`, input);
      const per = sentimentItems(result?.components);
      const out = { overall: sentimentFrom(result?.overall) ?? null, components: [...per].map(([index, sentiment]) => ({ index, sentiment })), voice: input.voiceOverall };
      await store.updateGroupData<Session>(sessionKey, (v) => v ? { ...(v as Session), sentimentSaved: { ...out, at: new Date().toISOString(), by: a.by }, revision: (v as Session).revision + 1 } : v as Session);
      return json(out);
    }
    const clipText = (v: unknown, n: number) => (typeof v === 'string' && v.length > n ? `${v.slice(0, n)}…` : v);
    const trimEvidence = (e: Awaited<ReturnType<typeof submissionEvidence>>) => ({ ...e,
      uploadedByTa: e.uploadedByTa.map((u) => ({ ...u, documents: u.documents.slice(0, 1800), fileList: u.fileList.slice(0, 30) })),
      code: e.code.slice(0, 4).map((c) => ({ ...c, excerpt: c.excerpt.slice(0, 600) })),
      reviewedReport: clipText(e.reviewedReport, 1800), reviewedFiles: clipText(e.reviewedFiles, 600), reviewedProjectCode: clipText(e.reviewedProjectCode, 1200) });
    if (action === 'report') {
      needAi();
      const session = await store.getGroupData<Session>(sessionKey);
      if (!session) return fail('Start the discussion first.');
      const timing = reportTiming(session, config.slots.find((s) => s.group === group));
      const markerMarks = Object.fromEntries(Object.entries(session.scores).map(([i, sc]) => [i, sc.value]));
      const result = await advise(`Write the full AI analysis report of an oral project discussion. Use the marker's saved marks and comments as the authority; your scores are an independent second opinion and never replace them. ${SENTIMENT_RULES}
Return JSON {summary, timingNote, recommendation:{total, band, rationale}, items:[{index, asked:[string], answer, score, assessment, modelAnswer, sentiment:${SENTIMENT_SHAPE}}], sentiment:${SENTIMENT_SHAPE}, participation:[string], strengths:[string], improvements:[string], risks:[string], followUp:[string]}.
summary: an executive summary of 3 to 5 sentences (understanding, quality of the work, how it was defended). timingNote: one sentence on punctuality and length from the timing facts (booked vs started vs ended, delay reason, overrun); do not blame students for staff or technical delays. One item per component (zero-based index). asked: the questions put to the students (from Q: lines in the answers, or inferred). answer: a faithful English summary of what the students said (they speak Egyptian Arabic mixed with English). score: your mark for that answer or null. assessment: one or two sentences. modelAnswer: a concise model answer for this group's project, 2 to 4 sentences. sentiment: the communication reading for that component. participation: up to 4 notes on who answered and how evenly (only from what the transcript shows; do not guess names). risks: concrete red flags only, e.g. could not explain their own code, answers contradict the submission, one member answered everything, signs of copied work; [] if none. followUp: up to 4 suggested follow-up actions or questions for the group. recommendation.band: Excellent, Good, Satisfactory, Weak or Insufficient evidence; rationale: two sentences that also mention where you differ from the marker.`,
        // trimmed so the whole request fits one model's minute budget on the free tier: an oversized one was condensed
        // by another AI call first, which used up the budget and failed every time with "busy" (long discussions)
        { rubric: config.rubric, parts: Object.fromEntries(Object.entries(session.parts ?? {}).map(([i, p]) => [i, { answer: clipText(p.answer, 1100), markerComment: clipText(p.comment, 300) }])),
          observations: session.evidence, markerMarks, timing,
          individualMarks: Object.fromEntries(Object.entries(session.memberScores ?? {}).map(([id, m]) => [id, Object.fromEntries(Object.entries(m).map(([i, sc]) => [i, sc.value]))])), absent: session.absent ?? [], timeline: (session.timeline ?? []).slice(-30).map(({ at, event, note }) => ({ at, event, note })),
          communication: communication(session), submission: trimEvidence(await submissionEvidence()) }, { maxTokens: 8000, timeoutMs: 55000, deadlineMs: 170000 });
      const arr = (v: unknown, n = 8) => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && Boolean(x.trim())).slice(0, n) : [];
      const rec = (result?.recommendation ?? {}) as Record<string, unknown>;
      const sentiments = sentimentItems(result?.items);
      const report: NonNullable<Discussion['report']> = {
        at: new Date().toISOString(), by: a.by, summary: typeof result?.summary === 'string' ? result.summary : '',
        recommendation: { total: typeof rec.total === 'number' ? rec.total : null, band: typeof rec.band === 'string' ? rec.band : '', rationale: typeof rec.rationale === 'string' ? rec.rationale : '' },
        items: (Array.isArray(result?.items) ? result!.items as Record<string, unknown>[] : []).filter((it) => config.rubric[it?.index as number]).slice(0, 30).map((it) => ({
          index: it.index as number, asked: arr(it.asked), answer: typeof it.answer === 'string' ? it.answer : '',
          score: typeof it.score === 'number' && it.score >= 0 && it.score <= config.rubric[it.index as number].max ? it.score : null,
          assessment: typeof it.assessment === 'string' ? it.assessment : '', modelAnswer: typeof it.modelAnswer === 'string' ? it.modelAnswer : '',
          markerScore: session.scores[it.index as number]?.value ?? null, ...(sentiments.get(it.index as number) ? { sentiment: sentiments.get(it.index as number) } : {}) })),
        strengths: arr(result?.strengths), improvements: arr(result?.improvements),
        full: true, timing, timingNote: typeof result?.timingNote === 'string' ? result.timingNote : '', sentiment: sentimentFrom(result?.sentiment),
        voice: communication(session).voiceOverall, participation: arr(result?.participation, 4), risks: arr(result?.risks, 6), followUp: arr(result?.followUp, 4),
      };
      const saved = await store.updateGroupData<Session>(sessionKey, (value) => ({ ...(value as Session), report, revision: (value as Session).revision + 1 }));
      return json({ session: role !== 'admin' ? { ...saved, clips: [] } : saved });
    }
    if (action === 'analyze') {
      const session = await store.getGroupData<Session>(sessionKey);
      const transcript = text(body.transcript, 24000);
      if (!session || !transcript) return fail('Add a student answer before requesting analysis.');
      if (!config.rubric.length) return fail('Ask an admin to save a marking scheme first.');
      if (!analysisAvailable()) return fail('AI analysis is unavailable. You can still record and enter marks manually.', 503);
      // the submission: the linked hand-in, or the files staff uploaded on this page (their analysis, document text, code)
      const ev = await submissionEvidence();
      const submission = { uploadedByTa: ev.uploadedByTa, notes: ev.notes };
      const code = ev.code;
      // the same evidence gives the same analysis: unchanged input returns the saved one; otherwise the previous
      // marks are the anchor and change only with new evidence
      // the AI marks blind: it never sees the marks already entered (it used to copy them back as its suggestions)
      const hash = createHash('sha256').update(JSON.stringify([config.rubric, transcript, text(body.report, 12000), text(body.files, 3500), text(body.code, 7000), text(body.evidence, 32000), 'blind-v2'])).digest('hex').slice(0, 32);
      if (session.analysis?.hash === hash && body.force !== true) return json({ result: session.analysis.result, at: session.analysis.at, cached: true });
      const prev = session.analysis?.result as { recommendation?: unknown; components?: { index: number; suggestion: number | null }[] } | undefined;
      // an earlier run that could decide nothing (no submission, or too little said yet) is no anchor
      // and only a blind earlier analysis is an anchor: older ones saw the entered marks and echoed them
      const decided = session.analysis?.blind === true && (prev?.components ?? []).some((c) => typeof c.suggestion === 'number');
      const previousAnalysis = prev && decided ? { recommendation: prev.recommendation, suggestions: (prev.components ?? []).map((c) => ({ index: c.index, suggestion: c.suggestion })) } : null;
      const result = await advise(
        (previousAnalysis ? 'A previous analysis of this discussion is given as previousAnalysis: keep each of its suggestions and its recommended total unless the transcript or evidence now contains something new that justifies a change, and say what changed in the reasoning. Be consistent: the same evidence must give the same marks. ' : 'Be consistent: the same evidence must give the same marks. ') +
        'Analyze the oral answer against the rubric and evidence. The transcript is speech-to-text of a live oral discussion, often in Egyptian Arabic mixed with English technical terms, with recognition errors and fragments: judge what the student shows they understand, not the wording, and use the submission (report text, code, the staff analysis of the files) as evidence for the components the student was not asked about. Give a mark wherever the submission or the answers support one; use null only when neither does. Return JSON {summary, recommendation:{total, band, confidence, rationale}, followUps:[string], components:[{index, suggestion, reasoning, evidence}]} using zero-based component indexes. recommendation.total is your recommended overall mark (sum of the component suggestions you could decide, scaled sensibly when some are null), band is one of "Excellent","Good","Satisfactory","Weak","Insufficient evidence", confidence is "high","medium" or "low", rationale is two sentences. Follow-up questions should be short and may be phrased in simple English a student can answer in Arabic or English. Use null when there is too little evidence for a mark. State whether claims are supported, contradicted or unverified, and cite concrete evidence. Ask short, adaptive next questions about the claims. Mark independently from the transcript and the submission. Never invent evidence.',
        { rubric: config.rubric, transcript, submission, submittedCodeExcerpts: code,
          reviewedReport: text(body.report, 12000), reviewedFiles: text(body.files, 3500), reviewedProjectCode: text(body.code, 7000),
          reviewedCodeAndNotes: text(body.evidence, 32000), ...(previousAnalysis ? { previousAnalysis } : {}) },
        { stable: true },
      );
      if (result) await store.updateGroupData<Session>(sessionKey, (v) => v ? { ...(v as Session), analysis: { result, at: new Date().toISOString(), by: a.by, hash, blind: true }, revision: (v as Session).revision + 1 } : v as Session);
      return json({ result });
    }

    if (action === 'stage') {
      if (!known) return fail('Unknown group.', 404);
      const index = body.index;
      if (!Number.isInteger(index) || !config.rubric[index]) return fail('Unknown marking component.');
      const member = text(body.member, 21).toUpperCase();
      const question = text(body.question, 600);
      const rec = body.rec === 'q' || body.rec === 'a' ? body.rec : '';
      const saved = await store.updateGroupData<StageData>(`${key}:stage:${group}`, (v) => {
        const cur = (v as StageData | null) ?? {};
        const old = cur.stage;
        // the question timer restarts when a new question, component or student comes up
        const fresh = !old || old.index !== index || old.member !== member || old.question !== question;
        return { ...cur, stage: { index, member, question, rec, pinned: body.pinned === true, askedAt: fresh ? new Date().toISOString() : old!.askedAt } };
      });
      return json({ joined: Object.keys(saved.joined ?? {}) });
    }

    const at = new Date().toISOString();
    const by = a.by;
    const teamMembers = config.teams.find((t) => t.number === group)?.members ?? [];
    const saved = await store.updateGroupData<Session>(sessionKey, (value) => {
      const previous = value as Session | null;
      if (!previous && action !== 'start') return fail('Start the discussion first.', 409);
      const current: Session = previous ?? { group, status: 'live', by, at, revision: 0, notesRevision: 0, transcript: '', evidence: '', scores: {}, clips: [] };
      const next: Session = { ...current, revision: current.revision + 1 };
      const log = (event: string, note?: string) => { next.timeline = [...(current.timeline ?? []), { at, by, event, ...(note ? { note } : {}) }].slice(-200); };
      if (action === 'start' || action === 'finish') {
        if (action === 'start' && previous?.status === 'live') return previous;
        if (action === 'finish' && body.revision !== current.revision) return fail('The discussion changed. Review the latest updates before finishing.', 409);
        next.status = action === 'start' ? 'live' : 'finished';
        next.by = by;
        next.at = at;
        if (action === 'start') {
          const minutes = Number.isInteger(body.minutes) && body.minutes >= 1 && body.minutes <= 180 ? body.minutes : current.plannedMinutes ?? config.slots.find((s) => s.group === group)?.minutes ?? 15;
          const reason = typeof body.reason === 'string' && LATE_REASONS[body.reason] ? body.reason : undefined;
          const slot = config.slots.find((s) => s.group === group);
          const late = slot ? Math.round((Date.parse(at) - Date.parse(slot.start)) / 60000) : null;
          if (!previous) { next.startedAt = at; next.plannedMinutes = minutes; if (reason && late !== null && late > 1) next.lateReason = reason; }
          log(previous ? 'reopened' : 'started', previous ? undefined : [late === null ? 'no booking' : late > 1 ? `${late} min late` : late < -1 ? `${-late} min early` : 'on time', `${minutes} min planned`, reason && late !== null && late > 1 ? LATE_REASONS[reason] : ''].filter(Boolean).join(' · '));
        } else {
          next.endedAt = at;
          const over = current.startedAt && current.plannedMinutes ? Math.round((Date.parse(at) - Date.parse(current.startedAt)) / 60000 - current.plannedMinutes) : null;
          log('finished', over === null ? undefined : over > 0 ? `ran ${over} min over` : over < 0 ? `ended ${-over} min early` : 'ended on time');
        }
      } else if (action === 'extend') {
        const add = Number.isInteger(body.minutes) && body.minutes > 0 && body.minutes <= 60 ? body.minutes : 5;
        next.plannedMinutes = Math.min(240, (current.plannedMinutes ?? 15) + add);
        log('extended', `+${add} min (now ${next.plannedMinutes} min)`);
      } else if (action === 'notes') {
        if (body.revision !== current.notesRevision) return fail('Another marker saved notes. Copy your draft before reloading the shared notes.', 409);
        next.notesRevision++;
        next.transcript = text(body.transcript, 24000);
        next.evidence = text(body.evidence, 32000);
      } else if (action === 'part') {
        const index = body.index;
        if (!Number.isInteger(index) || !config.rubric[index]) return fail('Unknown marking component.');
        // individual components keep each student's own answer
        const owner = memberFor(index);
        const old = partOf(current, index, owner);
        const voice = voiceSummary(current.clips.filter((c) => c.index === index && (c.member || undefined) === owner)) ?? old?.voice;
        // `base` is the saved answer the marker's edit started from: transcript text the server added since then
        // (from either microphone) is kept after the marker's text instead of being overwritten
        let answer = typeof body.answer === 'string' ? text(body.answer, 8000) : old?.answer ?? '';
        const saved = old?.answer ?? '';
        if (typeof body.answer === 'string' && typeof body.base === 'string' && saved !== body.base && saved.startsWith(body.base)) {
          const added = saved.slice(body.base.length).trim();
          if (added && !answer.includes(added)) answer = `${answer.trimEnd()} ${added}`.trim().slice(0, 8000);
        }
        Object.assign(next, withPart(current, index, owner, { ...old,
          answer,
          comment: typeof body.comment === 'string' ? text(body.comment, 2000) : old?.comment ?? '', by, at, ...(voice ? { voice } : {}) }));
      } else if (action === 'score') {
        const index = body.index;
        const criterion = Number.isInteger(index) ? config.rubric[index] : undefined;
        const score = body.score;
        if (!criterion || typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > criterion.max) return fail('Enter a score within the component maximum.');
        const individual = scopeOf(criterion) === 'individual';
        const member = body.member === undefined || body.member === null ? null : text(body.member, 21).toUpperCase();
        if (individual && !member && teamMembers.length) return fail('Choose the group member this individual mark is for.');
        if (!individual && member) return fail('This component is marked for the whole group, not per member.');
        if (member) {
          if (!teamMembers.includes(member)) return fail('This student is not a member of this group.');
          const own = current.memberScores?.[member] ?? {};
          if ((own[index]?.version ?? own[index]?.at ?? null) !== body.previous) return fail('Another marker changed this score. Review the latest grade.', 409);
          next.memberScores = { ...current.memberScores, [member]: { ...own, [index]: { value: score, at, by, version: randomUUID() } } };
        } else {
          if ((current.scores[index]?.version ?? current.scores[index]?.at ?? null) !== body.previous) return fail('Another marker changed this score. Review the latest grade.', 409);
          next.scores = { ...current.scores, [index]: { value: score, at, by, version: randomUUID() } };
        }
      } else if (action === 'member-note' || action === 'member-explain' || action === 'absent') {
        const member = text(body.member, 21).toUpperCase();
        if (!teamMembers.includes(member)) return fail('This student is not a member of this group.');
        if (action === 'member-note') {
          const note = text(body.text, 2000);
          const notes = { ...current.memberNotes };
          if (note) notes[member] = note; else delete notes[member];
          next.memberNotes = notes;
        } else if (action === 'member-explain') {
          next.memberAi = { ...current.memberAi, [member]: { ...current.memberAi?.[member], explainPenalty: body.on === true } };
          log('explain penalty', `${member}: ${body.on === true ? 'could not explain AI-generated code' : 'removed'}`);
        } else {
          const set = new Set(current.absent ?? []);
          if (body.on === true) set.add(member); else set.delete(member);
          next.absent = [...set].sort();
          if (!next.absent.length) delete next.absent;
          log(body.on === true ? 'absent' : 'present', member);
        }
      } else if (action === 'ai-share') {
        if (body.value === null) {
          delete next.aiShare;
          log('ai share cleared');
        } else {
          const value = body.value;
          if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) return fail('Enter an AI share from 0 to 100%.');
          const source = body.source === 'ai' ? 'ai' : 'ta';
          const note = text(body.note, 500);
          next.aiShare = { value: Math.round(value * 10) / 10, by, at, source, ...(note ? { note } : {}) };
          log('ai share', `${next.aiShare.value}% (${source === 'ai' ? 'assistant estimate applied' : 'set by staff'})`);
        }
      } else if (action === 'explain-penalty') {
        next.explainPenalty = body.on === true;
        if (!next.explainPenalty) delete next.explainPenalty;
        log('explain penalty', body.on === true ? 'could not explain AI-generated code' : 'removed');
      } else return fail('Unknown action.');
      return next;
    });
    return json({ session: role !== 'admin' ? { ...saved, clips: [] } : saved });
  } catch (error) {
    if (error instanceof DiscussionError) return json({ error: error.message }, error.status);
    console.error('[discussion]', error);
    return json({ error: 'Could not complete the discussion request. Try again.' }, 500);
  }
};

/** the module's config as read by handle (one database read per request instead of two) */
const preloaded = new WeakMap<Request, Config | null>();
/** requests that changed nothing others need to see (presence heartbeats): no live pulse, no sheet sync */
const quiet = new WeakSet<Request>();
// every AI and speech call of the request follows the module's paid/free toggle
const handle: APIRoute = async (context) => {
  const module = context.url.searchParams.get('module') ?? defaultModule;
  const store = moduleSlug(module) ? getFilesStore() : null;
  if (!store) return handleRequest(context);
  const config = await store.getGroupData<Config>(discussionKey(module)).catch(() => undefined);
  if (config !== undefined) preloaded.set(context.request, config);
  return withAiMode(store, module, async () => handleRequest(context), config);
};
export const GET = handle;
/** after a saved change (marks, bookings, absences…) the OneDrive copy of the coursework sheet follows */
export const POST: APIRoute = async (context) => {
  const response = await handle(context);
  const module = context.url.searchParams.get('module') ?? defaultModule;
  const store = response.ok && !quiet.has(context.request) && !context.url.searchParams.has('stage') && moduleSlug(module) ? getFilesStore() : null;
  if (store) waitUntil(syncSoon(store, module).catch((e) => console.error('[onedrive] could not queue a sync', e)));
  // open pages of this group (TA laptops, the students' screen) reload at once
  const group = Number(context.url.searchParams.get('group'));
  if (store && group) await pulse(store, module, group);
  return response;
};

async function readLimited(request: Request, max: number) {
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  if (reader) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > max) {
        await reader.cancel();
        return fail('The upload is too large.', 413);
      }
      chunks.push(value);
    }
  }
  return Buffer.concat(chunks, length);
}

async function smallJson(request: Request) {
  const raw = await readLimited(request, 256 * 1024);
  try {
    const body = JSON.parse(raw.toString());
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    return fail('Invalid request.');
  }
}

/** Where each group's discussion stands: started groups keep their slot. */
async function runStates(store: Store, key: string, config: Config): Promise<RunStates> {
  const rows = await store.listGroupData<Pick<Session, 'group' | 'status' | 'startedAt' | 'endedAt' | 'plannedMinutes'>>(
    config.teams.map((t) => `${key}:group:${t.number}`), ['group', 'status', 'startedAt', 'endedAt', 'plannedMinutes']);
  return new Map(rows.filter(Boolean).map((r) => [r.group, r]));
}

/** Records a schedule change (who, what, which groups moved) with the touched slots, so it can be reviewed and undone. */
async function logChange(store: Store, key: string, prev: Config, next: Config, by: string, action: string, note = '', undid?: LogEntry) {
  const diff = diffSlots(prev.slots, next.slots);
  if (!diff.before.length && !diff.after.length) return;
  const at = new Date().toISOString();
  const small = diff.before.length + diff.after.length <= 240;
  const entry: LogEntry = { id: randomUUID(), at, by, action, ...(note ? { note } : {}), moves: diff.moves, counts: diff.counts,
    ...(small ? { before: diff.before, after: diff.after } : {}), ...(undid ? { undoes: undid.id } : {}) };
  try {
    await store.updateGroupData<ScheduleLog>(`${key}:schedule-log`, (value) => {
      const log = appendLog(value as ScheduleLog | null, entry);
      if (undid) log.entries = log.entries.map((e) => e.id === undid.id ? { ...e, undone: { at, by } } : e);
      return log;
    });
  } catch (error) { console.error('[discussion] could not log a schedule change', error); }
}
