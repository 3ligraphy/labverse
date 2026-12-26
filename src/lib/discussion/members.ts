/**
 * Who the students of a group are.
 *
 * A team's member IDs are collected from the hand-ins, and a report sometimes carries something that only looks like
 * a student ID: a commit code from a table of commits (such as 0A1B2C3), a phone number, or a name glued to an ID that is
 * already in the group (OMAR900002). Those are left out, with the reason, so nobody is marked or graded twice.
 *
 * Anyone who has a mark of their own or was marked absent is always kept, and so is every ID that does not look like
 * one of the cases above: a real student must never disappear from a list because their ID has an unusual shape.
 * The one exception is a slip of the finger: once the discussion is over, such an entry without a name of its own that
 * has fewer marks than every groupmate got them by a click on the wrong row.
 * Pure: unit-tested (tests/discussion-missing.test.ts).
 */
import type { Config, Discussion } from './core.ts';

export type LeftOut = { id: string; name: string; why: string };
type Evidence = Partial<Pick<Discussion, 'status' | 'memberScores' | 'absent'>> | null | undefined;

const COMMIT = /^(?=.*\d)(?=.*[A-F])[0-9A-F]{7,40}$/;
const PHONE = /^01[0125]\d{8}$/;
const digits = (id: string) => /^\d{4,}$/.test(id);
const plain = (name: string | undefined) => (name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const looksLike = (id: string) => (COMMIT.test(id) ? 'a commit code, not a student ID' : PHONE.test(id) ? 'a phone number, not a student ID' : '');

/** The students among a group's collected IDs, in the given order, and what was left out. Never returns an empty group. */
export function groupStudents(ids: string[], names: Record<string, string>, session?: Evidence): { ids: string[]; out: LeftOut[] } {
  const marks = (id: string) => Object.keys(session?.memberScores?.[id] ?? {}).length;
  const marked = (id: string) => marks(id) > 0;
  const present = ids.filter((id, i) => ids.indexOf(id) === i);
  /** IDs another entry can repeat with something glued in front (OMAR900002) */
  const real = present.filter((id) => /\d{4}$/.test(id) && !looksLike(id));
  const twinOf = (id: string) => (digits(id) ? undefined : real.find((other) => other !== id && id.endsWith(other)));
  /** once the discussion is over: the fewest marks of a groupmate who was there */
  const there = present.filter((id) => !looksLike(id) && !twinOf(id) && !session?.absent?.includes(id));
  const fewest = session?.status === 'finished' && there.length ? Math.min(...there.map(marks)) : 0;
  /** a finished discussion where the TA gave members their own marks: an entry without one was not a person there */
  const settled = session?.status === 'finished' && present.some(marked);

  const full = new Set<string>();
  const first = new Set<string>();
  const remember = (id: string) => { const n = plain(names[id]); if (n) { full.add(n); first.add(n.split(' ')[0]); } };
  for (const id of present) if (!looksLike(id)) remember(id);

  const why = new Map<string, string>();
  for (const id of present) {
    const twin = twinOf(id);
    const what = looksLike(id);
    const name = plain(names[id]);
    const nameless = !name || full.has(name) || first.has(name.split(' ')[0]);
    const slip = marked(id) && marks(id) < fewest && Boolean(twin || (what && nameless));
    if ((marked(id) && !slip) || session?.absent?.includes(id)) { remember(id); continue; }
    const note = slip ? ` (${marks(id)} stray mark${marks(id) === 1 ? '' : 's'}, not used)` : '';
    if (twin) { why.set(id, `the same student as ${twin}${note}`); continue; }
    if (!what) continue;
    if (nameless) why.set(id, what + note);
    else if (settled) why.set(id, `${what}: nobody marked it in the discussion`);
    else remember(id);
  }
  const kept = present.filter((id) => !why.has(id));
  if (!kept.length) return { ids: present, out: [] };
  return { ids: kept, out: present.filter((id) => why.has(id)).map((id) => ({ id, name: names[id] ?? '', why: why.get(id)! })) };
}

/** The config with every team's members reduced to its students, and what was left out of which group. */
export function withStudents(config: Config, names: Record<string, string>, sessions: ({ group: number } & NonNullable<Evidence>)[] = []): { config: Config; leftOut: (LeftOut & { group: number })[] } {
  const bySession = new Map(sessions.map((s) => [s.group, s]));
  const leftOut: (LeftOut & { group: number })[] = [];
  const teams = config.teams.map((t) => {
    if (!t.members) return t;
    const { ids, out } = groupStudents(t.members, names, bySession.get(t.number));
    leftOut.push(...out.map((x) => ({ ...x, group: t.number })));
    return { ...t, members: ids };
  });
  return { config: { ...config, teams }, leftOut };
}
