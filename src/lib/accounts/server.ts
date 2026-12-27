/**
 * ACCOUNTS — storage and cookies. Rules: ./core.ts · passwords and tokens: ./tokens.ts.
 * Users, platform settings (years, specializations, built-in module audience) live in the progress
 * PostgreSQL database (accounts_* in production, accounts_dev_* elsewhere), created on first use.
 * The signing secret is SESSION_SECRET, or derived from ADMIN_PASSWORD when that is not set.
 * Everyone signs in with their own account. The Mobile Development team (site.yaml) is seeded on first run:
 * with STAFF_INITIAL_PASSWORD set they get accounts with that password, otherwise invitation links.
 * The shared ADMIN_PASSWORD login is off unless ADMIN_PASSWORD_LOGIN=on (emergency access).
 */
import type { AstroCookies } from 'astro';
import { randomBytes } from 'node:crypto';
import { getSecret } from 'astro:env/server';
import { createHash, randomUUID } from 'node:crypto';
import { neon } from '@neondatabase/serverless';
import { Pool } from 'pg';
import { driverFor, POOL_OPTIONS } from '@/lib/db-driver';
import { BUILT_IN_AUDIENCE, DEFAULT_SETTINGS, SUPER_ADMINS, type NewAccount, type Profile, type PublicUser, type Role, type Settings, upgradeFaculties, upgradeYears } from './core';
import { DEFAULT_STORED, type ModuleRole, type StoredMatrix } from './permissions';
import { course, team } from '@/site.config';
import { hashPassword, signToken, verifyPassword, verifyToken, type TokenClaims } from './tokens';
import { PENDING_COOKIE, oauthClient, unseal, type Identity, type Pending, type Provider } from './oauth';

const env = (key: string) => getSecret(key) || undefined;
const onVercel = () => Boolean(env('VERCEL'));
const databaseUrl = () => onVercel()
  ? env('DATABASE_URL') ?? env('POSTGRES_URL')
  : env('LOCAL_DATABASE_URL') ?? env('DATABASE_URL') ?? env('POSTGRES_URL');

export const USER_COOKIE = 'mdx_user';
const TTL = { super_admin: 12, doctor: 12, ta: 12, student: 24 * 30 } as const; // hours
const INVITE_DAYS = 14;

export type Invite = { token: string; email: string; name: string; platform_role: Role; module: string | null; module_role: ModuleRole | null; invited_by: string; created_at: string; expires_at: string; accepted_at: string | null };
export type StaffRow = { module: string; email: string; role: ModuleRole; added_by: string; created_at: string };
const toInvite = (r: any): Invite => ({ ...r, created_at: iso(r.created_at)!, expires_at: iso(r.expires_at)!, accepted_at: iso(r.accepted_at) });
const toStaff = (r: any): StaffRow => ({ ...r, created_at: iso(r.created_at)! });

/** The Mobile Development teaching team (site.yaml) — seeded as staff of the built-in module. */
const BUILT_IN = 'mobile-development';
function teamSeed() {
  return team.filter((t) => t.email).map((t) => {
    const email = t.email!.toLowerCase();
    const leader = /leader/i.test(t.role) || email === (course.contact ?? '').toLowerCase();
    return { email, name: t.name.replace(/^Dr\.\s*/, ''), module_role: (leader ? 'leader' : 'admin') as ModuleRole,
      platform_role: (SUPER_ADMINS.includes(email) ? 'super_admin' : leader || /^dr\.?\s/i.test(t.name) ? 'doctor' : 'ta') as Role };
  });
}

/** Secret for signing account tokens; null when neither SESSION_SECRET nor ADMIN_PASSWORD is set. */
export function tokenSecret(): string | null {
  const own = env('SESSION_SECRET');
  if (own) return own;
  const pw = env('ADMIN_PASSWORD');
  return pw ? createHash('sha256').update(`mdx-accounts:${pw}`).digest('hex') : null;
}

