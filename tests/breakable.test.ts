import { test } from 'node:test';
import assert from 'node:assert/strict';
import { breakable } from '../src/lib/lab/breakable.ts';

test('a long name may break after a slash or a dot, never inside a word', () => {
  assert.equal(breakable('features/cart/CartItem.tsx'), 'features/<wbr>cart/<wbr>CartItem.<wbr>tsx');
  assert.equal(breakable('Haptics.NotificationFeedbackType.Success'), 'Haptics.<wbr>NotificationFeedbackType.<wbr>Success');
  assert.equal(breakable('https://github.com/you'), 'https://<wbr>github.<wbr>com/<wbr>you');
  assert.equal(breakable('C:\\Users\\you'), 'C:\\<wbr>Users\\<wbr>you');
});

test('ordinary words, numbers and marks stay as they are, and nothing becomes markup', () => {
  for (const same of ['Terminal — install the navigators', '--message …', 'expo 52.0.1', 'and / or', 'src/']) assert.equal(breakable(same), same);
  assert.equal(breakable('Git & <b>GitHub</b>'), 'Git &#38; &#60;b&#62;GitHub&#60;/<wbr>b&#62;');
});
