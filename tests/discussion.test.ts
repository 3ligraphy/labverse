import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addSeries, addSlot, assign, CHANGE_WINDOW_MS, DiscussionError, emptyConfig, mergeTeams, parseTeams, release, removeTeam, reserve, rubricFrom,
} from '../src/lib/discussion/core.ts';

const start = '2030-01-01T12:00:00.000Z';
const at = Date.parse(start);
const inWindow = at - CHANGE_WINDOW_MS + 60_000;
const config = () => ({
  ...addSlot(addSlot(emptyConfig(), start, 15, 'first', 0), start, 20, 'parallel', 0),
  teams: [{ number: 1, leader: 'LEADER-1' }, { number: 2, leader: 'LEADER-2' }],
});
const groupOf = (c: ReturnType<typeof config>, id: string) => c.slots.find((s) => s.id === id)?.group;

test('a retry by the same leader is idempotent and a competing group cannot claim the slot', () => {
  const saved = reserve(config(), 1, 'LEADER-1', 'first', 0);
  assert.equal(reserve(saved, 1, 'LEADER-1', 'first', 0), saved);
  assert.throws(() => reserve(saved, 2, 'LEADER-2', 'first', 0), { status: 409 });
  assert.equal(groupOf(reserve(saved, 2, 'LEADER-2', 'parallel', 0), 'parallel'), 2);
});

test('a leader can move their booking outside the change window but not within it', () => {
  const saved = reserve(config(), 1, 'LEADER-1', 'first', 0);
  const moved = reserve(saved, 1, 'LEADER-1', 'parallel', 0);
  assert.equal(groupOf(moved, 'first'), undefined);
  assert.equal(groupOf(moved, 'parallel'), 1);
  assert.equal(moved.revision, saved.revision + 1);
  assert.throws(() => reserve(saved, 1, 'LEADER-1', 'parallel', inWindow), { status: 409 });
});

test('booking requires the registered leader and an upcoming slot', () => {
  assert.throws(() => reserve(config(), 1, 'LEADER-2', 'first', 0), { status: 403 });
  assert.throws(() => reserve(config(), 1, 'LEADER-1', 'first', at), { status: 409 });
  assert.throws(() => addSlot(emptyConfig(), start, 0, 'invalid', 0), DiscussionError);
});

test('release frees the slot outside the window only, for the right leader', () => {
  const saved = reserve(config(), 1, 'LEADER-1', 'first', 0);
  assert.equal(groupOf(release(saved, 1, 'LEADER-1', 'first', 0), 'first'), undefined);
  assert.throws(() => release(saved, 1, 'LEADER-1', 'first', inWindow), { status: 409 });
  assert.throws(() => release(saved, 1, 'LEADER-2', 'first', 0), { status: 403 });
});

test('staff assign places, moves and clears groups', () => {
  const placed = assign(config(), 'first', 1);
  assert.equal(groupOf(placed, 'first'), 1);
  const moved = assign(placed, 'parallel', 1);
  assert.equal(groupOf(moved, 'first'), undefined);
  assert.equal(groupOf(moved, 'parallel'), 1);
  assert.throws(() => assign(moved, 'parallel', 2), { status: 409 });
  assert.equal(groupOf(assign(moved, 'parallel', null), 'parallel'), undefined);
  assert.throws(() => assign(moved, 'missing', 1), { status: 404 });
  assert.throws(() => assign(moved, 'first', 99), { status: 404 });
});

test('addSeries spaces slots by minutes plus gap and validates input', () => {
  let n = 0;
  const id = () => `s${n++}`;
  const series = addSeries(emptyConfig(), start, 3, 15, 5, id, 0);
  assert.deepEqual(series.slots.map((s) => Date.parse(s.start) - at), [0, 20, 40].map((m) => m * 60_000));
  assert.throws(() => addSeries(emptyConfig(), start, 0, 15, 5, id, 0), DiscussionError);
  assert.throws(() => addSeries(emptyConfig(), start, 61, 15, 5, id, 0), DiscussionError);
  assert.throws(() => addSeries(emptyConfig(), start, 2, 15, -1, id, 0), DiscussionError);
});

test('parseTeams accepts common separators, skips headers and reports bad lines', () => {
  const { rows, errors } = parseTeams('Group,Leader\n# note\n1, 23A0101\nG2\t23A0144\n3;x-1\nbad line\n');
  assert.deepEqual(rows, [{ number: 1, leader: '23A0101' }, { number: 2, leader: '23A0144' }, { number: 3, leader: 'X-1' }]);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^Line 6/);
});

test('mergeTeams updates and adds sorted; removeTeam refuses a booked group', () => {
  const merged = mergeTeams(config(), [{ number: 3, leader: 'NEW-3' }, { number: 1, leader: 'NEW-1' }]);
  assert.deepEqual(merged.teams.map((t) => [t.number, t.leader]), [[1, 'NEW-1'], [2, 'LEADER-2'], [3, 'NEW-3']]);
  const booked = reserve(config(), 1, 'LEADER-1', 'first', 0);
  assert.throws(() => removeTeam(booked, 1), { status: 409 });
  assert.deepEqual(removeTeam(booked, 2).teams.map((t) => t.number), [1]);
});

