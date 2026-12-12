/**
 * OneDrive sync of the coursework sheet (a personal Microsoft account). An admin connects once ("Connect OneDrive"):
 * Microsoft's sign-in returns a refresh token that is kept server-side. After marks change, the workbook is uploaded
 * over the same file (/LabVerse/<module>-coursework-marks.xlsx), so its view-only share link always shows the latest.
 * Changes are coalesced: one upload at most every SYNC_DELAY_MS, always after the last change.
 *
 * Needs MS_CLIENT_ID and MS_CLIENT_SECRET: an app registration (Azure portal) for personal Microsoft accounts with
 * the redirect URI <site>/api/onedrive and the delegated permissions offline_access, Files.ReadWrite, User.Read.
 */
import { getSecret } from 'astro:env/server';
import { waitUntil } from '@vercel/functions';
import { discussionKey, type Store } from './server.ts';
import { sheetFile } from './coursework-server.ts';

const env = (k: string) => getSecret(k) || undefined;
const AUTH = 'https://login.microsoftonline.com/consumers/oauth2/v2.0';
const GRAPH = 'https://graph.microsoft.com/v1.0';
export const SCOPES = 'offline_access Files.ReadWrite User.Read';
export const SYNC_DELAY_MS = 15_000;

export type Drive = {
  refresh: string; account: string; name: string; connectedAt: string; by: string;
  itemId?: string; webUrl?: string; shareUrl?: string; lastSync?: string; lastError?: string; lastErrorAt?: string;
  /** an upload is queued for this time (coalesces bursts of changes) */ queuedFor?: string;
};
export type DriveStatus = { configured: boolean; connected: boolean; account?: string; name?: string; lastSync?: string; shareUrl?: string; webUrl?: string; lastError?: string; queued?: boolean };

export const oneDriveConfigured = () => Boolean(env('MS_CLIENT_ID') && env('MS_CLIENT_SECRET'));
export const driveKey = (module: string) => `${discussionKey(module)}:onedrive`;
export const redirectUri = (origin: string) => `${origin}/api/onedrive`;
export const fileName = (module: string) => `${module}-coursework-marks.xlsx`;

export function authorizeUrl(origin: string, state: string) {
  const p = new URLSearchParams({ client_id: env('MS_CLIENT_ID')!, response_type: 'code', redirect_uri: redirectUri(origin), response_mode: 'query', scope: SCOPES, state, prompt: 'select_account' });
  return `${AUTH}/authorize?${p}`;
}

async function token(body: Record<string, string>, origin?: string) {
  const res = await fetch(`${AUTH}/token`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env('MS_CLIENT_ID')!, client_secret: env('MS_CLIENT_SECRET')!, scope: SCOPES, ...(origin ? { redirect_uri: redirectUri(origin) } : {}), ...body }),
  });
  const j = await res.json() as { access_token?: string; refresh_token?: string; error_description?: string; error?: string };
  if (!res.ok || !j.access_token) throw new Error(`Microsoft sign-in failed: ${(j.error_description || j.error || res.status).toString().split('\r\n')[0]}`);
  return j as { access_token: string; refresh_token?: string };
}

