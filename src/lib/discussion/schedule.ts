/**
 * Staff schedule management for discussion slots (shared by the API and the admin page, so previews match saves):
 * drag-and-drop moves and swaps, breaks, slot edits, inserting and shifting time, compacting a day so free time
 * ends it sooner, a free-time finder, and the change log with undo.
 */
import { cairoDay, fail, isBreak, withoutGroup, type Config, type Slot } from './core.ts';

/** what the schedule needs to know about a group's discussion: a started (live or finished) group stays put */
export type RunState = { status?: 'live' | 'finished'; startedAt?: string; endedAt?: string; plannedMinutes?: number };
export type RunStates = Map<number, RunState>;
const MIN = 60_000;
const endOf = (s: Pick<Slot, 'start' | 'minutes'>) => Date.parse(s.start) + s.minutes * MIN;
const sorted = (slots: Slot[]) => [...slots].sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
export const started = (states: RunStates, group?: number) => Boolean(group && (states.get(group)?.status || states.get(group)?.startedAt));
const iso = (t: number) => new Date(t).toISOString();

/** A group lands in `to`: keeps who booked it, stamps where it came from when the time changed. */
function occupy(to: Slot, from: Slot, at: string): Slot {
  const base = withoutGroup(to);
  const moved = from.start !== to.start ? { from: from.moved?.from ?? from.start, at } : from.moved;
  // moved back to its original time: no stamp
  const stamp = moved && moved.from !== to.start ? { moved } : {};
  return { ...base, group: from.group, ...(from.by ? { by: from.by } : {}), ...stamp };
}

/**
 * Drag a booked slot onto another: an empty target is a move, a booked target is a swap. Started discussions and
 * breaks cannot move; a target that already ended cannot take a group (a missed group may move to a later time).
 */
export function moveGroup(config: Config, fromId: string, toId: string, states: RunStates, now = Date.now()): Config {
  const from = config.slots.find((s) => s.id === fromId);
  const to = config.slots.find((s) => s.id === toId);
  if (!from || !to) return fail('This slot no longer exists. Reload the schedule.', 404);
  if (fromId === toId) return config;
  if (!from.group) return fail('Drag a booked slot.', 409);
  if (isBreak(to)) return fail('That time is a break. Make it a slot again first.', 409);
  if (started(states, from.group)) return fail(`Group ${from.group}’s discussion has started, so it stays at its time.`, 409);
  if (to.group && started(states, to.group)) return fail(`Group ${to.group}’s discussion has started, so it stays at its time.`, 409);
  if (endOf(to) <= now) return fail('That time is over. Choose a later one.', 409);
  if (to.group && endOf(from) <= now) return fail(`Group ${to.group} cannot move into a time that is over.`, 409);
  const at = iso(now);
  return { ...config, revision: config.revision + 1, slots: config.slots.map((s) => {
    if (s.id === toId) return occupy(to, from, at);
    if (s.id === fromId) return to.group ? occupy(from, to, at) : withoutGroup(from);
    return s;
  }) };
}

/** Puts a group (booked elsewhere or not at all) in a slot; a booked target needs `replace` (its group becomes unbooked). */
export function placeGroup(config: Config, group: number, toId: string, states: RunStates, replace = false, now = Date.now()): Config {
  if (!config.teams.some((t) => t.number === group)) return fail('Add this group before giving it a slot.', 404);
  const held = config.slots.find((s) => s.group === group);
  if (held) return moveGroup(config, held.id, toId, states, now);
  const to = config.slots.find((s) => s.id === toId);
  if (!to) return fail('This slot no longer exists. Reload the schedule.', 404);
  if (isBreak(to)) return fail('That time is a break. Make it a slot again first.', 409);
  if (endOf(to) <= now) return fail('That time is over. Choose a later one.', 409);
  if (to.group && !replace) return fail(`Group ${to.group} holds this slot.`, 409);
  if (to.group && started(states, to.group)) return fail(`Group ${to.group}’s discussion has started, so it stays at its time.`, 409);
  return { ...config, revision: config.revision + 1, slots: config.slots.map((s) => s.id === toId ? { ...withoutGroup(s), group } : s) };
}

