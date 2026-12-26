/** All modules: each module once, filtered by faculty and year. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fits, yearChoices, yearsLabel } from '../src/lib/platform/directory.ts';

const mobile = { faculty: 'ics', years: ['Year 3', 'Year 4'] };
const intro = { faculty: 'ics', years: ['Prep year'] };
const ai = { faculty: 'ics', years: [] };
const psych = { faculty: 'arts', years: [] };
const shared = { faculty: 'all', years: [] };
const open = { faculty: '', years: null };
const YEARS = ['Prep year', 'Year 1', 'Year 2', 'Year 3'];

test('faculty and year: a module for every year or every faculty is always in; one with neither set only without a filter', () => {
  assert.ok(fits(mobile, 'ics', 'year 3'));
  assert.ok(!fits(mobile, 'ics', 'Year 1'));
  assert.ok(!fits(mobile, 'arts', ''));
  assert.ok(fits(ai, 'ics', 'Year 1'));
  assert.ok(fits(shared, 'arts', 'Year 2'));
  assert.ok(fits(open, '', ''));
  assert.ok(!fits(open, 'ics', ''));
  assert.ok(!fits(open, '', 'Year 1'));
});

test('year buttons: only years with modules, and none when every year shows the same list', () => {
  assert.deepEqual(yearChoices([mobile, intro, ai], YEARS, 'ics'), ['Prep year', 'Year 1', 'Year 2', 'Year 3']);
  assert.deepEqual(yearChoices([mobile, intro], YEARS, 'ics'), ['Prep year', 'Year 3']);
  assert.deepEqual(yearChoices([psych, mobile], YEARS, 'arts'), []);
  assert.deepEqual(yearChoices([], YEARS, ''), []);
});

test('what a card says about its years', () => {
  assert.equal(yearsLabel(mobile.years), 'Year 3, Year 4');
  assert.equal(yearsLabel([]), 'Every year');
  assert.equal(yearsLabel(null), '');
});
