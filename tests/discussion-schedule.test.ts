import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addSeries, emptyConfig, ensureCapacity, reserve, type Config } from '../src/lib/discussion/core.ts';
import { compactDay, diffSlots, editSlot, freeTimes, insertSlot, moveGroup, placeGroup, setBreak, shiftFrom, undoChange, unbook, type LogEntry, type RunStates } from '../src/lib/discussion/schedule.ts';

const day = '2030-01-01';
const start = '2030-01-01T08:00:00.000Z'; // 10:00 Cairo
const none: RunStates = new Map();
let n = 0;
const base = (): Config => {
  n = 0;
  const c = addSeries(emptyConfig(), start, 6, 15, 5, () => `s${n++}`, 0);
  return { ...c, teams: [1, 2, 3, 4, 5, 6, 7].map((number) => ({ number, leader: `L-00${number}` })) };
};
const book = (c: Config, pairs: [string, number][]) => ({ ...c, slots: c.slots.map((s) => { const p = pairs.find(([id]) => id === s.id); return p ? { ...s, group: p[1], by: `L-00${p[1]}` } : s; }) });
const at = (c: Config, g: number) => c.slots.find((s) => s.group === g);

test('dragging onto a booked slot swaps, onto an empty one moves, and stamps the old time', () => {
  const c = book(base(), [['s0', 1], ['s2', 2]]);
  const swapped = moveGroup(c, 's0', 's2', none, 0);
  assert.equal(at(swapped, 1)?.id, 's2');
  assert.equal(at(swapped, 2)?.id, 's0');
  assert.equal(at(swapped, 1)?.by, 'L-001');
  assert.equal(at(swapped, 1)?.moved?.from, c.slots[0].start);
  const moved = moveGroup(c, 's0', 's5', none, 0);
  assert.equal(at(moved, 1)?.id, 's5');
  assert.equal(moved.slots.find((s) => s.id === 's0')?.group, undefined);
  // moving back to the original time clears the stamp
  assert.equal(at(moveGroup(moved, 's5', 's0', none, 0), 1)?.moved, undefined);
});

test('started discussions, breaks and ended times cannot take part in a move', () => {
  const c = book(base(), [['s0', 1], ['s2', 2]]);
  assert.throws(() => moveGroup(c, 's0', 's2', new Map([[2, { status: 'live' }]]), 0), { status: 409 });
  const withBreak = setBreak(c, 's1', 'Lunch');
  assert.throws(() => moveGroup(withBreak, 's0', 's1', none, 0), { status: 409 });
  assert.throws(() => moveGroup(c, 's2', 's0', none, Date.parse(start) + 16 * 60000), { status: 409 });
  assert.throws(() => setBreak(c, 's0', 'x'), { status: 409 });
});

test('breaks are not bookable and do not count as capacity', () => {
  const c = setBreak(base(), 's1', 'Prayer');
  assert.throws(() => reserve(c, 1, 'L-001', 's1', 0), { status: 409 });
  const grown = ensureCapacity(c, () => `x${n++}`);
  assert.ok(grown.slots.filter((s) => s.kind !== 'break').length >= 7);
  assert.equal(setBreak(c, 's1', null).slots.find((s) => s.id === 's1')?.kind, undefined);
});

test('placing an unbooked group needs replace on a booked slot; unbook frees it', () => {
  const c = book(base(), [['s0', 1]]);
  assert.throws(() => placeGroup(c, 2, 's0', none, false, 0), { status: 409 });
  const replaced = placeGroup(c, 2, 's0', none, true, 0);
  assert.equal(at(replaced, 2)?.id, 's0');
  assert.equal(at(replaced, 1), undefined);
  assert.equal(at(unbook(replaced, 2, none), 2), undefined);
});

test('compacting pulls waiting groups into free time and the day ends sooner; breaks stay', () => {
  // 10:00 G1, 10:20 open, 10:40 break, 11:00 G2, 11:20 open, 11:40 G3
  const c = setBreak(book(base(), [['s0', 1], ['s3', 2], ['s5', 3]]), 's2', 'Break');
  const r = compactDay(c, day, none, { freed: 'remove', gap: 5 }, 0);
  const t = (g: number) => at(r.config, g)!.start;
  assert.equal(t(1), '2030-01-01T08:00:00.000Z');
  assert.equal(t(2), '2030-01-01T08:20:00.000Z'); // into the open 10:20 slot (ends 10:35, before the 10:40 break)
  assert.equal(t(3), '2030-01-01T08:55:00.000Z'); // right when the 10:40–10:55 break ends
  assert.ok(r.endAfter < r.endBefore);
  assert.equal(r.removed, 2);
  assert.equal(r.config.slots.find((s) => s.id === 's2')?.kind, 'break');
  // a group never moves later, and groups starting soon stay
  const soon = compactDay(c, day, none, { lead: 90 }, Date.parse(start) - 30 * 60000);
  assert.deepEqual(soon.moves.map((m) => m.group), [3]);
});

test('shift and insert move the rest of the day; edit stamps a booked group', () => {
  const c = book(base(), [['s0', 1], ['s3', 2]]);
  const shifted = shiftFrom(c, day, c.slots[2].start, 10, none, true, 0);
  assert.equal(at(shifted, 1)?.start, c.slots[0].start);
  assert.equal(Date.parse(at(shifted, 2)!.start) - Date.parse(c.slots[3].start), 10 * 60000);
  const inserted = insertSlot(c, c.slots[1].start, 15, 'new', true, 5, none, 0);
  assert.equal(inserted.slots.length, 7);
  assert.equal(Date.parse(at(inserted, 2)!.start) - Date.parse(c.slots[3].start), 20 * 60000);
  const edited = editSlot(c, 's3', { start: '2030-01-01T12:00:00.000Z', note: 'Room B' }, none, 0);
  assert.equal(at(edited, 2)?.moved?.from, c.slots[3].start);
  assert.equal(at(edited, 2)?.note, 'Room B');
});

test('the change log diff names moved groups and undo restores the slots', () => {
  const c = book(base(), [['s0', 1], ['s2', 2]]);
  const next = moveGroup(c, 's0', 's2', none, 0);
  const d = diffSlots(c.slots, next.slots);
  assert.deepEqual(d.moves.map((m) => m.group), [1, 2]);
  const entry: LogEntry = { id: 'e', at: '', by: 'x', action: 'move-group', moves: d.moves, counts: d.counts, before: d.before, after: d.after };
  const back = undoChange(next, entry, none);
  assert.equal(at(back, 1)?.id, 's0');
  assert.equal(at(back, 2)?.id, 's2');
  // once the slots changed again, the old change cannot be undone blindly
  assert.throws(() => undoChange(moveGroup(next, 's2', 's5', none, 0), entry, none), { status: 409 });
});

test('free time lists open slots and gaps', () => {
  const c = book(base(), [['s0', 1]]);
  const removedMiddle = { ...c, slots: c.slots.filter((s) => s.id !== 's2' && s.id !== 's3') };
  const f = freeTimes(removedMiddle, 0);
  assert.ok(f.some((x) => x.kind === 'hole'));
  assert.ok(f.some((x) => x.kind === 'open' && x.slot === 's1'));
});

test('a day nobody booked yet is left alone: compacting it would delete every open time', () => {
  const c = base();
  const r = compactDay(c, day, none, { freed: 'remove', gap: 5 }, 0);
  assert.equal(r.removed, 0);
  assert.equal(r.moves.length, 0);
  assert.equal(r.config, c);
  assert.equal(r.endAfter, r.endBefore);
});
