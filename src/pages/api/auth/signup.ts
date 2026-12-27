/**
 * POST /api/auth/signup — a student creates an account (optional: students can still just type their
 * name and ID in each lab). { name, email, password, studentId } — the module questions (faculty, year,
 * specialization, optional modules) come right after, on /welcome. Older forms may still send them here.
 * With `social`, the account signs in with the Google / Apple identity waiting in the browser: its verified email is
 * used and there is no password.
 */
import type { APIRoute } from 'astro';
import { clientIp } from '@/lib/attendance/server';
import { getProgressStore, json } from '@/lib/progress/server';
import { AUTH_LIMITS, parseAccount, parseProfile, signupBlock } from '@/lib/accounts/core';
import { endPendingSocial, getAccountStore, pendingSocial, publicUser, startUserSession } from '@/lib/accounts/server';
import { hubData } from '@/lib/accounts/hub';
import { OUTAGE } from '@/lib/outage';
import { databaseDown } from '@/lib/outage-server';

export const prerender = false;

export const POST: APIRoute = async ({ request, cookies, url, clientAddress }) => {
  const store = getAccountStore();
  if (!store) return json({ error: 'Accounts are not set up on this site yet.' }, 503);
  const tries = (await getProgressStore()?.hit(`signup:${clientIp(request, clientAddress)}`, 3600).catch(() => 0)) ?? 0;
  if (tries > AUTH_LIMITS.signupNetworkPerHour) return json({ error: 'Too many sign-ups from this network. Try again later.' }, 429);
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const social = body.social ? pendingSocial(cookies) : null;
  if (body.social && !social) return json({ error: 'That took too long. Go back and choose Google or Apple again.' }, 410);
  const account = parseAccount({ ...body, role: 'student', ...(social ? { email: social.email } : {}) }, ['student'], Boolean(social));
  if (!account.ok) return json({ error: account.error }, 400);
  try {
    let answers;
    if (body.year) {
      const { settings, optional } = await hubData();
      const profile = parseProfile(body, settings, optional);
      if (!profile.ok) return json({ error: profile.error }, 400);
      answers = profile.value;
    }
    const blocked = signupBlock(account.value.email, await store.emailHolds(account.value.email));
    if (blocked) return json({ error: blocked }, 409);
    const user = await store.create(account.value, answers, social ?? undefined);
    if (!user) return json({ error: `That email or student ID already has an account. ${social ? 'Choose “I have an account” and type its password to connect it.' : 'Sign in instead.'}` }, 409);
    if (social) endPendingSocial(cookies);
    startUserSession(cookies, user, url.protocol === 'https:');
    return json({ user: publicUser(user) }, 201);
  } catch (error) {
    console.error('[accounts] signup failed', error);
    const down = await databaseDown();
    return down ? json({ error: OUTAGE.signUp, offline: true }, 503) : json({ error: 'Could not create the account. Try again.' }, 500);
  }
};
