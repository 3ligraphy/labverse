/**
 * The coursework sheet (mobile-development, and wireless via WIRELESS_DISTRIBUTION): every student's Phase 1, Phase 2 and Presentation & demo marks
 * combined into the coursework mark and its share of the module, the way the coursework brief distributes them.
 *
 * Brief (src/content/project/course-project.md): the coursework is 60% of the module (exam 40%). Coursework /100 =
 * Phase 1 /30 + Phase 2 /50 + Presentation & demo /20. Phase 1 comes from Admin → Marking; Phase 2 and the demo
 * come from the project discussion: the "Demo presentation" category is the demo /20, the other categories are
 * Phase 2 /50, and the AI deductions come off Phase 2. Each part is scaled from its category totals, so it reads
 * right whether the discussion scheme is out of 70 (50 + 20) or still out of 100.
 * Pure: unit-tested (tests/coursework.test.ts); the API loads the data and the workbook is built from these rows.
 */
import { gradeText, groupsOf, memberTotal, policyOf, scopeOf, locationOf, tasOf, type Config, type Discussion } from './core.ts';
import { CRITERIA as P1_CRITERIA, SECTIONS as P1_SECTIONS, gradeOf, totals as phase1Totals } from '../marking/rubric.ts';
import type { MarkingDoc } from '../marking/doc.ts';
import { BUE, colName, type XCell, type XSheet } from '../xlsx.ts';
import { BUE_LOGO } from '../branding-logo.ts';
import { WEIGHTS, WIRELESS_MODULE } from '../wireless/project.ts';
import { groupStudents, type LeftOut } from './members.ts';

/**
 * How a module's coursework sheet combines its three parts. phase1 + phase2 + demo is the coursework scale (`total`):
 * mobile development marks the coursework /100 (then 60% of the module); wireless networks counts the parts straight
 * in module marks (proposal 20 + final report 28 + presentation 12 = 60), so its coursework column is already the
 * module share. `labels` name the parts on the sheet, `p1Source` says where the first part comes from.
 */
export type Distribution = {
  coursework: number; exam: number; phase1: number; phase2: number; demo: number; total: number;
  labels: { phase1: string; phase1Detail: string; phase2: string; phase2Detail: string; demo: string; demoDetail: string; p1Source: string; absent: string };
};
export const DISTRIBUTION: Distribution = {
  coursework: 60, exam: 40, phase1: 30, phase2: 50, demo: 20, total: 100,
  labels: { phase1: 'Phase 1', phase1Detail: 'Analysis, architecture & prototype', phase2: 'Phase 2', phase2Detail: 'Implementation, testing & AI log', demo: 'Demo',
    demoDetail: 'Presentation & demo', p1Source: 'Admin → Marking (Phase 1 marks)', absent: 'Absent from the discussion: Phase 2 and Presentation & demo are 0.' },
};
/** Wireless Networks: Proposal 20% + Final project 40% (report /70 and presentation /30) of the module; exam 40%. */
export const WIRELESS_DISTRIBUTION: Distribution = {
  coursework: WEIGHTS.proposal + WEIGHTS.finalProject, exam: WEIGHTS.exam, phase1: WEIGHTS.proposal,
  phase2: (WEIGHTS.report * WEIGHTS.finalProject) / 100, demo: (WEIGHTS.presentation * WEIGHTS.finalProject) / 100, total: WEIGHTS.proposal + WEIGHTS.finalProject,
  labels: { phase1: 'Proposal', phase1Detail: `Proposal grade /${WEIGHTS.proposalOutOf} × 2`, phase2: 'Final report', phase2Detail: `Final report & discussion /${WEIGHTS.report} × 40%`,
    demo: 'Presentation', demoDetail: `PowerPoint presentation & demo /${WEIGHTS.presentation} × 40%`, p1Source: 'Proposal grades (coursework sheet)',
    absent: 'Absent from the discussion: Presentation & demo is 0; the final report is still marked.' },
};
export const distributionOf = (module: string): Distribution => (module === WIRELESS_MODULE ? WIRELESS_DISTRIBUTION : DISTRIBUTION);
/** The proposal criterion the wireless sheet shows and edits in place of the Phase 1 criteria. */
const PROPOSAL = { id: 'proposal', label: 'Proposal grade', max: WEIGHTS.proposalOutOf, section: 'Proposal' } as const;
const round2 = (n: number) => Math.round(n * 100) / 100;
const isDemo = (name: string) => /demo|presentation/i.test(name);

