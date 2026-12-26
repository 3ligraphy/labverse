import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSheet, sheetCsv, sheetWorkbook } from '../src/lib/discussion/coursework.ts';
import { emptyConfig, gradeText } from '../src/lib/discussion/core.ts';
import { emptyDoc } from '../src/lib/marking/doc.ts';

const rubric = [
  { label: 'Demo', max: 20, guidance: '', group: 'Demo presentation', scope: 'group' as const },
  { label: 'Func', max: 25, guidance: '', group: 'Functionality', scope: 'individual' as const },
  { label: 'Arch', max: 25, guidance: '', group: 'Architecture', scope: 'group' as const },
];
const sc = (value: number) => ({ value, by: 't', at: '', version: '' });
const full = { uc_actors: 1, uc_logic: 1.5, uc_mapping: 5, ad_reqs: 5, ad_flow: 2.5, ui_screens: 9, ar_pattern: 2, ar_impl: 2, ar_reason: 2 };

test('combines Phase 1, Phase 2 and the demo into the coursework and module marks', () => {
  const config = { ...emptyConfig(), rubric, teams: [{ number: 3, leader: 'A1', members: ['A1', 'B2'] }] };
  const phase1 = { ...emptyDoc(), marks: { 3: { scores: full, comment: '', by: '', at: '', members: [] } } };
  const sessions = [{ group: 3, status: 'finished' as const, scores: { 0: sc(16), 2: sc(20) }, memberScores: { A1: { 1: sc(25) }, B2: { 1: sc(15) } }, absent: [] }];
  const s = buildSheet({ config, sessions, names: { A1: 'Ann' }, phase1, staff: {} });
  const a = s.students.find((r) => r.id === 'A1')!;
  assert.equal(a.phase1, 30);
  assert.equal(a.demo, 16);
  assert.equal(a.phase2, 45);
  assert.equal(a.coursework, 91);
  assert.equal(a.module, 54.6);
  assert.equal(a.grade, 'A');
  const b = s.students.find((r) => r.id === 'B2')!;
  assert.equal(b.phase2, 35);
  assert.equal(s.groups[0].coursework, 86);
  assert.ok(sheetCsv(s).includes('Ann'));
  assert.equal(sheetWorkbook(s)[1].name, 'Coursework');
});

test('absent and not-yet-discussed students', () => {
  const config = { ...emptyConfig(), rubric, teams: [{ number: 1, leader: 'X', members: ['X', 'Y'] }, { number: 2, leader: 'Z' }] };
  const sessions = [{ group: 1, status: 'finished' as const, scores: { 0: sc(10) }, absent: ['Y'] }];
  const s = buildSheet({ config, sessions, names: {}, phase1: emptyDoc(), staff: {} });
  const y = s.students.find((r) => r.id === 'Y')!;
  assert.equal(y.status, 'Absent');
  assert.equal(y.demo, 0);
  assert.equal(y.grade, '');
  const z = s.students.find((r) => r.id === 'Z')!;
  assert.equal(z.status, 'Not started');
  assert.equal(z.coursework, null);
});

test('wireless: proposal 20 + final report 28 + presentation 12 = coursework in module marks /60', async () => {
  const { withDefaults } = await import('../src/lib/discussion/core.ts');
  const { WIRELESS_RUBRIC } = await import('../src/lib/wireless/project.ts');
  const config = { ...withDefaults('wireless', null), teams: [{ number: 4, leader: 'S4' }, { number: 1, leader: 'S1' }], proposals: { 4: 8, 1: 5 } };
  assert.equal(config.rubric.length, 12);
  assert.equal(config.rubric.reduce((a, c) => a + c.max, 0), 100);
  // report components 56/70, presentation 25/30 → final project 81/100
  const marks = [4, 8, 8, 12, 8, 7, 6, 3, 5, 7, 6, 7];
  const scores = Object.fromEntries(marks.map((v, i) => [i, sc(v)]));
  const sessions = [
    { group: 4, status: 'finished' as const, scores },
    { group: 1, status: 'finished' as const, scores: Object.fromEntries(WIRELESS_RUBRIC.slice(0, 8).map((_, i) => [i, sc(5)])), absent: ['S1'] },
  ];
  const s = buildSheet({ config, sessions, names: { S4: 'Student Four' }, phase1: emptyDoc(), staff: {}, module: 'wireless' });
  assert.equal(s.distribution.total, 60);
  const a = s.students.find((r) => r.id === 'S4')!;
  assert.equal(a.phase1, 16);
  assert.equal(a.phase2, 22.4);
  assert.equal(a.demo, 10);
  assert.equal(a.coursework, 48.4);
  assert.equal(a.module, 48.4);
  assert.equal(a.discussion, 81);
  assert.equal(a.grade, 'D'); // 48.4 module marks: a D
  assert.deepEqual(a.p1Items, { proposal: 8 });
  // absent: presentation 0, the final report still counts
  const b = s.students.find((r) => r.id === 'S1')!;
  assert.equal(b.status, 'Absent');
  assert.equal(b.demo, 0);
  assert.equal(b.phase2, 16);
  assert.equal(b.phase1, 10);
  const book = sheetWorkbook(s, 'Wireless Networks');
  assert.ok(JSON.stringify(book[1]).includes('Proposal'));
  assert.ok(sheetCsv(s).startsWith('Student ID,Name,Group,TA,Discussion,Location,Proposal (/20),Final report (/28),Presentation (/12),Coursework (/60)'));
});