test('the rubric importer accepts fractional component maxima and rejects invalid weights', () => {
  assert.deepEqual(rubricFrom([{ label: ' Testing ', max: 2.5 }]), [{ label: 'Testing', max: 2.5, guidance: '' }]);
  for (const max of [0, -1, null, '10', Number.NaN]) {
    assert.throws(() => rubricFrom([{ label: 'Testing', max }]), DiscussionError);
  }
});

test('auto-mark drafts only empty components: AI first, then the TA pattern, then the class', async () => {
  const { draftMarks } = await import('../src/lib/discussion/core.ts');
  const rubric = [{ label: 'A', max: 10, guidance: '' }, { label: 'B', max: 5, guidance: '' }, { label: 'C', max: 5, guidance: '' }, { label: 'D', max: 5, guidance: '' }];
  const peers = [{ 1: 3 }, { 1: 4 }, { 1: 5 }];
  const cls = [{ 2: 2 }, { 2: 2.5 }, { 2: 3 }, { 1: 1 }];
  const out = draftMarks(rubric, { 3: { value: 1 } }, new Map([[0, 7.1], [1, null]]), peers, cls, 'Mona');
  assert.equal(out.get(0)?.value, 7);
  assert.equal(out.get(0)?.source, 'ai');
  assert.equal(out.get(1)?.source, 'ta');
  assert.equal(out.get(1)?.value, 4);
  assert.equal(out.get(2)?.source, 'class');
  assert.equal(out.has(3), false, 'a saved mark is never replaced');
});

test('delays push later groups back until a gap absorbs them', async () => {
  const { projectStarts } = await import('../src/lib/discussion/core.ts');
  const at = (m: number) => new Date(Date.UTC(2030, 0, 1, 10, m)).toISOString();
  const slots = [{ id: 'a', start: at(0), minutes: 15, group: 1 }, { id: 'b', start: at(20), minutes: 15, group: 2 }, { id: 'c', start: at(60), minutes: 15, group: 3 }];
  const state = new Map([[1, { startedAt: at(10), plannedMinutes: 15 }]]);
  const p = projectStarts(slots, state, Date.parse(at(12)));
  assert.equal(p.get(1)?.actual, Date.parse(at(10)));
  assert.equal(p.get(2)?.expected, Date.parse(at(25)), 'group 2 waits for group 1 to end');
  assert.equal(p.get(3)?.expected, Date.parse(at(60)), 'the gap absorbs the delay');
});

test('overWords(): minutes over the plan; hours over means nobody pressed Finish, not a long talk', async () => {
  const { overWords } = await import('../src/lib/discussion/core.ts');
  assert.equal(overWords(-4), '');
  assert.equal(overWords(0), '');
  assert.equal(overWords(9), '9 min over');
  assert.equal(overWords(120), '120 min over');
  assert.equal(overWords(121), 'Finish pressed 2 h later');
  assert.equal(overWords(641), 'Finish pressed 11 h later');
});

test('startWords(): minutes on the booked day, the day itself when it was another one (Cairo time)', async () => {
  const { startWords } = await import('../src/lib/discussion/core.ts');
  const booked = '2026-12-12T07:00:00.000Z';
  assert.equal(startWords(booked, '2026-12-12T07:01:00.000Z'), 'on time');
  assert.equal(startWords(booked, '2026-12-12T07:25:00.000Z'), '25 min late');
  assert.equal(startWords(booked, '2026-12-12T06:50:00.000Z'), '10 min early');
  assert.equal(startWords(booked, '2026-12-13T10:20:00.000Z'), 'on another day than booked');
  // 23:30 and 00:10 in Cairo are two days, though the same day in UTC
  assert.equal(startWords('2026-12-12T21:30:00.000Z', '2026-12-12T22:10:00.000Z'), 'on another day than booked');
});

test('voice metrics count words, pauses, long silences, fillers and recognition certainty per clip', async () => {
  const { voiceMetrics, countFillers } = await import('../src/lib/discussion/core.ts');
  assert.equal(countFillers('يعني احنا امم عملنا الـ state, uh, you know, like Redux'), 5);
  const m = voiceMetrics([
    { start: 0, end: 4, avg_logprob: -0.2, no_speech_prob: 0.01 },
    { start: 5.5, end: 9, avg_logprob: -0.4, no_speech_prob: 0.02 },
    { start: 13, end: 15, avg_logprob: -1, no_speech_prob: 0.9 },
  ], 'يعني احنا عملنا login screen و um Redux', 15);
  assert.equal(m.duration, 15);
  assert.equal(m.words, 8);
  assert.equal(m.rate, 32);
  assert.equal(m.pauses, 2);
  assert.equal(m.pauseSeconds, 5.5);
  assert.equal(m.longSilences, 1);
  assert.equal(m.fillers, 2);
  assert.equal(m.noSpeech, 0.21);
  assert.ok(m.logprob! < -0.3 && m.logprob! > -0.6);
});

