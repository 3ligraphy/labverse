import type { Criterion } from '@/lib/discussion/core';

export async function importDiscussionRubric(file: File, draft: (document: string) => Promise<Criterion[]>) {
  if (file.size > 8 * 1024 * 1024) throw new Error('Choose a document smaller than 8 MB.');
  const name = file.name.toLowerCase();
  if (name.endsWith('.pdf')) {
    const { loadPdfjs } = await import('./doc-text');
    const { pdfTextRows } = await import('@/lib/project-files/pdf-text');
    const task = (await loadPdfjs()).getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
    try {
      const pdf = await task.promise;
      const lines: string[] = [];
      for (let n = 1; n <= Math.min(30, pdf.numPages); n++) {
        const page = await pdf.getPage(n);
        const content = await page.getTextContent();
        lines.push(...pdfTextRows(content.items.filter((item) => 'str' in item)));
      }
      if (!lines.length) throw new Error('This PDF has no selectable text. Use a text PDF or enter the rubric manually.');
      const components = lines.flatMap((line) => {
        const match = /^(.*?)\s+(\d+(?:\.\d+)?)\s*(?:marks?|points?|pts)\s*$/i.exec(line);
        if (!match?.[1].trim() || /\b(?:sub)?total\b/i.test(match[1])) return [];
        return [{ label: match[1].replace(/[:–-]\s*$/, '').trim(), max: Number(match[2]), guidance: '' }];
      });
      // A coursework brief holds several schemes (phases, report, discussion): the AI picks the discussion one and
      // keeps its marks and deduction rules. A plain "Component 5 marks" list is used as it is when the AI is off.
      const text = lines.join('\n');
      if (/presentation|discussion|viva|phase|deliverable/i.test(text) || components.length < 2) {
        try {
          const drafted = await draft(text.slice(0, 24000));
          if (drafted.length) return drafted;
        } catch (error) {
          if (!components.length) throw error;
        }
      }
      if (components.length) return components;
      throw new Error('No marking scheme was found in this PDF. Enter the components manually.');
    } finally {
      await task.destroy();
    }
  }
  const { readWorkbook, readCsv } = await import('@/lib/marking/xlsx-read');
  const sheets = name.endsWith('.xlsx') ? readWorkbook(new Uint8Array(await file.arrayBuffer()))
    : name.endsWith('.csv') ? [readCsv(await file.text())] : [];
  for (const sheet of sheets) {
    const rows = new Map<number, Map<string, string>>();
    for (const [key, cell] of sheet.cells) {
      const match = /^([A-Z]+)(\d+)$/.exec(key);
      if (!match) continue;
      const row = Number(match[2]);
      if (!rows.has(row)) rows.set(row, new Map());
      rows.get(row)!.set(match[1], String(cell ?? '').trim());
    }
    const ordered = [...rows].sort(([a], [b]) => a - b);
    for (const [number, row] of ordered) {
      const column = (pattern: RegExp) => [...row].find(([, value]) => pattern.test(value))?.[0] ?? '';
      const component = column(/^(component|criterion|criteria|label)$/i);
      const max = column(/^(max|maximum|marks|points|max marks)$/i);
      const guidance = column(/^(guidance|description|notes)$/i);
      if (!component || !max) continue;
      const rubric = ordered.filter(([n, cells]) => n > number && cells.get(component) && cells.get(max))
        .map(([, cells]) => ({ label: cells.get(component)!, max: Number(cells.get(max)), guidance: cells.get(guidance) ?? '' }));
      if (rubric.length) return rubric;
    }
  }
  throw new Error('Use Component and Max column headers with at least one scored row.');
}
