import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupStudents } from '../src/lib/discussion/members.ts';
import { missingMarks, countMissing, markIn, scopeText } from '../src/lib/discussion/missing.ts';

const sc = (value: number) => ({ value, by: 't', at: '', version: '' });

/* ------------------------------------------------------------ who is a student */
test('commit codes, phone numbers and repeated IDs from hand-ins are not students', () => {
  const names = { '900001': 'Sam Example', '0A1B2C3': 'Sam Example', '4B5C6D7': 'Sam', '900002': 'Omar Example' };
  const r = groupStudents(['0A1B2C3', '900002', '900001', '4B5C6D7', 'OMAR900002', '7E8F9A0'], names);
  assert.deepEqual(r.ids, ['900002', '900001']);
  assert.deepEqual(r.out.map((x) => x.id), ['0A1B2C3', '4B5C6D7', 'OMAR900002', '7E8F9A0']);
  assert.match(r.out.find((x) => x.id === 'OMAR900002')!.why, /900002/);
  assert.deepEqual(groupStudents(['23CS0004', 'OMAR23CS0004'], {}).ids, ['23CS0004']);
});

test('every ordinary ID stays, whatever its shape, with or without a name', () => {
  const ids = ['900010', '23CS0001', 'A1', 'STU-2026-7', '1234567'];
  assert.deepEqual(groupStudents(ids, {}).ids, ids);
  // an all-digit ID that ends with another one is a different student
  assert.deepEqual(groupStudents(['1900002', '900002'], {}).ids, ['1900002', '900002']);
});

test('a code with a name nobody else has stays until a finished discussion marks everyone but it', () => {
  const ids = ['900001', '900002', 'A1B2C3D', '01000000000'];
  const names = { '900001': 'Ann', '900002': 'Bob', 'A1B2C3D': 'Fix the map screen', '01000000000': 'seed the database' };
  assert.deepEqual(groupStudents(ids, names).ids, ids);
  const live = { status: 'live' as const, memberScores: { '900001': { 1: sc(3) } } };
  assert.deepEqual(groupStudents(ids, names, live).ids, ids);
  const done = { status: 'finished' as const, memberScores: { '900001': { 1: sc(3) }, '900002': { 1: sc(2) } } };
  const r = groupStudents(ids, names, done);
  assert.deepEqual(r.ids, ['900001', '900002']);
  assert.deepEqual(r.out.map((x) => x.id), ['A1B2C3D', '01000000000']);
});

test('anyone who was marked or was absent is a student, and a group never becomes empty', () => {
  const done = { status: 'finished' as const, memberScores: { A1B2C3D: { 1: sc(3) }, '900001': { 1: sc(3) } }, absent: ['0A1B2C3'] };
  assert.deepEqual(groupStudents(['900001', 'A1B2C3D', '0A1B2C3'], {}, done).ids, ['900001', 'A1B2C3D', '0A1B2C3']);
  assert.deepEqual(groupStudents(['0A1B2C3'], {}), { ids: ['0A1B2C3'], out: [] });
});

test('a stray mark on a commit code does not make it a student', () => {
  const eight = Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((i) => [i, sc(3)]));
  const ids = ['0A1B2C3', '900001', '900002', '900003'];
  const memberScores = { '0A1B2C3': { 1: sc(3) }, '900001': eight, '900002': eight, '900003': eight };
  const done = { status: 'finished' as const, memberScores };
  // no name, or the name of a groupmate: one click on the wrong row
  for (const names of [{}, { '0A1B2C3': 'Ann Example', '900003': 'Ann' }] as Record<string, string>[]) {
    const r = groupStudents(ids, names, done);
    assert.deepEqual(r.ids, ['900001', '900002', '900003']);
    assert.match(r.out[0].why, /commit code.*1 stray mark/);
  }
  const twin = groupStudents(['ANN900003', '900001', '900003'], {}, { status: 'finished', memberScores: { ANN900003: { 1: sc(2) }, '900001': eight, '900003': eight } });
  assert.deepEqual(twin.ids, ['900001', '900003']);
  // it stays in sight while the discussion runs, when a groupmate has no more marks than it, and under a name of its own
  assert.deepEqual(groupStudents(ids, {}, { ...done, status: 'live' }).ids, ids);
  assert.deepEqual(groupStudents(ids, {}, { ...done, memberScores: { ...memberScores, '900003': {} } }).ids, ids);
  assert.deepEqual(groupStudents(ids, { '0A1B2C3': 'Zoe Example', '900003': 'Ann' }, done).ids, ids);
  // a groupmate who was absent has no marks and does not count
  assert.deepEqual(groupStudents(ids, {}, { ...done, absent: ['900003'], memberScores: { ...memberScores, '900003': {} } }).ids, ['900001', '900002', '900003']);
});