test('voiceSummary aggregates answer clips only and tolerates sessions without voice data', async () => {
  const { voiceSummary, clarityOf } = await import('../src/lib/discussion/core.ts');
  const v = (duration: number, words: number, pauses: number, fillers: number, logprob: number | null) =>
    ({ duration, words, rate: 0, pauses, pauseSeconds: pauses * 2, longSilences: 0, logprob, noSpeech: 0, fillers });
  assert.equal(voiceSummary([]), null);
  assert.equal(voiceSummary([{ id: 'old', at: '' } as never]), null);
  const s = voiceSummary([
    { voice: v(30, 60, 2, 3, -0.2) }, { kind: 'a', voice: v(30, 40, 1, 1, -0.6) },
    { kind: 'q', voice: v(60, 500, 9, 9, -0.1) },
  ])!;
  assert.equal(s.clips, 2);
  assert.equal(s.duration, 60);
  assert.equal(s.words, 100);
  assert.equal(s.rate, 100);
  assert.equal(s.pauses, 3);
  assert.equal(s.fillers, 4);
  assert.equal(s.fillersPerMin, 4);
  assert.equal(s.logprob, -0.4);
  assert.equal(s.clarity, clarityOf(-0.4));
  assert.equal(clarityOf(0), 100);
  assert.equal(clarityOf(-2), 0);
  assert.equal(clarityOf(null), null);
});

test('report timing compares booked, started and ended times', async () => {
  const { reportTiming } = await import('../src/lib/discussion/core.ts');
  const t = reportTiming({ startedAt: '2030-01-01T12:07:00.000Z', endedAt: '2030-01-01T12:29:00.000Z', plannedMinutes: 15, lateReason: 'overrun' }, { start });
  assert.deepEqual([t.delayMinutes, t.actualMinutes, t.overrunMinutes, t.lateReason], [7, 22, 7, 'Previous discussion ran over']);
  const open = reportTiming({ startedAt: start }, null);
  assert.deepEqual([open.booked, open.delayMinutes, open.actualMinutes, open.overrunMinutes], [null, null, null, null]);
});

test('sentiment from the assistant is clamped and cleaned', async () => {
  const { sentimentFrom } = await import('../src/lib/discussion/core.ts');
  assert.equal(sentimentFrom(null), undefined);
  const s = sentimentFrom({ confidence: 140, clarity: -3, engagement: 'high', tone: ' Hesitant ', stress: ['long pause', 4, ''], evidence: ['يعني مش متأكد'], notes: 'ok' })!;
  assert.deepEqual(s, { confidence: 100, clarity: 0, engagement: null, tone: 'hesitant', stress: ['long pause'], evidence: ['يعني مش متأكد'], notes: 'ok' });
});

test('any member of a group may book or cancel for it', async () => {
  const { reserve, release } = await import('../src/lib/discussion/core.ts');
  const start = new Date(Date.now() + 864e5).toISOString();
  const config = { rubric: [], source: '', revision: 0, rubricRevision: 0, teams: [{ number: 4, leader: 'L1', members: ['L1', 'M2'] }], slots: [{ id: 's', start, minutes: 30 }] };
  const booked = reserve(config, 4, 'M2', 's');
  assert.equal(booked.slots[0].group, 4);
  assert.equal(release(booked, 4, 'M2', 's').slots[0].group, undefined);
  assert.throws(() => reserve(config, 4, 'X9', 's'));
});

test('one booking per group: a teammate cannot rebook or cancel it', async () => {
  const { reserve, release } = await import('../src/lib/discussion/core.ts');
  const at = (h: number) => new Date(Date.now() + h * 36e5).toISOString();
  const config = { rubric: [], source: '', revision: 0, rubricRevision: 0, teams: [{ number: 4, leader: 'L1', members: ['L1', 'M2'] }], slots: [{ id: 'a', start: at(24), minutes: 30 }, { id: 'b', start: at(25), minutes: 30 }] };
  const booked = reserve(config, 4, 'L1', 'a');
  assert.equal(booked.slots[0].by, 'L1');
  assert.throws(() => reserve(booked, 4, 'M2', 'b'), /already has a booking/);
  assert.throws(() => release(booked, 4, 'M2', 'a'), /Only they can cancel/);
  assert.equal(reserve(booked, 4, 'L1', 'b').slots[1].group, 4, 'the booker can still move it');
});

