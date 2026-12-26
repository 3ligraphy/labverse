/** The statistics as files: one Excel workbook with everything, or one lab's table as CSV. */
import { LAB_DONE, toCsv } from './core.ts';
import type { LabStats, ModuleStats } from './stats.ts';
import { VERDICT, helpText } from './stats-text.ts';
import type { StyleName, XCell, XSheet } from '../xlsx.ts';

const minutes = (sec: number | null | undefined) => (sec == null ? '' : Math.max(sec ? 1 : 0, Math.round(sec / 60)));
const cairo = (iso: string | null) => (iso
  ? new Date(iso).toLocaleString('en-GB', { timeZone: 'Africa/Cairo', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  : '');

const QUESTION_HEAD = ['Question', 'Title', 'Part', 'Tried', 'Solved', 'Solved % of the lab’s students', 'Right the first time %', 'Checks each', 'Minutes to solve (middle)', 'Gave up', 'Minutes before giving up (middle)', 'Tells students apart', 'Value (−1 to 1)'];
const questionRows = (l: LabStats) => l.exercises.map((q) => [
  q.label, q.title, q.part, q.tried, q.solved, q.solvedPct, q.tried ? q.firstTryPct : '', q.tried ? q.avgTries : '', minutes(q.time?.median), q.gaveUp, minutes(q.giveUpSec),
  q.verdict === 'unknown' ? '' : VERDICT[q.verdict].word, q.separates ?? '',
]);
const STUDENT_HEAD = ['Name', 'Student ID', 'Score %', 'Questions solved', 'Checks', 'Minutes on questions', 'Last Check', 'May need help'];
const studentRows = (l: LabStats) => l.people.map((p) => [p.name, p.id, p.percent, p.solved, p.tries, minutes(p.seconds), cairo(p.last), helpText(p.help)]);

export type StatsTable = 'students' | 'questions';
export const statsCsv = (l: LabStats, table: StatsTable): string =>
  toCsv(table === 'students' ? [STUDENT_HEAD, ...studentRows(l)] : [QUESTION_HEAD, ...questionRows(l)]);

export function statsSheets(stats: ModuleStats, meta: { module: string; generatedAt?: Date }): XSheet[] {
  const top = (title: string, note: string): XCell[][] => [
    [{ v: `${meta.module}: ${title}`, s: 'title' }],
    [{ v: `${note} Made ${cairo((meta.generatedAt ?? new Date()).toISOString())} (Cairo time).`, s: 'muted' }],
  ];
  const head = (names: string[]): XCell[] => names.map((v) => ({ v, s: 'header' as StyleName }));
  const none = (text: string): XCell[] => [{ v: text, s: 'muted' }];
  const labs = stats.labs;

  const people = new Map<string, { name: string; id: string; scores: Map<string, number> }>();
  for (const l of labs) for (const p of l.people) {
    const row = people.get(p.key) ?? { name: p.name, id: p.id, scores: new Map() };
    row.scores.set(l.lab, p.percent);
    people.set(p.key, row);
  }
  const students = [...people.values()].sort((a, b) => a.name.localeCompare(b.name)).map(({ name, id, scores }): XCell[] => {
    const all = [...scores.values()];
    return [name, id, ...labs.map((l) => scores.get(l.lab) ?? ''), Math.round(all.reduce((a, b) => a + b, 0) / all.length), all.filter((s) => s >= LAB_DONE).length];
  });
  const help = labs.flatMap((l) => l.people.filter((p) => p.help).sort((a, b) => a.help!.rank - b.help!.rank)
    .map((p): XCell[] => [l.title, p.name, p.id, p.percent, helpText(p.help), cairo(p.last)]));

  return [
    {
      name: 'Labs', freezeRows: 3, widths: [54, 10, 14, 12, 12, 12, 12, 16, 16, 14, 48],
      rows: [
        ...top('labs', `Finished means a score of ${LAB_DONE}% or more.`),
        head(['Lab', 'Started', 'Tried a question', 'Finished', 'Average %', 'Middle %', 'Lowest quarter up to %', 'Highest quarter from %', 'Minutes on questions (middle)', 'Right the first time %', 'Hardest question']),
        ...labs.map((l): XCell[] => [l.title, l.students, l.tried, l.finished, l.students ? l.avgPercent : '', l.scores?.median ?? '', l.scores?.q1 ?? '', l.scores?.q3 ?? '', minutes(l.time?.median), l.tried ? l.firstTryPct : '', l.hardest ? `${l.hardest.label} ${l.hardest.title}` : '']),
      ],
    },
    {
      name: 'Students', freezeRows: 3, freezeCols: 1, widths: [30, 14, ...labs.map(() => 16), 10, 14],
      rows: [
        ...top('students', 'Each student’s score in every lab they started; the average counts only those labs.'),
        head(['Name', 'Student ID', ...labs.map((l) => l.title), 'Average', 'Labs finished']),
        ...(students.length ? students : [none('Nobody has started a lab yet.')]),
      ],
    },
    {
      name: 'Questions', freezeRows: 3, widths: [40, 12, 44, 8, 8, 8, 14, 14, 12, 14, 10, 16, 14, 12],
      rows: [
        ...top('questions', 'Tells students apart: students who do well on the rest of the lab get it right the first time, the others don’t.'),
        head(['Lab', ...QUESTION_HEAD]),
        ...labs.flatMap((l) => questionRows(l).map((r): XCell[] => [l.title, ...r])),
      ],
    },
    {
      name: 'May need help', freezeRows: 3, widths: [44, 30, 14, 10, 70, 20],
      rows: [
        ...top('who may need help', 'Stuck on a question after 3 or more Checks, under half of the class’s middle score, or no question tried yet.'),
        head(['Lab', 'Name', 'Student ID', 'Score %', 'Why', 'Last Check']),
        ...(help.length ? help : [none('Nobody.')]),
      ],
    },
  ];
}