export type Session = Partial<Discussion> & { group: number };
export type StudentRow = {
  id: string; name: string; group: number; ta: string; slot: string | null; location: string;
  phase1: number | null; phase2: number | null; demo: number | null; coursework: number | null; module: number | null; grade: string;
  status: 'Not started' | 'Live' | 'Done' | 'Absent'; complete: boolean; notes: string[];
  /** the discussion components with no mark: while there is one, the student has no grade (gradeText: "Not complete") */
  missing: string[];
  /** discussion: each category's raw marks, the raw sum, deductions and total (scheme units) */
  categories: Record<string, number>; raw: number | null; deductions: number; discussion: number | null;
  /** every discussion component (by rubric index) and every Phase 1 criterion (by id): null when not marked */
  items: Record<number, number | null>; p1Items: Record<string, number | null>;
};
export type GroupRow = {
  group: number; ta: string; slot: string | null; location: string; members: number; status: StudentRow['status'] | 'Mixed';
  phase1: number | null; phase2: number | null; demo: number | null; coursework: number | null;
  /** members with a component nobody marked */ missing: number;
};
export type Sheet = {
  generatedAt: string; distribution: Distribution; categories: { name: string; max: number; part: 'phase2' | 'demo' }[];
  schemeMax: number; students: StudentRow[]; groups: GroupRow[];
  /** the components behind each part, for the expanded view and edits */
  rubric: { index: number; label: string; max: number; category: string; part: 'phase2' | 'demo'; scope: 'group' | 'individual' }[];
  phase1Criteria: { id: string; label: string; max: number; section: string }[];
  /** entries found in the hand-ins that are not students (commit codes, phone numbers, repeated IDs) */
  leftOut: (LeftOut & { group: number })[];
  summary: { students: number; complete: number; discussed: number; live: number; average: number | null };
};

export type SheetInput = {
  config: Config; sessions: Session[]; names: Record<string, string>; phase1: MarkingDoc;
  /** TA email → display name */ staff: Record<string, string>; now?: Date;
  /** the module the sheet is for (default mobile development): picks its distribution and where part 1 comes from */
  module?: string;
};

const avg = (xs: (number | null)[]) => { const v = xs.filter((x): x is number => typeof x === 'number'); return v.length ? round2(v.reduce((a, b) => a + b, 0) / v.length) : null; };

