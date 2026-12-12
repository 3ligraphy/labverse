import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSheet, sheetCsv, sheetWorkbook } from '../src/lib/discussion/coursework.ts';
import { emptyConfig } from '../src/lib/discussion/core.ts';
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