const graph = async <T>(access: string, path: string, init: RequestInit = {}): Promise<T> => {
  const res = await fetch(path.startsWith('http') ? path : `${GRAPH}${path}`, { ...init, headers: { authorization: `Bearer ${access}`, ...init.headers } });
  if (!res.ok) throw new Error(`OneDrive ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.status === 204 ? (undefined as T) : res.json() as Promise<T>;
};

/** The sign-in callback: exchanges the code, remembers the account and its refresh token. */
export async function connect(store: Store, module: string, origin: string, code: string, by: string): Promise<Drive> {
  const t = await token({ grant_type: 'authorization_code', code }, origin);
  if (!t.refresh_token) throw new Error('Microsoft did not grant offline access. Try connecting again.');
  const me = await graph<{ displayName?: string; userPrincipalName?: string; mail?: string }>(t.access_token, '/me');
  const drive: Drive = { refresh: t.refresh_token, account: me.userPrincipalName || me.mail || '', name: me.displayName || '', connectedAt: new Date().toISOString(), by };
  await store.setGroupData(driveKey(module), drive);
  return drive;
}

export async function disconnect(store: Store, module: string) { await store.setGroupData(driveKey(module), null); }

export async function driveStatus(store: Store, module: string): Promise<DriveStatus> {
  const d = await store.getGroupData<Drive | null>(driveKey(module));
  return { configured: oneDriveConfigured(), connected: Boolean(d?.refresh), ...(d ? { account: d.account, name: d.name, lastSync: d.lastSync, shareUrl: d.shareUrl, webUrl: d.webUrl, lastError: d.lastError, queued: Boolean(d.queuedFor && Date.parse(d.queuedFor) > Date.now() - 60_000) } : {}) };
}

/** Uploads the current workbook now (over the same file) and makes its view-only link once. */
export async function syncNow(store: Store, module: string): Promise<DriveStatus> {
  const key = driveKey(module);
  const d = await store.getGroupData<Drive | null>(key);
  if (!d?.refresh || !oneDriveConfigured()) return driveStatus(store, module);
  try {
    const t = await token({ grant_type: 'refresh_token', refresh_token: d.refresh });
    const bytes = await sheetFile(store, module);
    const item = await graph<{ id: string; webUrl: string }>(t.access_token, `/me/drive/root:/LabVerse/${encodeURIComponent(fileName(module))}:/content?@microsoft.graph.conflictBehavior=replace`, {
      method: 'PUT', headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }, body: new Blob([bytes as Uint8Array<ArrayBuffer>]),
    });
    let shareUrl = d.itemId === item.id ? d.shareUrl : undefined;
    if (!shareUrl) shareUrl = (await graph<{ link: { webUrl: string } }>(t.access_token, `/me/drive/items/${item.id}/createLink`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'view', scope: 'anonymous' }) })).link.webUrl;
    await store.updateGroupData<Drive | null>(key, (v) => {
      const cur = v as Drive | null;
      if (!cur?.refresh) return cur;
      const { lastError: _e, lastErrorAt: _a, queuedFor: _q, ...rest } = cur;
      return { ...rest, refresh: t.refresh_token ?? cur.refresh, itemId: item.id, webUrl: item.webUrl, shareUrl, lastSync: new Date().toISOString() };
    });
  } catch (error) {
    console.error('[onedrive] sync failed', module, error);
    await store.updateGroupData<Drive | null>(key, (v) => { const cur = v as Drive | null; if (!cur) return cur; const { queuedFor: _q, ...rest } = cur; return { ...rest, lastError: (error as Error).message.slice(0, 300), lastErrorAt: new Date().toISOString() }; }).catch(() => {});
  }
  return driveStatus(store, module);
}

/**
 * Marks changed: queue one upload SYNC_DELAY_MS from now unless one is already queued, so a burst of saves gives one
 * upload that includes the last of them. Runs after the response (waitUntil); a no-op when OneDrive is not connected.
 */
export async function syncSoon(store: Store, module: string): Promise<void> {
  if (!oneDriveConfigured()) return;
  const key = driveKey(module);
  const d = await store.getGroupData<Drive | null>(key);
  if (!d?.refresh) return;
  if (d.queuedFor && Date.parse(d.queuedFor) > Date.now() - 60_000) return;
  const when = new Date(Date.now() + SYNC_DELAY_MS).toISOString();
  let mine = false;
  await store.updateGroupData<Drive | null>(key, (v) => {
    const cur = v as Drive | null;
    if (!cur?.refresh || (cur.queuedFor && Date.parse(cur.queuedFor) > Date.now() - 60_000)) { mine = false; return cur; }
    mine = true;
    return { ...cur, queuedFor: when };
  });
  if (!mine) return;
  waitUntil(new Promise((r) => setTimeout(r, SYNC_DELAY_MS)).then(() => syncNow(store, module)).catch((e) => console.error('[onedrive] queued sync failed', e)));
}