test('extra hidden days are added when groups outnumber slots, and publish on a chosen date', async () => {
  const { ensureCapacity, setDayDate, cairoTime, cairoDay } = await import('../src/lib/discussion/core.ts');
  const day = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10);
  let n = 0;
  const config = { rubric: [], source: '', revision: 0, rubricRevision: 0, teams: [1, 2, 3, 4, 5].map((number) => ({ number, leader: 'L' + number })),
    slots: [{ id: 'x', start: cairoTime(day, '09:00'), minutes: 30 }, { id: 'y', start: cairoTime(day, '09:30'), minutes: 30 }] };
  const more = ensureCapacity(config, () => 'n' + n++);
  assert.equal(more.slots.length, 6);
  assert.ok(more.slots.slice(2).every((s) => s.draft));
  const draftDay = cairoDay(more.slots[2].start);
  const target = new Date(Date.now() + 20 * 864e5).toISOString().slice(0, 10);
  const published = setDayDate(more, draftDay, target);
  const moved = published.slots.filter((s) => cairoDay(s.start) === target);
  assert.equal(moved.length, 2);
  assert.ok(moved.every((s) => !s.draft));
  assert.equal(new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit' }).format(new Date(moved[0].start)), '09:00');
});

test('AI usage: deduction steps above the threshold, capped, and the final total never goes below zero', async () => {
  const { aiDeduction, finalTotal, policyOf, aiPolicyFrom, DEFAULT_AI_POLICY } = await import('../src/lib/discussion/core.ts');
  const p = policyOf({});
  assert.deepEqual(p, DEFAULT_AI_POLICY);
  assert.equal(aiDeduction(30, p), 0);
  assert.equal(aiDeduction(40, p), 0);
  assert.equal(aiDeduction(41, p), 1);
  assert.equal(aiDeduction(50, p), 1);
  assert.equal(aiDeduction(51, p), 2);
  assert.equal(aiDeduction(57, p), 2);
  assert.equal(aiDeduction(90, p), 5);
  assert.equal(aiDeduction(100, p), 5);
  assert.equal(aiDeduction(undefined, p), 0);
  assert.equal(aiDeduction(55, { threshold: 30, step: 5, perStep: 0.5, cap: 10 }), 2.5);
  assert.deepEqual(policyOf({ aiPolicy: { threshold: 200, step: 5, perStep: 2, cap: 4 } }), { threshold: 40, step: 5, perStep: 2, cap: 4, explain: 2 });
  assert.throws(() => aiPolicyFrom({ threshold: 40, step: 0, perStep: 1, cap: 5 }), DiscussionError);
  const rubric = [{ label: 'Demo', max: 5, guidance: '' }, { label: 'App', max: 5, guidance: '' }, { label: 'Arch', max: 5, guidance: '' }, { label: 'AI', max: 5, guidance: '' }];
  const scores = { 0: { value: 4 }, 1: { value: 4.5 }, 2: { value: 3 }, 3: { value: 4 } };
  assert.deepEqual(finalTotal(scores, rubric, null, p), { raw: 15.5, aiDeduction: 0, explainDeduction: 0, total: 15.5 });
  assert.deepEqual(finalTotal(scores, rubric, { aiShare: { value: 57, by: 'x', at: '', source: 'ta' }, explainPenalty: true }, p), { raw: 15.5, aiDeduction: 2, explainDeduction: 2, total: 11.5 });
  assert.equal(finalTotal({ 0: { value: 1 } }, rubric, { aiShare: { value: 95, by: 'x', at: '', source: 'ai' }, explainPenalty: true }, p).total, 0);
});

test('rubric categories group sub-components in order and a scored rubric keeps its components', async () => {
  const { groupsOf, rubricChangeAllowed, rubricFrom: from } = await import('../src/lib/discussion/core.ts');
  const rubric = from([
    { group: 'Demo', label: 'Runs', max: 1.5, guidance: '' }, { group: 'Demo', label: 'Screens', max: 1, guidance: '' },
    { label: 'Loose', max: 2, guidance: '' }, { group: 'Arch', label: 'Pattern', max: 1.5, guidance: '' }, { group: 'Demo', label: 'Late', max: 0.5, guidance: '' },
  ]);
  assert.equal(rubric[0].group, 'Demo');
  assert.equal(rubric[2].group, undefined);
  assert.deepEqual(groupsOf(rubric), [
    { name: 'Demo', indices: [0, 1, 4], max: 3 }, { name: 'Loose', indices: [2], max: 2 }, { name: 'Arch', indices: [3], max: 1.5 },
  ]);
  const replaced = [{ label: 'New', max: 5, guidance: '' }];
  assert.equal(rubricChangeAllowed(rubric, replaced, false), true);
  assert.equal(rubricChangeAllowed(rubric, replaced, true), false);
  const regrouped = rubric.map((c) => ({ ...c, group: 'X', guidance: 'g' }));
  assert.equal(rubricChangeAllowed(rubric, [...regrouped, { label: 'Extra', max: 1, guidance: '' }], true), true);
});

