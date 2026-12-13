/**
 * Admin: "Build now" (Admin → Discussion / Marking → a group → Project → App).
 *   POST { item, entry }   starts the App builds workflow (.github/workflows/app-builds.yml) for this one hand-in,
 *                          instead of waiting for the next hourly run. The build shows in the panel a few minutes later.
 * Needs APP_BUILDS_GITHUB_TOKEN on the server: a fine-grained GitHub token with "Actions: read and write" on the
 * site's repo (APP_BUILDS_REPO, default 3ligraphy/labverse). The token stays on the server.
 */
import type { APIRoute } from 'astro';
import { canManageSubmissions } from '@/lib/accounts/labscope';
import { json } from '@/lib/progress/server';
import { getFilesStore } from '@/lib/project-files/server';

export const prerender = false;

const env = (name: string) => (import.meta.env[name] as string | undefined) ?? process.env[name];
const WORKFLOW = 'app-builds.yml';
const ID = /^[A-Za-z0-9_-]{1,80}$/;

export const POST: APIRoute = async ({ request, cookies }) => {
  if (!(await canManageSubmissions(cookies))) return json({ error: 'Unauthorized' }, 401);
  const token = env('APP_BUILDS_GITHUB_TOKEN');
  if (!token) return json({ error: 'Build now is not set up on this site (APP_BUILDS_GITHUB_TOKEN is missing). The hourly build still runs.' }, 503);
  const store = getFilesStore();
  if (!store) return json({ error: 'No database is connected.' }, 503);
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const item = String(body.item ?? '');
  const entry = String(body.entry ?? '');
  if (!ID.test(item) || !ID.test(entry)) return json({ error: 'Unknown hand-in.' }, 400);
  try {
    const file = await store.get(item);
    if (!file || !(await store.listEntries(file.id)).some((e) => e.id === entry)) return json({ error: 'Unknown hand-in.' }, 404);
    const repo = env('APP_BUILDS_REPO') || '3ligraphy/labverse';
    const res = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/${WORKFLOW}/dispatches`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'content-type': 'application/json', 'user-agent': 'buenova-build-now' },
      body: JSON.stringify({ ref: env('APP_BUILDS_REF') || 'main', inputs: { item, entry } }),
    });
    if (!res.ok) {
      console.error('[previews] build now: GitHub answered', res.status, await res.text().catch(() => ''));
      return json({ error: `GitHub did not start the build (${res.status}).` }, 502);
    }
    return json({ ok: true });
  } catch (error) {
    console.error('[previews] build now failed', error);
    return json({ error: 'Could not start the build.' }, 500);
  }
};