/** Takes a waiting group out of its slot (the slot stays open). */
export function unbook(config: Config, group: number, states: RunStates): Config {
  const held = config.slots.find((s) => s.group === group);
  if (!held) return config;
  if (started(states, group)) return fail(`Group ${group}’s discussion has started, so its slot stays.`, 409);
  return { ...config, revision: config.revision + 1, slots: config.slots.map((s) => s.id === held.id ? withoutGroup(s) : s) };
}

/** An empty slot becomes a break (label, e.g. "Lunch"), or with label null a bookable slot again. */
export function setBreak(config: Config, id: string, label: string | null): Config {
  const slot = config.slots.find((s) => s.id === id);
  if (!slot) return fail('This slot no longer exists.', 404);
  if (slot.group) return fail(`Group ${slot.group} holds this slot. Move the group first.`, 409);
  const clean = typeof label === 'string' ? label.replace(/\s+/g, ' ').trim().slice(0, 60) || 'Break' : null;
  return { ...config, revision: config.revision + 1, slots: config.slots.map((s) => {
    if (s.id !== id) return s;
    const { kind: _k, label: _l, ...rest } = s;
    return clean ? { ...rest, kind: 'break' as const, label: clean } : rest;
  }) };
}

/** Changes a slot's start, length or staff note. A started discussion keeps its time. */
export function editSlot(config: Config, id: string, change: { start?: string; minutes?: number; note?: string; label?: string }, states: RunStates, now = Date.now()): Config {
  const slot = config.slots.find((s) => s.id === id);
  if (!slot) return fail('This slot no longer exists.', 404);
  const start = change.start !== undefined ? Date.parse(change.start) : Date.parse(slot.start);
  const minutes = change.minutes ?? slot.minutes;
  if (!Number.isFinite(start)) return fail('Enter a valid time.');
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 240) return fail('A slot lasts 5 to 240 minutes.');
  const timeChanged = iso(start) !== slot.start || minutes !== slot.minutes;
  if (timeChanged && started(states, slot.group)) return fail(`Group ${slot.group}’s discussion has started, so its time stays.`, 409);
  if (iso(start) !== slot.start && slot.group && start + minutes * MIN <= now) return fail('A booked slot cannot move into the past.', 409);
  const next: Slot = { ...slot, start: iso(start), minutes };
  if (change.note !== undefined) { const n = change.note.replace(/\s+/g, ' ').trim().slice(0, 200); if (n) next.note = n; else delete next.note; }
  if (change.label !== undefined && isBreak(slot)) next.label = change.label.replace(/\s+/g, ' ').trim().slice(0, 60) || 'Break';
  if (slot.group && next.start !== slot.start) {
    const from = slot.moved?.from ?? slot.start;
    if (from === next.start) delete next.moved; else next.moved = { from, at: iso(now) };
  }
  return { ...config, revision: config.revision + 1, slots: sorted(config.slots.map((s) => s.id === id ? next : s)) };
}

/**
 * Moves every slot of a Cairo day that starts at or after `from` by `minutes` (negative = earlier). Started
 * discussions stay; with keepBreaks, breaks stay too. Booked groups may not be pulled into the past.
 */
export function shiftFrom(config: Config, day: string, from: string, minutes: number, states: RunStates, keepBreaks = true, now = Date.now()): Config {
  if (!Number.isInteger(minutes) || !minutes || Math.abs(minutes) > 600) return fail('Shift by 1 to 600 minutes, earlier or later.');
  const fromT = Date.parse(from);
  if (!Number.isFinite(fromT)) return fail('Choose the time to shift from.');
  const at = iso(now);
  let moved = 0;
  const slots = config.slots.map((s) => {
    const t = Date.parse(s.start);
    if (cairoDay(s.start) !== day || t < fromT || started(states, s.group) || (keepBreaks && isBreak(s))) return s;
    const start = iso(t + minutes * MIN);
    if (s.group && Date.parse(start) < now) return fail(`Group ${s.group} would be moved into the past.`, 409);
    moved++;
    if (!s.group) return { ...s, start };
    const orig = s.moved?.from ?? s.start;
    const { moved: _m, ...rest } = s;
    return orig === start ? { ...rest, start } : { ...rest, start, moved: { from: orig, at } };
  });
  if (!moved) return fail('No slot on that day starts at or after that time.', 409);
  return { ...config, revision: config.revision + 1, slots: sorted(slots) };
}