test('whisper hallucinations on silence are dropped from transcripts', async () => {
  const { cleanTranscript } = await import('../src/lib/discussion/server.ts').catch(() => ({ cleanTranscript: null }));
  if (!cleanTranscript) return; // server module needs astro:env at runtime
  assert.equal(cleanTranscript([{ text: 'احنا استخدمنا Redux', avg_logprob: -0.3 }, { text: 'اشتركوا في القناة', avg_logprob: -0.4 }], ''), 'احنا استخدمنا Redux');
});

test('criterion scope defaults from the label or category and survives rubricFrom', async () => {
  const { scopeOf, rubricFrom: from } = await import('../src/lib/discussion/core.ts');
  assert.equal(scopeOf({ label: 'Walkthrough', group: 'B Application functionality (individual)' }), 'individual');
  assert.equal(scopeOf({ label: 'Architecture', group: 'C Architecture design (group)' }), 'group');
  assert.equal(scopeOf({ label: 'Demo' }), 'group');
  assert.equal(scopeOf({ label: 'Individual answers', scope: 'group' }), 'group');
  assert.deepEqual(from([{ label: 'A', max: 2, scope: 'individual' }, { label: 'B', max: 1, scope: 'bogus' }]),
    [{ label: 'A', max: 2, guidance: '', scope: 'individual' }, { label: 'B', max: 1, guidance: '' }]);
});

test('member totals add group marks to the member’s own individual marks, minus deductions', async () => {
  const { memberTotal, groupAverage, DEFAULT_AI_POLICY } = await import('../src/lib/discussion/core.ts');
  const rubric = [{ label: 'Demo', max: 5, guidance: '', scope: 'group' as const }, { label: 'Own code', max: 10, guidance: '', scope: 'individual' as const }];
  const sc = (value: number) => ({ value, by: 'TA', at: '', version: 'v' });
  const session = {
    scores: { 0: sc(4) }, aiShare: { value: 55, by: 'TA', at: '', source: 'ta' as const },
    memberScores: { S1: { 1: sc(9) }, S2: { 1: sc(6) } }, memberAi: { S2: { explainPenalty: true } }, absent: ['S3'],
  };
  const s1 = memberTotal(session, rubric, DEFAULT_AI_POLICY, 'S1');
  assert.deepEqual([s1.raw, s1.aiDeduction, s1.explainDeduction, s1.total], [13, 2, 0, 11]);
  const s2 = memberTotal(session, rubric, DEFAULT_AI_POLICY, 'S2');
  assert.deepEqual([s2.raw, s2.deductions, s2.total], [10, 4, 6]);
  const s3 = memberTotal(session, rubric, DEFAULT_AI_POLICY, 'S3');
  assert.deepEqual([s3.total, s3.absent], [0, true]);
  assert.equal(groupAverage([s1, s2, s3]), 8.5);
  assert.equal(groupAverage([s3]), null);
  // a group-level mark saved on an individual component before scopes is the fallback
  assert.equal(memberTotal({ scores: { 0: sc(4), 1: sc(5) } }, rubric, DEFAULT_AI_POLICY, 'S9').raw, 9);
  // the group explain flag applies unless the member has their own
  assert.equal(memberTotal({ ...session, explainPenalty: true, memberAi: { S1: { explainPenalty: false } } }, rubric, DEFAULT_AI_POLICY, 'S1').explainDeduction, 0);
  assert.equal(memberTotal({ ...session, explainPenalty: true, memberAi: {} }, rubric, DEFAULT_AI_POLICY, 'S1').explainDeduction, 2);
});

test('a group can book the extra day before its date is set, and the booking follows the date', async () => {
  const { reserve, setDayDate, cairoTime, cairoDay } = await import('../src/lib/discussion/core.ts');
  const day = new Date(Date.now() + 6 * 864e5).toISOString().slice(0, 10);
  const config = { rubric: [], source: '', revision: 0, rubricRevision: 0, teams: [{ number: 5, leader: 'A1' }], slots: [{ id: 'd', start: cairoTime(day, '10:00'), minutes: 30, draft: true }] };
  const booked = reserve(config, 5, 'A1', 'd');
  assert.equal(booked.slots[0].group, 5);
  const target = new Date(Date.now() + 15 * 864e5).toISOString().slice(0, 10);
  const dated = setDayDate(booked, day, target);
  assert.equal(dated.slots[0].group, 5);
  assert.equal(dated.slots[0].draft, undefined);
  assert.equal(cairoDay(dated.slots[0].start), target);
});

