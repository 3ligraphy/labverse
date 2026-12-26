/**
 * A module's statistics: how the class did in each lab, which questions work, and who may need help.
 * Pure functions: raw rows in (ProgressStore.statsRaw), numbers out. The page is /admin/stats.
 */
import { LAB_DONE, scoreStudent, type LabStructure } from './core.ts';

/** Raw rows for a module's statistics, across every session of its labs (from ProgressStore.statsRaw). */
export type StatsRaw = {
  sessions: { id: string; lab: string; ta_name: string; time_slot: string; opens_at: string; joined: number; attended: number }[];
  /**
   * per lab, student and exercise: best result, tries, whether the first try passed, the time spent on it in seconds
   * (see TIME_GAP_CAP) until it was solved, or until the last try when it never was, and when the last try was
   */
  best: { lab: string; student_key: string; exercise: string; passed: number; total: number; attempts: number; first_ok: boolean; seconds?: number; last?: string }[];
  tasks: { lab: string; student_key: string; done: number }[];
  subs: { lab: string; student_key: string }[];
  /** who started each lab (the group is the one they last gave there) */
  members: { lab: string; student_key: string; group_name: string; name?: string; student_id?: string }[];
  /** Checks by weekday (0 = Sunday) and hour, Cairo time */
  heat: { dow: number; hour: number; n: number }[];
};
type BestRow = StatsRaw['best'][number];

/**
 * Time on a question: from the student's previous Check in the lab (the question before) to their first Check on
 * it, then from Check to Check, until they solve it — or until their last Check when they never do. Each gap counts
 * at most 15 minutes, so a break does not look like work.
 */
export const TIME_GAP_CAP = 15 * 60;

/** a question still unsolved after this many Checks means the student is stuck on it */
export const STUCK_TRIES = 3;
/** a student is far behind when their score is under this share of the class's middle score */
export const BEHIND = 0.5;

/* ---------------------------------------------------------- small helpers */

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const avg = (xs: number[]) => Math.round(mean(xs));
const pct = (part: number, whole: number) => (whole ? Math.round((100 * part) / whole) : 0);
const solvedRow = (b: BestRow) => b.total > 0 && b.passed >= b.total;

function groupBy<T>(rows: T[], key: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    const list = out.get(k);
    if (list) list.push(row); else out.set(k, [row]);
  }
  return out;
}

export type Box = { min: number; q1: number; median: number; q3: number; max: number };
/** Smallest, quarters and largest value (rounded), or null for an empty list. */
export function box(xs: number[]): Box | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const at = (p: number) => {
    const i = (s.length - 1) * p, lo = Math.floor(i);
    return Math.round(s[lo] + (s[Math.min(s.length - 1, lo + 1)] - s[lo]) * (i - lo));
  };
  return { min: at(0), q1: at(0.25), median: at(0.5), q3: at(0.75), max: at(1) };
}

/**
 * Whether a question tells students apart: how getting it right the first time goes together with being right the
 * first time on the lab's other questions (`rest`, 0–1). −1…1; about 0 means it says nothing about the student, below 0
 * means the stronger students get it wrong more often. Null when there is too little to go on: under 10 answers, fewer
 * than 3 right or 3 wrong, or everybody equally good elsewhere.
 */
export function separates(answers: { right: boolean; rest: number }[]): number | null {
  const n = answers.length, right = answers.filter((a) => a.right).length;
  if (n < 10 || right < 3 || n - right < 3) return null;
  const mx = right / n, my = mean(answers.map((a) => a.rest));
  let xy = 0, xx = 0, yy = 0;
  for (const a of answers) {
    const dx = (a.right ? 1 : 0) - mx, dy = a.rest - my;
    xy += dx * dy; xx += dx * dx; yy += dy * dy;
  }
  return yy < 1e-9 ? null : Math.round((100 * xy) / Math.sqrt(xx * yy)) / 100;
}