export function buildSheet({ config, sessions, names, phase1, staff, now = new Date(), module }: SheetInput): Sheet {
  const D = distributionOf(module ?? '');
  const wireless = D === WIRELESS_DISTRIBUTION;
  const rubric = config.rubric;
  const policy = policyOf(config);
  const cats = groupsOf(rubric);
  const demoMax = cats.filter((g) => isDemo(g.name)).reduce((a, g) => a + g.max, 0);
  const restMax = cats.filter((g) => !isDemo(g.name)).reduce((a, g) => a + g.max, 0);
  const bySession = new Map(sessions.map((s) => [s.group, s]));
  const p1Ta = (g: number) => phase1.tas.find((t) => t.groups.includes(g))?.name ?? '';
  const students: StudentRow[] = [];
  const leftOut: Sheet['leftOut'] = [];

  for (const team of [...config.teams].sort((a, b) => a.number - b.number)) {
    const s = bySession.get(team.number);
    const found = groupStudents([...new Set([team.leader, ...(team.members ?? [])].map((x) => (x ?? '').trim().toUpperCase()).filter(Boolean))].sort(), names, s);
    const ids = found.ids;
    leftOut.push(...found.out.map((x) => ({ ...x, group: team.number })));
    const slot = config.slots.find((x) => x.group === team.number);
    const p1m = wireless ? undefined : phase1.marks[String(team.number)];
    const p1t = p1m ? phase1Totals(p1m.scores) : null;
    const proposal = wireless ? config.proposals?.[String(team.number)] : undefined;
    const p1 = wireless ? (typeof proposal === 'number' ? round2((proposal / PROPOSAL.max) * D.phase1) : null) : p1t && p1t.missing.length === 0 ? p1t.total : null;
    const ta = tasOf(team).map((e) => staff[e] || e.split('@')[0]).join(' + ') || p1Ta(team.number);
    for (const id of ids) {
      const notes: string[] = [];
      if (p1 === null) notes.push(wireless ? 'No proposal grade' : p1m ? 'Phase 1 not fully marked' : 'No Phase 1 mark');
      const categories: Record<string, number> = {};
      const items: Record<number, number | null> = {};
      const missing: string[] = [];
      const p1Items: Record<string, number | null> = wireless ? { [PROPOSAL.id]: typeof proposal === 'number' ? proposal : null }
        : Object.fromEntries(P1_CRITERIA.map((c) => [c.id, p1m?.scores?.[c.id] ?? null]));
      let phase2: number | null = null, demo: number | null = null, raw: number | null = null, discussion: number | null = null, deductions = 0;
      let status: StudentRow['status'] = !s ? 'Not started' : s.status === 'live' ? 'Live' : 'Done';
      if (s) {
        const own = s.memberScores?.[id] ?? {};
        const scores = s.scores ?? {};
        let d = 0, rest = 0, dMarks = 0, restMarks = 0;
        // absent: the discussion is 0, so nothing is missing (wireless still marks the final report)
        const away = Boolean(s.absent?.includes(id));
        for (const g of cats) {
          let sum = 0;
          for (const i of g.indices) { const sc = scopeOf(rubric[i]) === 'individual' ? own[i] ?? scores[i] : scores[i]; items[i] = typeof sc?.value === 'number' ? sc.value : null; sum += Number(sc?.value) || 0;
            if (items[i] !== null) { if (isDemo(g.name)) dMarks++; else restMarks++; } else if (!away || (wireless && !isDemo(g.name))) missing.push(rubric[i].label); }
          categories[g.name] = round2(sum);
          if (isDemo(g.name)) d += sum; else rest += sum;
        }
        const m = memberTotal(s, rubric, policy, id);
        raw = m.raw; deductions = m.deductions; discussion = m.total;
        if (m.absent) {
          // wireless: the final report is marked from the submission, so only the presentation & demo is lost
          status = 'Absent'; demo = 0; notes.push('Absent from the discussion');
          phase2 = wireless && restMax > 0 ? round2((rest / restMax) * D.phase2) : 0;
          if (wireless) discussion = round2(rest);
        } else {
          // a part with no mark at all is empty, not zero
          demo = demoMax > 0 && dMarks ? round2((d / demoMax) * D.demo) : null;
          phase2 = restMax > 0 && restMarks ? round2((Math.max(0, rest - m.deductions) / restMax) * D.phase2) : null;
          if (m.aiDeduction) notes.push(`AI share −${m.aiDeduction}`);
          if (m.explainDeduction) notes.push(`Could not explain AI code −${m.explainDeduction}`);
        }
        if (status === 'Live') notes.push('Discussion in progress');
        else if (missing.length) notes.push(`No mark for: ${missing.slice(0, 4).join(', ')}${missing.length > 4 ? ` and ${missing.length - 4} more` : ''}`);
      } else notes.push('Discussion not held yet');
      const parts = [p1, phase2, demo];
      const complete = parts.every((x) => typeof x === 'number') && status !== 'Live' && !missing.length;
      const cw = parts.some((x) => typeof x === 'number') ? round2(parts.reduce<number>((a, x) => a + (x ?? 0), 0)) : null;
      students.push({
        id, name: names[id] ?? '', group: team.number, ta, slot: slot?.draft ? 'Date to be announced' : slot?.start ?? null, location: slot ? locationOf(config, slot.start) : '',
        phase1: p1, phase2, demo, coursework: cw, module: cw === null ? null : round2((cw * D.coursework) / D.total),
        // wireless: the grade follows the module marks (out of 100, exam 40 to come): 40/60 is a D
        grade: complete && cw !== null ? gradeOf(module === WIRELESS_MODULE ? (cw * D.coursework) / D.total : (cw / D.total) * 100) : '', status, complete, notes, missing, categories, raw, deductions, discussion, items, p1Items,
      });
    }
  }

  const groups: GroupRow[] = [...new Set(students.map((r) => r.group))].map((g) => {
    const rows = students.filter((r) => r.group === g);
    const statuses = [...new Set(rows.map((r) => r.status))];
    return {
      group: g, ta: rows[0].ta, slot: rows[0].slot, location: rows[0].location, members: rows.length,
      status: statuses.length === 1 ? statuses[0] : 'Mixed',
      phase1: rows[0].phase1, phase2: avg(rows.map((r) => r.phase2)), demo: avg(rows.map((r) => r.demo)), coursework: avg(rows.map((r) => r.coursework)),
      missing: rows.filter((r) => (r.status === 'Done' || r.status === 'Absent') && r.missing.length > 0).length,
    };
  });

  return {
    generatedAt: now.toISOString(), distribution: D,
    categories: cats.map((g) => ({ name: g.name, max: g.max, part: isDemo(g.name) ? 'demo' : 'phase2' })),
    schemeMax: round2(cats.reduce((a, g) => a + g.max, 0)), students, groups,
    rubric: cats.flatMap((g) => g.indices.map((i) => ({ index: i, label: rubric[i].label, max: rubric[i].max, category: g.name, part: isDemo(g.name) ? 'demo' as const : 'phase2' as const, scope: scopeOf(rubric[i]) }))),
    leftOut,
    phase1Criteria: wireless ? [{ ...PROPOSAL }] : P1_CRITERIA.map((c) => ({ id: c.id, label: c.label, max: c.max, section: P1_SECTIONS.find((x) => x.id === c.section)?.title ?? c.section })),
    summary: {
      students: students.length, complete: students.filter((r) => r.complete).length,
      discussed: students.filter((r) => r.status === 'Done' || r.status === 'Absent').length, live: students.filter((r) => r.status === 'Live').length,
      average: avg(students.filter((r) => r.complete).map((r) => r.coursework)),
    },
  };
}

/* ------------------------------------------------------------------ Excel (BUE look) */
type Style = NonNullable<Exclude<XCell, string | number | null | undefined>['s']>;
const C = (v: string | number | null | undefined, s: Style): XCell => ({ v: v ?? null, s });
const cairo = (iso: string | null) => (!iso || !/^\d{4}-/.test(iso) ? iso ?? '' : new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso)));
const gradeStyle = (g: string): Style => (g === 'A' ? 'gA' : g === 'B' ? 'gB' : g === 'C' ? 'gC' : g === 'D' ? 'gD' : g === 'F' ? 'gF' : 'pending');
const statusStyle = (s: string): Style => (s === 'Done' ? 'done' : s === 'Absent' ? 'absent' : s === 'Live' ? 'live' : 'pending');
const logo = () => ({ png: Uint8Array.from(atob(BUE_LOGO.png), (c) => c.charCodeAt(0)), col: 0, row: 0, width: Math.round((BUE_LOGO.width * 44) / BUE_LOGO.height), height: 44 });
const lastCol = (n: number) => colName(Math.max(0, n - 1));