test('rescaleRubric re-weights categories exactly and scales marks with them', async () => {
  const { rescaleRubric, rescaleScore } = await import('../src/lib/discussion/core.ts');
  const rubric = [
    { label: 'a', max: 7.5, guidance: '', group: 'Demo presentation' }, { label: 'b', max: 17.5, guidance: '', group: 'Demo presentation' },
    { label: 'c', max: 10, guidance: '', group: 'Functionality' }, { label: 'd', max: 15, guidance: '', group: 'Functionality' },
    { label: 'e', max: 25, guidance: '', group: 'Architecture' }, { label: 'f', max: 25, guidance: '', group: 'AI' },
  ];
  const { rubric: out, factors } = rescaleRubric(rubric, { 'Demo presentation': 20, Functionality: 50 / 3, Architecture: 50 / 3, AI: 50 / 3 });
  const sum = (g: string) => out.filter((c) => c.group === g).reduce((a, c) => a + c.max, 0);
  assert.equal(sum('Demo presentation'), 20);
  assert.ok(Math.abs(out.reduce((a, c) => a + c.max, 0) - 70) < 0.02);
  assert.equal(rescaleScore(7.5, factors[0], out[0].max), out[0].max);
  assert.equal(out[0].label, 'a');
});

test('setLocation stores a room per Cairo day and locationOf reads it', async () => {
  const { setLocation, locationOf } = await import('../src/lib/discussion/core.ts');
  const c = config();
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(start));
  const next = setLocation(c, day, '  H - Lab 6  (H-012) ');
  assert.equal(locationOf(next, start), 'H - Lab 6 (H-012)');
  assert.equal(locationOf(setLocation(next, day, ''), start), '');
  assert.throws(() => setLocation(c, '2031-05-05', 'x'), DiscussionError);
});

test('a second TA can join a discussion, never the same person twice', async () => {
  const { assignTa, tasOf } = await import('../src/lib/discussion/core.ts');
  const roster = new Set(['a@x.edu', 'b@x.edu']);
  const one = assignTa(config(), [1], 'a@x.edu', roster);
  const two = assignTa(one, [1], 'b@x.edu', roster, 2);
  assert.deepEqual(tasOf(two.teams.find((t) => t.number === 1)), ['a@x.edu', 'b@x.edu']);
  assert.throws(() => assignTa(one, [1], 'a@x.edu', roster, 2), DiscussionError);
  assert.deepEqual(tasOf(assignTa(two, [1], '', roster, 2).teams.find((t) => t.number === 1)), ['a@x.edu']);
});

/* ------------------------------------------------ live transcript (two microphones) */
import { appendAnswer, mergeLive, type LiveEntry } from '../src/lib/discussion/core.ts';
const clip = (id: string, source: 'ta' | 'student', start: number, end: number, text: string, clarity: number | null): LiveEntry =>
  ({ clip: id, index: 0, source, start, end, text, clarity, words: text.split(/\s+/).filter(Boolean).length, used: false });

test('appendAnswer starts a new line after a question and continues an answer', () => {
  assert.equal(appendAnswer('Q: what is redux?', 'a state library'), 'Q: what is redux?\na state library');
  assert.equal(appendAnswer('Q: x\nwe used', 'redux'), 'Q: x\nwe used redux');
  assert.equal(appendAnswer('', '  hi '), 'hi');
});

test('mergeLive keeps the better of two overlapping clips from the two laptops', () => {
  let r = mergeLive('Q: state?', [], clip('a', 'ta', 0, 20000, 'we used redux for the state', 50));
  assert.equal(r.answer, 'Q: state?\nwe used redux for the state');
  // the students' laptop heard the same moment more clearly: its text replaces the TA's
  r = mergeLive(r.answer, r.live, clip('b', 'student', 1000, 21000, 'we used Redux for the state and AsyncStorage for the data', 85));
  assert.equal(r.used, true);
  assert.equal(r.answer, 'Q: state?\nwe used Redux for the state and AsyncStorage for the data');
  assert.deepEqual(r.live.map((e) => [e.clip, e.used]), [['a', false], ['b', true]]);
  // a worse clip of the next moment is kept aside
  r = mergeLive(r.answer, r.live, clip('c', 'ta', 21000, 41000, 'then the map screen with permissions', 75));
  r = mergeLive(r.answer, r.live, clip('d', 'student', 22000, 42000, 'then the map', 40));
  assert.equal(r.used, false);
  assert.match(r.answer, /AsyncStorage for the data then the map screen with permissions$/);
});

test('mergeLive appends clips that do not overlap and never touches text the marker edited', () => {
  let r = mergeLive('', [], clip('a', 'ta', 0, 20000, 'first part', 60));
  r = mergeLive(r.answer, r.live, clip('b', 'ta', 20000, 40000, 'second part', 60));
  assert.equal(r.answer, 'first part second part');
  const edited = 'the marker rewrote this';
  const out = mergeLive(edited, r.live, clip('c', 'student', 0, 20000, 'first part but clearer', 95));
  assert.equal(out.answer, edited);
  assert.equal(out.used, false);
});

/* ------------------------------------------------ transcripts per student */
import { separateByStudent, partOf } from '../src/lib/discussion/core.ts';

