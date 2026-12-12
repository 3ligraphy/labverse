import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseJson } from '../src/lib/discussion/json.ts';

test('parseJson repairs what models get wrong', () => {
  assert.deepEqual(parseJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJson('{"t":"line one\nline two"}'), { t: 'line one\nline two' });
  assert.deepEqual(parseJson('{"a":[1,2,],}'), { a: [1, 2] });
  assert.deepEqual(parseJson('{"qa":[{"q":"why","a":"because'), { qa: [{ q: 'why', a: 'because' }] });
  assert.deepEqual(parseJson('Here you go: {"ok":true} thanks'), { ok: true });
  assert.equal(parseJson('no json here'), null);
});