/** The signed-in account from the cookie (no database call), or null. */
export function viewer(cookies: AstroCookies): TokenClaims | null {
  const secret = tokenSecret();
  return secret ? verifyToken(cookies.get(USER_COOKIE)?.value, secret) : null;
}

export function startUserSession(cookies: AstroCookies, user: { id: string; role: Role; name: string; token_version: number }, secure: boolean) {
  const secret = tokenSecret();
  if (!secret) return;
  const ttl = TTL[user.role] * 3600_000;
  cookies.set(USER_COOKIE, signToken({ u: user.id, r: user.role, n: user.name, v: user.token_version }, secret, ttl), {
    httpOnly: true, secure, sameSite: 'lax', path: '/', maxAge: ttl / 1000,
  });
}
/** Google / Apple credentials, or null while that provider is not set up (its button is then not shown). */
export const socialClient = (provider: Provider) => oauthClient(provider, env);
/** The Google / Apple identity waiting to be finished on /login, or null. */
export const pendingSocial = (cookies: AstroCookies) => unseal<Pending>('oauth-pending', cookies.get(PENDING_COOKIE)?.value, tokenSecret());
export const endPendingSocial = (cookies: AstroCookies) => cookies.delete(PENDING_COOKIE, { path: '/' });
export const endUserSession = (cookies: AstroCookies) => cookies.delete(USER_COOKIE, { path: '/' });

/* ------------------------------------------------------------------ store */

export type UserRow = PublicUser & { password_hash: string; token_version: number };
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : String(v));
export type ResetStatus = 'pending' | 'approved' | 'rejected' | 'done' | 'replaced';
export type ResetRow = { id: string; user_id: string; email: string; student_id: string; status: ResetStatus; secret_hash: string; link_hash: string | null; created_at: string; decided_at: string | null; decided_by: string | null; expires_at: string | null; done_at: string | null };
const toReset = (r: any): ResetRow => ({
  id: r.id, user_id: r.user_id, email: r.email, student_id: r.student_id, status: r.status, secret_hash: r.secret_hash, link_hash: r.link_hash ?? null,
  created_at: iso(r.created_at) ?? '', decided_at: iso(r.decided_at), decided_by: r.decided_by ?? null, expires_at: iso(r.expires_at), done_at: iso(r.done_at),
});
/** Reset secrets and link tokens are only stored as hashes. */
export const hashSecret = (secret: string) => createHash('sha256').update(secret).digest('base64url');
export const newSecret = () => randomBytes(24).toString('base64url');

const toUser = (r: any): UserRow => ({
  id: r.id, role: r.role, name: r.name, email: r.email, studentId: r.student_id ?? null,
  profile: { year: r.year ?? '', specialization: r.specialization ?? '', modules: Array.isArray(r.modules) ? r.modules : [], faculty: r.faculty ?? '' },
  active: Boolean(r.active), created_at: iso(r.created_at)!, last_login: iso(r.last_login),
  password_hash: r.password_hash, token_version: Number(r.token_version ?? 0),
});
export const publicUser = ({ password_hash, token_version, ...u }: UserRow): PublicUser => u;

class AccountStore {
  private run: (text: string, params?: unknown[]) => Promise<any[]>;
  private ready: Promise<void> | null = null;
  private users: string;
  private settings: string;
  private staff: string;
  private invites: string;
  private enrollments: string;
  private resets: string;
  private identities: string;

  constructor(url: string, prefix: string, driver: 'neon' | 'postgres') {
    if (driver === 'postgres') {
      const pool = new Pool({ connectionString: url, ...POOL_OPTIONS, connectionTimeoutMillis: 5000 });
      // a database that stops or restarts drops its idle connections: log it instead of crashing the server
      pool.on('error', (error) => console.error('[db] lost an idle connection:', error.message));
      this.run = async (text, params = []) => (await pool.query(text, params)).rows;
    } else {
      const sql = neon(url);
      this.run = async (text, params = []) => (await sql.query(text, params)) as any[];
    }
    this.users = `${prefix}_users`;
    this.settings = `${prefix}_settings`;
    this.staff = `${prefix}_module_staff`;
    this.invites = `${prefix}_invites`;
    this.enrollments = `${prefix}_enrollments`;
    this.resets = `${prefix}_password_resets`;
    this.identities = `${prefix}_identities`;
  }

