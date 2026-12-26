import { moduleSections, moduleSectionHref, PSYCHOLOGY_MODULE, AI_FOR_CODING_MODULE } from './module-sections.ts';
import aiRubric from '../../content/data/ai-for-coding-rubric.md?raw';
import { psychologySetup } from './psychology-guide.ts';
import type { CompiledLab } from './core.ts';
import { labs as wirelessLabs, lectures as wirelessLectures, wirelessModule } from '../wireless/module.ts';
/** k: kind · t: title · d: one line · u: address · s: more words to find it by · m: small print · g: the module it belongs to */
export type SearchItem = { k: string; t: string; d: string; u: string; s?: string; m?: string; g?: string };

export function moduleSearchItems(slug: string, title: string, labs: { slug: string; compiled: CompiledLab }[], preview = false): SearchItem[] {
  const items: SearchItem[] = moduleSections(slug).map((section) => ({
    k: 'Page', t: section, d: title, u: moduleSectionHref(slug, section, preview),
  }));
  for (const lab of labs) {
    const href = `/${encodeURIComponent(slug)}/${encodeURIComponent(lab.slug)}${preview ? '?preview' : ''}`;
    items.push({ k: 'Lab', t: lab.compiled.meta.title, d: lab.compiled.meta.description, u: href, s: lab.compiled.meta.objectives.join(' ') });
    for (const block of lab.compiled.blocks) if (block.kind === 'task') {
      items.push({ k: 'Lab', t: `Task ${block.n} · ${block.title}`, d: lab.compiled.meta.title,
        u: `${href}#task-${block.n.replaceAll('.', '-')}`, s: block.body, m: block.time });
    }
  }
  if (slug === PSYCHOLOGY_MODULE) psychologySetup.forEach((step, i) => items.push({
    k: 'Setup', t: step.title, d: step.check, s: [...step.steps, step.help].join(' '),
    u: `${moduleSectionHref(slug, 'setup', preview)}#setup-${i + 1}`, m: step.time,
  }));
  // the module rubric: one result per section, so "viva", "marking" or "capstone" lead to it
  if (slug === AI_FOR_CODING_MODULE) for (const part of aiRubric.split(/^## /m).slice(1)) {
    const [heading, ...body] = part.split('\n');
    const id = heading.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    items.push({ k: 'Rubric', t: heading.trim(), d: `${title} · Rubric`, s: body.join(' ').replace(/[|*`#-]+/g, ' ').replace(/\s+/g, ' ').trim(), u: `${moduleSectionHref(slug, 'rubric', preview)}#${id}` });
  }
  return items;
}

/** What the site itself has, outside every module. */
const SITE_PAGES: SearchItem[] = [
  { k: 'Page', t: 'All modules', d: 'Every module, by faculty and year', u: '/modules' },
  { k: 'Page', t: 'Code editor', d: 'Write and run code in the browser, with a phone for React Native', u: '/ide', s: 'buenova code ide javascript typescript python c++ emulator' },
  { k: 'Page', t: 'Your account', d: 'Your name, student ID and password', u: '/account', s: 'profile sign in log in settings password' },
  { k: 'Page', t: 'Home', d: 'Your modules and your progress', u: '/' },
];
const SHORT = 240;

export type SiteModule = { slug: string; title: string; code?: string; description?: string; href: string; count?: number; labs?: { slug: string; compiled: CompiledLab }[] };

/**
 * One index for the whole site: its own pages, every module, and each module's sections, labs and tasks (`g` names the
 * module). The built-in course brings its own index (/search-index.json), so only its entry is here. Leave `labs` out
 * for a module whose labs are locked.
 */
export function siteSearchItems(modules: SiteModule[]): SearchItem[] {
  const moduleItem = (m: SiteModule, labs: number): SearchItem => ({
    k: 'Module', t: m.title, d: m.description ?? '', u: m.href, s: m.code, m: labs ? `${labs} lab${labs === 1 ? '' : 's'}` : m.code });
  const wireless: SiteModule = { slug: wirelessModule.slug, title: wirelessModule.title, description: 'Interactive lectures and guided question sheets', href: '/wireless' };
  return [
    ...modules.map((m) => moduleItem(m, m.count ?? m.labs?.length ?? 0)),
    moduleItem(wireless, wirelessLabs.length),
    ...SITE_PAGES,
    ...modules.flatMap((m) => (m.labs ? moduleSearchItems(m.slug, m.title, m.labs) : [])
      // the module's own page is already there as the module
      .filter((i) => i.u !== m.href)
      .map((i) => ({ ...i, g: m.title, ...(i.s ? { s: i.s.replace(/\s+/g, ' ').slice(0, SHORT) } : {}) }))),
    ...[...wirelessLectures, ...wirelessLabs].map((i) => ({
      k: i.kind === 'lecture' ? 'Lecture' : 'Lab', t: `${i.code} · ${i.title}`, d: i.summary.slice(0, SHORT), u: i.href, s: i.topics.join(' '), g: wirelessModule.title })),
  ];
}
