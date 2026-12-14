/**
 * Submissions a TA uploads for a group from the discussion page (a project the students hand over on a USB stick,
 * by email, or bigger than the hand-in form allows). Files go from the browser straight to Vercel Blob (client
 * uploads, multipart), so there is no size cap; the server then reads them as a stream:
 *   .zip    file list, README/docs and source excerpts (generated folders skipped), unzipped as it downloads
 *   .pdf    the text of the first pages
 *   .docx / .pptx   the text of the document or the slides (also when they are inside a .zip)
 *   text    source files, Markdown, text
 * and the assistant writes a short analysis. The extracted evidence also feeds every AI action of the discussion.
 */
import { Unzip, UnzipInflate, strFromU8, unzipSync } from 'fflate';

export type Upload = {
  id: string; name: string; url: string; pathname: string; size: number; by: string; at: string;
  /** what the server could read: files in the archive, code excerpts, document text */
  files?: string[]; code?: { path: string; excerpt: string }[]; text?: string;
  analysis?: UploadAnalysis | null; error?: string;
  /** the hand-in entry it was registered as (so the Project tab, the emulator and the hand-ins list show it) */
  handIn?: string;
};
export type UploadAnalysis = { summary: string; features: string[]; stack: string[]; structure: string; quality: string; aiSignals: string[]; questions: string[] };

const codePath = /\.(?:tsx?|jsx?|mjs|cjs|swift|kt|kts|java|dart|py|cs|vue|svelte|sql|php|rb|go|rs|c|cc|cpp|h|hpp|m|xml|gradle|json|ya?ml|html|css|scss)$/i;
const docPath = /(?:^|\/)(?:readme|changelog|design|architecture|report)[^/]*\.(?:md|txt|rst)$/i;
const generated = /(?:^|\/)(?:node_modules|vendor|build|dist|out|\.git|\.gradle|\.idea|\.vscode|Pods|DerivedData|\.next|\.expo|__pycache__|\.dart_tool|coverage|android\/app\/build|ios\/build)\//i;
const noisy = /(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|\.min\.(?:js|css)|\.map)$/i;
/** source files worth reading first: app code over config */
const rank = (p: string) => (/(?:^|\/)(?:src|app|lib|screens|components|pages|views|models|services|controllers)\//i.test(p) ? 0 : 1) + (/\.(?:json|ya?ml|xml|gradle|html|css|scss)$/i.test(p) ? 2 : 0);

const MAX_LIST = 600;
const MAX_FILE = 60_000;
const CODE_BUDGET = 220_000;
const EXCERPTS = 26_000;

/** Reads a zip as it downloads: only the files worth reading are inflated, so an archive of any size fits in memory. */
async function readZip(body: ReadableStream<Uint8Array>) {
  const files: string[] = [];
  const picked: { path: string; chunks: Uint8Array[]; size: number }[] = [];
  const reports: { path: string; chunks: Uint8Array[] }[] = [];
  let budget = CODE_BUDGET;
  const unzip = new Unzip((file) => {
    if (file.name.endsWith('/')) return;
    if (files.length < MAX_LIST && !generated.test(file.name)) files.push(file.name);
    const size = file.originalSize ?? 0;
    // reports and slides inside the archive (a PDF, Word or PowerPoint file), read whole
    if (officePath.test(file.name) && !generated.test(file.name) && !/(?:^|\/)__MACOSX\//.test(file.name) && size <= MAX_DOCUMENT && reports.length < MAX_DOCUMENTS) {
      const item = { path: file.name, chunks: [] as Uint8Array[] };
      reports.push(item);
      file.ondata = (err, data) => { if (!err) item.chunks.push(data); };
      file.start();
      return;
    }
    const wanted = !generated.test(file.name) && !noisy.test(file.name) && (codePath.test(file.name) || docPath.test(file.name)) && size <= MAX_FILE && size <= budget;
    if (!wanted) return; // never started: skipped without inflating
    budget -= size;
    const item = { path: file.name, chunks: [] as Uint8Array[], size: 0 };
    picked.push(item);
    file.ondata = (err, data) => { if (!err && item.size < MAX_FILE) { item.chunks.push(data); item.size += data.byteLength; } };
    file.start();
  });
  unzip.register(UnzipInflate);
  const reader = body.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) { unzip.push(new Uint8Array(0), true); break; }
    unzip.push(value);
  }
  const docs = picked.filter((p) => docPath.test(p.path));
  const code = picked.filter((p) => !docPath.test(p.path)).sort((a, b) => rank(a.path) - rank(b.path) || a.path.length - b.path.length);
  let left = EXCERPTS;
  const excerpts = code.flatMap((p) => {
    if (left <= 0) return [];
    const text = strFromU8(Buffer.concat(p.chunks)).slice(0, Math.min(left, 2400));
    left -= text.length;
    return [{ path: p.path, excerpt: text }];
  });
  const readme = docs.map((d) => `# ${d.path}\n${strFromU8(Buffer.concat(d.chunks)).slice(0, 4000)}`).join('\n\n').slice(0, 12000);
  // a PDF and its Word copy say the same: read one file per report name
  const seen = new Set<string>();
  const documents: string[] = [];
  for (const r of [...reports].sort((a, b) => docOrder(a.path) - docOrder(b.path))) {
    const stem = r.path.replace(/\.[^./]+$/, '').toLowerCase();
    if (seen.has(stem)) continue;
    seen.add(stem);
    const body = await documentText(r.path, new Uint8Array(Buffer.concat(r.chunks)));
    if (body) documents.push(`# ${r.path}\n${body}`);
  }
  const text = [...documents, readme].filter(Boolean).join('\n\n').slice(0, 40000);
  return { files, code: excerpts, text };
}

