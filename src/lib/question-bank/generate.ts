/**
 * Question bank → "Generate questions" (admin): drafts a group's bank with the discussion assistant (advise, the same
 * models and keys as the rest of the discussion), modelled on the banks staff already wrote.
 *   1. evidence: what the group handed in for the Discussion source item (ZIPs and PDFs read as they download, the
 *      GitHub repo found in the hand-in, notes), files a TA uploaded for the group on the Discussion page, and the
 *      members' names
 *   2. examples: two existing banks of the module (the closest in size of group), shown as the house style
 *   3. three requests: the project overview, then the questions for the first and the second half of the marking
 *      scheme (in parallel, each a reply the models can give in one go)
 * The result goes through bankFrom like an imported bank, so a generated bank is never shaped differently.
 */
import { advise, discussionKey, type Store } from '@/lib/discussion/server';
import { DiscussionError, type Config, type Criterion } from '@/lib/discussion/core';
import { readUpload, type Upload } from '@/lib/discussion/uploads';
import { canonFor, itemGroups, loadCanon } from '@/lib/project-files/course-groups';
import { loadPreviews } from '@/lib/previews/server';
import { bankFrom, bankKey, type Bank, type BankQuestion } from './core';

type Evidence = {
  members: { id: string; name: string }[];
  notes: string[];
  documents: { from: string; text: string }[];
  code: { path: string; excerpt: string }[];
  files: string[];
  repo: string | null;
  read: string[];
};

const MAX_DOC = 14_000;
const MAX_CODE = 30;

/** A hand-in's file name (pathname ends in the stored name). */
const fileName = (pathname: string) => pathname.split('/').pop() ?? pathname;

/** What the group handed in, read into text the assistant can use. Null when there is nothing at all. */
export async function gatherEvidence(store: Store, module: string, config: Config, group: number): Promise<Evidence | null> {
  const ev: Evidence = { members: [], notes: [], documents: [], code: [], files: [], repo: null, read: [] };
  const take = (got: Pick<Upload, 'files' | 'code' | 'text'> & { error?: string }, from: string) => {
    if (got.text?.trim()) ev.documents.push({ from, text: got.text.trim().slice(0, MAX_DOC) });
    for (const c of got.code ?? []) if (ev.code.length < MAX_CODE && !ev.code.some((x) => x.path === c.path)) ev.code.push({ path: c.path, excerpt: c.excerpt.slice(0, 2400) });
    for (const f of got.files ?? []) if (ev.files.length < 300 && !ev.files.includes(f)) ev.files.push(f);
    if (!got.error) ev.read.push(from);
  };

  if (config.source) {
    const files = await store.list();
    const file = files.find((f) => f.id === config.source && f.module === module);
    if (file) {
      const { groups, entries } = await itemGroups(store, file, canonFor(file, await loadCanon(store, files)));
      const g = groups.find((x) => x.key === `G${group}`);
      const ids = new Set(g?.entries ?? []);
      ev.members = (g?.members ?? []).map((m) => ({ id: String(m.id ?? ''), name: String(m.name ?? '').trim() || String(m.id ?? '') })).slice(0, 8);
      const mine = entries.filter((e) => ids.has(e.id)).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      ev.notes = mine.map((e) => e.note.trim()).filter(Boolean).map((n) => n.slice(0, 1000)).slice(0, 4);
      // the same file handed in by several members (same name and size) is read once
      const seen = new Set<string>();
      const unique = mine.filter((e) => e.url && e.size > 0 && !seen.has(`${fileName(e.pathname)}:${e.size}`) && seen.add(`${fileName(e.pathname)}:${e.size}`)).slice(0, 4);
      const previews = await loadPreviews(store);
      ev.repo = mine.map((e) => previews[e.id]?.repo).find(Boolean) ?? null;
      await Promise.all(unique.map(async (e) => {
        try { take(await readUpload(e.url, fileName(e.pathname)), fileName(e.pathname)); } catch (error) { console.warn('[question-bank] could not read a hand-in', error instanceof Error ? error.message : error); }
      }));
    }
  }
  // the GitHub repo (public): the code as it is now, when the hand-in itself had little code
  if (ev.repo && ev.code.length < 12) {
    try { take(await readUpload(`https://codeload.github.com/${ev.repo}/zip/HEAD`, 'repo.zip'), `github.com/${ev.repo}`); } catch (error) { console.warn('[question-bank] could not read the repo', error instanceof Error ? error.message : error); }
  }
  // files a TA uploaded for the group on the Discussion page: already read when they were uploaded
  const uploads = (await store.getGroupData<Upload[]>(`${discussionKey(module)}:uploads:${group}`)) ?? [];
  for (const u of uploads.slice(-3)) take({ files: u.files, code: u.code, text: u.text }, u.name);
  if (!ev.members.length) {
    const team = config.teams.find((t) => t.number === group);
    ev.members = (team?.members ?? []).map((id) => ({ id, name: id }));
  }
  return ev.documents.length || ev.code.length || ev.notes.length ? ev : null;
}

