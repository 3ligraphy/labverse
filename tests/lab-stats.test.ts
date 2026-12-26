import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MemoryStore } from '../src/lib/progress/store.ts';
import { labStructure, type LabStructure } from '../src/lib/progress/core.ts';
import { box, moduleStats, separates, type StatsRaw } from '../src/lib/progress/stats.ts';

const NOW = Date.parse('2026-10-12T09:00:00Z');

/** two parts: Part 1 has q1 and q2, Part 2 has q3 */
const lab: LabStructure = {
  lab: 'lab-x', title: 'Lab X', hasSubmission: false,
  parts: [{ n: '1', title: 'Basics' }, { n: '2', title: 'Lists' }],
  tasks: [{ n: '1', title: 'Basics' }, { n: '2', title: 'Lists' }],
  exercises: [
    { id: 'q1', task: '1', part: '1', title: 'First', checks: 1 },
    { id: 'q2', task: '1', part: '1', title: 'Second', checks: 1 },
    { id: 'q3', task: '2', part: '2', title: 'Third', checks: 1 },
  ],
};

type Row = [exercise: string, passed: 0 | 1, attempts: number, first: boolean, seconds?: number];
/** raw rows from a short table: student → their questions */
const rawOf = (students: Record<string, Row[]>, tasks: Record<string, number> = {}): StatsRaw => ({
  sessions: [], subs: [], heat: [],
  members: Object.keys(students).map((k) => ({ lab: 'lab-x', student_key: k, group_name: '—', name: `Sample ${k}`, student_id: `9000${k.length}` })),
  tasks: Object.entries(tasks).map(([student_key, done]) => ({ lab: 'lab-x', student_key, done })),
  best: Object.entries(students).flatMap(([student_key, rows]) => rows.map(([exercise, passed, attempts, first_ok, seconds = 60]) => ({
    lab: 'lab-x', student_key, exercise, passed, total: 1, attempts, first_ok, seconds, last: new Date(NOW).toISOString(),
  }))),
});
const one = (raw: StatsRaw, l = lab) => moduleStats([l], raw).labs[0];

test('box: smallest, quarters and largest of a list, or nothing for an empty one', () => {
  assert.equal(box([]), null);
  assert.deepEqual(box([40]), { min: 40, q1: 40, median: 40, q3: 40, max: 40 });
  assert.deepEqual(box([50, 10, 30, 20, 40]), { min: 10, q1: 20, median: 30, q3: 40, max: 50 });
});

test('separates: high when students who do well elsewhere get it right, negative when they get it wrong', () => {
  const pairs = (flip: boolean) => Array.from({ length: 12 }, (_, i) => ({ right: flip ? i < 6 : i >= 6, rest: i / 11 }));
  assert.ok(separates(pairs(false))! > 0.8);
  assert.ok(separates(pairs(true))! < -0.8);
});

test('separates: says nothing with few answers, or when nearly everybody got the same result', () => {
  assert.equal(separates(Array.from({ length: 9 }, (_, i) => ({ right: i > 4, rest: i / 8 }))), null);
  assert.equal(separates(Array.from({ length: 20 }, (_, i) => ({ right: i > 1, rest: i / 19 }))), null, 'two wrong answers prove nothing');
  assert.equal(separates(Array.from({ length: 20 }, (_, i) => ({ right: i > 9, rest: 1 }))), null, 'everybody is equal elsewhere');
});

test('parts: who tried each part, who finished it, and where students stopped', () => {
  const l = one(rawOf({
    a: [['q1', 1, 1, true], ['q2', 1, 1, true], ['q3', 1, 1, true]],
    b: [['q1', 1, 1, true], ['q2', 1, 2, false]],
    c: [['q1', 1, 1, true]],
    d: [],
  }, { a: 2 }));
  assert.deepEqual(l.parts.map((p) => [p.n, p.title, p.questions, p.tried, p.done, p.stopped]), [
    ['1', 'Basics', 2, 3, 2, 2],
    ['2', 'Lists', 1, 1, 1, 0],
  ]);
  assert.equal(l.students, 4);
  assert.equal(l.tried, 3, 'd opened the lab and tried nothing');
});

test('a question used in no part (a lab without parts) still counts under its task number', () => {
  const flat: LabStructure = { ...lab, parts: undefined, exercises: [{ id: 'q1', task: '3.2', title: 'First', checks: 1 }] };
  assert.deepEqual(one(rawOf({ a: [['q1', 1, 1, true]] }), flat).parts.map((p) => [p.n, p.tried]), [['3', 1]]);
});