const officePath = /\.(?:pdf|docx|pptx)$/i;
const MAX_DOCUMENT = 40 * 1024 * 1024;
const MAX_DOCUMENTS = 4;
/** reports before slides, PDF before Word (a PDF keeps the layout the student submitted) */
const docOrder = (p: string) => (/\.pptx$/i.test(p) ? 2 : /\.docx$/i.test(p) ? 1 : 0);

const xmlText = (xml: string) => xml
  .replace(/<\/(?:w:p|a:p)>/g, '\n').replace(/<w:tab\/>/g, '\t').replace(/<[^>]+>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&amp;/g, '&');

/** The text of a Word document or of a PowerPoint deck's slides; '' when it cannot be read. */
export function officeText(name: string, bytes: Uint8Array) {
  try {
    const slides = /\.pptx$/i.test(name);
    const parts = unzipSync(bytes, { filter: (f) => slides ? /^ppt\/slides\/slide\d+\.xml$/.test(f.name) : f.name === 'word/document.xml' });
    const names = Object.keys(parts).sort((a, b) => Number(a.replace(/\D/g, '')) - Number(b.replace(/\D/g, '')));
    return names.map((n, i) => (slides ? `[Slide ${i + 1}] ` : '') + xmlText(strFromU8(parts[n])).replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim())
      .join('\n').slice(0, 20000);
  } catch (error) {
    console.warn('[discussion] could not read an Office upload', error instanceof Error ? error.message : error);
    return '';
  }
}

const documentText = async (name: string, bytes: Uint8Array) => (/\.pdf$/i.test(name) ? readPdf(bytes) : officeText(name, bytes));

/** The text of a PDF's first pages (pdf.js without a worker); '' when it cannot be read here. */
async function readPdf(bytes: Uint8Array) {
  try {
    // pdf.js runs its "fake worker" in this thread; importing the worker here puts it in the server bundle
    const g = globalThis as { pdfjsWorker?: unknown };
    // @ts-ignore the worker ships without type declarations
    g.pdfjsWorker ??= await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc = await pdfjs.getDocument({ data: bytes, useWorkerFetch: false, isEvalSupported: false, disableFontFace: true }).promise;
    const pages: string[] = [];
    for (let i = 1; i <= Math.min(doc.numPages, 30); i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      pages.push(content.items.map((it) => ('str' in it ? it.str : '')).join(' '));
      if (pages.join('\n').length > 20000) break;
    }
    return pages.join('\n').replace(/[ \t]+/g, ' ').slice(0, 20000);
  } catch (error) {
    console.warn('[discussion] could not read a PDF upload', error instanceof Error ? error.message : error);
    return '';
  }
}

