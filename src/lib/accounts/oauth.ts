/**
 * ACCOUNTS — "Continue with Google / Apple" (OpenID Connect, authorization-code flow). Server only (node:crypto).
 *   start     /api/auth/oauth/<provider>            state + nonce (+ PKCE for Google) in a signed cookie, then the provider
 *   callback  /api/auth/oauth/<provider>/callback   code → id_token → a known identity signs in; a new one goes to
 *             /login?social=finish, which asks for the student ID, or for the password of the account to connect
 * An identity is never attached to an existing account just because the emails match: password sign-up does not
 * prove who owns an email (see signupBlock), so connecting always asks for that account's password.
 * A provider is offered only when all of its variables are set (see README → Google and Apple sign-in).
 */
import { createHash, createHmac, createPrivateKey, randomBytes, sign, timingSafeEqual } from 'node:crypto';
import { cleanName } from '../identity.ts';
import { normalEmail } from './core.ts';

export const PROVIDERS = ['google', 'apple'] as const;
export type Provider = (typeof PROVIDERS)[number];
export const PROVIDER_LABEL: Record<Provider, string> = { google: 'Google', apple: 'Apple' };
export const isProvider = (v: unknown): v is Provider => (PROVIDERS as readonly unknown[]).includes(v);

export const STATE_COOKIE = 'mdx_oauth';
export const PENDING_COOKIE = 'mdx_social';
export const STATE_PATH = '/api/auth/oauth';
export const STATE_TTL = 10 * 60;
export const PENDING_TTL = 15 * 60;
export const callbackPath = (p: Provider) => `${STATE_PATH}/${p}/callback`;

