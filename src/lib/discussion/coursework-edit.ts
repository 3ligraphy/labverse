/**
 * Edits made from the coursework sheet (its private edit link, or a course admin on the sheet): one component at a
 * time, a discussion component (group or one member) or a Phase 1 criterion (the whole group). Every change is
 * recorded with who made it (the name the editor typed, or the admin's account) in the sheet's change log, which
 * the admin page watches to notify the course team. Server only.
 */
import { randomUUID } from 'node:crypto';
import { scopeOf, withDefaults, type Config, type Discussion } from './core.ts';
import { WEIGHTS, WIRELESS_MODULE } from '../wireless/project.ts';
import { configFor, discussionKey, type Store } from './server.ts';
import { CRITERIA } from '../marking/rubric.ts';
import { MARKING_KEY, cleanDoc } from '../marking/doc.ts';
import { MARKING_MODULE } from '../marking/server.ts';

export type Change = {
  id: string; at: string; editor: string; via: 'edit link' | 'admin';
  part: 'Phase 1' | 'Proposal' | 'Discussion'; group: number; member: string | null; component: string;
  from: number | null; to: number | null; reason: string;
};
export type EditInput = {
  kind?: unknown; group?: unknown; member?: unknown; index?: unknown; criterion?: unknown; value?: unknown; reason?: unknown;
};
const MAX_LOG = 2000;
export const changesKey = (module: string) => `${discussionKey(module)}:sheet:changes`;
const clean = (v: unknown, n: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n) : '');

export async function listChanges(store: Store, module: string, since?: string | null): Promise<Change[]> {
  const log = (await store.getGroupData<{ items: Change[] } | null>(changesKey(module)))?.items ?? [];
  return (since ? log.filter((c) => c.at > since) : log).slice(-500).reverse();
}

export async function applyEdit(store: Store, module: string, input: EditInput, editor: string, via: Change['via']): Promise<{ ok: true; change: Change } | { ok: false; error: string; status?: number }> {
  const group = Number(input.group);
  const value = input.value === null || input.value === '' ? null : Number(input.value);
  const reason = clean(input.reason, 300);
  const config = await configFor(store, module);
  const team = config.teams.find((t) => t.number === group);
  if (!team) return { ok: false, error: 'Unknown group.' };
  const members = [...new Set([team.leader, ...(team.members ?? [])].map((x) => (x ?? '').trim().toUpperCase()).filter(Boolean))];
  const at = new Date().toISOString();
  const by = `${editor} (${via === 'admin' ? 'coursework sheet' : 'sheet edit link'})`;
  let change: Change;

  if (input.kind === 'phase1' && module === WIRELESS_MODULE) {
    // wireless: the first part is the proposal grade (/10), one per student (each group is one student)
    if (input.criterion !== 'proposal') return { ok: false, error: 'Unknown proposal field.' };
    if (value !== null && (!Number.isFinite(value) || value < 0 || value > WEIGHTS.proposalOutOf)) return { ok: false, error: `Enter 0 to ${WEIGHTS.proposalOutOf} for the proposal grade.` };
    let from: number | null = null;
    await store.updateGroupData<Config>(discussionKey(module), (cur) => {
      const c = withDefaults(module, cur);
      from = c.proposals?.[String(group)] ?? null;
      const proposals = { ...(c.proposals ?? {}) };
      if (value === null) delete proposals[String(group)]; else proposals[String(group)] = value;
      return { ...c, proposals, revision: c.revision + 1 };
    });
    change = { id: randomUUID(), at, editor, via, part: 'Proposal', group, member: null, component: 'Proposal grade', from, to: value, reason };
  } else if (input.kind === 'phase1') {
    if (module !== MARKING_MODULE) return { ok: false, error: 'Phase 1 marks belong to the mobile development module.' };
    const c = CRITERIA.find((x) => x.id === input.criterion);
    if (!c) return { ok: false, error: 'Unknown Phase 1 criterion.' };
    if (value !== null && (!Number.isFinite(value) || value < 0 || value > c.max)) return { ok: false, error: `Enter 0 to ${c.max} for ${c.label}.` };
    let from: number | null = null;
    await store.updateGroupData(MARKING_KEY, (cur) => {
      const doc = cleanDoc(cur);
      const old = doc.marks[String(group)] as (typeof doc.marks)[string] | undefined;
      from = old?.scores?.[c.id] ?? null;
      const scores = { ...(old?.scores ?? {}) };
      if (value === null) delete scores[c.id]; else scores[c.id] = value;
      const editors = [...new Set([...(old?.editors ?? (old?.by ? [old.by] : [])), by])].slice(-10);
      doc.marks[String(group)] = { comment: '', members, ...old, scores, by, at, editors };
      return doc;
    });
    change = { id: randomUUID(), at, editor, via, part: 'Phase 1', group, member: null, component: c.label, from, to: value, reason };
  } else if (input.kind === 'discussion') {
    const index = Number(input.index);
    const criterion = Number.isInteger(index) ? config.rubric[index] : undefined;
    if (!criterion) return { ok: false, error: 'Unknown discussion component.' };
    if (value === null || !Number.isFinite(value) || value < 0 || value > criterion.max) return { ok: false, error: `Enter 0 to ${criterion.max} for ${criterion.label}.` };
    const individual = scopeOf(criterion) === 'individual';
    const member = individual ? clean(input.member, 21).toUpperCase() : null;
    if (individual && !members.includes(member!)) return { ok: false, error: 'Choose the student this individual mark is for.' };
    const key = `${discussionKey(module)}:group:${group}`;
    let from: number | null = null;
    let missing = false;
    await store.updateGroupData<Discussion | null>(key, (cur) => {
      const s = cur as Discussion | null;
      if (!s) { missing = true; return s; }
      const score = { value, at, by, version: randomUUID() };
      const next: Discussion = { ...s, revision: (s.revision ?? 0) + 1 };
      if (member) { from = s.memberScores?.[member]?.[index]?.value ?? s.scores?.[index]?.value ?? null; next.memberScores = { ...s.memberScores, [member]: { ...s.memberScores?.[member], [index]: score } }; }
      else { from = s.scores?.[index]?.value ?? null; next.scores = { ...s.scores, [index]: score }; }
      next.timeline = [...(s.timeline ?? []), { at, by, event: 'sheet edit', note: `${criterion.label}${member ? ` · ${member}` : ''}: ${from ?? '—'} → ${value}${reason ? ` (${reason})` : ''}` }].slice(-200);
      return next;
    });
    if (missing) return { ok: false, error: 'This group has not been discussed yet: its discussion marks can be edited once the discussion has started.', status: 409 };
    change = { id: randomUUID(), at, editor, via, part: 'Discussion', group, member, component: criterion.label, from, to: value, reason };
  } else return { ok: false, error: 'Unknown edit.' };

  if (change.from === change.to) return { ok: true, change };
  await store.updateGroupData<{ items: Change[] }>(changesKey(module), (cur) => ({ items: [...((cur as { items?: Change[] } | null)?.items ?? []), change].slice(-MAX_LOG) }));
  return { ok: true, change };
}