/* ------------------------------------------------------------ marks nobody entered */
const rubric = [
  { label: 'Demo', max: 20, guidance: '', group: 'Demo presentation', scope: 'group' as const },
  { label: 'Explains the code', max: 5, guidance: '', group: 'Understanding', scope: 'individual' as const },
  { label: 'Architecture', max: 10, guidance: '', group: 'Architecture', scope: 'group' as const },
  { label: 'Answers questions', max: 5, guidance: '', group: 'Understanding', scope: 'individual' as const },
];
const names = { a: 'Ann', b: 'Bob', c: 'Cy' };
const teams = [{ number: 1, leader: 'a', members: ['a', 'b', 'c'] }];

test('an empty individual mark lists what the groupmates have, and the shared mark when they agree', () => {
  const board = [{ group: 1, status: 'finished' as const, scores: { 0: 15, 2: 8 }, memberScores: { a: { 1: 4, 3: 3 }, b: { 1: 4, 3: 5 }, c: {} }, absent: [] }];
  const [g] = missingMarks({ rubric, teams, board, names });
  assert.equal(g.group, 1);
  assert.deepEqual(g.parts, []);
  assert.deepEqual(g.members.map((m) => [m.id, m.name, m.index, m.label, m.same]), [['c', 'Cy', 1, 'Explains the code', 4], ['c', 'Cy', 3, 'Answers questions', null]]);
  assert.deepEqual(g.members[1].mates.map((m) => [m.name, m.value]), [['Ann', 3], ['Bob', 5]]);
  assert.deepEqual(countMissing([g]), { groups: 1, students: 1, parts: 0, marks: 2, fillable: 1 });
});

test('an empty group part is reported once for the group, never copied from anyone', () => {
  const board = [{ group: 1, status: 'finished' as const, scores: { 0: 15 }, memberScores: { a: { 1: 4, 3: 3 }, b: { 1: 4, 3: 5 }, c: { 1: 1, 3: 1 } }, absent: [] }];
  const [g] = missingMarks({ rubric, teams, board, names });
  assert.deepEqual(g.parts.map((p) => [p.index, p.label, p.max]), [[2, 'Architecture', 10]]);
  assert.deepEqual(g.members, []);
});

test('absent students are never missing marks and never count as groupmates; zero is a mark', () => {
  const board = [{ group: 1, status: 'finished' as const, scores: { 0: 0, 2: 8 }, memberScores: { a: { 1: 0, 3: 3 }, b: { 1: 4 } }, absent: ['b'] }];
  const [g] = missingMarks({ rubric, teams, board, names });
  assert.deepEqual(g.members.map((m) => [m.id, m.index, m.same]), [['c', 1, 0], ['c', 3, 3]]);
});

test('an old group-level mark on an individual component counts for every member', () => {
  const board = [{ group: 1, status: 'finished' as const, scores: { 0: 1, 1: 3, 2: 8, 3: 2 }, memberScores: {}, absent: [] }];
  assert.deepEqual(missingMarks({ rubric, teams, board, names }), []);
});

test('groups with no saved discussion are listed apart; a running discussion is marked as open', () => {
  const two = [...teams, { number: 2, leader: 'z', members: ['z'] }];
  const board = [{ group: 1, status: 'live' as const, scores: {}, memberScores: {}, absent: [] }];
  const list = missingMarks({ rubric, teams: two, board, names });
  assert.deepEqual(list.map((g) => [g.group, g.state]), [[1, 'open'], [2, 'none']]);
  assert.equal(list[1].members.length + list[1].parts.length, 0);
  assert.deepEqual(countMissing(list), { groups: 1, students: 3, parts: 2, marks: 6, fillable: 0 });
});

/* ------------------------------------------------------------ two markers at once */
test('the mark a part has now is found for the whole group or for one member', () => {
  const row = { group: 1, status: 'finished' as const, scores: { 0: 15, 1: sc(2) }, memberScores: { a: { 1: sc(0) } } };
  assert.equal(markIn(row, 0, null), 15);
  assert.equal(markIn(row, 1, 'a'), 0); // zero is a mark
  assert.equal(markIn(row, 1, 'b'), null); // the group's old mark is not this member's own
  assert.equal(markIn(row, 2, null), null);
  assert.equal(markIn(null, 0, null), null);
});

test('the chosen TA filter reads as normal words', () => {
  assert.equal(scopeText('', 'All TAs'), '');
  assert.equal(scopeText('__me', 'My groups'), 'your groups');
  assert.equal(scopeText('me@example.com', 'Ann Example (you) (2)'), 'your groups');
  assert.equal(scopeText('ta@example.com', 'Bob Example (1)'), 'Bob Example’s groups');
  assert.equal(scopeText('__none', 'Unassigned'), 'the groups without a TA');
  assert.equal(scopeText('ta@example.com', ''), 'these groups');
});