test('mergeLive never compares clips of different students', () => {
  let r = mergeLive('', [], { ...clip('a', 'ta', 0, 20000, 'omar answer', 40), member: 'S1' });
  const out = mergeLive('', r.live, { ...clip('b', 'student', 0, 20000, 'yahia answer much clearer', 95), member: 'S2' });
  assert.equal(out.used, true);
  assert.equal(out.answer, 'yahia answer much clearer');
});

test('separateByStudent gives each clip to the student marked next on that component', () => {
  const t0 = Date.parse('2030-01-01T10:00:00Z');
  const iso = (s: number) => new Date(t0 + s * 1000).toISOString();
  const session = {
    clips: [{ id: 'c1', at: iso(20), index: 2 }, { id: 'c2', at: iso(40), index: 2 }, { id: 'c3', at: iso(80), index: 2 }, { id: 'c4', at: iso(200), index: 2 }, { id: 'g', at: iso(30), index: 0 }],
    memberScores: { S1: { 2: { value: 3, at: iso(50), by: 'TA' } }, S2: { 2: { value: 4, at: iso(100), by: 'TA' } } },
    memberParts: {},
  };
  const text: Record<string, string> = { c1: 'one', c2: 'two', c3: 'three', c4: 'late', g: 'group' };
  const r = separateByStudent(session as never, [2], (id) => text[id] ?? '');
  assert.equal(r.memberParts.S1[2].answer, 'one two');
  assert.equal(r.memberParts.S2[2].answer, 'three');
  assert.deepEqual(r.clipMember, { c1: 'S1', c2: 'S1', c3: 'S2' });
  assert.equal(r.assigned, 3);
  assert.equal(partOf({ memberParts: r.memberParts }, 2, 'S2')?.answer, 'three');
});

/* ------------------------------------------------ routing a clip to the right question */
import { routeClip } from '../src/lib/discussion/core.ts';
test('routeClip keeps the open component unless the assistant is clearly sure', () => {
  assert.equal(routeClip(2, false, null, 5), 2);
  assert.equal(routeClip(2, false, { component: 4, offTopic: false, confidence: 0.6 }, 5), 2);
  assert.equal(routeClip(2, false, { component: 4, offTopic: false, confidence: 0.9 }, 5), 4);
  assert.equal(routeClip(2, true, { component: 4, offTopic: false, confidence: 0.95 }, 5), 2, 'a pinned microphone stays');
  assert.equal(routeClip(2, true, { component: null, offTopic: true, confidence: 0.8 }, 5), null, 'side talk goes nowhere');
  assert.equal(routeClip(2, false, { component: null, offTopic: true, confidence: 0.4 }, 5), 2);
  assert.equal(routeClip(2, false, { component: 9, offTopic: false, confidence: 0.99 }, 5), 2, 'unknown component');
});

test('mergeLive prefers the microphone nearer the speaker when both measured it', () => {
  const r = mergeLive('', [], { ...clip('a', 'ta', 0, 20000, 'we used redux for state management here', 70), snr: 8 });
  const out = mergeLive(r.answer, r.live, { ...clip('b', 'student', 0, 20000, 'we used redux for state management here', 66), snr: 26 });
  assert.equal(out.used, true, 'the students’ laptop was much closer');
});

import { identify, learn } from '../src/lib/discussion/voices.ts';
test('identify picks the student most windows sound like and skips the TA', () => {
  const v = (base: number) => Array.from({ length: 24 }, (_, i) => base + (i % 3));
  const voices = { members: { S1: { print: v(0), n: 5, at: '' }, S2: { print: v(10), n: 5, at: '' } }, tas: { ta: { print: v(-10), n: 5, at: '' } } };
  assert.equal(identify([v(9.6), v(10.4), v(-10), v(10.1)], voices, ['S1', 'S2'])?.member, 'S2');
  assert.equal(identify([v(-10), v(-9.8)], voices, ['S1', 'S2']), null, 'only the TA spoke');
  assert.equal(identify([v(0), v(10)], voices, ['S1', 'S2']), null, 'no clear majority');
  assert.equal(learn(undefined, [v(1), v(3)])!.print[0], 2);
});

import { tapeMoments, tapesFrom } from '../src/lib/discussion/core.ts';
test('tapes: one transcript per moment, side talk out, answer cleaned against real clips', () => {
  const e = (clip: string, start: number, used: boolean, extra = {}) => ({ clip, index: 0, source: 'ta' as const, start, end: start + 20000, text: `t ${clip}`, clarity: 80, words: 2, used, ...extra });
  const moments = tapeMoments([e('b', 20000, true), e('a', 0, true), e('a2', 1000, false), e('side', 40000, false, { offTopic: true }), e('c', 60000, false)]);
  assert.deepEqual(moments.map((m) => m.clip), ['a', 'b', 'c']);
  const r = tapesFrom({ summary: 'ok', qa: [{ component: 0, question: 'Why?', answer: 'Because', clips: ['b', 'nope'], quality: 'great', turns: [{ speaker: 'TA', text: 'Why?' }] }],
    hotspots: [{ kind: 'red-flag', title: 'Could not explain', qa: 1, clips: ['c'] }, { kind: 'weird', title: 'x' }] }, moments, 3)!;
  assert.deepEqual(r.qa[0].clips, ['b']);
  assert.equal(r.qa[0].start, 20);
  assert.equal(r.qa[0].quality, '');
  assert.equal(r.qa[0].turns[0].speaker, 'TA');
  assert.equal(r.hotspots[0].at, 60);
  assert.equal(r.hotspots[1].kind, 'key-claim');
});