export type Verdict = 'yes' | 'little' | 'no' | 'check' | 'unknown';
/** The number in one word. "check" needs a clearly negative value for the size of the class, not one unlucky student. */
export function verdict(value: number | null, answers: number): Verdict {
  if (value === null) return 'unknown';
  if (value <= -0.2 && value * Math.sqrt(answers) <= -1.64) return 'check';
  return value >= 0.3 ? 'yes' : value >= 0.15 ? 'little' : 'no';
}

/* ------------------------------------------------------------------- labs */

export type Help =
  /** still unsolved after several Checks, the most tried first */
  | { kind: 'stuck'; rank: number; on: { label: string; title: string; tries: number }[] }
  /** far behind the rest of the class; the last part they tried */
  | { kind: 'behind'; rank: number; part: string }
  /** opened the lab and has not tried a question */
  | { kind: 'none'; rank: number };

export type Person = {
  key: string; name: string; id: string; percent: number; solved: number; tries: number; seconds: number;
  /** the last Check (null: none yet) */ last: string | null;
  help: Help | null;
};
export type Question = {
  id: string; task: string; part: string; title: string;
  /** the task's number and the question's place in it: 2.2·3 is task 2.2, third question */ label: string;
  tried: number; solved: number;
  /** of everybody who started the lab */ solvedPct: number;
  /** of those who tried it */ firstTryPct: number;
  avgTries: number;
  /** seconds until it was solved */ time: Box | null;
  /** tried it, never solved it, and the middle time they gave it (null: not known) */ gaveUp: number; giveUpSec: number | null;
  separates: number | null; verdict: Verdict;
};
export type Part = {
  n: string; title: string; questions: number;
  /** tried at least one of its questions */ tried: number;
  /** solved all of them */ done: number;
  /** the last part they tried, without finishing the lab */ stopped: number;
};
export type LabStats = ReturnType<typeof labStats>;

