/**
 * The discussion marks nobody entered, group by group: a component of the whole group with no mark, and a member
 * without their own mark on an individual component, next to what the groupmates have there. When the groupmates all
 * have the same mark, `same` holds it, so staff can give it to the missing member with one click; when they differ,
 * it is null and a person decides. Absent members get 0 for the discussion, so they are never missing a mark.
 * Pure: unit-tested (tests/discussion-missing.test.ts).
 */
import { scopeOf, tasOf, type Criterion, type Team } from './core.ts';

/** scores as saved ({ value }) or as the board sends them (plain numbers) */
type Mark = number | { value: number } | undefined;
type Row = {
  group: number; status?: 'live' | 'finished';
  scores?: Record<number, Mark>; memberScores?: Record<string, Record<number, Mark>>; absent?: string[];
} | null | undefined;

export type MissingPart = { index: number; label: string; category: string; max: number };
export type MissingMember = MissingPart & {
  id: string; name: string;
  mates: { id: string; name: string; value: number }[];
  /** the mark every marked groupmate has, when they all have the same one */
  same: number | null;
};
export type MissingGroup = {
  group: number; tas: string[];
  /** none: no discussion saved. open: started but not finished. done: finished */
  state: 'none' | 'open' | 'done';
  parts: MissingPart[]; members: MissingMember[];
};

const valueOf = (m: Mark): number | null => {
  const v = typeof m === 'object' ? m?.value : m;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
};

/** the mark a part has now: the whole group's, or one member's own */
export const markIn = (row: Pick<NonNullable<Row>, 'scores' | 'memberScores'> | null | undefined, index: number, member: string | null): number | null =>
  valueOf(member ? row?.memberScores?.[member]?.[index] : row?.scores?.[index]);

/** what the "Assigned TA" filter shows, in words: "your groups", "Ann Example’s groups" ('' = every group) */
export function scopeText(value: string, label: string): string {
  if (!value) return '';
  const name = label.replace(/ \(\d+\)$/, '');
  if (value === '__me' || name.endsWith(' (you)')) return 'your groups';
  if (value === '__none') return 'the groups without a TA';
  return name.trim() ? `${name.trim()}’s groups` : 'these groups';
}

export function missingMarks({ rubric, teams, board, names }: {
  rubric: Criterion[]; teams: Pick<Team, 'number' | 'leader' | 'members' | 'ta' | 'ta2'>[]; board: Row[]; names: Record<string, string>;
}): MissingGroup[] {
  const rows = new Map(board.flatMap((r) => (r ? [[r.group, r] as const] : [])));
  const out: MissingGroup[] = [];
  for (const team of [...teams].sort((a, b) => a.number - b.number)) {
    const base = { group: team.number, tas: tasOf(team) };
    const row = rows.get(team.number);
    if (!row) { out.push({ ...base, state: 'none', parts: [], members: [] }); continue; }
    const absent = new Set(row.absent ?? []);
    const people = (team.members?.length ? team.members : [team.leader]).filter((id) => id && !absent.has(id));
    const parts: MissingPart[] = [];
    const members: MissingMember[] = [];
    rubric.forEach((c, index) => {
      const part = { index, label: c.label, category: c.group?.trim() ?? '', max: c.max };
      const shared = valueOf(row.scores?.[index]);
      if (scopeOf(c) === 'group') { if (shared === null && people.length) parts.push(part); return; }
      const marks = people.map((id) => ({ id, name: names[id] || id, value: valueOf(row.memberScores?.[id]?.[index]) ?? shared }));
      const mates = marks.filter((m): m is { id: string; name: string; value: number } => m.value !== null);
      const same = mates.length && mates.every((m) => m.value === mates[0].value) ? mates[0].value : null;
      for (const m of marks) if (m.value === null) members.push({ ...part, id: m.id, name: m.name, mates, same });
    });
    members.sort((a, b) => people.indexOf(a.id) - people.indexOf(b.id) || a.index - b.index);
    if (parts.length || members.length) out.push({ ...base, state: row.status === 'finished' ? 'done' : 'open', parts, members });
  }
  return out;
}

/** groups with a gap, the students with one, the empty group parts, the empty individual marks, and how many can be filled from the groupmates */
export function countMissing(list: MissingGroup[]) {
  const held = list.filter((g) => g.state !== 'none');
  return {
    groups: held.length,
    students: held.reduce((a, g) => a + new Set(g.members.map((m) => m.id)).size, 0),
    parts: held.reduce((a, g) => a + g.parts.length, 0),
    marks: held.reduce((a, g) => a + g.members.length, 0),
    fillable: held.reduce((a, g) => a + g.members.filter((m) => m.same !== null).length, 0),
  };
}
