/**
 * /api/onedrive — the coursework sheet's OneDrive sync (a personal Microsoft account).
 *   GET  ?module=…&connect                admins: start Microsoft sign-in
 *   GET  ?code=…&state=…                  Microsoft's redirect back (the registered redirect URI)
 *   GET  ?module=…[&token=<sheet key>]    status: staff, or anyone holding the sheet's read-only link
 *   POST ?module=… { action: 'sync' | 'disconnect' }   admins
 */
import type { APIRoute } from 'astro';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { access } from '@/lib/accounts/access';
import { defaultModule, moduleSlug } from '@/lib/discussion/core';
import { discussionKey, discussionRole } from '@/lib/discussion/server';
import { authorizeUrl, connect, disconnect, driveStatus, oneDriveConfigured, syncNow } from '@/lib/discussion/onedrive';
import { getFilesStore } from '@/lib/project-files/server';

export const prerender = false;
const STATE_COOKIE = 'od_state';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store, private' } });
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const back = (module: string, note: string) => `/admin/discussion?module=${encodeURIComponent(module)}&onedrive=${encodeURIComponent(note)}`;

const handle: APIRoute = async ({ request, url, cookies, redirect }) => {
  const store = getFilesStore();
  if (!store) return json({ error: 'OneDrive sync needs the database.' }, 503);
  const a = await access(cookies);

  // Microsoft's redirect back after sign-in
  const code = url.searchParams.get('code');
  const returned = url.searchParams.get('state');
  if (request.method === 'GET' && (code || url.searchParams.has('error')) && returned) {
    const saved = cookies.get(STATE_COOKIE)?.value ?? '';
    cookies.delete(STATE_COOKIE, { path: '/api/onedrive' });
    const [nonce, module] = saved.split('|');
    if (!nonce || !module || !moduleSlug(module) || !same(nonce, returned.split('|')[0] ?? '')) return redirect(back(defaultModule, 'The sign-in expired. Try Connect OneDrive again.'), 303);
    if (discussionRole(a, module) !== 'admin') return redirect(back(module, 'Only course admins can connect OneDrive.'), 303);
    if (!code) return redirect(back(module, `Microsoft sign-in was cancelled (${url.searchParams.get('error_description')?.split('\r\n')[0] ?? url.searchParams.get('error')}).`), 303);
    try {
      const d = await connect(store, module, url.origin, code, a.by);
      await syncNow(store, module);
      return redirect(back(module, `connected:${d.account || d.name}`), 303);
    } catch (error) {
      console.error('[onedrive] connect failed', error);
      return redirect(back(module, (error as Error).message), 303);
    }
  }

  const module = url.searchParams.get('module') ?? defaultModule;
  if (!moduleSlug(module)) return json({ error: 'Invalid module.' }, 400);
  const role = discussionRole(a, module);

  if (request.method === 'GET' && url.searchParams.has('connect')) {
    if (role !== 'admin') return json({ error: 'Only course admins can connect OneDrive.' }, 403);
    if (!oneDriveConfigured()) return redirect(back(module, 'OneDrive is not set up on the server yet (MS_CLIENT_ID and MS_CLIENT_SECRET).'), 303);
    const nonce = randomBytes(18).toString('base64url');
    cookies.set(STATE_COOKIE, `${nonce}|${module}`, { path: '/api/onedrive', httpOnly: true, secure: url.protocol === 'https:', sameSite: 'lax', maxAge: 600 });
    return redirect(authorizeUrl(url.origin, nonce), 302);
  }

  if (request.method === 'GET') {
    // staff, or the holder of the sheet's read-only link (for the badge on the live sheet)
    const given = url.searchParams.get('token') ?? '';
    const link = given ? await store.getGroupData<{ token: string } | null>(`${discussionKey(module)}:sheet`) : null;
    if (!role && !(given && link?.token && same(given, link.token))) return json({ error: 'Not allowed.' }, 401);
    const s = await driveStatus(store, module);
    // the account name is for staff; the link holder sees whether it is synced and the OneDrive link
    return json(role ? s : { configured: s.configured, connected: s.connected, lastSync: s.lastSync, shareUrl: s.shareUrl });
  }

  if (request.headers.get('origin') !== url.origin) return json({ error: 'Invalid origin.' }, 403);
  if (role !== 'admin') return json({ error: 'Only course admins can change the OneDrive sync.' }, 403);
  const body = await request.json().catch(() => ({})) as { action?: string };
  if (body.action === 'disconnect') { await disconnect(store, module); return json(await driveStatus(store, module)); }
  if (body.action === 'sync') return json(await syncNow(store, module));
  return json({ error: 'Unknown action.' }, 400);
};

export const GET = handle;
export const POST = handle;
