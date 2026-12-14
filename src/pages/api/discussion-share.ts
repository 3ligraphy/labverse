/**
 * /api/discussion-share — private links to one group's discussion analysis page (/discussion-report).
 *   POST { action: 'list', module }            admins: every group's current link
 *   POST { action: 'link', module, group }     admins: create the group's link (or return the existing one)
 *   POST { action: 'renew', module, group }    admins: replace it (the old link stops working)
 *   POST { action: 'revoke', module, group }   admins: switch it off
 */
import type { APIRoute } from 'astro';
import { access } from '@/lib/accounts/access';
import { moduleSlug } from '@/lib/discussion/core';
import { configFor, discussionRole } from '@/lib/discussion/server';
import { newShareToken, shareKey, shareUrl, type ShareLinks } from '@/lib/discussion/share';
import { getFilesStore } from '@/lib/project-files/server';

export const prerender = false;
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store, private' } });

export const POST: APIRoute = async ({ request, url, cookies }) => {
  if (request.headers.get('origin') !== url.origin) return reply({ error: 'Invalid origin.' }, 403);
  const body = await request.json().catch(() => ({})) as Record<string, unknown>;
  const module = typeof body.module === 'string' ? body.module : '';
  if (!moduleSlug(module)) return reply({ error: 'Invalid module.' }, 400);
  const store = getFilesStore();
  if (!store) return reply({ error: 'Share links need the database.' }, 503);
  const a = await access(cookies);
  if (discussionRole(a, module) !== 'admin') return reply({ error: 'Only course admins can manage share links.' }, 403);
  const key = shareKey(module);
  const links = (await store.getGroupData<ShareLinks>(key)) ?? {};
  const out = (l: ShareLinks) => Object.fromEntries(Object.entries(l).map(([g, v]) => [g, { url: shareUrl(url.origin, module, Number(g), v.token), at: v.at, by: v.by }]));
  if (body.action === 'list') return reply({ links: out(links) });
  const group = Number(body.group);
  const config = await configFor(store, module);
  if (!config.teams.some((t) => t.number === group)) return reply({ error: 'Unknown group.' }, 404);
  const g = String(group);
  if (body.action === 'link' || body.action === 'renew') {
    if (body.action === 'link' && links[g]) return reply({ url: shareUrl(url.origin, module, group, links[g].token), at: links[g].at });
    const link = { token: newShareToken(), at: new Date().toISOString(), by: a.by };
    await store.updateGroupData<ShareLinks>(key, (v) => ({ ...((v as ShareLinks | null) ?? {}), [g]: link }));
    return reply({ url: shareUrl(url.origin, module, group, link.token), at: link.at });
  }
  if (body.action === 'revoke') {
    await store.updateGroupData<ShareLinks>(key, (v) => { const next = { ...((v as ShareLinks | null) ?? {}) }; delete next[g]; return next; });
    return reply({ ok: true });
  }
  return reply({ error: 'Unknown action.' }, 400);
};