  private async migrate() {
    for (const s of [
      `create table if not exists ${this.users} (
        id text primary key, role text not null, name text not null, email text not null unique, password_hash text not null,
        student_id text unique, year text, specialization text, modules text[] not null default '{}',
        active boolean not null default true, token_version int not null default 0,
        created_at timestamptz not null default now(), last_login timestamptz)`,
      `create table if not exists ${this.settings} (key text primary key, value jsonb not null, updated_at timestamptz not null default now())`,
      `create table if not exists ${this.staff} (
        module text not null, email text not null, role text not null, added_by text not null default '',
        created_at timestamptz not null default now(), primary key (module, email))`,
      `create table if not exists ${this.invites} (
        token text primary key, email text not null, name text not null default '', platform_role text not null,
        module text, module_role text, invited_by text not null default '',
        created_at timestamptz not null default now(), expires_at timestamptz not null, accepted_at timestamptz)`,
      // students in a module: added by module staff or by accepting an invite (Mobile Development is self-chosen instead)
      `create table if not exists ${this.enrollments} (
        module text not null, email text not null, source text not null, added_by text not null default '',
        created_at timestamptz not null default now(), primary key (module, email))`,
      // faculties: accounts from before them keep null (= the default faculty, see facultyOfProfile)
      `alter table ${this.users} add column if not exists faculty text`,
      // "Forgot password": a student asks, a TA approves, then the student's own browser (or a link the TA sends)
      // sets the new password. Secrets are stored hashed.
      `create table if not exists ${this.resets} (
        id text primary key, user_id text not null, email text not null, student_id text not null,
        status text not null default 'pending', secret_hash text not null, link_hash text,
        created_at timestamptz not null default now(), decided_at timestamptz, decided_by text,
        expires_at timestamptz, done_at timestamptz)`,
      // Google / Apple identities that sign in to an account (subject = the provider's own id for the person)
      `create table if not exists ${this.identities} (
        provider text not null, subject text not null, user_id text not null references ${this.users} (id) on delete cascade,
        email text not null, created_at timestamptz not null default now(), primary key (provider, subject))`,
    ]) await this.run(s);
    await this.seed();
  }

  /** First run: the Mobile Development team become staff of that module, and everyone without an account
   *  gets an invite link (the super admin's carries that role) (shown to super admins in Admin → Accounts). */
  private async seed() {
    for (const t of teamSeed()) {
      await this.run(`insert into ${this.staff} (module, email, role, added_by) values ($1, $2, $3, 'site.yaml') on conflict do nothing`, [BUILT_IN, t.email, t.module_role]);
      const [user] = await this.run(`select id, role from ${this.users} where email = $1`, [t.email]);
      if (user) continue;
      // with STAFF_INITIAL_PASSWORD set, the team get accounts straight away (each should change it on first sign-in);
      // otherwise they get an invitation link to set their own
      const initial = env('STAFF_INITIAL_PASSWORD');
      if (initial) {
        await this.run(`insert into ${this.users} (id, role, name, email, password_hash) values ($1, $2, $3, $4, $5) on conflict (email) do nothing`,
          [randomUUID(), t.platform_role, t.name, t.email, hashPassword(initial)]);
        await this.run(`update ${this.invites} set accepted_at = now() where email = $1 and accepted_at is null`, [t.email]);
        continue;
      }
      const [pending] = await this.run(`select token from ${this.invites} where email = $1 and accepted_at is null and expires_at > now()`, [t.email]);
      if (pending) continue;
      await this.run(`insert into ${this.invites} (token, email, name, platform_role, module, module_role, invited_by, expires_at)
        values ($1, $2, $3, $4, $5, $6, 'site.yaml', now() + interval '${INVITE_DAYS} days')`,
        [randomBytes(24).toString('base64url'), t.email, t.name, t.platform_role, BUILT_IN, t.module_role]);
    }
    // The super admin gets the role from the seeded invitation above (or STAFF_INITIAL_PASSWORD), never by
    // promoting whichever account happens to use that email: sign-up does not prove email ownership.
  }
  private async q(text: string, params: unknown[] = []) {
    await (this.ready ??= this.migrate().catch((e) => { this.ready = null; throw e; }));
    return this.run(text, params);
  }