/** Adds a slot at `start`; with push, the day's later slots move later by its length (plus `gap`) to make room. */
export function insertSlot(config: Config, start: string, minutes: number, id: string, push: boolean, gap: number, states: RunStates, now = Date.now()): Config {
  const t = Date.parse(start);
  if (!Number.isFinite(t) || t <= now) return fail('Insert a slot at a future time.');
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 240) return fail('A slot lasts 5 to 240 minutes.');
  let next = config;
  if (push && config.slots.some((s) => cairoDay(s.start) === cairoDay(start) && Date.parse(s.start) >= t)) {
    next = shiftFrom(config, cairoDay(start), start, minutes + Math.max(0, gap | 0), states, false, now);
  }
  return { ...next, revision: config.revision + 1, slots: sorted([...next.slots, { id, start: iso(t), minutes }]) };
}

/* -------------------------------------------------------------- compacting */

/** Splits slots into parallel lanes (rooms run side by side): each slot joins the first lane free at its start. */
export function lanesOf(slots: Slot[]): Slot[][] {
  const lanes: { end: number; items: Slot[] }[] = [];
  for (const s of sorted(slots)) {
    const lane = lanes.find((l) => l.end <= Date.parse(s.start));
    if (lane) { lane.items.push(s); lane.end = endOf(s); } else lanes.push({ end: endOf(s), items: [s] });
  }
  return lanes.map((l) => l.items);
}
/** The usual break between consecutive slots of a day (most common gap, in minutes). */
export function usualGap(slots: Slot[]): number {
  const count = new Map<number, number>();
  for (const lane of lanesOf(slots.filter((s) => !isBreak(s)))) for (let i = 1; i < lane.length; i++) {
    const g = Math.round((Date.parse(lane[i].start) - endOf(lane[i - 1])) / MIN);
    if (g >= 0 && g <= 30) count.set(g, (count.get(g) ?? 0) + 1);
  }
  return [...count].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? 0;
}

export type CompactOptions = {
  /** minutes between discussions (default: the day's usual gap) */ gap?: number;
  /** what happens to the empty slots freed up: removed (the day ends sooner) or kept open after the last group */ freed?: 'remove' | 'end';
  /** groups starting sooner than this many minutes from now are not moved (they may already be on their way) */ lead?: number;
};
export type CompactResult = { config: Config; moves: { group: number; from: string; to: string }[]; removed: number; endBefore: number; endAfter: number };

/**
 * Pulls the day's waiting groups earlier into free time (open slots and holes), keeping breaks and started
 * discussions where they are. A group never moves later. Freed slots are removed or kept after the last group.
 */