test('scores: the middle student, the quarters and ten bands', () => {
  const l = one(rawOf({
    a: [['q1', 1, 1, true], ['q2', 1, 1, true], ['q3', 1, 1, true]],
    b: [['q1', 1, 1, true]],
    c: [],
  }, { a: 2 }));
  assert.deepEqual(l.people.map((p) => p.percent).sort((x, y) => x - y), [0, 25, 100]);
  assert.equal(l.scores!.median, 25);
  assert.deepEqual([l.spread[0], l.spread[2], l.spread[9]], [1, 1, 1]);
  assert.equal(l.finished, 1);
});

test('questions: solved, first try, time to solve in quarters, gave up', () => {
  const l = one(rawOf({
    a: [['q1', 1, 1, true, 30]], b: [['q1', 1, 3, false, 90]], c: [['q1', 1, 1, true, 60]], d: [['q1', 0, 4, false, 600]],
  }));
  const q = l.exercises[0];
  assert.equal(q.label, '1·1');
  assert.deepEqual([q.tried, q.solved, q.solvedPct, q.firstTryPct, q.avgTries], [4, 3, 75, 50, 2.3]);
  assert.deepEqual([q.time!.q1, q.time!.median, q.time!.q3], [45, 60, 75]);
  assert.deepEqual([q.gaveUp, q.giveUpSec], [1, 600]);
  assert.equal(q.separates, null, 'four students are too few');
});

test('who may need help: stuck first, then far behind the class, then not started; finished students never', () => {
  const all: Row[] = [['q1', 1, 1, true], ['q2', 1, 1, true], ['q3', 1, 1, true]];
  const l = one(rawOf({
    done1: [['q1', 1, 9, false], ...all.slice(1)], done2: all, done3: all, done4: all, done5: all, done6: all,
    stuck: [['q1', 1, 1, true], ['q2', 0, 5, false]],
    verystuck: [['q1', 0, 3, false], ['q2', 0, 7, false]],
    behind: [['q1', 1, 1, true]],
    trying: [['q1', 1, 1, true], ['q2', 0, 2, false]],
    opened: [],
  }, { done1: 2 }));
  const help = l.people.filter((p) => p.help).sort((a, b) => a.help!.rank - b.help!.rank);
  assert.deepEqual(help.map((p) => [p.key, p.help!.kind]), [['verystuck', 'stuck'], ['stuck', 'stuck'], ['behind', 'behind'], ['trying', 'behind'], ['opened', 'none']]);
  assert.deepEqual((help[0].help as { on: unknown }).on, [{ label: '1·2', title: 'Second', tries: 7 }, { label: '1·1', title: 'First', tries: 3 }], 'most tries first');
  assert.equal((help[2].help as { part: string }).part, '1');
  assert.equal(l.help, 5);
});

test('far behind means under half of the class, so a long optional lab does not list everybody', () => {
  const l = one(rawOf({ a: [['q1', 1, 1, true]], b: [['q1', 1, 1, true]], c: [['q1', 1, 1, true]] }));
  assert.equal(l.scores!.median, 25);
  assert.equal(l.help, 0);
});

test('the biggest drop from one part to the next', () => {
  const p1: Row[] = [['q1', 1, 1, true]], both: Row[] = [...p1, ['q3', 1, 1, true]];
  const l = one(rawOf({ a: p1, b: p1, c: p1, d: p1, e: both }));
  assert.deepEqual(l.drop, { from: '1', to: '2', before: 5, after: 1 });
  assert.equal(one(rawOf({ a: both, b: both, c: p1 })).drop, null, 'one student is not a pattern');
});

test('the first question of a lab has no earlier Check to count from: its time is unknown, not 0', () => {
  const l = one(rawOf({ a: [['q1', 1, 1, true, 0]], b: [['q1', 1, 1, true, 0]], c: [['q1', 1, 2, false, 50]] }));
  assert.equal(l.exercises[0].time!.median, 50);
  assert.equal(one(rawOf({ a: [['q1', 1, 1, true, 0]] })).exercises[0].time, null);
});

