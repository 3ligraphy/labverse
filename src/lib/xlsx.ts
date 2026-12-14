/**
 * A small, dependency-light Excel (.xlsx) writer: several sheets of text/number cells with a few fixed styles,
 * column widths and frozen header rows.
 *
 * The package is zipped here, not with a streaming zipper: Excel refuses ("cannot be repaired") entries that
 * are stored with their sizes in trailing data descriptors. Every entry is deflated, with CRC and sizes in
 * its local header, and the central directory follows: the classic layout every Office version reads.
 */
import { crc32, deflateRawSync } from 'node:zlib';

export const STYLES = ['default', 'header', 'title', 'muted', 'present', 'absent', 'excused', 'pending', 'warning1', 'warning2', 'barred', 'ok',
  // the BUE look (navy and red): banners, part colours, totals and grade bands
  'banner', 'bannerSub', 'accent', 'section', 'label', 'num', 'text', 'zebra', 'zebraNum',
  'p1', 'p2', 'demo', 'total', 'module', 'hp1', 'hp2', 'hdemo', 'htotal', 'gA', 'gB', 'gC', 'gD', 'gF', 'note', 'live', 'done', 'link'] as const;
export type StyleName = (typeof STYLES)[number];
/** f: an Excel formula without the leading "=" (Excel recalculates every formula when the file opens) */
export type XCell = string | number | null | undefined | { v: string | number | null; s?: StyleName; f?: string };
export type XSheet = {
  name: string; rows: XCell[][]; widths?: number[]; freezeRows?: number; freezeCols?: number;
  /** merged ranges such as 'A1:H1' */ merges?: string[];
  /** row heights in points, by row number (1-based) */ heights?: Record<number, number>;
  /** the sheet tab's colour (RRGGBB) */ tab?: string;
  /** an AutoFilter range such as 'A5:P160' */ filter?: string;
  /** print: landscape, fit to one page wide, with this header text */ print?: { landscape?: boolean; header?: string; repeatRows?: string };
  /** a PNG picture (e.g. the logo) placed over the cells at col,row (0-based), size in pixels */ image?: { png: Uint8Array; col: number; row: number; width: number; height: number };
  /** hide Excel's grid lines (the cells carry their own borders) */ noGrid?: boolean;
};

const esc = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
    // characters XML 1.0 does not allow
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');

