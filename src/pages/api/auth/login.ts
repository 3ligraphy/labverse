/**
 * POST /api/auth/login — { email, password } → signs in a doctor, TA or student (rate-limited: see AUTH_LIMITS).
 * With `link`, the Google / Apple identity waiting in the browser is connected to that account too.
 */
import type { APIRoute } from 'astro';
import { getSecret } from 'astro:env/server';
import { clientIp } from '@/lib/attendance/server';
import { getProgressStore, json } from '@/lib/progress/server';
import { AUTH_LIMITS, loginThrottle, normalEmail } from '@/lib/accounts/core';
import { safePath } from '@/lib/accounts/oauth';
import { endPendingSocial, getAccountStore, pendingSocial, publicUser, startUserSession } from '@/lib/accounts/server';
import { OUTAGE } from '@/lib/outage';
import { databaseDown } from '@/lib/outage-server';

export const prerender = false;

export const POST: APIRoute = async ({ request, cookies, url, clientAddress, redirect }) => {
  const store = getAccountStore();
  if (!store) return json({ error: 'Accounts are not set up on this site yet.' }, 503);
  const isJson = (request.headers.get('content-type') ?? '').includes('application/json');
  const body = isJson
    ? ((await request.json().catch(() => ({}))) as { email?: unknown; password?: unknown; link?: unknown })
    : Object.fromEntries(await request.formData().catch(() => new FormData()));
  const social = body.link ? pendingSocial(cookies) : null;
  if (body.link && !social) return json({ error: 'That took too long. Go back and choose Google or Apple again.' }, 410);
  try {
    // "ali.motawea" means ali.motawea@bue.edu.eg (the domain can be changed with LOGIN_DOMAIN)
    const raw = normalEmail(body.email);
    const email = raw.includes('@') ? raw : `${raw}@${getSecret('LOGIN_DOMAIN') || 'bue.edu.eg'}`;
    const limits = getProgressStore();
    const failKey = `login:fail:${email}`;
    const [network, failures] = await Promise.all([
      limits?.hit(`login:net:${clientIp(request, clientAddress)}`, 600).catch(() => 0) ?? 0,
      limits?.count(failKey).catch(() => 0) ?? 0,
    ]);
    const throttled = loginThrottle({ network, failures });
    if (throttled) return json({ error: throttled }, 429);
    const user = await store.login(email, String(body.password ?? ''));
    if (!user) {
      await limits?.hit(failKey, AUTH_LIMITS.loginFailureWindowSec).catch(() => 0);
      return json({ error: 'Wrong email or password, or the account is disabled.' }, 401);
    }
    if (social) {
      await store.connect(user.id, social);
      endPendingSocial(cookies);
    }
    startUserSession(cookies, user, url.protocol === 'https:');
    if (!isJson) {
      return redirect(safePath(url.searchParams.get('next')) || (user.role === 'student' ? '/' : '/admin'), 303);
    }
    return json({ user: publicUser(user) });
  } catch (error) {
    console.error('[accounts] login failed', error);
    // say so when the course database is down: the password was never checked, so "try again" would mislead
    const down = await databaseDown();
    return down ? json({ error: OUTAGE.signIn, offline: true }, 503) : json({ error: 'Could not sign in. Try again.' }, 500);
  }
};
