/**
 * Where Google (GET) and Apple (form POST) send the browser back. A known identity signs in; a new one is kept in a
 * signed cookie and finished on /login?social=finish. The POST comes from Apple's site: src/middleware.ts lets this
 * one address through its cross-site check, and `state` proves the sign-in was started in this browser.
 */
import type { APIRoute } from 'astro';
import { PENDING_COOKIE, PENDING_TTL, STATE_COOKIE, STATE_PATH, appleName, exchangeCode, isProvider, sameState, seal, unseal, type OAuthState } from '@/lib/accounts/oauth';
import { getAccountStore, socialClient, startUserSession, tokenSecret } from '@/lib/accounts/server';
import { databaseDown } from '@/lib/outage-server';

export const prerender = false;

const finish: APIRoute = async ({ params, url, request, cookies, redirect }) => {
  const provider = params.provider;
  const client = isProvider(provider) ? socialClient(provider) : null;
  const secret = tokenSecret();
  const store = getAccountStore();
  if (!isProvider(provider) || !client || !secret || !store) return redirect('/login?social_error=failed', 303);

  const saved = unseal<OAuthState>('oauth-state', cookies.get(STATE_COOKIE)?.value, secret);
  cookies.delete(STATE_COOKIE, { path: STATE_PATH });
  const next = saved?.next ? `&next=${encodeURIComponent(saved.next)}` : '';
  const fail = (code: string) => redirect(`/login?social_error=${code}${next}`, 303);

  const form = request.method === 'POST' ? await request.formData().catch(() => new FormData()) : null;
  const param = (k: string) => String((form ?? url.searchParams).get(k) ?? '');
  if (!saved || saved.provider !== provider || !sameState(param('state'), saved.state)) return fail('expired');
  if (param('error')) return fail(['access_denied', 'user_cancelled_authorize'].includes(param('error')) ? 'cancelled' : 'failed');

  let who;
  try {
    who = await exchangeCode(saved, client, url.origin, param('code'));
  } catch (error) {
    console.error(`[accounts] ${provider} sign-in failed`, error);
    return fail('failed');
  }
  try {
    const user = await store.byIdentity(who.provider, who.subject);
    if (user) {
      if (!user.active) return fail('disabled');
      await store.signedIn(user.id);
      startUserSession(cookies, user, url.protocol === 'https:');
      return redirect(saved.next || (user.role === 'student' ? '/' : '/admin'), 303);
    }
  } catch (error) {
    console.error(`[accounts] ${provider} sign-in failed`, error);
    return fail((await databaseDown()) ? 'offline' : 'failed');
  }
  if (!who.email || !who.verified) return fail('email');
  const pending = { provider: who.provider, subject: who.subject, email: who.email, name: who.name || appleName(param('user')) };
  cookies.set(PENDING_COOKIE, seal('oauth-pending', pending, secret, PENDING_TTL), {
    path: '/', httpOnly: true, secure: url.protocol === 'https:', sameSite: 'lax', maxAge: PENDING_TTL,
  });
  return redirect(`/login?social=finish${next}`, 303);
};

export const GET = finish;
export const POST = finish;