/** A1-style column letters: 0 → A, 26 → AA. */
export function colName(i: number): string {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** Excel sheet names: ≤31 characters, none of []:*?/\ and unique in the workbook. */
export function sheetNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((raw) => {
    const base = (raw.replace(/[[\]:*?/\\]/g, ' ').trim() || 'Sheet').slice(0, 31);
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base.slice(0, 31 - String(n).length - 1)} ${n}`;
    used.add(name.toLowerCase());
    return name;
  });
}

/** The British University in Egypt palette, as on the platform's brand mark (navy, deep navy, red). */
export const BUE = { navy: '17386F', deep: '0D1D3D', red: 'C51F35', tint: 'E8EDF6', line: 'C9D3E6', gold: 'FFF3CC' } as const;

type Xf = { font: number; fill: string | null; border: 0 | 1 | 2; align?: 'center' | 'left' | 'right'; wrap?: boolean; fmt?: number };
// fonts by index
const FONTS = [
  '<font><sz val="11"/><name val="Calibri"/></font>', // 0 normal
  '<font><b/><sz val="11"/><name val="Calibri"/></font>', // 1 bold
  `<font><b/><sz val="16"/><color rgb="FF${BUE.navy}"/><name val="Calibri"/></font>`, // 2 title
  '<font><sz val="10"/><color rgb="FF666666"/><name val="Calibri"/></font>', // 3 gray
  '<font><b/><sz val="11"/><color rgb="FF9B1C1C"/><name val="Calibri"/></font>', // 4 bold dark red
  '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>', // 5 bold white
  '<font><b/><sz val="18"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>', // 6 banner
  '<font><sz val="10"/><color rgb="FFDCE3F0"/><name val="Calibri"/></font>', // 7 banner sub
  `<font><b/><sz val="12"/><color rgb="FF${BUE.navy}"/><name val="Calibri"/></font>`, // 8 section
  '<font><b/><sz val="11"/><color rgb="FF006100"/><name val="Calibri"/></font>', // 9 grade A
  '<font><b/><sz val="11"/><color rgb="FF1F4E79"/><name val="Calibri"/></font>', // 10 grade B
  '<font><b/><sz val="11"/><color rgb="FF7F6000"/><name val="Calibri"/></font>', // 11 grade C
  '<font><b/><sz val="11"/><color rgb="FF843C0C"/><name val="Calibri"/></font>', // 12 grade D
  '<font><b/><sz val="11"/><color rgb="FF9C0006"/><name val="Calibri"/></font>', // 13 grade F
  '<font><i/><sz val="10"/><color rgb="FF595959"/><name val="Calibri"/></font>', // 14 note
  `<font><b/><sz val="11"/><color rgb="FF${BUE.navy}"/><name val="Calibri"/></font>`, // 15 bold navy
  '<font><u/><sz val="11"/><color rgb="FF0563C1"/><name val="Calibri"/></font>', // 16 link
];
const XF: Record<StyleName, Xf> = {
  default: { font: 0, fill: null, border: 1 },
  header: { font: 5, fill: BUE.navy, border: 2, align: 'center', wrap: true },
  title: { font: 2, fill: null, border: 0 },
  muted: { font: 3, fill: null, border: 0 },
  present: { font: 0, fill: 'DCF5E3', border: 1, align: 'center' },
  absent: { font: 1, fill: 'FBDADA', border: 1, align: 'center' },
  excused: { font: 0, fill: 'E8E8E8', border: 1, align: 'center' },
  pending: { font: 3, fill: null, border: 1, align: 'center' },
  warning1: { font: 1, fill: 'FFF4D6', border: 1 },
  warning2: { font: 1, fill: 'FFE2C7', border: 1 },
  barred: { font: 4, fill: 'F9C9C9', border: 1 },
  ok: { font: 0, fill: 'DCF5E3', border: 1 },
  banner: { font: 6, fill: BUE.navy, border: 0, align: 'left' },
  bannerSub: { font: 7, fill: BUE.navy, border: 0, align: 'left' },
  accent: { font: 0, fill: BUE.red, border: 0 },
  section: { font: 8, fill: BUE.tint, border: 0, align: 'left' },
  label: { font: 15, fill: 'F4F6FA', border: 1, align: 'left' },
  num: { font: 0, fill: null, border: 1, align: 'center' },
  text: { font: 0, fill: null, border: 1, align: 'left', wrap: true },
  zebra: { font: 0, fill: 'F6F8FB', border: 1, align: 'left' },
  zebraNum: { font: 0, fill: 'F6F8FB', border: 1, align: 'center' },
  p1: { font: 0, fill: 'E3ECFB', border: 1, align: 'center' },
  p2: { font: 0, fill: 'EEE8FB', border: 1, align: 'center' },
  demo: { font: 0, fill: 'E2F5EC', border: 1, align: 'center' },
  total: { font: 15, fill: BUE.gold, border: 1, align: 'center' },
  module: { font: 1, fill: 'FDE9EC', border: 1, align: 'center' },
  hp1: { font: 5, fill: '2F5597', border: 2, align: 'center', wrap: true },
  hp2: { font: 5, fill: '6A4C9C', border: 2, align: 'center', wrap: true },
  hdemo: { font: 5, fill: '1F7A5A', border: 2, align: 'center', wrap: true },
  htotal: { font: 5, fill: BUE.red, border: 2, align: 'center', wrap: true },
  gA: { font: 9, fill: 'C6EFCE', border: 1, align: 'center' },
  gB: { font: 10, fill: 'DDEBF7', border: 1, align: 'center' },
  gC: { font: 11, fill: 'FFF2CC', border: 1, align: 'center' },
  gD: { font: 12, fill: 'FCE4D6', border: 1, align: 'center' },
  gF: { font: 13, fill: 'F8CBAD', border: 1, align: 'center' },
  note: { font: 14, fill: null, border: 0, align: 'left', wrap: false },
  live: { font: 1, fill: 'FFF4D6', border: 1, align: 'center' },
  done: { font: 9, fill: 'DCF5E3', border: 1, align: 'center' },
  link: { font: 16, fill: null, border: 0, align: 'left' },
};
const FILL_LIST = [...new Set(Object.values(XF).map((x) => x.fill).filter((f): f is string => !!f))];
const fillId = (f: string | null) => (f ? FILL_LIST.indexOf(f) + 2 : 0);
const fill = (rgb: string) => `<fill><patternFill patternType="solid"><fgColor rgb="FF${rgb}"/><bgColor indexed="64"/></patternFill></fill>`;
const side = (rgb: string) => ['left', 'right', 'top', 'bottom'].map((k) => `<${k} style="thin"><color rgb="FF${rgb}"/></${k}>`).join('');

function stylesXml() {
  const xfs = STYLES.map((s) => {
    const x = XF[s];
    return `<xf numFmtId="${x.fmt ?? 0}" fontId="${x.font}" fillId="${fillId(x.fill)}" borderId="${x.border}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"${x.fmt ? ' applyNumberFormat="1"' : ''}><alignment vertical="center"${x.align ? ` horizontal="${x.align}"` : ''} wrapText="${x.wrap ? 1 : 0}"/></xf>`;
  });
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="0.##;-0.##;0"/></numFmts>
<fonts count="${FONTS.length}">${FONTS.join('')}</fonts>
<fills count="${FILL_LIST.length + 2}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${FILL_LIST.map(fill).join('')}</fills>
<borders count="3"><border><left/><right/><top/><bottom/><diagonal/></border><border>${side('D0D7E2')}<diagonal/></border><border>${side('FFFFFF')}<diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
}

function cellXml(cell: XCell, ref: string): string {
  const { v, s, f } = cell !== null && typeof cell === 'object' ? cell : { v: cell ?? null, s: undefined, f: undefined };
  const style = STYLES.indexOf(s ?? 'default');
  if (f) return `<c r="${ref}" s="${style}"${typeof v === 'string' ? ' t="str"' : ''}><f>${esc(f)}</f>${v === null || v === undefined || v === '' ? '' : `<v>${esc(String(v))}</v>`}</c>`;
  if (v === null || v === undefined || v === '') return style ? `<c r="${ref}" s="${style}"/>` : '';
  if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}" s="${style}"><v>${v}</v></c>`;
  return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${esc(String(v))}</t></is></c>`;
}

function sheetXml(sheet: XSheet, index: number): string {
  const rows = sheet.rows.map((row, r) => {
    const ht = sheet.heights?.[r + 1];
    return `<row r="${r + 1}"${ht ? ` ht="${ht}" customHeight="1"` : ''}>${row.map((c, i) => cellXml(c, `${colName(i)}${r + 1}`)).join('')}</row>`;
  }).join('');
  const fr = sheet.freezeRows ?? 0, fc = sheet.freezeCols ?? 0;
  const pane = fr || fc
    ? `<pane${fc ? ` xSplit="${fc}"` : ''}${fr ? ` ySplit="${fr}"` : ''} topLeftCell="${colName(fc)}${fr + 1}" activePane="${fr && fc ? 'bottomRight' : fr ? 'bottomLeft' : 'topRight'}" state="frozen"/>`
    : '';
  const cols = sheet.widths?.length ? `<cols>${sheet.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` : '';
  const pr = sheet.tab || sheet.print ? `<sheetPr>${sheet.tab ? `<tabColor rgb="FF${sheet.tab}"/>` : ''}${sheet.print ? '<pageSetUpPr fitToPage="1"/>' : ''}</sheetPr>` : '';
  const merges = sheet.merges?.length ? `<mergeCells count="${sheet.merges.length}">${sheet.merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : '';
  const print = sheet.print
    ? `<printOptions horizontalCentered="1"/><pageMargins left="0.4" right="0.4" top="0.6" bottom="0.6" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="${sheet.print.landscape ? 'landscape' : 'portrait'}" fitToWidth="1" fitToHeight="0"/><headerFooter><oddHeader>${esc(`&L&"Calibri,Bold"&K${BUE.navy}${sheet.print.header ?? 'The British University in Egypt'}&R&D &T`)}</oddHeader><oddFooter>${esc('&LFaculty of Informatics && Computer Science&RPage &P of &N')}</oddFooter></headerFooter>`
    : '';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
${pr}<sheetViews><sheetView workbookViewId="0"${sheet.noGrid ? ' showGridLines="0"' : ''}${index === 0 ? ' tabSelected="1"' : ''}>${pane}</sheetView></sheetViews>${cols}<sheetData>${rows}</sheetData>${sheet.filter ? `<autoFilter ref="${sheet.filter}"/>` : ''}${merges}${print}${sheet.image ? '<drawing r:id="rId1"/>' : ''}
</worksheet>`;
}

const drawingXml = (img: NonNullable<XSheet['image']>) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<xdr:oneCellAnchor><xdr:from><xdr:col>${img.col}</xdr:col><xdr:colOff>76200</xdr:colOff><xdr:row>${img.row}</xdr:row><xdr:rowOff>57150</xdr:rowOff></xdr:from><xdr:ext cx="${img.width * 9525}" cy="${img.height * 9525}"/>
<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="2" name="Logo" descr="The British University in Egypt"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${img.width * 9525}" cy="${img.height * 9525}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>
</xdr:wsDr>`;

/** Print titles (rows repeated on every printed page) and AutoFilter names, as Excel stores them. */
function definedNames(sheets: XSheet[], names: string[]) {
  const q = (n: string) => `'${n.replace(/'/g, "''")}'`;
  const abs = (ref: string) => ref.replace(/([A-Z]+)(\d+)/g, '$$$1$$$2');
  const items = sheets.flatMap((s, i) => [
    ...(s.print?.repeatRows ? [`<definedName name="_xlnm.Print_Titles" localSheetId="${i}">${esc(`${q(names[i])}!${s.print.repeatRows}`)}</definedName>`] : []),
    ...(s.filter ? [`<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${esc(`${q(names[i])}!${abs(s.filter)}`)}</definedName>`] : []),
  ]);
  return items.length ? `<definedNames>${items.join('')}</definedNames>` : '';
}

/** Builds the .xlsx file. */
export async function buildXlsx(sheets: XSheet[]): Promise<Uint8Array> {
  const names = sheetNames(sheets.map((s) => s.name));
  const files: { name: string; input: string }[] = [
    { name: '[Content_Types].xml', input: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="png" ContentType="image/png"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('\n')}
${sheets.map((s, i) => (s.image ? `<Override PartName="/xl/drawings/drawing${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>` : '')).join('')}
</Types>` },
    { name: '_rels/.rels', input: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', input: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>${names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>
${definedNames(sheets, names)}
<calcPr calcId="191029" fullCalcOnLoad="1"/>
</workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', input: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('\n')}
<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>` },
    { name: 'xl/styles.xml', input: stylesXml() },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, input: sheetXml(s, i) })),
    ...sheets.flatMap((s, i) => (s.image ? [
      { name: `xl/worksheets/_rels/sheet${i + 1}.xml.rels`, input: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing${i + 1}.xml"/></Relationships>` },
      { name: `xl/drawings/drawing${i + 1}.xml`, input: drawingXml(s.image) },
      { name: `xl/drawings/_rels/drawing${i + 1}.xml.rels`, input: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image${i + 1}.png"/></Relationships>` },
    ] : [])),
  ];
  const media = sheets.flatMap((s, i) => (s.image ? [{ name: `xl/media/image${i + 1}.png`, data: s.image.png }] : []));
  return zip([...files.map((f) => ({ name: f.name, data: new TextEncoder().encode(f.input) })), ...media]);
}

/** A plain zip archive (deflate, no data descriptors, no Zip64): what Excel expects inside an .xlsx. */
export function zip(entries: { name: string; data: Uint8Array }[], when = new Date()): Uint8Array {
  // MS-DOS date and time, as zip headers store them
  const dosTime = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
  const dosDate = ((Math.max(1980, when.getFullYear()) - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = new TextEncoder().encode(e.name);
    const packed = deflateRawSync(e.data, { level: 6 });
    const crc = crc32(e.data) >>> 0;
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); // local file header
    local.setUint16(4, 20, true); // version needed: 2.0 (deflate)
    local.setUint16(6, 0x0800, true); // flags: UTF-8 names
    local.setUint16(8, 8, true); // method: deflate
    local.setUint16(10, dosTime, true);
    local.setUint16(12, dosDate, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, packed.length, true);
    local.setUint32(22, e.data.length, true);
    local.setUint16(26, name.length, true);
    local.setUint16(28, 0, true);
    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true); // central directory header
    dir.setUint16(4, 20, true); // made by
    dir.setUint16(6, 20, true); // version needed
    dir.setUint16(8, 0x0800, true);
    dir.setUint16(10, 8, true);
    dir.setUint16(12, dosTime, true);
    dir.setUint16(14, dosDate, true);
    dir.setUint32(16, crc, true);
    dir.setUint32(20, packed.length, true);
    dir.setUint32(24, e.data.length, true);
    dir.setUint16(28, name.length, true);
    // extra length, comment length, disk number, internal attrs, external attrs: all 0
    dir.setUint32(42, offset, true); // where the local header starts
    parts.push(new Uint8Array(local.buffer), name, packed);
    central.push(new Uint8Array(dir.buffer), name);
    offset += 30 + name.length + packed.length;
  }
  const dirSize = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); // end of central directory
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, dirSize, true);
  end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of all) { out.set(p, at); at += p.length; }
  return out;
}