export function compactDay(config: Config, day: string, states: RunStates, opts: CompactOptions = {}, now = Date.now()): CompactResult {
  const daySlots = config.slots.filter((s) => cairoDay(s.start) === day);
  if (!daySlots.length) return fail('That day has no slots.', 404);
  const dayEnd = (list: Slot[]) => Math.max(0, ...list.filter((s) => cairoDay(s.start) === day && (s.group || !isBreak(s))).map(endOf));
  // nobody booked yet: there is no group to pull earlier, and every open time would be deleted
  if (!daySlots.some((s) => s.group)) return { config, moves: [], removed: 0, endBefore: dayEnd(daySlots), endAfter: dayEnd(daySlots) };
  const gap = Number.isInteger(opts.gap) && opts.gap! >= 0 && opts.gap! <= 120 ? opts.gap! : usualGap(daySlots);
  const frozenUntil = now + Math.max(0, opts.lead ?? 30) * MIN;
  const breaks = daySlots.filter(isBreak).map((b) => [Date.parse(b.start), endOf(b)] as const);
  const runEnd = (s: Slot) => {
    const st = s.group ? states.get(s.group) : undefined;
    const planned = st?.startedAt ? Date.parse(st.startedAt) + (st.plannedMinutes ?? s.minutes) * MIN : 0;
    return Math.max(endOf(s), st?.endedAt ? Date.parse(st.endedAt) : planned, st?.status === 'live' ? now : 0);
  };
  const changed = new Map<string, Slot>();
  const removed = new Set<string>();
  const moves: CompactResult['moves'] = [];
  const at = iso(now);
  for (const lane of lanesOf(daySlots.filter((s) => !isBreak(s)))) {
    const frozen = (s: Slot) => started(states, s.group) || Date.parse(s.start) < frozenUntil;
    const fixed = [...breaks.map(([a, b]) => [a, b] as const), ...lane.filter(frozen).map((s) => [Date.parse(s.start), runEnd(s) + gap * MIN] as const)].sort((x, y) => x[0] - y[0]);
    const free = lane.filter((s) => !frozen(s));
    if (!free.length) continue;
    const fit = (t: number, len: number) => {
      for (let moved = true; moved;) {
        moved = false;
        for (const [a, b] of fixed) if (t < b && t + len > a) { t = b; moved = true; }
      }
      return t;
    };
    let cursor = Math.max(Date.parse(free[0].start), frozenUntil);
    for (const s of free.filter((x) => x.group)) {
      const len = s.minutes * MIN;
      const t = Math.min(fit(cursor, len), Date.parse(s.start));
      if (t !== Date.parse(s.start)) {
        const orig = s.moved?.from ?? s.start;
        const { moved: _m, ...rest } = s;
        changed.set(s.id, orig === iso(t) ? { ...rest, start: iso(t) } : { ...rest, start: iso(t), moved: { from: orig, at } });
        moves.push({ group: s.group!, from: s.start, to: iso(t) });
      }
      cursor = t + len + gap * MIN;
    }
    for (const s of free.filter((x) => !x.group)) {
      if (opts.freed === 'end') {
        const t = fit(cursor, s.minutes * MIN);
        if (t !== Date.parse(s.start)) changed.set(s.id, { ...s, start: iso(t) });
        cursor = t + s.minutes * MIN + gap * MIN;
      } else removed.add(s.id);
    }
  }
  const slots = sorted(config.slots.filter((s) => !removed.has(s.id)).map((s) => changed.get(s.id) ?? s));
  return {
    config: changed.size || removed.size ? { ...config, revision: config.revision + 1, slots } : config,
    moves, removed: removed.size, endBefore: dayEnd(config.slots), endAfter: dayEnd(slots),
  };
}

/* -------------------------------------------------------------- free time */

export type FreeTime = { day: string; start: string; minutes: number; kind: 'open' | 'hole'; slot?: string };
/** Upcoming free time: open (unbooked) slots, and holes between a day's slots longer than its usual gap. */
export function freeTimes(config: Config, now = Date.now()): FreeTime[] {
  const out: FreeTime[] = [];
  const byDay = new Map<string, Slot[]>();
  for (const s of config.slots) byDay.set(cairoDay(s.start), [...(byDay.get(cairoDay(s.start)) ?? []), s]);
  for (const [day, list] of byDay) {
    for (const s of list) if (!s.group && !isBreak(s) && endOf(s) > now) out.push({ day, start: s.start, minutes: s.minutes, kind: 'open', slot: s.id });
    const gap = usualGap(list);
    // a hole: no slot in any lane covers the time (all parallel rooms idle)
    const spans = sorted(list).map((s) => [Date.parse(s.start), endOf(s)] as const);
    let reach = spans[0]?.[1] ?? 0;
    for (const [a, b] of spans.slice(1)) {
      if (a - reach > (gap + 5) * MIN && a > now) out.push({ day, start: iso(Math.max(reach, now)), minutes: Math.round((a - Math.max(reach, now)) / MIN), kind: 'hole' });
      reach = Math.max(reach, b);
    }
  }
  return out.filter((f) => f.minutes >= 5).sort((a, b) => a.start.localeCompare(b.start));
}

/* ------------------------------------------------------------ change log */