  async byEmail(email: string): Promise<UserRow | null> {
    const [r] = await this.q(`select * from ${this.users} where email = $1`, [email]);
    return r ? toUser(r) : null;
  }
  async byId(id: string): Promise<UserRow | null> {
    const [r] = await this.q(`select * from ${this.users} where id = $1`, [id]);
    return r ? toUser(r) : null;
  }
  async list(): Promise<UserRow[]> {
    return (await this.q(`select * from ${this.users} order by role, name`)).map(toUser);
  }
  /** Whether this email already holds a module staff role or an open invitation (see signupBlock). */
  async emailHolds(email: string): Promise<{ staffRole: boolean; pendingInvite: boolean }> {
    const [r] = await this.q(
      `select exists (select 1 from ${this.staff} where email = $1) as staff,
              exists (select 1 from ${this.invites} where email = $1 and accepted_at is null and expires_at > now()) as invite`,
      [email.toLowerCase()],
    );
    return { staffRole: Boolean(r?.staff), pendingInvite: Boolean(r?.invite) };
  }

  /**
   * null when the email (or student ID) is already registered. With an identity (Google / Apple sign-up) both are saved
   * together, and an empty password means the account has none: only that identity signs in until one is set.
   */
  async create(a: NewAccount, profile?: Profile, identity?: Identity): Promise<UserRow | null> {
    try {
      const [r] = await this.q(
        `with u as (insert into ${this.users} (id, role, name, email, password_hash, student_id, year, specialization, modules, faculty)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning *)
         ${identity ? `, i as (insert into ${this.identities} (provider, subject, user_id, email) select $11, $12, u.id, $13 from u)` : ''}
         select * from u`,
        [randomUUID(), a.role, a.name, a.email, a.password ? hashPassword(a.password) : '', a.studentId, profile?.year ?? null, profile?.specialization ?? null, profile?.modules ?? [], profile?.faculty || null,
          ...(identity ? [identity.provider, identity.subject, identity.email] : [])],
      );
      return toUser(r);
    } catch (error) {
      if (String((error as { code?: string }).code) === '23505') return null; // unique violation
      throw error;
    }
  }
  async login(email: string, password: string): Promise<UserRow | null> {
    const u = await this.byEmail(email);
    if (!u || !u.active || !verifyPassword(password, u.password_hash)) return null;
    await this.signedIn(u.id);
    return u;
  }
  async signedIn(id: string) {
    await this.q(`update ${this.users} set last_login = now() where id = $1`, [id]);
  }

  /* --------------------------------------------- Google / Apple identities */

