// Run with: node --test tests/
// Discussion question bank (TA only): validation of an imported bank, grouping by the discussion marking scheme,
// the submission check. Sample data here is made up (the real banks live only in the database).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bankFrom, bankKey, bankRole, questionsByPart, submissionState, type Bank } from '../src/lib/question-bank/core.ts';
import type { Criterion } from '../src/lib/discussion/core.ts';

const rubric: Criterion[] = [
  { label: 'App runs end to end without crashes', max: 7.5, guidance: '', group: 'Demo presentation', scope: 'group' },
  { label: 'Explains own screens and navigation', max: 7.5, guidance: '', group: 'Application functionality (individual)', scope: 'individual' },
  { label: 'Names the pattern and justifies it', max: 7.5, guidance: '', group: 'Architecture design (group)', scope: 'group' },
];
const q = (over: Record<string, unknown> = {}) => ({ component: 0, label: '', for: 'group', question: '  Open the app and add a task.  ', answer: 'It saves and shows it.', explain: 'Checks the main journey.', deduct: 'Crash: 0. Freeze: −3.', ...over });
const raw = (over: Record<string, unknown> = {}) => ({
  group: 12, title: 'Sample app', summary: 'A sample summary.', features: ['Add tasks'], stack: ['Expo'], architecture: 'MVVM',
  pros: ['Clean'], cons: ['No tests'], checks: { report: 'found', code: 'found', repo: 'public' }, questions: [q()], ...over,
});

test('a valid bank passes, trimmed, with its key per module and group', () => {
  const r = bankFrom(raw(), rubric.length);
  assert.ok(r.ok, r.ok ? '' : r.error);
  assert.equal(r.value.questions[0].question, 'Open the app and add a task.');
  assert.equal(bankKey('mobile-development', 12), 'bank:v1:mobile-development:12');
});

test('an import with a missing answer, a component outside the scheme or too many questions is refused', () => {
  const missing = bankFrom(raw({ questions: [q({ answer: '' })] }), rubric.length);
  assert.ok(!missing.ok && /answer/.test(missing.error));
  const outside = bankFrom(raw({ questions: [q({ component: 99 })] }), rubric.length);
  assert.ok(!outside.ok && /component/.test(outside.error));
  const many = bankFrom(raw({ questions: Array.from({ length: 81 }, () => q()) }), rubric.length);
  assert.ok(!many.ok && /80/.test(many.error));
  const noGroup = bankFrom(raw({ group: 0 }), rubric.length);
  assert.ok(!noGroup.ok);
});

test('a question with a label but a stale component is kept and shown under Other', () => {
  const r = bankFrom(raw({ questions: [q(), q({ component: 99, label: 'An old part' }), q({ component: 2 })] }), rubric.length);
  assert.ok(r.ok, r.ok ? '' : r.error);
  const parts = questionsByPart(rubric, r.value as Bank);
  assert.deepEqual(parts.map((p) => p.part), ['Demo presentation', 'Architecture design (group)', 'Other']);
  assert.equal(parts[0].components[0].max, 7.5);
  assert.equal(parts[2].components[0].label, 'An old part');
});

test('the submission check and the TA-only gate', () => {
  assert.equal(submissionState([]), 'missing');
  assert.equal(submissionState([{ size: 2048 }]), 'present');
  assert.equal(bankRole(null), null);
  assert.equal(bankRole('ta'), 'ta');
});