export type LogMove = { group: number; from: string | null; to: string | null };
export type LogEntry = {
  id: string; at: string; by: string; action: string; note?: string;
  /** groups whose time changed, were booked or unbooked */ moves: LogMove[];
  counts: { added: number; removed: number; edited: number; breaks: number };
  /** the changed slots before and after (kept for the newest entries only, for undo) */ before?: Slot[]; after?: Slot[];
  undone?: { at: string; by: string }; undoes?: string;
};
export type ScheduleLog = { entries: LogEntry[] };
export const LOG_LIMIT = 400;
export const UNDO_DEPTH = 60;
const same = (a: Slot, b: Slot) => JSON.stringify([a.start, a.minutes, a.group ?? null, a.kind ?? null, a.label ?? null, a.note ?? null, Boolean(a.draft)])
  === JSON.stringify([b.start, b.minutes, b.group ?? null, b.kind ?? null, b.label ?? null, b.note ?? null, Boolean(b.draft)]);

/** The slots a change touched (old and new versions) and what it did to each group. */
export function diffSlots(prev: Slot[], next: Slot[]) {
  const was = new Map(prev.map((s) => [s.id, s]));
  const now = new Map(next.map((s) => [s.id, s]));
  const before = prev.filter((s) => !now.has(s.id) || !same(s, now.get(s.id)!));
  const after = next.filter((s) => !was.has(s.id) || !same(s, was.get(s.id)!));
  const groupAt = (list: Slot[]) => new Map(list.filter((s) => s.group).map((s) => [s.group!, s.start]));
  const g0 = groupAt(prev), g1 = groupAt(next);
  const moves: LogMove[] = [...new Set([...g0.keys(), ...g1.keys()])].filter((g) => g0.get(g) !== g1.get(g)).sort((a, b) => a - b)
    .map((group) => ({ group, from: g0.get(group) ?? null, to: g1.get(group) ?? null }));
  const counts = {
    added: next.filter((s) => !was.has(s.id)).length, removed: prev.filter((s) => !now.has(s.id)).length,
    edited: after.filter((s) => was.has(s.id) && (s.start !== was.get(s.id)!.start || s.minutes !== was.get(s.id)!.minutes || s.note !== was.get(s.id)!.note)).length,
    breaks: after.filter((s) => isBreak(s) !== isBreak(was.get(s.id) ?? s) || (!was.has(s.id) && isBreak(s))).length,
  };
  return { before, after, moves, counts };
}

/** Appends an entry; only the newest UNDO_DEPTH entries keep their slot snapshots. */
export function appendLog(log: ScheduleLog | null, entry: LogEntry): ScheduleLog {
  const entries = [entry, ...(log?.entries ?? [])].slice(0, LOG_LIMIT)
    .map((e, i) => (i < UNDO_DEPTH ? e : (({ before: _b, after: _a, ...rest }) => rest)(e)));
  return { entries };
}

/** Reverses a logged change, as long as the slots it touched are still as it left them and no group there has started. */
export function undoChange(config: Config, entry: LogEntry, states: RunStates): Config {
  if (!entry.before || !entry.after) return fail('This change is too old to undo.', 409);
  if (entry.undone) return fail('This change was already undone.', 409);
  const current = new Map(config.slots.map((s) => [s.id, s]));
  for (const s of entry.after) if (!current.has(s.id) || !same(current.get(s.id)!, s)) return fail('These slots changed again since. Undo the later changes first.', 409);
  for (const s of entry.before) if (!entry.after.some((a) => a.id === s.id) && current.has(s.id)) return fail('These slots changed again since. Undo the later changes first.', 409);
  const groups = [...entry.before, ...entry.after].map((s) => s.group).filter((g): g is number => Boolean(g));
  const live = groups.find((g) => started(states, g));
  if (live) return fail(`Group ${live}’s discussion has started, so this change cannot be undone.`, 409);
  // a group booked elsewhere since then would end up in two slots
  const touched = new Set([...entry.before, ...entry.after].map((s) => s.id));
  const clash = entry.before.find((s) => s.group && config.slots.some((c) => !touched.has(c.id) && c.group === s.group));
  if (clash) return fail(`Group ${clash.group} has another slot now. Undo the later changes first.`, 409);
  const drop = new Set(entry.after.map((s) => s.id));
  return { ...config, revision: config.revision + 1, slots: sorted([...config.slots.filter((s) => !drop.has(s.id)), ...entry.before]) };
}
