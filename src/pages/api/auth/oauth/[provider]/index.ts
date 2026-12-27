/** GET /api/auth/oauth/google|apple?next=/path — sends the browser to the provider (see src/lib/accounts/oauth.ts). */
import type { APIRoute } from 'astro';
import { STATE_COOKIE, STATE_PATH, STATE_TTL, authorizeUrl, isProvider, newState, safePath, seal } from '@/lib/accounts/oauth';
import { getAccountStore, socialClient, tokenSecret } from '@/lib/accounts/server';

export const prerender = false;

export const GET: APIRoute = ({ params, url, cookies, redirect }) => {
  const provider = params.provider;
  const client = isProvider(provider) ? socialClient(provider) : null;
  const secret = tokenSecret();
  if (!isProvider(provider) || !client || !secret || !getAccountStore()) return redirect('/login?social_error=failed', 303);
  const state = newState(provider, safePath(url.searchParams.get('next')));
  // Apple answers with a POST from its own site, and browsers only send a cookie along with that when it is SameSite=None
  const crossSite = provider === 'apple';
  cookies.set(STATE_COOKIE, seal('oauth-state', state, secret, STATE_TTL), {
    path: STATE_PATH, httpOnly: true, secure: crossSite || url.protocol === 'https:', sameSite: crossSite ? 'none' : 'lax', maxAge: STATE_TTL,
  });
  return redirect(authorizeUrl(state, client, url.origin), 303);
};