  async byIdentity(provider: Provider, subject: string): Promise<UserRow | null> {
    const [r] = await this.q(`select u.* from ${this.identities} i join ${this.users} u on u.id = i.user_id where i.provider = $1 and i.subject = $2`, [provider, subject]);
    return r ? toUser(r) : null;
  }
  /** Only after the account's password was checked. An identity stays with the account it first signed in to. */
  async connect(userId: string, i: Identity) {
    await this.q(`insert into ${this.identities} (provider, subject, user_id, email) values ($1, $2, $3, $4) on conflict do nothing`, [i.provider, i.subject, userId, i.email]);
  }
  async setProfile(id: string, p: Profile): Promise<UserRow | null> {
    const [r] = await this.q(`update ${this.users} set year = $2, specialization = $3, modules = $4, faculty = $5 where id = $1 returning *`, [id, p.year, p.specialization, p.modules, p.faculty || null]);
    return r ? toUser(r) : null;
  }
  /** deactivating or changing the password bumps the token version, which signs the account out everywhere */
  async update(id: string, patch: { active?: boolean; role?: Role; password?: string; name?: string; studentId?: string }): Promise<UserRow | null> {
    const cur = await this.byId(id);
    if (!cur) return null;
    const revoke = patch.active === false || patch.password !== undefined || (patch.role !== undefined && patch.role !== cur.role);
    const [r] = await this.q(
      `update ${this.users} set active = $2, role = $3, name = $4, password_hash = $5, token_version = token_version + $6, student_id = $7 where id = $1 returning *`,
      [id, patch.active ?? cur.active, patch.role ?? cur.role, patch.name ?? cur.name, patch.password ? hashPassword(patch.password) : cur.password_hash, revoke ? 1 : 0, patch.studentId ?? cur.studentId ?? null],
    );
    return r ? toUser(r) : null;
  }
  async remove(id: string): Promise<boolean> {
    return (await this.q(`delete from ${this.users} where id = $1 returning id`, [id])).length > 0;
  }
  async isCurrent(claims: TokenClaims): Promise<boolean> {
    const u = await this.byId(claims.u);
    return Boolean(u && u.active && u.token_version === claims.v && u.role === claims.r);
  }

  /* ------------------------------------------------- module staff */

  /** module → role for this email (staff table, plus modules naming this email as leader on their node) */
  async staffFor(email: string): Promise<Record<string, ModuleRole>> {
    const rows = await this.q(`select module, role from ${this.staff} where email = $1`, [email.toLowerCase()]);
    return Object.fromEntries(rows.map((r) => [r.module, r.role as ModuleRole]));
  }
  async listStaff(module?: string): Promise<StaffRow[]> {
    return (module
      ? await this.q(`select * from ${this.staff} where module = $1 order by role, email`, [module])
      : await this.q(`select * from ${this.staff} order by module, role, email`)).map(toStaff);
  }
  async setStaff(module: string, email: string, role: ModuleRole, by: string) {
    await this.q(`insert into ${this.staff} (module, email, role, added_by) values ($1, $2, $3, $4)
      on conflict (module, email) do update set role = excluded.role, added_by = excluded.added_by`, [module, email.toLowerCase(), role, by]);
  }
  async removeStaff(module: string, email: string): Promise<boolean> {
    return (await this.q(`delete from ${this.staff} where module = $1 and email = $2 returning email`, [module, email.toLowerCase()])).length > 0;
  }

  /* -------------------------------------------------- enrollments */

  async enrollmentsFor(email: string): Promise<string[]> {
    return (await this.q(`select module from ${this.enrollments} where email = $1 order by created_at`, [email.toLowerCase()])).map((r) => r.module);
  }
  async listEnrollments(module: string): Promise<{ email: string; source: string; added_by: string; created_at: string; name: string | null; student_id: string | null }[]> {
    return (await this.q(
      `select e.*, u.name, u.student_id from ${this.enrollments} e left join ${this.users} u on u.email = e.email where e.module = $1 order by e.created_at desc`, [module],
    )).map((r) => ({ email: r.email, source: r.source, added_by: r.added_by, created_at: iso(r.created_at)!, name: r.name ?? null, student_id: r.student_id ?? null }));
  }
  async enroll(module: string, email: string, source: 'staff' | 'invite', by: string) {
    await this.q(`insert into ${this.enrollments} (module, email, source, added_by) values ($1, $2, $3, $4) on conflict do nothing`, [module, email.toLowerCase(), source, by]);
  }
  async unenroll(module: string, email: string): Promise<boolean> {
    return (await this.q(`delete from ${this.enrollments} where module = $1 and email = $2 returning email`, [module, email.toLowerCase()])).length > 0;
  }