test('wireless defaults never replace a saved scheme, and other modules get no defaults', async () => {
  const { withDefaults } = await import('../src/lib/discussion/core.ts');
  const own = { ...emptyConfig(), rubric: [{ label: 'X', max: 10, guidance: '' }] };
  assert.equal(withDefaults('wireless', own).rubric.length, 1);
  assert.equal(withDefaults('wireless', own).aiPolicy?.cap, 0);
  assert.equal(withDefaults('mobile-development', null).rubric.length, 0);
});

/* ------------------------------------------------------------ marks nobody entered, entries that are not students */
const phase1Full = (g: number) => ({ ...emptyDoc(), marks: { [g]: { scores: full, comment: '', by: '', at: '', members: [] } } });

test('a student with an empty part has no grade: the sheet says Not complete and names the part', () => {
  const config = { ...emptyConfig(), rubric, teams: [{ number: 3, leader: '900001', members: ['900001', '900002'] }] };
  const sessions = [{ group: 3, status: 'finished' as const, scores: { 0: sc(16), 2: sc(20) }, memberScores: { '900001': { 1: sc(25) } }, absent: [] }];
  const s = buildSheet({ config, sessions, names: {}, phase1: phase1Full(3), staff: {} });
  const done = s.students.find((r) => r.id === '900001')!;
  const gap = s.students.find((r) => r.id === '900002')!;
  assert.equal(done.complete, true);
  assert.deepEqual(done.missing, []);
  assert.equal(gradeText(done), 'A');
  assert.equal(gap.complete, false);
  assert.deepEqual(gap.missing, ['Func']);
  assert.equal(gap.grade, '');
  assert.equal(gradeText(gap), 'Not complete');
  assert.ok(gap.notes.some((n) => n.includes('Func')));
  // the class average and the count of complete students leave them out
  assert.equal(s.summary.complete, 1);
  assert.equal(s.summary.average, done.coursework);
  assert.equal(s.groups[0].missing, 1);
  // the same words in Excel and in the CSV
  assert.ok(JSON.stringify(sheetWorkbook(s)).includes('Not complete'));
  const line = sheetCsv(s).split('\r\n').find((l) => l.startsWith('900002'))!;
  assert.ok(line.includes('Not complete') && line.includes('Func'));
});

test('a part nobody marked at all is empty, not zero', () => {
  const config = { ...emptyConfig(), rubric, teams: [{ number: 3, leader: '900001' }] };
  const sessions = [{ group: 3, status: 'finished' as const, scores: { 2: sc(20) }, memberScores: { '900001': { 1: sc(25) } }, absent: [] }];
  const [r] = buildSheet({ config, sessions, names: {}, phase1: phase1Full(3), staff: {} }).students;
  assert.equal(r.demo, null);
  assert.equal(r.phase2, 45);
  assert.deepEqual(r.missing, ['Demo']);
});

test('an absent student is complete with Phase 1 only, and a zero is a mark', () => {
  const config = { ...emptyConfig(), rubric, teams: [{ number: 3, leader: '900001', members: ['900001', '900002'] }] };
  const sessions = [{ group: 3, status: 'finished' as const, scores: { 0: sc(0), 2: sc(20) }, memberScores: { '900001': { 1: sc(0) } }, absent: ['900002'] }];
  const s = buildSheet({ config, sessions, names: {}, phase1: phase1Full(3), staff: {} });
  assert.deepEqual(s.students.map((r) => [r.complete, gradeText(r)]), [[true, 'C'], [true, 'F']]);
});

test('entries that are not students are left out of the sheet and listed with the reason', () => {
  const config = { ...emptyConfig(), rubric, teams: [{ number: 3, leader: '900001', members: ['0A1B2C3', '900001', 'A1B2C3D'] }] };
  const sessions = [{ group: 3, status: 'finished' as const, scores: { 0: sc(16), 2: sc(20) }, memberScores: { '900001': { 1: sc(25) } }, absent: [] }];
  const s = buildSheet({ config, sessions, names: { '900001': 'Ann', A1B2C3D: 'Fix the map screen' }, phase1: phase1Full(3), staff: {} });
  assert.deepEqual(s.students.map((r) => r.id), ['900001']);
  assert.deepEqual(s.leftOut.map((r) => [r.group, r.id]), [[3, '0A1B2C3'], [3, 'A1B2C3D']]);
  assert.equal(s.summary.students, 1);
  assert.equal(s.groups[0].members, 1);
});

test('wireless: the Excel grade waits for every component, except for absent students', async () => {
  const { withDefaults } = await import('../src/lib/discussion/core.ts');
  const { WIRELESS_RUBRIC } = await import('../src/lib/wireless/project.ts');
  const config = { ...withDefaults('wireless', null), teams: [{ number: 1, leader: '900001' }], proposals: { 1: 8 } };
  const some = Object.fromEntries(WIRELESS_RUBRIC.slice(0, 5).map((_, i) => [i, sc(4)]));
  const s = buildSheet({ config, sessions: [{ group: 1, status: 'finished' as const, scores: some }], names: {}, phase1: emptyDoc(), staff: {}, module: 'wireless' });
  assert.equal(s.students[0].grade, '');
  assert.equal(gradeText(s.students[0]), 'Not complete');
  const marks = sheetWorkbook(s, 'Wireless Networks').find((x) => x.name === 'Final marks')!;
  const formulas = JSON.stringify(marks.rows);
  assert.match(formulas, /COUNT\([A-Z]+6:[A-Z]+6\)<8/);
  assert.match(formulas, /<>\\"Absent\\"/);
});
