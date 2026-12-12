/**
 * The marking downloads (values, the Phase1_Marking.xlsx layout): the merged workbook ("Phase 1 Marks" with every
 * group, one sheet per TA with their groups, "TA Summary"), or one TA's sheet alone, as Excel or CSV. Both read
 * back with parseMarkingFile, so a TA can fill their sheet offline and upload it (tests/marking*.test.ts).
 */
import type { XCell, XSheet } from '../xlsx.ts';
import { CRITERIA, totals } from './rubric.ts';
import type { MarkingDoc, TA } from './doc.ts';

// the BUE colours by section: use case & activity (blue), UI (teal), architecture (purple), totals (red)
const HEAD_STYLE: Record<number, 'header' | 'hp1' | 'hdemo' | 'hp2' | 'htotal'> = { 2: 'hp1', 3: 'hp1', 4: 'hp1', 5: 'hp1', 6: 'hp1', 7: 'hp1', 8: 'hp1', 9: 'hdemo', 10: 'hp2', 11: 'hp2', 12: 'hp2', 13: 'hp2', 14: 'htotal', 15: 'htotal', 16: 'htotal' };
const MERGES = ['A1:A3', 'B1:B3', 'C1:F1', 'G1:I1', 'K1:N1', 'O1:O3', 'P1:P3', 'Q1:Q3', 'R1:R3', 'S1:S3'];
const grade = (g: string | null): XCell => ({ v: g, s: g === 'A' ? 'gA' : g === 'B' ? 'gB' : g === 'C' ? 'gC' : g === 'D' ? 'gD' : g === 'F' ? 'gF' : 'pending' });
const sheetLook = { merges: MERGES, heights: { 1: 30, 2: 42 }, noGrid: true, print: { landscape: true, header: 'The British University in Egypt · Phase 1 marks', repeatRows: '$1:$3' } };
const HEADER: XCell[][] = [
  ['Group', 'Assigned TA', 'Use Case Diagram', null, null, null, 'Activity Diagram', null, null, 'UI Design & Implementation', 'Architecture / Design Pattern', null, null, null, 'Total (/30)', 'Total (/100)', 'Grade', 'Comments', 'Marked by'],
  [null, null, 'Actors', 'Correct logic', 'Mapping to functional reqs', 'Subtotal', 'Functional reqs included', 'Correct & logical flow', 'Subtotal', 'Screens (1 each, 9 screens)', 'Pattern selected', 'Correct implementation in structure', 'Reasoning', 'Subtotal', null, null, null, null, null],
  [null, null, 1, 1.5, 5, 7.5, 5, 2.5, 7.5, 9, 2, 2, 2, 6, null, null, null, null, null],
].map((r) => r.map((v, i) => ({ v, s: HEAD_STYLE[i] ?? ('header' as const) })));
const WIDTHS = [8, 14, 9, 9, 12, 9, 12, 12, 9, 14, 11, 14, 10, 9, 10, 11, 7, 80, 22];

const taOf = (doc: MarkingDoc, group: number) => doc.tas.find((t) => t.groups.includes(group))?.name ?? '';

function groupRow(doc: MarkingDoc, group: number): XCell[] {
  const m = doc.marks[String(group)];
  const s = m?.scores ?? {};
  const t = totals(s);
  const v = (id: (typeof CRITERIA)[number]['id']) => s[id] ?? null;
  // subtotals, totals and the grade only once all 9 marks are in (a half-marked group is not an F)
  const marked = !!m && t.missing.length === 0;
  return [
    group, taOf(doc, group),
    v('uc_actors'), v('uc_logic'), v('uc_mapping'), marked ? t.sections.uc : null,
    v('ad_reqs'), v('ad_flow'), marked ? t.sections.ad : null,
    v('ui_screens'),
    v('ar_pattern'), v('ar_impl'), v('ar_reason'), marked ? t.sections.ar : null,
    { v: marked ? t.total : null, s: 'total' }, { v: marked ? t.percent : null, s: 'total' }, grade(marked ? t.grade : null),
    m?.comment ?? null,
    // everyone who saved this group's marks (part of its marking)
    m ? (m.editors?.length ? m.editors : m.by ? [m.by] : []).join(', ') || null : null,
  ];
}

const taSheet = (doc: MarkingDoc, ta: TA): XSheet => ({ name: ta.name.slice(0, 31), rows: [...HEADER, ...ta.groups.map((g) => groupRow(doc, g))], widths: WIDTHS, freezeRows: 3, freezeCols: 2, tab: '2F5597', ...sheetLook });

/**
 * Every group of the item (numbers), in order; marks and TA from the document.
 * With `ta`, only that TA's sheet (none when the name is not in the marking load).
 */
export function markingSheets(doc: MarkingDoc, groups: readonly number[], opts: { ta?: string } = {}): XSheet[] {
  if (opts.ta !== undefined) {
    const want = opts.ta.trim().toLowerCase();
    const ta = doc.tas.find((t) => t.name.toLowerCase() === want);
    return ta ? [taSheet(doc, ta)] : [];
  }
  const all = [...new Set([...groups, ...Object.keys(doc.marks).map(Number)])].sort((a, b) => a - b);
  const sheets: XSheet[] = [{ name: 'Phase 1 Marks', rows: [...HEADER, ...all.map((g) => groupRow(doc, g))], widths: WIDTHS, freezeRows: 3, freezeCols: 2, tab: 'C51F35', ...sheetLook }];
  for (const ta of doc.tas) sheets.push(taSheet(doc, ta));
  const summary: XCell[][] = [[{ v: 'TA', s: 'header' }, { v: 'Groups', s: 'header' }, { v: 'Avg % (marked)', s: 'header' }, { v: 'Marked', s: 'header' }]];
  for (const ta of doc.tas) {
    const marked = ta.groups.map((g) => doc.marks[String(g)]).filter((m) => m && totals(m.scores).missing.length === 0);
    const avg = marked.length ? Math.round((marked.reduce((a, m) => a + totals(m!.scores).percent, 0) / marked.length) * 100) / 100 : null;
    summary.push([ta.name, ta.groups.length, avg, marked.length]);
  }
  sheets.push({ name: 'TA Summary', rows: summary, widths: [16, 10, 16, 10], freezeRows: 1, tab: '17386F' });
  return sheets;
}

/** One cell for CSV: quoted when needed; text Excel would run as a formula (=, +, -, @) gets a leading apostrophe. */
function csvCell(c: XCell): string {
  const v = c !== null && typeof c === 'object' ? c.v : c;
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return String(v);
  const s = /^[=+\-@\t]/.test(v) ? `'${v}` : v;
  return /[",;\n\r\t]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

/** A sheet as CSV (UTF-8 with BOM so Excel shows accents and Arabic, CRLF line ends). */
export const sheetToCsv = (sheet: XSheet): string => `﻿${sheet.rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