const ENDPOINTS = {
  google: { authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', issuers: ['https://accounts.google.com', 'accounts.google.com'] },
  apple: { authorize: 'https://appleid.apple.com/auth/authorize', token: 'https://appleid.apple.com/auth/token', issuers: ['https://appleid.apple.com'] },
} as const;

export type OAuthState = { provider: Provider; state: string; nonce: string; verifier: string; next: string };
export type Identity = { provider: Provider; subject: string; email: string };
/** A verified identity with no account yet, kept in a signed cookie while the person finishes on /login. */
export type Pending = Identity & { name: string };
export type OAuthClient = { id: string; secret: () => string };

/** A path on this site, or ''. Browsers read "\" as "/", so "/\evil.com" is another site too. */
export function safePath(v: unknown): string {
  const s = typeof v === 'string' ? v : '';
  return /^\/(?![/\\])[^\\\u0000-\u001f]*$/.test(s) ? s : '';
}

/* ------------------------------------------------------------ signed cookies */

const mac = (secret: string, purpose: string, body: string) => createHmac('sha256', secret).update(`${purpose}.${body}`).digest();

/** Signed and expiring, not encrypted. `purpose` keeps one kind of cookie from being accepted as another. */
export function seal(purpose: string, value: object, secret: string, ttlSec: number, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ ...value, exp: now + ttlSec * 1000 })).toString('base64url');
  return `${body}.${mac(secret, purpose, body).toString('base64url')}`;
}
export function unseal<T>(purpose: string, sealed: string | undefined, secret: string | null, now = Date.now()): T | null {
  const [body, sig] = (sealed ?? '').split('.');
  if (!body || !sig || !secret) return null;
  const expected = mac(secret, purpose, body);
  const actual = Buffer.from(sig, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const { exp, ...value } = JSON.parse(Buffer.from(body, 'base64url').toString());
    return exp > now ? (value as T) : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ clients */

/** Apple has no fixed client secret: it is a short JWT signed with the key downloaded from the developer account. */
export function appleSecret(c: { team: string; keyId: string; clientId: string; key: string }, now = Date.now()): string {
  const part = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const iat = Math.floor(now / 1000);
  const body = `${part({ alg: 'ES256', kid: c.keyId })}.${part({ iss: c.team, iat, exp: iat + 300, aud: 'https://appleid.apple.com', sub: c.clientId })}`;
  // a key pasted on one line keeps its line breaks as "\n"
  const key = createPrivateKey(c.key.replace(/\\n/g, '\n'));
  return `${body}.${sign('sha256', Buffer.from(body), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}

/** The provider's credentials, or null while it is not (fully) set up. */
export function oauthClient(provider: Provider, env: (key: string) => string | undefined): OAuthClient | null {
  if (provider === 'google') {
    const id = env('GOOGLE_CLIENT_ID'), secret = env('GOOGLE_CLIENT_SECRET');
    return id && secret ? { id, secret: () => secret } : null;
  }
  const clientId = env('APPLE_CLIENT_ID'), team = env('APPLE_TEAM_ID'), keyId = env('APPLE_KEY_ID'), key = env('APPLE_PRIVATE_KEY');
  return clientId && team && keyId && key ? { id: clientId, secret: () => appleSecret({ team, keyId, clientId, key }) } : null;
}

/* --------------------------------------------------------------------- flow */

export function newState(provider: Provider, next: string): OAuthState {
  const rand = () => randomBytes(32).toString('base64url');
  return { provider, state: rand(), nonce: rand(), verifier: rand(), next };
}

export function authorizeUrl(s: OAuthState, client: OAuthClient, origin: string): string {
  const url = new URL(ENDPOINTS[s.provider].authorize);
  const params: Record<string, string> = {
    client_id: client.id, redirect_uri: origin + callbackPath(s.provider), response_type: 'code', state: s.state, nonce: s.nonce,
    ...(s.provider === 'google'
      ? { scope: 'openid email profile', prompt: 'select_account', code_challenge_method: 'S256', code_challenge: createHash('sha256').update(s.verifier).digest('base64url') }
      // Apple only shares the name and email when it answers with a form POST
      : { scope: 'name email', response_mode: 'form_post' }),
  };
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.href;
}

export const sameState = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length > 0 && x.length === y.length && timingSafeEqual(x, y);
};

/**
 * The identity in an id_token; throws when it is not for this site or this sign-in. The token comes straight from
 * the provider's token endpoint over TLS, which OpenID Connect accepts in place of checking its signature
 * (Core 3.1.3.7): never pass a token that arrived through the browser.
 */
export function readIdToken(token: string, expect: { provider: Provider; clientId: string; nonce: string }, now = Date.now()): Pending & { verified: boolean } {
  const c = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()) as Record<string, unknown>;
  if (!(ENDPOINTS[expect.provider].issuers as readonly unknown[]).includes(c.iss)) throw new Error('id_token: wrong issuer');
  if (c.aud !== expect.clientId) throw new Error('id_token: wrong audience');
  if (!(Number(c.exp) * 1000 > now - 60_000)) throw new Error('id_token: expired');
  if (c.nonce !== expect.nonce) throw new Error('id_token: wrong nonce');
  if (typeof c.sub !== 'string' || !c.sub) throw new Error('id_token: no subject');
  return {
    provider: expect.provider, subject: c.sub, email: normalEmail(c.email), name: cleanName(c.name).slice(0, 60),
    verified: c.email_verified === true || c.email_verified === 'true', // Apple may send it as text
  };
}

export async function exchangeCode(s: OAuthState, client: OAuthClient, origin: string, code: string) {
  const res = await fetch(ENDPOINTS[s.provider].token, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'authorization_code', code, client_id: client.id, client_secret: client.secret(), redirect_uri: origin + callbackPath(s.provider),
      ...(s.provider === 'google' ? { code_verifier: s.verifier } : {}),
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const data = (await res.json().catch(() => ({}))) as { id_token?: string; error?: string };
  if (!res.ok || !data.id_token) throw new Error(`${s.provider} refused the code: ${res.status} ${data.error ?? ''}`);
  return readIdToken(data.id_token, { provider: s.provider, clientId: client.id, nonce: s.nonce });
}

/** Apple sends the name once, on the first sign-in, as JSON next to the code (typed by the person, so only a suggestion). */
export function appleName(user: unknown): string {
  try {
    const { name } = JSON.parse(String(user)) as { name?: { firstName?: string; lastName?: string } };
    return cleanName(`${name?.firstName ?? ''} ${name?.lastName ?? ''}`).slice(0, 60);
  } catch {
    return '';
  }
}

/** /login?social_error=<code> → what the person reads. */
export const SOCIAL_ERRORS: Record<string, string> = {
  cancelled: 'You closed the sign-in window before it finished. Try again, or use your email and password.',
  expired: 'That sign-in took too long or was opened in another browser. Try again.',
  email: 'Your account there has no confirmed email address. Use your university email and a password instead.',
  disabled: 'This account is disabled. Ask your module leader.',
  offline: 'The course database is down, so no one can sign in right now. Your account is safe.',
  failed: 'The sign-in did not work. Try again, or use your email and password.',
};