/** A sheet with the BUE banner (logo, navy title, faculty line, red rule) above its table. */
function branded(o: { name: string; title: string; sub: string; band?: XCell[]; head: XCell[]; rows: XCell[][]; widths: number[]; freezeCols?: number; tab: string; merges?: string[]; course: string }): XSheet {
  const n = o.head.length;
  const end = lastCol(n);
  const pad = (first: XCell, s: Style) => [first, ...Array.from({ length: n - 1 }, () => C(null, s))];
  const top: XCell[][] = [pad(C(null, 'note'), 'note'), pad(C(o.title, 'banner'), 'banner'), pad(C(o.sub, 'bannerSub'), 'bannerSub'), pad(C(null, 'accent'), 'accent')];
  const headRow = top.length + (o.band ? 2 : 1);
  return {
    name: o.name, tab: o.tab, noGrid: true, image: logo(),
    rows: [...top, ...(o.band ? [o.band] : []), o.head, ...o.rows],
    widths: o.widths, freezeRows: headRow, freezeCols: o.freezeCols ?? 0,
    heights: { 1: 40, 2: 30, 3: 18, 4: 4, ...(o.band ? { [headRow - 1]: 22 } : {}), [headRow]: o.band ? 58 : 36 },
    merges: [`A2:${end}2`, `A3:${end}3`, `A4:${end}4`, ...(o.merges ?? [])],
    filter: o.rows.length ? `A${headRow}:${end}${headRow + o.rows.length}` : undefined,
    print: { landscape: true, header: `The British University in Egypt · ${o.course} · ${o.name}`, repeatRows: `$${headRow}:$${headRow}` },
  };
}

