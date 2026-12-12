/**
 * Discussion question bank (TA only): per group, a description of the project with its pros and cons, a check of
 * what was handed in, and questions for the oral discussion grouped by the discussion marking scheme (the Admin →
 * Discussion rubric). Banks are written beforehand from each group's report, code and repo and imported as JSON by
 * an admin; they live only in the database (the repository is public: no student content in code).
 */
import type { Criterion } from '@/lib/discussion/core';

/** `for`: 'group' for a group question, else the member it is meant for (their own screens or AI code) */
export type BankQuestion = {
  component: number; label: string; for: string;
  question: string; answer: string; example?: string; explain: string; deduct: string; followUp?: string;
};
export type BankMember = { name: string; screens: string[] };
export type Bank = {
  group: number; title: string; summary: string; features: string[]; stack: string[]; architecture: string;
  pros: string[]; cons: string[]; checks: { report: string; code: string; repo: string };
  members?: BankMember[]; questions: BankQuestion[]; at?: string; by?: string;
};
export type BankPart = { part: string; components: { index: number; label: string; max: number; questions: BankQuestion[] }[] };
type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export const MAX_QUESTIONS = 80;
export const bankKey = (module: string, group: number) => `bank:v1:${module}:${group}`;

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const list = (v: unknown, n: number, max: number) => (Array.isArray(v) ? v.map((x) => str(x, max)).filter(Boolean).slice(0, n) : []);

/** Validates an imported bank: required texts present, components inside the marking scheme (or labelled), sizes capped. */
export function bankFrom(raw: unknown, rubricLength: number): Result<Bank> {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const group = Number(o.group);
  if (!Number.isInteger(group) || group < 1 || group > 999) return { ok: false, error: 'The bank needs a group number (1 to 999).' };
  const title = str(o.title, 200);
  if (!title) return { ok: false, error: `Group ${group}: the project title is missing.` };
  const rawQuestions = Array.isArray(o.questions) ? o.questions : [];
  if (rawQuestions.length > MAX_QUESTIONS) return { ok: false, error: `Group ${group}: at most ${MAX_QUESTIONS} questions (it has ${rawQuestions.length}).` };
  const questions: BankQuestion[] = [];
  for (const [i, item] of rawQuestions.entries()) {
    const q = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const at = `Group ${group}, question ${i + 1}`;
    const component = Number(q.component);
    const label = str(q.label, 200);
    const inScheme = Number.isInteger(component) && component >= 0 && component < rubricLength;
    if (!inScheme && !label) return { ok: false, error: `${at}: component ${String(q.component)} is not in the marking scheme (0 to ${rubricLength - 1}).` };
    const question = str(q.question, 2000), answer = str(q.answer, 3000), explain = str(q.explain, 2000), deduct = str(q.deduct, 1500);
    for (const [name, value] of [['question', question], ['answer', answer], ['explain', explain], ['deduct', deduct]] as const) {
      if (!value) return { ok: false, error: `${at}: the ${name} is missing.` };
    }
    const example = str(q.example, 1500), followUp = str(q.followUp, 1000);
    questions.push({
      component: inScheme ? component : -1, label, for: str(q.for, 120) || 'group', question, answer, explain, deduct,
      ...(example ? { example } : {}), ...(followUp ? { followUp } : {}),
    });
  }
  const checks = (o.checks && typeof o.checks === 'object' ? o.checks : {}) as Record<string, unknown>;
  const members = Array.isArray(o.members)
    ? o.members.slice(0, 8).map((m) => { const r = (m && typeof m === 'object' ? m : {}) as Record<string, unknown>; return { name: str(r.name, 120), screens: list(r.screens, 12, 200) }; }).filter((m) => m.name)
    : [];
  return {
    ok: true,
    value: {
      group, title, summary: str(o.summary, 3000), features: list(o.features, 20, 400), stack: list(o.stack, 20, 200),
      architecture: str(o.architecture, 2000), pros: list(o.pros, 15, 400), cons: list(o.cons, 15, 400),
      checks: { report: str(checks.report, 400), code: str(checks.code, 400), repo: str(checks.repo, 400) },
      ...(members.length ? { members } : {}), questions,
    },
  };
}

/**
 * The bank's questions under the discussion marking scheme, in rubric order (part = the rubric category); only parts
 * and components that have questions. A question whose component is no longer in the scheme goes under "Other".
 */
export function questionsByPart(rubric: Criterion[], bank: Pick<Bank, 'questions'>): BankPart[] {
  const parts: BankPart[] = [];
  const partOf = (name: string) => {
    let p = parts.find((x) => x.part === name);
    if (!p) { p = { part: name, components: [] }; parts.push(p); }
    return p;
  };
  rubric.forEach((c, index) => {
    const qs = bank.questions.filter((q) => q.component === index);
    if (qs.length) partOf(c.group?.trim() || c.label).components.push({ index, label: c.label, max: c.max, questions: qs });
  });
  const stray = bank.questions.filter((q) => !(q.component >= 0 && q.component < rubric.length));
  for (const q of stray) {
    const other = partOf('Other');
    const label = q.label || 'Other questions';
    let comp = other.components.find((x) => x.label === label);
    if (!comp) { comp = { index: -1, label, max: 0, questions: [] }; other.components.push(comp); }
    comp.questions.push(q);
  }
  return parts;
}

/** Whether the group handed anything in (a hand-in or a staff upload registered as one). */
export const submissionState = (entries: { size: number }[]): 'missing' | 'present' => (entries.some((e) => e.size > 0) ? 'present' : 'missing');

/** Who may read banks: the Discussion roles (admin, TA). Students and signed-out users get nothing. */
export const bankRole = (role: 'admin' | 'ta' | null): 'admin' | 'ta' | null => role;