/** Two banks staff wrote for this module, the closest in team size first: the style to follow. */
async function examples(store: Store, module: string, config: Config, group: number, members: number): Promise<Bank[]> {
  const others = [...new Set(config.teams.map((t) => t.number))].filter((g) => g !== group);
  const fields = ['group', 'title', 'summary', 'features', 'stack', 'architecture', 'pros', 'cons', 'checks', 'members', 'questions', 'by'];
  const banks = (await store.listGroupData<Bank>(others.map((g) => bankKey(module, g)), fields)).filter((b): b is Bank => Boolean(b && Array.isArray(b.questions) && b.questions.length))
    // drafts made by this generator are not examples: only banks staff wrote
    .filter((b) => !/\(AI draft\)/.test(b.by ?? ''));
  return banks.sort((a, b) => Math.abs((a.members?.length ?? 3) - members) - Math.abs((b.members?.length ?? 3) - members) || b.questions.length - a.questions.length).slice(0, 2);
}

const OVERVIEW = [
  'Write the project part of an oral-discussion question bank for one student group of a university Mobile Development course, from their submission evidence (report text, source excerpts, file list, notes).',
  'Follow the style of the example banks exactly (same kind of detail and length). Use only the evidence: never invent screens, libraries or features; when something cannot be seen, say so in checks or cons.',
  'Return JSON {title, summary, features:[string], stack:[string], architecture, pros:[string], cons:[string], checks:{report, code, repo}, members:[{name, screens:[string]}]}.',
  'title: the app name and a few words. summary: 3 to 5 sentences on what the app does and how complete it looks. checks: one sentence each on what the report covers, what the code shows and the GitHub repo (or "No repo link found").',
  'members: one per member given, with the screens the evidence says they made (report sections, file authorship, comments); [] screens when unknown.',
].join(' ');

const QUESTIONS = (rubric: { index: number; label: string; part: string; max: number; guidance?: string }[], members: string[]) => [
  'Write the oral-discussion questions of a question bank for one student group, for ONLY these marking-scheme components (index, label, max marks):',
  JSON.stringify(rubric),
  `Group members: ${JSON.stringify(members)}.`,
  'Follow the example banks: the same number of questions per component, the same depth and the same tone. In the examples, "Explains own screens" and "Explains AI-generated code" have one question per member (for = that member\'s name) and the other components one question for the whole group (for = "group").',
  'Every question must be about THIS project: name its real screens, files, functions, libraries and data from the evidence. Never invent what the evidence does not show; when the evidence is thin, ask the group to show it.',
  'Return JSON {questions:[{component, for, question, answer, example, explain, deduct, followUp}]}: component is the index given; answer is what a full-mark answer contains; example is a short real-life analogy; explain tells the TA what this checks and what to watch; deduct says how to take marks off out of the component\'s max (concrete steps, like the examples); followUp is one deeper question.',
].join(' ');

const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);

/**
 * Drafts the bank of `group`. Throws DiscussionError (with a message for staff) when there is no evidence or the
 * assistant cannot write it; returns the validated bank, not saved.
 */
