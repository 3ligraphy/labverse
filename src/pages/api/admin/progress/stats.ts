/**
 * GET /api/admin/progress/stats?module=…            — the module's statistics as an Excel workbook
 * GET /api/admin/progress/stats?module=…&lab=…&csv=students|questions — one lab's table as CSV
 */
import type { APIRoute } from 'astro';
import { isAdmin, noStore } from '@/lib/attendance/server';
import { access } from '@/lib/accounts/access';
import { canOnLab } from '@/lib/accounts/labscope';
import { hubData } from '@/lib/accounts/hub';
import { buildStats } from '@/lib/progress/server';
import { statsCsv, statsSheets } from '@/lib/progress/stats-export';
import { buildXlsx } from '@/lib/xlsx';

export const prerender = false;

const file = (body: BodyInit, type: string, name: string) =>
  new Response(body, { headers: { 'content-type': type, 'content-disposition': `attachment; filename="${name}"`, ...noStore } });

export const GET: APIRoute = async ({ cookies, url }) => {
  if (!isAdmin(cookies)) return new Response('Unauthorised', { status: 401 });
  const a = await access(cookies);
  const module = url.searchParams.get('module') ?? 'mobile-development';
  if (!a.can('module.progress', module)) return new Response('Not allowed', { status: 403 });
  const card = (await hubData()).cards.find((c) => c.slug === module);
  if (!card) return new Response('No such module', { status: 404 });
  const stats = await buildStats(module, (lab) => canOnLab(a, 'module.progress', lab));
  if (!stats) return new Response('No data', { status: 404 });
  const slug = module.replace(/[^a-z0-9-]/gi, '');

  const table = url.searchParams.get('csv');
  if (table) {
    const lab = stats.labs.find((l) => l.lab === url.searchParams.get('lab'));
    if (!lab || (table !== 'students' && table !== 'questions')) return new Response('No such table', { status: 404 });
    return file('\uFEFF' + statsCsv(lab, table), 'text/csv; charset=utf-8', `${lab.lab.replace(/[^a-z0-9-]/gi, '')}-${table}.csv`);
  }
  return file(await buildXlsx(statsSheets(stats, { module: card.title })) as BodyInit, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `${slug}-statistics.xlsx`);
};
