import type { APIRoute } from 'astro';
import { BUILT_IN_MODULE, loadModule } from '@/lib/platform/server';
import { moduleAccess } from '@/lib/accounts/enrolment';
import { hubData } from '@/lib/accounts/hub';
import { isAdmin } from '@/lib/attendance/server';
import { moduleSearchItems, siteSearchItems } from '@/lib/platform/search';
import { labKey } from '@/lib/platform/core';
import { claimedByFileLab } from '@/lib/lab/claimed';

export const prerender = false;

/** a module's labs, without the ones now written as file labs */
const labsOf = (slug: string, data: NonNullable<Awaited<ReturnType<typeof loadModule>>>) =>
  data.items.filter(({ lab }) => !claimedByFileLab(labKey(slug, lab.slug))).map(({ lab, compiled }) => ({ slug: lab.slug, compiled }));

/**
 * GET /api/search               → every module (public, the same for everyone: a locked module's labs are left out)
 * GET /api/search?module=<slug> → one module, for its own pages (staff also get drafts with &preview, and locked labs)
 */
export const GET: APIRoute = async ({ url, cookies }) => {
  const json = (items: unknown, cache = 'private, no-store') => new Response(JSON.stringify(items), { headers: { 'Content-Type': 'application/json', 'Cache-Control': cache } });
  const slug = url.searchParams.get('module');
  if (!slug) {
    const { cards } = await hubData();
    const modules = await Promise.all(cards.map(async (c) => {
      const data = c.builtIn || c.locked ? null : await loadModule(c.slug).catch(() => null);
      return { slug: c.slug, title: c.slug === BUILT_IN_MODULE.slug ? BUILT_IN_MODULE.title : c.title, code: c.code, description: c.description, href: c.href, count: c.labs, labs: data ? labsOf(c.slug, data) : undefined };
    }));
    return json(siteSearchItems(modules), 'public, max-age=60, s-maxage=120, stale-while-revalidate=600');
  }
  if (!(await moduleAccess(cookies, slug)).ok) return json([]);
  const preview = isAdmin(cookies) && url.searchParams.has('preview');
  const data = await loadModule(slug, { drafts: preview });
  if (!data) return json([]);
  return json(moduleSearchItems(slug, data.meta.title || data.module.title, labsOf(slug, data), preview));
};
