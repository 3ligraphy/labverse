/**
 * WebSocket: tells an open discussion page (the TA's or the students' screen) the moment its group changes, so it
 * reloads at once instead of waiting for its next poll. Messages carry no discussion data, only {t: 'changed'}:
 * the page then reads the group through /api/discussion, which keeps every permission check in one place.
 *
 *   wss://…/api/discussion-live?module=…&group=12          staff (signed in as a discussion admin or TA)
 *   wss://…/api/discussion-live?module=…&stage&id=231712   the students' screen, by any member's student ID
 *
 * Outside a Vercel runtime that supports WebSocket upgrades (a laptop running astro dev) this answers 426 and the
 * pages keep polling.
 */
import type { APIRoute } from 'astro';
import { experimental_upgradeWebSocket } from '@vercel/functions';
import { access } from '@/lib/accounts/access';
import { getFilesStore } from '@/lib/project-files/server';
import { canBook, defaultModule, moduleSlug, studentId } from '@/lib/discussion/core';
import { configFor, discussionRole } from '@/lib/discussion/server';
import { watch } from '@/lib/discussion/live';

export const prerender = false;

/** a connection ends before the function's time limit (astro.config.mjs); the page reconnects at once */
const LIFETIME_MS = 280_000;

export const GET: APIRoute = async ({ request, url, cookies }) => {
  const plain = (status: number, message: string) => new Response(message, { status, headers: { 'cache-control': 'no-store' } });
  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return plain(426, 'WebSocket only.');
  const module = url.searchParams.get('module') ?? defaultModule;
  if (!moduleSlug(module)) return plain(400, 'Invalid module.');
  const store = getFilesStore();
  if (!store) return plain(503, 'No database.');
  const config = await configFor(store, module);
  let group = Number(url.searchParams.get('group'));
  if (url.searchParams.has('stage')) {
    const id = (url.searchParams.get('id') ?? '').trim().toUpperCase();
    const team = studentId(id) ? config.teams.find((t) => canBook(t, id)) : undefined;
    if (!team) return plain(404, 'Unknown student.');
    group = team.number;
  } else {
    if (!discussionRole(await access(cookies), module)) return plain(401, 'Staff sign-in required.');
    if (!config.teams.some((t) => t.number === group)) return plain(404, 'Unknown group.');
  }
  try {
    return await experimental_upgradeWebSocket((ws) => {
      const send = (message: object) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message)); };
      const stop = watch(store, module, group, () => send({ t: 'changed' }));
      const end = setTimeout(() => ws.close(4000, 'reconnect'), LIFETIME_MS);
      ws.on('message', (data) => { if (String(data) === 'ping') send({ t: 'pong' }); });
      ws.on('close', () => { stop(); clearTimeout(end); });
      ws.on('error', () => { stop(); clearTimeout(end); });
      send({ t: 'hello', group });
    }, { maxPayload: 1024 });
  } catch (error) {
    // not on a runtime with WebSocket upgrades (local dev): the pages fall back to polling
    console.warn('[discussion-live] no WebSocket upgrade here', error instanceof Error ? error.message : error);
    return plain(426, 'WebSockets are not available here.');
  }
};
