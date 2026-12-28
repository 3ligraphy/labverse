import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { basket } from '../src/ide/core/basket.ts';
import { sendable } from '../src/ide/core/sendable.ts';

const withTime = (body: (go: (ms: number) => void) => void) => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try { body((ms) => mock.timers.tick(ms)); } finally { mock.timers.reset(); }
};

test('things that arrive one after the other are handed over together', () => withTime((go) => {
  const got: number[][] = [];
  const b = basket<number>((all) => got.push(all), 300, 2000);
  for (let i = 0; i < 100; i++) { b.add(i); go(5); }
  assert.equal(got.length, 0);
  go(300);
  assert.equal(got.length, 1);
  assert.equal(got[0].length, 100);
  go(5000);
  assert.equal(got.length, 1, 'nothing new, nothing handed over');
}));

test('a stream that never pauses is still handed over every two seconds', () => withTime((go) => {
  const got: number[][] = [];
  const b = basket<number>((all) => got.push(all), 300, 2000);
  for (let i = 0; i < 60; i++) { b.add(i); go(100); } // six seconds long, never 300 ms quiet
  go(300);
  assert.ok(got.length >= 3 && got.length <= 4, `${got.length} hand-overs`);
  assert.deepEqual(got.flat(), Array.from({ length: 60 }, (_, i) => i), 'all of them, once, in order');
}));

test('flush hands over at once, and an empty basket hands over nothing', () => withTime((go) => {
  const got: string[][] = [];
  const b = basket<string>((all) => got.push(all));
  b.flush();
  assert.equal(got.length, 0);
  b.add('a');
  b.flush();
  assert.deepEqual(got, [['a']]);
  go(5000);
  assert.deepEqual(got, [['a']], 'not a second time');
}));

// what the TypeScript compiler answers for a package whose types it can see but not reach
const answer = () => ({
  start: 7, length: 12, code: 2307, category: 1, file: { fileName: 'file:///App.tsx' },
  messageText: {
    messageText: "Cannot find module 'x' or its corresponding type declarations.", category: 1, code: 2307,
    next: [{ messageText: "There are types at '…', but this result could not be resolved.", category: 3, code: 6278, repopulateInfo: () => ({ moduleReference: 'x' }) }],
  },
  relatedInformation: [{ code: 1, category: 3, messageText: { messageText: 'here', category: 3, code: 1, repopulateInfo: () => true } }],
});

test('an answer of the type checker with a function in it cannot leave a worker as it is', () => {
  assert.throws(() => structuredClone(answer()), /could not be cloned/);
});

test('sendable keeps every word of the answer and drops only the functions', () => {
  const [d] = structuredClone(sendable([answer()]));
  assert.equal(d.code, 2307);
  assert.equal(d.start, 7);
  assert.deepEqual(d.file, { fileName: 'file:///App.tsx' });
  const text = d.messageText as ReturnType<typeof answer>['messageText'];
  assert.match(text.messageText, /Cannot find module/);
  assert.equal(text.next[0].code, 6278);
  assert.match(text.next[0].messageText, /There are types at/);
  assert.equal('repopulateInfo' in text.next[0], false);
  assert.equal((d.relatedInformation[0].messageText as { messageText: string }).messageText, 'here');
});

test('an ordinary answer stays as it is', () => {
  const plain = { start: 0, length: 3, code: 1005, category: 1, file: undefined, messageText: "';' expected." };
  assert.deepEqual(sendable([plain]), [plain]);
  assert.deepEqual(sendable([]), []);
});