function labStats(l: LabStructure, raw: { best: BestRow[]; members: StatsRaw['members']; done: Map<string, number>; subs: Set<string>; sessions: number }) {
  // only the lab's questions as they are now: tries on a question that was later removed do not count
  const current = new Set(l.exercises.map((e) => e.id));
  const members = new Map(raw.members.map((m) => [m.student_key, m]));
  const best = raw.best.filter((b) => current.has(b.exercise) && members.has(b.student_key));
  const byStudent = groupBy(best, (b) => b.student_key);
  const byQuestion = groupBy(best, (b) => b.exercise);

  const place = new Map<string, number>();
  const named = l.exercises.map((e) => {
    const k = (place.get(e.task) ?? 0) + 1;
    place.set(e.task, k);
    return { ...e, part: e.part ?? (e.task.split('.')[0] || '–'), label: `${e.task || '–'}·${k}` };
  });
  const partNs = [...new Set(named.map((e) => e.part))];
  const partIndex = new Map(partNs.map((n, i) => [n, i]));
  const byId = new Map(named.map((e) => [e.id, e]));

  const rowsOf = (key: string) => byStudent.get(key) ?? [];
  const scoreOf = (key: string) => scoreStudent(l,
    rowsOf(key).map((b) => ({ exercise: b.exercise, passed: b.passed, total: b.total, attempts: b.attempts, firstAt: '', solvedAt: null })),
    raw.done.get(key) ?? 0, raw.subs.has(key)).percent;
  const scoreByKey = new Map([...members.keys()].map((key) => [key, scoreOf(key)]));
  const scores = [...scoreByKey.values()];
  const scoreBox = box(scores);

  const people = [...members.values()].map((m) => {
    const rows = rowsOf(m.student_key);
    const percent = scoreByKey.get(m.student_key)!;
    const furthest = Math.max(-1, ...rows.map((b) => partIndex.get(byId.get(b.exercise)!.part)!));
    const stuck = rows.filter((b) => !solvedRow(b) && b.attempts >= STUCK_TRIES).sort((a, b) => b.attempts - a.attempts)
      .map((b) => ({ label: byId.get(b.exercise)!.label, title: byId.get(b.exercise)!.title, tries: b.attempts }));
    const help: Help | null = percent >= LAB_DONE || !l.exercises.length ? null
      : !rows.length ? { kind: 'none', rank: 0 }
      : stuck.length ? { kind: 'stuck', rank: 0, on: stuck }
      : percent < BEHIND * scoreBox!.median ? { kind: 'behind', rank: 0, part: partNs[furthest] }
      : null;
    return {
      furthest,
      person: {
        key: m.student_key, name: m.name || 'Unknown', id: m.student_id || '', percent,
        solved: rows.filter(solvedRow).length, tries: rows.reduce((a, b) => a + b.attempts, 0), seconds: rows.reduce((a, b) => a + (b.seconds ?? 0), 0),
        last: rows.reduce<string | null>((a, b) => (b.last && (!a || b.last > a) ? b.last : a), null), help,
      } satisfies Person as Person,
    };
  });

  // who to look at first: stuck on the most questions, then far behind, then never tried a question
  const kinds = { stuck: 0, behind: 1, none: 2 };
  const weight = (h: Help) => (h.kind === 'stuck' ? h.on.length * 1000 + h.on.reduce((a, x) => a + x.tries, 0) : 0);
  people.map((p) => p.person).filter((p) => p.help)
    .sort((a, b) => kinds[a.help!.kind] - kinds[b.help!.kind] || weight(b.help!) - weight(a.help!) || a.percent - b.percent || a.name.localeCompare(b.name))
    .forEach((p, i) => { p.help!.rank = i; });

  const spread = Array.from({ length: 10 }, () => 0);
  for (const p of scores) spread[Math.min(9, Math.floor(p / 10))]++;

  // each student's first-try record in the lab, to compare one question with all the others
  const record = new Map([...byStudent].map(([key, rows]) => [key, { n: rows.length, right: rows.filter((b) => b.first_ok).length }]));
  const exercises: Question[] = named.map((e) => {
    const rows = byQuestion.get(e.id) ?? [];
    const solved = rows.filter(solvedRow), gaveUp = rows.filter((b) => !solvedRow(b));
    const answers = rows.flatMap((b) => {
      const r = record.get(b.student_key)!;
      return r.n >= 4 ? [{ right: b.first_ok, rest: (r.right - (b.first_ok ? 1 : 0)) / (r.n - 1) }] : [];
    });
    const value = separates(answers);
    return {
      id: e.id, task: e.task, part: e.part, label: e.label, title: e.title,
      tried: rows.length, solved: solved.length, solvedPct: pct(solved.length, people.length),
      firstTryPct: pct(rows.filter((b) => b.first_ok).length, rows.length),
      avgTries: rows.length ? Math.round((rows.reduce((a, b) => a + b.attempts, 0) / rows.length) * 10) / 10 : 0,
      // 0 = a student's very first Check in the lab: there was nothing to count from
      time: box(solved.map((b) => b.seconds ?? 0).filter((sec) => sec > 0)),
      gaveUp: gaveUp.length, giveUpSec: box(gaveUp.map((b) => b.seconds ?? 0).filter((sec) => sec > 0))?.median ?? null,
      separates: value, verdict: verdict(value, answers.length),
    };
  });

  const titles = new Map((l.parts ?? []).map((p) => [p.n, p.title]));
  const parts: Part[] = partNs.map((n, i) => {
    const ids = named.filter((e) => e.part === n).map((e) => e.id);
    const mine = (key: string) => rowsOf(key).filter((b) => ids.includes(b.exercise));
    return {
      n, title: titles.get(n) ?? '', questions: ids.length,
      tried: people.filter((p) => mine(p.person.key).length > 0).length,
      done: people.filter((p) => mine(p.person.key).filter(solvedRow).length === ids.length).length,
      stopped: people.filter((p) => p.furthest === i && p.person.percent < LAB_DONE).length,
    };
  });

  // the step between two parts where most students were lost (at least 3 of them, and a fifth of those who got there)
  const drop = parts.slice(1).map((p, i) => ({ from: parts[i].n, to: p.n, before: parts[i].tried, after: p.tried }))
    .filter((d) => d.before - d.after >= 3 && d.before - d.after >= d.before / 5)
    .sort((a, b) => (b.before - b.after) - (a.before - a.after))[0] ?? null;

  // the question that beat most of the students who tried it (a handful of tries says nothing)
  const hardest = exercises.filter((e) => e.tried >= 5 && (e.gaveUp > 0 || e.firstTryPct < 100))
    .sort((a, b) => a.solved / a.tried - b.solved / b.tried || a.firstTryPct - b.firstTryPct)[0] ?? null;
  const workers = people.filter((p) => p.person.tries > 0);

  return {
    lab: l.lab, title: l.title, sessions: raw.sessions,
    /** everybody who started the lab, and those who tried at least one question */
    students: people.length, tried: workers.length,
    avgPercent: avg(scores), scores: scoreBox, finished: scores.filter((p) => p >= LAB_DONE).length, spread,
    firstTryPct: pct(best.filter((b) => b.first_ok).length, best.length),
    /** seconds on the questions, per student who tried any */ time: box(workers.map((p) => p.person.seconds)),
    hardest: hardest && { label: hardest.label, title: hardest.title, solvedOfTried: pct(hardest.solved, hardest.tried) },
    help: people.filter((p) => p.person.help).length,
    parts, drop, exercises,
    people: people.map((p) => p.person).sort((a, b) => b.percent - a.percent || a.name.localeCompare(b.name)),
  };
}