/** Downloads an uploaded file from Blob (any size) and extracts what the assistant can read. */
export async function readUpload(url: string, name: string): Promise<Pick<Upload, 'files' | 'code' | 'text'> & { error?: string }> {
  return clean(await readRaw(url, name));
}

/** Postgres JSON cannot store NUL or lone surrogates, which PDF text and binary-ish files can contain */
const strip = (t: string) => t.replace(/\u0000/g, '').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
function clean<T extends Pick<Upload, 'files' | 'code' | 'text'> & { error?: string }>(r: T): T {
  return { ...r, ...(r.text !== undefined ? { text: strip(r.text) } : {}), ...(r.files ? { files: r.files.map(strip) } : {}), ...(r.code ? { code: r.code.map((c) => ({ path: strip(c.path), excerpt: strip(c.excerpt) })) } : {}) };
}

async function readRaw(url: string, name: string): Promise<Pick<Upload, 'files' | 'code' | 'text'> & { error?: string }> {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(240_000) });
  if (!response.ok || !response.body) return { error: `Could not download the file (${response.status}).` };
  if (/\.zip$/i.test(name)) return readZip(response.body);
  // documents and single files are read up to a sensible amount; the rest of a huge file is not needed for analysis
  const chunks: Uint8Array[] = [];
  let size = 0;
  const limit = officePath.test(name) ? 60 * 1024 * 1024 : 2 * 1024 * 1024;
  const reader = response.body.getReader();
  while (size < limit) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  await reader.cancel().catch(() => {});
  const bytes = Buffer.concat(chunks, size);
  if (officePath.test(name)) {
    const text = await documentText(name, new Uint8Array(bytes));
    return text ? { text } : { text: '', error: 'Could not read the text of this document.' };
  }
  if (codePath.test(name) || /\.(?:md|txt|rst|csv)$/i.test(name)) return { code: [{ path: name, excerpt: bytes.toString('utf8').slice(0, EXCERPTS) }] };
  return { text: '', error: 'This file type is stored but not read by the assistant (upload a .zip, .pdf, .docx, .pptx or source files).' };
}

export const ANALYSIS_TASK = 'Analyse a student project submission that a TA uploaded before the oral discussion. Use only the evidence given (file list, README/report text, source excerpts). Return JSON {summary, features:[string], stack:[string], structure, quality, aiSignals:[string], questions:[string]}. summary: 3 to 4 sentences on what the project is and how complete it looks. features: up to 8 implemented features you can see in the code. stack: languages, frameworks and libraries. structure: one or two sentences on the architecture and folder layout. quality: one or two sentences on code quality (naming, separation, tests, error handling). aiSignals: up to 5 concrete signs the code may be AI-generated (name the file), [] if none. questions: 5 probing oral questions about THIS code (name files, screens, functions) that test whether the students wrote and understand it.';

export function analysisFrom(raw: Record<string, unknown> | null | undefined): UploadAnalysis | null {
  if (!raw) return null;
  const list = (v: unknown, n: number) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 400)).slice(0, n) : []);
  const str = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : '');
  return { summary: str(raw.summary, 1500), features: list(raw.features, 8), stack: list(raw.stack, 12), structure: str(raw.structure, 600), quality: str(raw.quality, 600), aiSignals: list(raw.aiSignals, 5), questions: list(raw.questions, 6) };
}

/** where a group's TA-uploaded files live in Blob */
export const uploadFolder = (module: string, group: number) => `${(process.env.VERCEL_ENV === 'production' ? 'project-files' : 'project-files-dev')}/discussion/${module}/G${group}`;