  /* ------------------------------------------------------ invites */

  async createInvite(i: { email: string; name: string; platform_role: Role; module: string | null; module_role: ModuleRole | null; invited_by: string }): Promise<Invite> {
    const [r] = await this.q(`insert into ${this.invites} (token, email, name, platform_role, module, module_role, invited_by, expires_at)
      values ($1, $2, $3, $4, $5, $6, $7, now() + interval '${INVITE_DAYS} days') returning *`,
      [randomBytes(24).toString('base64url'), i.email.toLowerCase(), i.name, i.platform_role, i.module, i.module_role, i.invited_by]);
    return toInvite(r);
  }
  async listInvites(module?: string): Promise<Invite[]> {
    return (module
      ? await this.q(`select * from ${this.invites} where module = $1 and accepted_at is null and expires_at > now() order by created_at desc`, [module])
      : await this.q(`select * from ${this.invites} where accepted_at is null and expires_at > now() order by created_at desc`)).map(toInvite);
  }
  async getInvite(token: string): Promise<Invite | null> {
    const [r] = await this.q(`select * from ${this.invites} where token = $1 and accepted_at is null and expires_at > now()`, [token]);
    return r ? toInvite(r) : null;
  }
  async closeInvite(token: string) {
    await this.q(`update ${this.invites} set accepted_at = now() where token = $1`, [token]);
  }
  async revokeInvite(token: string): Promise<Invite | null> {
    const [r] = await this.q(`delete from ${this.invites} where token = $1 and accepted_at is null returning *`, [token]);
    return r ? toInvite(r) : null;
  }

  /** a year or specialization was renamed in the catalogue: update student profiles */
  async renameProfiles(field: 'year' | 'specialization', from: string, to: string) {
    await this.q(`update ${this.users} set ${field === 'year' ? 'year' : 'specialization'} = $2 where ${field === 'year' ? 'year' : 'specialization'} = $1`, [from, to]);
  }
  /** a specialization now belongs to another faculty: its students move with it */
  async moveSpecialization(specialization: string, faculty: string) {
    await this.q(`update ${this.users} set faculty = $2 where specialization = $1 and coalesce(faculty, '') <> $2`, [specialization, faculty]);
  }
  /** a faculty was deleted: its students move to `to` ('' = the default faculty) */
  async moveFaculty(from: string, to: string) {
    await this.q(`update ${this.users} set faculty = $2 where faculty = $1`, [from, to || null]);
  }
  /** how many accounts are in each faculty (null = the default faculty) */
  async facultyCounts(): Promise<Record<string, number>> {
    const rows = await this.q(`select coalesce(faculty, '') as faculty, count(*)::int as n from ${this.users} where role = 'student' group by 1`);
    return Object.fromEntries(rows.map((r) => [r.faculty, Number(r.n)]));
  }

  /* ---------------------------------------------------- permissions */

  async getMatrix(): Promise<StoredMatrix> {
    const [r] = await this.q(`select value from ${this.settings} where key = 'matrix'`);
    return r?.value ?? DEFAULT_STORED;
  }
  async setMatrix(m: StoredMatrix) {
    await this.q(`insert into ${this.settings} (key, value) values ('matrix', $1) on conflict (key) do update set value = excluded.value, updated_at = now()`, [JSON.stringify(m)]);
  }