/* ----------------------------------------------------------------- module */

export type ModuleStats = ReturnType<typeof moduleStats>;

export function moduleStats(labs: LabStructure[], raw: StatsRaw) {
  const known = new Set(labs.map((l) => l.lab));
  const best = groupBy(raw.best, (b) => b.lab), members = groupBy(raw.members, (m) => m.lab);
  const tasks = groupBy(raw.tasks, (t) => t.lab), subs = groupBy(raw.subs, (s) => s.lab);
  const perLab = labs.map((l) => labStats(l, {
    best: best.get(l.lab) ?? [], members: members.get(l.lab) ?? [],
    done: new Map((tasks.get(l.lab) ?? []).map((t) => [t.student_key, t.done])),
    subs: new Set((subs.get(l.lab) ?? []).map((s) => s.student_key)),
    sessions: raw.sessions.filter((s) => s.lab === l.lab).length,
  }));

  const sessions = raw.sessions.filter((s) => known.has(s.lab)).sort((a, b) => a.opens_at.localeCompare(b.opens_at));
  const joined = sessions.reduce((a, s) => a + s.joined, 0);
  const attended = sessions.reduce((a, s) => a + s.attended, 0);
  const heat = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));
  for (const h of raw.heat) if (h.dow >= 0 && h.dow < 7 && h.hour >= 0 && h.hour < 24) heat[h.dow][h.hour] += h.n;
  const inLabs = raw.best.filter((b) => known.has(b.lab));
  return {
    totals: {
      students: new Set(raw.members.filter((m) => known.has(m.lab)).map((m) => m.student_key)).size,
      sessions: sessions.length,
      attendancePct: pct(attended, joined),
      /** labs that never take attendance (open any time, no check-in) don't count towards it */
      attendanceTaken: attended > 0,
      checks: inLabs.reduce((a, b) => a + b.attempts, 0),
      solved: inLabs.filter(solvedRow).length,
      firstTryPct: pct(inLabs.filter((b) => b.first_ok).length, inLabs.length),
    },
    sessions: sessions.map((s) => ({ id: s.id, lab: s.lab, ta: s.ta_name, slot: s.time_slot, at: s.opens_at, joined: s.joined, attended: s.attended })),
    labs: perLab,
    heat,
  };
}