/** The workbook: Brief, Coursework, Complete export (every component), Groups, Discussion detail. */
export function sheetWorkbook(sheet: Sheet, course = 'Mobile Development'): XSheet[] {
  const d = sheet.distribution;
  const L = d.labels;
  const stamp = cairo(sheet.generatedAt);
  const sub = `The British University in Egypt · Faculty of Informatics & Computer Science · Generated ${stamp} (Cairo)`;
  // alternate groups are shaded, so a group's members read as one block
  const shade = new Map([...new Set(sheet.students.map((r) => r.group))].map((g, i) => [g, i % 2 === 1]));
  const t = (r: { group: number }, v: string | number | null | undefined) => C(v, shade.get(r.group) ? 'zebra' : 'text');
  const n = (r: { group: number }, v: string | number | null | undefined) => C(v, shade.get(r.group) ? 'zebraNum' : 'num');

  // Modules with a proposal grade (wireless) get a "Final marks" sheet where the proposal and every component are
  // typed; every other sheet reads its numbers from it with formulas, so one change updates the whole workbook
  const p1c = sheet.phase1Criteria;
  const p2c = sheet.rubric.filter((c) => c.part === 'phase2');
  const dmc = sheet.rubric.filter((c) => c.part === 'demo');
  const notHeld = (r: StudentRow) => r.status === 'Not started';
  const linked = p1c.length === 1 && p1c[0].id === 'proposal';
  const MS = 'Final marks';
  const first = 6; // banner rows 1–4, header row 5
  const lastRow = first + Math.max(1, sheet.students.length) - 1;
  const P = 4, PX = 5, R0 = 6, RS = R0 + p2c.length, DED = RS + 1, D0 = DED + 1, DS = D0 + dmc.length, FP = DS + 1, FR = FP + 1, FD = FR + 1, FT = FD + 1, CW = FT + 1, PC = CW + 1, GR = PC + 1, ND = GR + 1;
  const ref = (i: number, c: number) => `'${MS}'!$${colName(c)}$${first + i}`;
  const span = (c: number) => `'${MS}'!$${colName(c)}$${first}:$${colName(c)}$${lastRow}`;
  const F = (f: string, v: string | number | null | undefined, s: Style): XCell => ({ v: v ?? null, f, s });
  /** a cell that shows the Final marks value, blank when it is blank there */
  const R = (i: number, c: number, v: string | number | null | undefined, s: Style): XCell => F(`IF(${ref(i, c)}="","",${ref(i, c)})`, v, s);
  /** the letter from Final marks; without one, "Not complete" after the discussion and a dash before it */
  const gradeCell = (r: StudentRow, i: number): XCell => F(`IF(${ref(i, GR)}="",IF(OR(${ref(i, 3)}="Done",${ref(i, 3)}="Absent"),"Not complete","—"),${ref(i, GR)})`, gradeText(r), gradeStyle(r.grade));
  const compCol = (index: number) => { const a = p2c.findIndex((c) => c.index === index); return a >= 0 ? R0 + a : D0 + dmc.findIndex((c) => c.index === index); };

  // Brief
  const B = (label: string, value: string | number | null, s: Style = 'text'): XCell[] => [C(label, 'label'), C(value, s)];
  const brief: XCell[][] = [
    [], [C(`${course} · Coursework marks`, 'banner'), C(null, 'banner'), C(null, 'banner')], [C(sub, 'bannerSub'), C(null, 'bannerSub'), C(null, 'bannerSub')], [C(null, 'accent'), C(null, 'accent'), C(null, 'accent')],
    [],
    [C('Module weighting', 'section'), C(null, 'section'), C(null, 'section')],
    B(d.total === 100 ? 'Coursework (final project)' : 'Coursework (proposal + final project)', `${d.coursework}%`, 'total'), B('Exam', `${d.exam}%`, 'num'),
    [],
    [C('Coursework parts', 'section'), C(null, 'section'), C(null, 'section')],
    [C('Part', 'header'), C('Marks', 'header'), C('Where it comes from', 'header')],
    [C(`${L.phase1} — ${L.phase1Detail}`, 'label'), C(d.phase1, 'p1'), C(L.p1Source, 'text')],
    [C(`${L.phase2} — ${L.phase2Detail}`, 'label'), C(d.phase2, 'p2'), C(`Project discussion: ${sheet.categories.filter((c) => c.part === 'phase2').map((c) => c.name).join(', ')}${d.total === 100 ? ' (AI deductions applied here)' : ''}`, 'text')],
    [C(`${L.demo} — ${L.demoDetail}`, 'label'), C(d.demo, 'demo'), C(`Project discussion: ${sheet.categories.filter((c) => c.part === 'demo').map((c) => c.name).join(', ') || '—'}`, 'text')],
    [C('Coursework total', 'htotal'), C(d.total, 'total'), C(d.total === d.coursework ? `Already in module marks: ${d.coursework}% of the module (exam ${d.exam}%)` : `Share of the module: coursework × ${d.coursework}%`, 'text')],
    [],
    [C('Progress', 'section'), C(null, 'section'), C(null, 'section')],
    B('Students', sheet.summary.students, 'num'), B('Complete (all three parts)', sheet.summary.complete, 'num'), B('Discussed', sheet.summary.discussed, 'num'),
    B('Discussing now', sheet.summary.live, 'num'), B('Average coursework (complete)', sheet.summary.average, 'total'),
    [],
    [C('Colour key', 'section'), C(null, 'section'), C(null, 'section')],
    [C(L.phase1, 'hp1'), C(L.phase2, 'hp2'), C(L.demo, 'hdemo')],
    [C('Grade A (70+)', 'gA'), C('Grade B (60–69)', 'gB'), C('Grade C (50–59)', 'gC')],
    [C('Grade D (40–49)', 'gD'), C('Grade F (below 40)', 'gF'), C('Not complete: a part has no mark yet', 'pending')],
    [C('Done', 'done'), C('Discussing now', 'live'), C('Absent', 'absent')],
    [],
    [C(`${L.absent} Group marks apply to every member of the group.`, 'note')],
  ];
  if (linked) {
    const row = (label: string) => brief.find((x) => typeof x[0] === 'object' && x[0]?.v === label);
    const done = row('Complete (all three parts)'); if (done) done[1] = F(`COUNTIF(${span(GR)},"?*")`, sheet.summary.complete, 'num');
    const av = row('Average coursework (complete)'); if (av) av[1] = F(`IFERROR(ROUND(AVERAGEIF(${span(GR)},"?*",${span(CW)}),2),"")`, sheet.summary.average, 'total');
    brief.push([], [C(`Every sheet reads its marks from "${MS}": change a mark there and the whole workbook updates.`, 'note')]);
  }
  const briefSheet: XSheet = { name: 'Brief', rows: brief, widths: [46, 22, 80], tab: BUE.navy, noGrid: true, image: logo(), heights: { 1: 40, 2: 30, 3: 18, 4: 4 },
    merges: ['A2:C2', 'A3:C3', 'A4:C4', 'A6:C6', 'A10:C10', 'A17:C17', 'A24:C24', 'A30:C30'], print: { header: `The British University in Egypt · ${course} · Brief` } };

  // Coursework: one row per student
  const cwHead: XCell[] = [C('#', 'header'), C('Student ID', 'header'), C('Name', 'header'), C('Group', 'header'), C('TA', 'header'), C('Discussion', 'header'), C('Location', 'header'),
    C(`${L.phase1}\n/${d.phase1}`, 'hp1'), C(`${L.phase2}\n/${d.phase2}`, 'hp2'), C(`${L.demo}\n/${d.demo}`, 'hdemo'), C(`Coursework\n/${d.total}`, 'htotal'), C(`Of module\n/${d.coursework}`, 'htotal'), C('Grade', 'htotal'), C('Status', 'header'), C('Notes', 'header')];
  const cw = sheet.students.map((r, i) => [n(r, i + 1), t(r, r.id), t(r, r.name), n(r, r.group), t(r, r.ta), t(r, cairo(r.slot)), t(r, r.location),
    ...(linked
      ? [R(i, PX, r.phase1, 'p1'), R(i, FR, r.phase2, 'p2'), R(i, FD, r.demo, 'demo'), R(i, CW, r.coursework, 'total'),
        F(`IF(${ref(i, CW)}="","",ROUND(${ref(i, CW)}*${d.coursework}/${d.total},2))`, r.module, 'module'), gradeCell(r, i)]
      : [C(r.phase1, 'p1'), C(r.phase2, 'p2'), C(r.demo, 'demo'), C(r.coursework, 'total'), C(r.module, 'module'), C(gradeText(r), gradeStyle(r.grade))]),
    C(r.status, statusStyle(r.status)), t(r, r.notes.join(' · '))]);

  // Complete export: every component of every part, per student
  const idCols = 4;
  const fullHead: XCell[] = [C('Student ID', 'header'), C('Name', 'header'), C('Group', 'header'), C('Status', 'header'),
    ...p1c.map((c) => C(`${c.label}\n/${c.max}`, 'hp1')), C(`${L.phase1}\n/${d.phase1}`, 'hp1'),
    ...p2c.map((c) => C(`${c.label}${c.scope === 'individual' ? ' (ind.)' : ''}\n/${c.max}`, 'hp2')), C('AI deductions', 'hp2'), C(`${L.phase2}\n/${d.phase2}`, 'hp2'),
    ...dmc.map((c) => C(`${c.label}${c.scope === 'individual' ? ' (ind.)' : ''}\n/${c.max}`, 'hdemo')), C(`${L.demo}\n/${d.demo}`, 'hdemo'),
    C(`Discussion\n/${sheet.schemeMax}`, 'htotal'), C(`Coursework\n/${d.total}`, 'htotal'), C(`Of module\n/${d.coursework}`, 'htotal'), C('Grade', 'htotal'), C('Notes', 'header')];
  const spans: [string, number, Style][] = [['Student', idCols, 'header'], [`${L.phase1} · ${d.phase1} marks · ${L.phase1Detail}`, p1c.length + 1, 'hp1'], [`${L.phase2} · ${d.phase2} marks · discussion components`, p2c.length + 2, 'hp2'], [`${L.demo} · ${d.demo} marks`, dmc.length + 1, 'hdemo'], ['Result', 5, 'htotal']];
  const band: XCell[] = [];
  const bandMerges: string[] = [];
  for (const [label, span, s] of spans) {
    const from = band.length;
    band.push(C(label, s), ...Array.from({ length: span - 1 }, () => C(null, s)));
    if (span > 1) bandMerges.push(`${colName(from)}5:${colName(from + span - 1)}5`);
  }
  const full = sheet.students.map((r, i) => linked
    ? [t(r, r.id), t(r, r.name), n(r, r.group), C(r.status, statusStyle(r.status)),
      R(i, P, r.p1Items[p1c[0].id] ?? null, 'p1'), R(i, PX, r.phase1, 'total'),
      ...p2c.map((c, k) => R(i, R0 + k, notHeld(r) ? null : r.items[c.index] ?? null, 'p2')), F(`IF(${ref(i, DED)}="","",-${ref(i, DED)})`, r.deductions ? -r.deductions : null, 'p2'), R(i, FR, r.phase2, 'total'),
      ...dmc.map((c, k) => R(i, D0 + k, notHeld(r) ? null : r.items[c.index] ?? null, 'demo')), R(i, FD, r.demo, 'total'),
      F(`IF(${ref(i, FP)}="","",${ref(i, FP)}-N(${ref(i, DED)}))`, r.discussion, 'num'), R(i, CW, r.coursework, 'total'),
      F(`IF(${ref(i, CW)}="","",ROUND(${ref(i, CW)}*${d.coursework}/${d.total},2))`, r.module, 'module'), gradeCell(r, i), t(r, r.notes.join(' · '))]
    : [t(r, r.id), t(r, r.name), n(r, r.group), C(r.status, statusStyle(r.status)),
    ...p1c.map((c) => C(r.p1Items[c.id] ?? null, 'p1')), C(r.phase1, 'total'),
    ...p2c.map((c) => C(notHeld(r) ? null : r.items[c.index] ?? null, 'p2')), C(r.deductions ? -r.deductions : null, 'p2'), C(r.phase2, 'total'),
    ...dmc.map((c) => C(notHeld(r) ? null : r.items[c.index] ?? null, 'demo')), C(r.demo, 'total'),
    C(r.discussion, 'num'), C(r.coursework, 'total'), C(r.module, 'module'), C(gradeText(r), gradeStyle(r.grade)), t(r, r.notes.join(' · '))]);

  // Groups
  const grpHead: XCell[] = [C('Group', 'header'), C('TA', 'header'), C('Members', 'header'), C('Discussion', 'header'), C('Location', 'header'),
    C(`${L.phase1}\n/${d.phase1}`, 'hp1'), C(`${L.phase2} avg\n/${d.phase2}`, 'hp2'), C(`${L.demo} avg\n/${d.demo}`, 'hdemo'), C(`Coursework avg\n/${d.total}`, 'htotal'), C('Status', 'header')];
  const gavg = (g: number, c: number, v: number | null | undefined, st: Style) => F(`IFERROR(ROUND(AVERAGEIF(${span(2)},${g},${span(c)}),2),"")`, v, st);
  const grp = sheet.groups.map((g) => [n(g, g.group), t(g, g.ta), linked ? F(`COUNTIF(${span(2)},${g.group})`, g.members, 'num') : n(g, g.members), t(g, cairo(g.slot)), t(g, g.location),
    ...(linked ? [gavg(g.group, PX, g.phase1, 'p1'), gavg(g.group, FR, g.phase2, 'p2'), gavg(g.group, FD, g.demo, 'demo'), gavg(g.group, CW, g.coursework, 'total')]
      : [C(g.phase1, 'p1'), C(g.phase2, 'p2'), C(g.demo, 'demo'), C(g.coursework, 'total')]), C(g.status, statusStyle(g.status))]);

  // Discussion detail: category totals in the discussion's own scheme
  const detHead: XCell[] = [C('Student ID', 'header'), C('Name', 'header'), C('Group', 'header'), ...sheet.categories.map((c) => C(`${c.name}\n/${c.max}`, c.part === 'demo' ? 'hdemo' : 'hp2')),
    C(`Raw\n/${sheet.schemeMax}`, 'header'), C('Deductions', 'header'), C(`Discussion total\n/${sheet.schemeMax}`, 'htotal'), C('Status', 'header')];
  const catSum = (i: number, name: string) => { const cells = sheet.rubric.filter((c) => c.category === name).map((c) => ref(i, compCol(c.index))).join(','); return `IF(COUNT(${cells})=0,"",SUM(${cells}))`; };
  const det = sheet.students.map((r, i) => linked
    ? [t(r, r.id), t(r, r.name), n(r, r.group), ...sheet.categories.map((c) => F(catSum(i, c.name), notHeld(r) ? null : r.categories[c.name] ?? null, c.part === 'demo' ? 'demo' : 'p2')),
      R(i, FP, r.raw, 'num'), R(i, DED, r.deductions || null, 'num'), F(`IF(${ref(i, FP)}="","",${ref(i, FP)}-N(${ref(i, DED)}))`, r.discussion, 'total'), C(r.status, statusStyle(r.status))]
    : [t(r, r.id), t(r, r.name), n(r, r.group), ...sheet.categories.map((c) => C(notHeld(r) ? null : r.categories[c.name] ?? null, c.part === 'demo' ? 'demo' : 'p2')),
    n(r, r.raw), n(r, r.deductions || null), C(r.discussion, 'total'), C(r.status, statusStyle(r.status))]);

  // Final marks: the one sheet to type in (proposal, every component, AI deductions); everything else follows
  const formulas: XSheet[] = [];
  if (linked) {
    const pMax = p1c[0].max;
    const rMax = p2c.reduce((a, c) => a + c.max, 0);
    const dMax = dmc.reduce((a, c) => a + c.max, 0);
    const pass = 40; // a D: 40 module marks out of the 60 coursework marks
    const fpMax = d.phase2 + d.demo;
    const head: XCell[] = [C('Student ID', 'header'), C('Name', 'header'), C('Group', 'header'), C('Status', 'header'), C(`Proposal\n/${pMax}`, 'hp1'), C(`${L.phase1}\n/${d.phase1}`, 'hp1'),
      ...p2c.map((c) => C(`${c.label}\n/${c.max}`, 'hp2')), C(`Final report & discussion\n/${rMax}`, 'hp2'), C('AI deductions\n(marks off)', 'hp2'),
      ...dmc.map((c) => C(`${c.label}\n/${c.max}`, 'hdemo')), C(`Presentation & demo\n/${dMax}`, 'hdemo'),
      C(`Final project\n/${rMax + dMax}`, 'htotal'), C(`${L.phase2}\n/${d.phase2}`, 'hp2'), C(`${L.demo}\n/${d.demo}`, 'hdemo'), C(`Final project\n/${fpMax}`, 'htotal'),
      C(`Coursework\n/${d.total}`, 'htotal'), C('Coursework\n%', 'htotal'), C('Grade', 'htotal'), C(`Final project needed\nfor a D: 40/${d.total} (/${rMax + dMax})`, 'htotal')];
    const rows = sheet.students.map((r, i) => {
      const x = first + i;
      const at = (c: number) => `${colName(c)}${x}`;
      const range = (a: number, b: number) => `${colName(a)}${x}:${colName(b)}${x}`;
      const fx = (f: string, v?: string | number | null) => ({ v: v ?? null, f, s: 'total' as Style });
      const held = !notHeld(r);
      return [t(r, r.id), t(r, r.name), n(r, r.group), C(r.status, statusStyle(r.status)), C(r.p1Items[p1c[0].id] ?? null, 'p1'),
        fx(`IF(${at(P)}="","",${at(P)}*${d.phase1}/${pMax})`, r.phase1),
        ...p2c.map((c) => C(held ? r.items[c.index] ?? null : null, 'p2')),
        fx(`IF(COUNT(${range(R0, RS - 1)})=0,"",SUM(${range(R0, RS - 1)}))`),
        C(r.deductions || null, 'p2'),
        ...dmc.map((c) => C(held ? r.items[c.index] ?? null : null, 'demo')),
        fx(`IF(COUNT(${range(D0, DS - 1)})=0,"",SUM(${range(D0, DS - 1)}))`),
        fx(`IF(AND(${at(RS)}="",${at(DS)}=""),"",N(${at(RS)})+N(${at(DS)}))`, r.raw),
        fx(`IF(${at(RS)}="","",ROUND(MAX(0,${at(RS)}-N(${at(DED)}))*${d.phase2}/${rMax},2))`, r.phase2),
        fx(`IF(${at(DS)}="","",ROUND(${at(DS)}*${d.demo}/${dMax},2))`, r.demo),
        fx(`IF(AND(${at(FR)}="",${at(FD)}=""),"",N(${at(FR)})+N(${at(FD)}))`),
        fx(`IF(AND(${at(PX)}="",${at(FT)}=""),"",N(${at(PX)})+N(${at(FT)}))`, r.coursework),
        fx(`IF(${at(CW)}="","",ROUND(${at(CW)}/${d.total}*100,1))`),
        // a letter only when every component has a mark (an absent student has none for the presentation)
        fx(`IF(OR(${at(PX)}="",COUNT(${range(R0, RS - 1)})<${p2c.length},AND(${at(3)}<>"Absent",COUNT(${range(D0, DS - 1)})<${dmc.length})),"",IF(${at(CW)}>=70,"A",IF(${at(CW)}>=60,"B",IF(${at(CW)}>=50,"C",IF(${at(CW)}>=${pass},"D","F")))))`, r.grade || null),
        fx(`IF(${at(PX)}="","",MAX(0,ROUND((${pass}-${at(PX)})/${fpMax}*${rMax + dMax},1)))`)];
    });
    const last = first + sheet.students.length - 1;
    const avg = (c: number) => ({ v: null, f: `IFERROR(ROUND(AVERAGE(${colName(c)}${first}:${colName(c)}${last}),2),"")`, s: 'htotal' as Style });
    const totals: XCell[] = [C('Class average', 'htotal'), C(null, 'htotal'), C(null, 'htotal'), C(null, 'htotal'), ...Array.from({ length: ND - 3 }, (_, k) => (k + 4 === GR ? C(null, 'htotal') : avg(k + 4)))];
    formulas.push(branded({ course, name: MS, title: `${course} · Final marks — type the proposal, the components and any AI deductions here: every other sheet follows (D from 40/${d.total})`, sub,
      head, rows: sheet.students.length ? [...rows, totals] : rows, tab: '0B6E4F', freezeCols: 2,
      widths: [12, 26, 7, 11, 10, 10, ...p2c.map(() => 12), 13, 11, ...dmc.map(() => 12), 13, 11, 11, 11, 11, 12, 11, 8, 16] }));
  }

  return [
    briefSheet,
    ...formulas,
    branded({ course, name: 'Coursework', title: `${course} · Coursework marks (${L.phase1} + ${L.phase2} + ${L.demo})`, sub, head: cwHead, rows: cw, widths: [5, 12, 30, 7, 20, 20, 18, 10, 10, 10, 12, 11, 8, 12, 44], freezeCols: 3, tab: BUE.red }),
    branded({ course, name: 'Complete export', title: `${course} · Complete export — every grading component`, sub, band, head: fullHead, rows: full, merges: bandMerges, tab: '2F5597',
      widths: [12, 28, 7, 11, ...p1c.map(() => 13), 10, ...p2c.map(() => 17), 11, 10, ...dmc.map(() => 17), 10, 12, 12, 11, 8, 40], freezeCols: 2 }),
    branded({ course, name: 'Groups', title: `${course} · Groups`, sub, head: grpHead, rows: grp, widths: [8, 22, 9, 20, 18, 10, 12, 11, 15, 11], freezeCols: 1, tab: '6A4C9C' }),
    branded({ course, name: 'Discussion detail', title: `${course} · Discussion detail (scheme /${sheet.schemeMax})`, sub, head: detHead, rows: det, widths: [12, 28, 7, ...sheet.categories.map(() => 18), 10, 11, 14, 11], freezeCols: 2, tab: '1F7A5A' }),
  ];
}

/** CSV of the Coursework sheet (one row per student), for Excel "From Web" or Google Sheets IMPORTDATA. */
export function sheetCsv(sheet: Sheet): string {
  const d = sheet.distribution;
  const q = (v: unknown) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const L = d.labels;
  const head = ['Student ID', 'Name', 'Group', 'TA', 'Discussion', 'Location', `${L.phase1} (/${d.phase1})`, `${L.phase2} (/${d.phase2})`, `${L.demo} (/${d.demo})`, `Coursework (/${d.total})`, `Of module (/${d.coursework})`, 'Grade', 'Status', 'Notes'];
  return [head, ...sheet.students.map((r) => [r.id, r.name, r.group, r.ta, cairo(r.slot), r.location, r.phase1, r.phase2, r.demo, r.coursework, r.module, gradeText(r).replace('—', ''), r.status, r.notes.join(' · ')])]
    .map((row) => row.map(q).join(',')).join('\r\n') + '\r\n';
}