export async function generateBank(store: Store, module: string, config: Config, group: number): Promise<Bank> {
  if (!config.rubric.length) throw new DiscussionError('Save a marking scheme first.', 400);
  const started = Date.now();
  const ev = await gatherEvidence(store, module, config, group);
  if (!ev) throw new DiscussionError(`Group ${group} has no submission the assistant can read (a .zip, .pdf or GitHub link).`, 400);
  const shots = await examples(store, module, config, group, ev.members.length);
  if (!shots.length) throw new DiscussionError('Write or import at least one question bank first: the assistant copies its style.', 400);
  const memberNames = ev.members.map((m) => m.name);
  const evidence = { members: memberNames, notes: ev.notes, documents: ev.documents, files: ev.files.slice(0, 200), code: ev.code, repo: ev.repo };

  // 1. the overview (title, summary, checks, who made what)
  const overview = (await advise(OVERVIEW, {
    examples: shots.map((b) => ({ title: b.title, summary: b.summary, features: b.features, stack: b.stack, architecture: b.architecture, pros: b.pros, cons: b.cons, checks: b.checks, members: b.members ?? [] })),
    evidence,
  }, { maxTokens: 5000, timeoutMs: 90_000, deadlineMs: 120_000 })) as Record<string, unknown> | null;
  if (!overview || typeof overview.title !== 'string') throw new DiscussionError('The assistant could not describe the project. Try again in a minute.', 502);

  // 2. the questions, the marking scheme in two halves at once
  const rubric = config.rubric.map((c: Criterion, index) => ({ index, label: c.label, part: c.group ?? '', max: c.max, ...(c.guidance ? { guidance: String(c.guidance).slice(0, 400) } : {}) }));
  const half = Math.ceil(rubric.length / 2);
  const halves = [rubric.slice(0, half), rubric.slice(half)];
  const project = { title: overview.title, summary: overview.summary, features: overview.features, architecture: overview.architecture, members: overview.members };
  const ask = async (part: typeof rubric, extra = '', deadlineMs = 170_000) => {
    const wanted = new Set(part.map((c) => c.index));
    const sample = shots.map((b) => ({ members: (b.members ?? []).map((m) => m.name), questions: b.questions.filter((q) => wanted.has(q.component)) }));
    const out = (await advise(QUESTIONS(part, memberNames) + extra, { examples: sample, project, evidence }, { maxTokens: 12_000, timeoutMs: Math.min(150_000, deadlineMs), deadlineMs })) as Record<string, unknown> | null;
    const list = Array.isArray(out?.questions) ? (out!.questions as Record<string, unknown>[]) : [];
    // only components of this part: a model that wanders into another part is ignored there
    return list.filter((q) => wanted.has(Number(q?.component)));
  };
  const answers = await Promise.all(halves.map((part) => ask(part)));
  // 3. a component the model skipped (or the examples had no questions for) is asked for once more on its own,
  // so every part of the marking scheme has questions
  const covered = new Set(answers.flat().map((q) => Number(q.component)));
  const missing = rubric.filter((c) => !covered.has(c.index));
  // the request may run 300 s (astro.config.mjs): this pass gets only the time left, and is skipped when too little is
  const left = 300_000 - (Date.now() - started) - 20_000;
  if (missing.length && left >= 45_000) {
    const rule = ` Write at least one question for EACH of these components; none may be left without questions. For a component about a member's own work (own screens, own code, AI-generated code), write one question per member (for = that member's name)${memberNames.length ? '' : ', or one for the group when no members are given'}.`;
    answers.push(await ask(missing, rule, left).catch(() => []));
  }
  const questions = answers.flat().map((q) => ({ ...q, for: typeof q.for === 'string' && q.for.trim() ? q.for : 'group', label: '' })) as unknown as BankQuestion[];
  if (questions.length < Math.min(10, rubric.length)) throw new DiscussionError('The assistant returned too few questions. Try again in a minute.', 502);

  const r = bankFrom({
    group, title: overview.title, summary: overview.summary, features: strings(overview.features), stack: strings(overview.stack),
    architecture: overview.architecture, pros: strings(overview.pros), cons: strings(overview.cons), checks: overview.checks,
    members: Array.isArray(overview.members) ? overview.members : memberNames.map((name) => ({ name, screens: [] })),
    questions: questions.sort((a, b) => a.component - b.component),
  }, config.rubric.length);
  if (!r.ok) throw new DiscussionError(`The draft was not complete (${r.error}). Try again.`, 502);
  return r.value;
}