  async getSettings(): Promise<Settings & { builtIn: { category: string; years: string; specializations: string; semester: string; open: boolean; faculty: string }; locked: string[] }> {
    const rows = await this.q(`select key, value from ${this.settings}`);
    const get = (k: string) => rows.find((r) => r.key === k)?.value;
    // before faculties, only the flat specialization list was stored (it becomes the default faculty's)
    const faculties = upgradeFaculties(get('faculties'), get('specializations'));
    return {
      ...upgradeYears(get('years'), get('specFrom')),
      faculties,
      specializations: faculties.flatMap((f) => f.specializations),
      activeSemester: get('activeSemester') ?? DEFAULT_SETTINGS.activeSemester,
      categories: get('categories') ?? DEFAULT_SETTINGS.categories,
      builtIn: { ...BUILT_IN_AUDIENCE, ...(get('builtIn') ?? {}) },
      // modules whose labs staff have locked (the Lock button on the module page); every other module is open
      locked: Array.isArray(get('locked')) ? (get('locked') as unknown[]).map(String) : [],
    };
  }
  async setSetting(key: 'years' | 'specializations' | 'faculties' | 'builtIn' | 'activeSemester' | 'specFrom' | 'categories' | 'locked', value: unknown) {
    await this.q(`insert into ${this.settings} (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value, updated_at = now()`, [key, JSON.stringify(value)]);
  }

  /* ------------------------------------------------------- forgot password */

  /** A new request replaces the student's earlier open one. */
  async createReset(user: UserRow, secretHash: string): Promise<ResetRow> {
    await this.q(`update ${this.resets} set status = 'replaced' where user_id = $1 and status in ('pending', 'approved')`, [user.id]);
    const [r] = await this.q(
      `insert into ${this.resets} (id, user_id, email, student_id, secret_hash) values ($1, $2, $3, $4, $5) returning *`,
      [randomUUID(), user.id, user.email, user.studentId ?? '', secretHash],
    );
    return toReset(r);
  }
  async getReset(id: string): Promise<ResetRow | null> {
    const [r] = await this.q(`select * from ${this.resets} where id = $1`, [id]);
    return r ? toReset(r) : null;
  }
  async resetByLink(linkHash: string): Promise<ResetRow | null> {
    const [r] = await this.q(`select * from ${this.resets} where link_hash = $1`, [linkHash]);
    return r ? toReset(r) : null;
  }
  /** Requests with the student's name, newest first: every pending one plus the last few decided. */
  async listResets(): Promise<(ResetRow & { name: string; active: boolean })[]> {
    const rows = await this.q(
      `select r.*, u.name, u.active from ${this.resets} r join ${this.users} u on u.id = r.user_id
       where r.status = 'pending' or r.created_at > now() - interval '7 days'
       order by (r.status = 'pending') desc, r.created_at desc limit 100`,
    );
    return rows.map((r: any) => ({ ...toReset(r), name: r.name, active: r.active }));
  }
  async pendingResets(): Promise<number> {
    const [r] = await this.q(`select count(*)::int as n from ${this.resets} where status = 'pending'`);
    return Number(r?.n ?? 0);
  }
  /** Approve (valid for 24 hours, with a one-time link) or reject a pending request. */
  async decideReset(id: string, approve: boolean, by: string, linkHash: string | null): Promise<ResetRow | null> {
    const [r] = await this.q(
      `update ${this.resets} set status = $2, decided_at = now(), decided_by = $3, link_hash = $4,
         expires_at = case when $2 = 'approved' then now() + interval '24 hours' else null end
       where id = $1 and status = 'pending' returning *`,
      [id, approve ? 'approved' : 'rejected', by, approve ? linkHash : null],
    );
    return r ? toReset(r) : null;
  }
  /** Sets the new password (signing the account out everywhere) and closes the request. */
  async completeReset(reset: ResetRow, password: string): Promise<UserRow | null> {
    const [claimed] = await this.q(
      `update ${this.resets} set status = 'done', done_at = now() where id = $1 and status = 'approved' and expires_at > now() returning id`,
      [reset.id],
    );
    if (!claimed) return null;
    return this.update(reset.user_id, { password });
  }
}

let store: AccountStore | null | undefined;
export function getAccountStore(): AccountStore | null {
  if (store !== undefined) return store;
  const url = databaseUrl();
  store = url && tokenSecret() ? new AccountStore(url, env('VERCEL_ENV') === 'production' ? 'accounts' : 'accounts_dev', driverFor(url, onVercel())) : null;
  return store;
}
