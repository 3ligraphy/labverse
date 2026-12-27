import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { appleName, appleSecret, authorizeUrl, newState, oauthClient, readIdToken, safePath, seal, unseal } from '../src/lib/accounts/oauth.ts';
import { crossSiteForm } from '../src/lib/accounts/origin.ts';
import { parseAccount } from '../src/lib/accounts/core.ts';
import { verifyPassword } from '../src/lib/accounts/tokens.ts';

test('oauth: only paths on this site are followed after signing in', () => {
  for (const ok of ['/', '/account', '/discussion-booking?module=x#a']) assert.equal(safePath(ok), ok);
  for (const bad of ['//evil.com', '/\\evil.com', 'https://evil.com', '/a\\b', '/\n/evil.com', '', null, undefined]) assert.equal(safePath(bad), '');
});

test('oauth: signed cookies expire and cannot be changed or used for another purpose', () => {
  const sealed = seal('oauth-state', { a: 1 }, 'secret', 60, 1000);
  assert.deepEqual(unseal('oauth-state', sealed, 'secret', 2000), { a: 1 });
  assert.equal(unseal('oauth-state', sealed, 'secret', 62_000), null, 'expired');
  assert.equal(unseal('oauth-pending', sealed, 'secret', 2000), null, 'other purpose');
  assert.equal(unseal('oauth-state', sealed, 'other', 2000), null, 'other secret');
  const forged = `${Buffer.from('{"a":2,"exp":99999999}').toString('base64url')}.${sealed.split('.')[1]}`;
  assert.equal(unseal('oauth-state', forged, 'secret', 2000), null, 'changed');
});

test('oauth: a provider is offered only with all of its variables', () => {
  const env = (vars: Record<string, string>) => (k: string) => vars[k];
  assert.equal(oauthClient('google', env({ GOOGLE_CLIENT_ID: 'a' })), null);
  assert.equal(oauthClient('google', env({ GOOGLE_CLIENT_ID: 'a', GOOGLE_CLIENT_SECRET: 'b' }))!.secret(), 'b');
  assert.equal(oauthClient('apple', env({ APPLE_CLIENT_ID: 'a', APPLE_TEAM_ID: 'b', APPLE_KEY_ID: 'c' })), null);
});

test('oauth: Google gets PKCE and a nonce; Apple is asked to answer with a form', () => {
  const client = { id: 'cid', secret: () => '' };
  const g = newState('google', '/');
  const google = new URL(authorizeUrl(g, client, 'https://site.test')).searchParams;
  assert.equal(google.get('redirect_uri'), 'https://site.test/api/auth/oauth/google/callback');
  assert.equal(google.get('nonce'), g.nonce);
  assert.ok(google.get('code_challenge') && !authorizeUrl(g, client, 'https://site.test').includes(g.verifier), 'the verifier stays here');
  assert.equal(new URL(authorizeUrl(newState('apple', '/'), client, 'https://site.test')).searchParams.get('response_mode'), 'form_post');
});

test('oauth: an id_token must be for this site, this sign-in and still valid', () => {
  const now = 1_000_000_000;
  const claims = { iss: 'https://appleid.apple.com', aud: 'cid', exp: now / 1000 + 60, nonce: 'n', sub: 's1', email: 'A@B.com', email_verified: 'true' };
  const read = (over: object) => readIdToken(`h.${Buffer.from(JSON.stringify({ ...claims, ...over })).toString('base64url')}.s`, { provider: 'apple', clientId: 'cid', nonce: 'n' }, now);
  assert.deepEqual(read({}), { provider: 'apple', subject: 's1', email: 'a@b.com', name: '', verified: true });
  assert.equal(read({ email_verified: false }).verified, false);
  for (const bad of [{ iss: 'https://accounts.google.com' }, { aud: 'other' }, { exp: now / 1000 - 120 }, { exp: undefined }, { nonce: 'x' }, { sub: '' }]) assert.throws(() => read(bad), /id_token/);
});

test('oauth: Apple client secret is an ES256 token, also from a key pasted on one line', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const key = (privateKey.export({ type: 'pkcs8', format: 'pem' }) as string).replace(/\n/g, '\\n');
  const [h, b, s] = appleSecret({ team: 'T', keyId: 'K', clientId: 'C', key }).split('.');
  assert.ok(verify('sha256', Buffer.from(`${h}.${b}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
  assert.equal(JSON.parse(Buffer.from(b, 'base64url').toString()).sub, 'C');
});

test('oauth: Apple name', () => {
  assert.equal(appleName('{"name":{"firstName":"Mona","lastName":"Said"}}'), 'Mona Said');
  for (const none of ['', 'x', 'null', '{}']) assert.equal(appleName(none), '');
});

test('oauth: an account without a password cannot sign in with one', () => {
  const a = parseAccount({ role: 'student', name: 'Mona Said', email: 'a@b.com', studentId: '123456', password: 'ignored' }, ['student'], true);
  assert.ok(a.ok && a.value.password === '');
  assert.equal(verifyPassword('', ''), false);
});

test('origin: forms from another site are refused, JSON and same-site forms are not', () => {
  const req = (origin: string | null, type: string | null, method = 'POST') => new Request('https://site.test/x', { method, headers: { ...(origin ? { origin } : {}), ...(type ? { 'content-type': type } : {}) } });
  const form = 'application/x-www-form-urlencoded';
  assert.equal(crossSiteForm(req('https://evil.test', form), 'https://site.test'), true);
  assert.equal(crossSiteForm(req(null, 'Text/Plain'), 'https://site.test'), true);
  assert.equal(crossSiteForm(req('https://evil.test', null), 'https://site.test'), true);
  assert.equal(crossSiteForm(req('https://site.test', form), 'https://site.test'), false);
  assert.equal(crossSiteForm(req('null', 'application/json'), 'https://site.test'), false);
  assert.equal(crossSiteForm(req('https://evil.test', null, 'GET'), 'https://site.test'), false);
});