import { audioInternals } from '../src/scripts/discussion-tapes.ts';
test('tape audio: noise reduced, speech kept, long silences cut', async () => {
  const { denoise, trimSilence, RATE } = audioInternals;
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  // 1 s tone ("speech") + 3 s noise only + 1 s tone, all over low noise
  const x = new Float32Array(RATE * 5);
  for (let i = 0; i < x.length; i++) {
    const t = i / RATE;
    const speech = t < 1 || t >= 4 ? 0.4 * Math.sin(2 * Math.PI * 440 * t) : 0;
    x[i] = speech + 0.01 * rnd();
  }
  const rms = (a: Float32Array, s: number, e: number) => Math.sqrt(a.subarray(s, e).reduce((acc, v) => acc + v * v, 0) / (e - s));
  const d = await denoise(x);
  assert.equal(d.length, x.length);
  assert.ok(rms(d, RATE * 2, RATE * 3) < rms(x, RATE * 2, RATE * 3) * 0.6, 'noise lowered');
  assert.ok(rms(d, RATE / 4, RATE / 2) > rms(x, RATE / 4, RATE / 2) * 0.8, 'speech kept');
  const t = trimSilence(d);
  assert.ok(t.length < x.length * 0.6 && t.length > RATE * 2, `silence cut: ${t.length / RATE}s`);
});

test('noise remover: strong removes more than normal, off leaves the audio alone', async () => {
  const { denoise, RATE } = audioInternals;
  let seed = 3;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const x = new Float32Array(RATE * 6);
  for (let i = 0; i < x.length; i++) { const t = i / RATE; x[i] = (t % 3 < 1 ? 0.3 * Math.sin(2 * Math.PI * 300 * t) : 0) + 0.02 * rnd(); }
  const rms = (a: Float32Array) => Math.sqrt(a.subarray(RATE * 1.5, RATE * 2.5).reduce((s, v) => s + v * v, 0) / RATE);
  const off = await denoise(x, 'off');
  const normal = await denoise(x, 'normal');
  const strong = await denoise(x, 'strong');
  assert.equal(off, x);
  assert.ok(rms(strong) < rms(normal) && rms(normal) < rms(x));
});

test('tapes: the answer starts after the question inside a recording', () => {
  const m = (clip: string, start: number, text: string) => ({ clip, index: 0, source: 'ta' as const, start, end: start + 20000, text, clarity: 80, words: 9, used: true });
  const moments = [m('q', 0, 'TA: how do you validate the form? Student: we check every field before saving it'), m('a2', 20000, 'and show an error under the field')];
  const r = tapesFrom({ qa: [{ question: 'Validation?', answer: 'Checks fields', clips: ['q', 'a2'], answerClips: ['q', 'a2'], answerStart: 'we check every field' }] }, moments, 2)!;
  assert.deepEqual(r.qa[0].answerClips, ['q', 'a2']);
  assert.ok(r.qa[0].answerAt > 0.3 && r.qa[0].answerAt < 0.7, String(r.qa[0].answerAt));
  const old = tapesFrom({ qa: [{ question: 'x', answer: 'y', clips: ['q'] }] }, moments, 2)!;
  assert.deepEqual(old.qa[0].answerClips, ['q']);
  assert.equal(old.qa[0].answerAt, 0);
});

test('recordings are filed in Blob by module, group and clip, and only Blob rows have files to delete', async () => {
  const { audioExt, audioPath, audioBlobs } = await import('../src/lib/discussion/core.ts');
  assert.equal(audioExt('audio/webm'), 'webm');
  assert.equal(audioExt('audio/mp4'), 'm4a');
  assert.equal(audioExt('video/x'), 'bin');
  assert.equal(audioPath('project-files', 'wireless', 10, 'abc', 'audio/ogg'), 'project-files/discussion-audio/wireless/10/abc.ogg');
  assert.deepEqual(audioBlobs([
    { mime: 'audio/webm', base64: 'AAAA' },
    { mime: 'audio/webm', url: 'https://x/a.webm', pathname: 'p/a.webm', transcript: 'hi' },
    { url: null as unknown as string, pathname: null as unknown as string },
    null,
  ]), [{ url: 'https://x/a.webm', pathname: 'p/a.webm' }]);
});