test('totals no longer count groups or sessions nobody runs', () => {
  const s = moduleStats([lab], rawOf({ a: [['q1', 1, 1, true]] }));
  assert.equal('groups' in s, false);
  assert.deepEqual(s.totals, { students: 1, checks: 1, solved: 1, firstTryPct: 100, sessions: 0, attendancePct: 0, attendanceTaken: false });
});

test('the last Check of each question comes from the store', async () => {
  let t = NOW;
  const store = new MemoryStore(() => t);
  const s = await store.permanentSession('lab-x');
  await store.touchStudent({ studentKey: 'a', studentId: '900001', name: 'Sample One', deviceKey: 'd' });
  await store.joinSession(s.id, 'a', '—');
  await store.addAttempt({ studentKey: 'a', lab: 'lab-x', exercise: 'q1', passed: 0, total: 1, code: '', sessionId: s.id });
  t = NOW + 60_000;
  await store.addAttempt({ studentKey: 'a', lab: 'lab-x', exercise: 'q1', passed: 1, total: 1, code: '', sessionId: s.id });
  const l = moduleStats([lab], await store.statsRaw(['lab-x'])).labs[0];
  assert.equal(l.people[0].last, new Date(NOW + 60_000).toISOString());
});

test('joining again without a group keeps the group given before', async () => {
  const store = new MemoryStore(() => NOW);
  const s = await store.permanentSession('lab-x');
  await store.touchStudent({ studentKey: 'a', studentId: '900001', name: 'Sample One', deviceKey: 'd' });
  await store.joinSession(s.id, 'a', 'G4');
  await store.joinSession(s.id, 'a', '—');
  assert.equal((await store.statsRaw(['lab-x'])).members[0].group_name, 'G4');
});

test('labStructure knows the parts and which part each question belongs to', () => {
  const s = labStructure('l', 'L', '<Part n="1" title="One"><Task n="1.1" title="T"><Exercise id="a" /></Task></Part><Part n="2" title="Two"><Exercise id="b" /></Part>', (id) => ({ title: id, checks: 1 }));
  assert.deepEqual(s.parts, [{ n: '1', title: 'One' }, { n: '2', title: 'Two' }]);
  assert.deepEqual(s.exercises.map((e) => [e.id, e.task, e.part]), [['a', '1.1', '1'], ['b', '2', '2']]);
});

test('download: one row per student with every lab, all questions, and who may need help', async () => {
  const { statsSheets, statsCsv } = await import('../src/lib/progress/stats-export.ts');
  const second: LabStructure = { ...lab, lab: 'lab-y', title: 'Lab Y' };
  const raw = rawOf({ a: [['q1', 1, 1, true], ['q2', 0, 4, false]], b: [['q1', 1, 2, false]] });
  raw.members.push({ lab: 'lab-y', student_key: 'a', group_name: '—', name: 'Sample a', student_id: '90001' });
  const stats = moduleStats([lab, second], raw);
  const sheets = statsSheets(stats, { module: 'Sample module', generatedAt: new Date(NOW) });
  assert.deepEqual(sheets.map((s) => s.name), ['Labs', 'Students', 'Questions', 'May need help']);
  const cells = (name: string) => sheets.find((s) => s.name === name)!.rows.map((r) => r.map((c) => (c && typeof c === 'object' ? c.v : c)));
  const students = cells('Students');
  const head = students.findIndex((r) => r[0] === 'Name');
  assert.deepEqual(students[head], ['Name', 'Student ID', 'Lab X', 'Lab Y', 'Average', 'Labs finished']);
  assert.deepEqual(students.slice(head + 1), [['Sample a', '90001', 25, 0, 13, 0], ['Sample b', '90001', 25, '', 25, 0]], 'a lab nobody started stays empty');
  assert.equal(cells('Questions').filter((r) => r[0] === 'Lab X').length, 3);
  assert.ok(cells('May need help').some((r) => String(r[4]).includes('Stuck on 1·2 Second (4 Checks)')));

  const csv = statsCsv(stats.labs[0], 'questions').split('\r\n');
  assert.match(csv[0], /^Question,Title,Part,/);
  assert.equal(csv.length, 4);
  assert.match(statsCsv(stats.labs[0], 'students'), /Sample a,90001,25/);
});

test('CSV cells that a spreadsheet would run as a formula are kept as text', async () => {
  const { toCsv } = await import('../src/lib/progress/core.ts');
  assert.equal(toCsv([['=1+1', '@x', '-', -4, '+20 100']]), "'=1+1,'@x,-,-4,'+20 100");
});
