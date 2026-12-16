/**
 * PROJECT SUBMISSIONS — server glue. Rules live in ./core.ts.
 *
 * Files:    Vercel Blob (free on Hobby: 1 GB). Store `mobdev-project-files` is connected to the project
 *           and provides BLOB_READ_WRITE_TOKEN. Browsers upload straight to Blob (admin attachments and
 *           student hand-ins alike), so PDFs are not limited by the 4.5 MB function body limit.
 *           Without a token (a laptop), files are written to .uploads/ and served by /api/project/files/[name].
 * Metadata: the same PostgreSQL database as progress tracking
 *           (project_files + project_entries in production, project_dev_* elsewhere).
 */
import { getSecret } from 'astro:env/server';
import { neon } from '@neondatabase/serverless';
import { Pool } from 'pg';
import { driverFor, POOL_OPTIONS } from '@/lib/db-driver';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { del, head } from '@vercel/blob';
import type { View } from './results';
import { COURSE_MODULE, SHIPPED_ITEMS, TYPE_KEYS, matchesSignature, mimesFor, typeForName, type Entry, type EntryInput, type FileType, type ProjectFile, type Settings } from './core';

const env = (key: string) => getSecret(key) || undefined;
const onVercel = () => Boolean(env('VERCEL'));
const databaseUrl = () => onVercel()
  ? env('DATABASE_URL') ?? env('POSTGRES_URL')
  : env('LOCAL_DATABASE_URL') ?? env('DATABASE_URL') ?? env('POSTGRES_URL');

export const blobToken = () => env('BLOB_READ_WRITE_TOKEN');
/** 'blob' when Vercel Blob is connected, 'local' on a laptop without it, null when a deployment can't store files. */
export const storageMode = (): 'blob' | 'local' | null => (blobToken() ? 'blob' : onVercel() ? null : 'local');
export const projectFilesSetup = () => ({ database: Boolean(databaseUrl()), storage: storageMode() });
/** Blob folder; previews and production share one store, so keep them apart. */
export const blobFolder = () => (env('VERCEL_ENV') === 'production' ? 'project-files' : 'project-files-dev');
/** Where one item's student hand-ins live inside the Blob folder. */
export const entryFolder = (fileId: string) => `${blobFolder()}/entries/${fileId}`;

/* ------------------------------------------------------------------ store */

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : String(v));
const toFile = (r: any): ProjectFile => ({
  id: r.id, title: r.title, description: r.description, kind: r.kind, due_at: iso(r.due_at), cutoff_at: iso(r.cutoff_at),
  url: r.url ?? null, pathname: r.pathname ?? null, size: r.size == null ? null : Number(r.size),
  accepting: Boolean(r.accepting),
  accept_types: (Array.isArray(r.accept_types) && r.accept_types.length ? r.accept_types : ['pdf']).filter((t: string) => (TYPE_KEYS as string[]).includes(t)) as FileType[],
  max_mb: r.max_mb == null ? 4 : Number(r.max_mb),
  module: r.module || COURSE_MODULE,
  published_by: r.published_by, created_at: iso(r.created_at)!,
});
const toEntry = (r: any): Entry => ({ ...r, size: Number(r.size), created_at: iso(r.created_at)!, updated_at: iso(r.updated_at)! });

type Stored = { url: string; pathname: string; size: number };

class FilesStore {
  private run: (text: string, params?: unknown[]) => Promise<any[]>;
  private ready: Promise<void> | null = null;
  private files: string;
  private entries: string;
  private groups: string;
  private views: string;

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
    this.files = `${prefix}_files`;
    this.entries = `${prefix}_entries`;
    this.groups = `${prefix}_groups`;
    this.views = `${prefix}_views`;
  }

  /** Tables are created and migrated on first use (idempotent). */
  private async migrate() {
    const statements = [
      `create table if not exists ${this.files} (
        id text primary key, title text not null, description text not null default '', kind text not null,
        due_at timestamptz, url text, pathname text, size bigint,
        published_by text not null default '', created_at timestamptz not null default now())`,
      // v2: the attachment is optional, and items can collect student hand-ins
      `alter table ${this.files} alter column url drop not null`,
      `alter table ${this.files} alter column pathname drop not null`,
      `alter table ${this.files} alter column size drop not null`,
      `alter table ${this.files} add column if not exists accepting boolean not null default false`,
      // v3: managed settings — hard cut-off, accepted file types, per-file size limit
      `alter table ${this.files} add column if not exists cutoff_at timestamptz`,
      `alter table ${this.files} add column if not exists accept_types text[] not null default '{pdf}'`,
      `alter table ${this.files} add column if not exists max_mb int not null default 4`,
      `create table if not exists ${this.entries} (
        id text primary key, file_id text not null references ${this.files}(id) on delete cascade,
        student_id text not null, name text not null, group_name text not null, note text not null default '',
        device_key text not null, url text not null, pathname text not null, size bigint not null,
        created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
        unique (file_id, student_id))`,
      // v4: the class list and each item's group plan (/admin/project/[id]/groups), stored as JSON
      `create table if not exists ${this.groups} (key text primary key, data jsonb not null, updated_at timestamptz not null default now())`,
      // v5: which students looked up their published result on /mobile-development/project
      `create table if not exists ${this.views} (
        file_id text not null references ${this.files}(id) on delete cascade, student_id text not null,
        first_at timestamptz not null default now(), last_at timestamptz not null default now(), count int not null default 1,
        primary key (file_id, student_id))`,
      // v6: items belong to a module (the built-in course until now), and staff see which hand-ins are new
      `alter table ${this.files} add column if not exists module text not null default '${COURSE_MODULE}'`,
      // hand-ins from before this count as seen; every new one (or a replaced file) is new until staff open its item
      `alter table ${this.entries} add column if not exists seen boolean not null default true`,
      `alter table ${this.entries} alter column seen set default false`,
    ];
    for (const s of statements) await this.run(s);
    // items the site ships, created once: a marker remembers it, so an item staff remove is not brought back
    for (const item of SHIPPED_ITEMS) {
      const marker = `shipped:${item.id}`;
      const [done] = await this.run(`select 1 from ${this.groups} where key = $1`, [marker]);
      if (done) continue;
      await this.run(
        `insert into ${this.files} (id, title, description, kind, accepting, accept_types, max_mb, module, published_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, 'BUENOVA') on conflict (id) do nothing`,
        [item.id, item.title, item.description, item.kind, item.accepting, item.accept_types, item.max_mb, item.module],
      );
      await this.run(`insert into ${this.groups} (key, data) values ($1, '{}'::jsonb) on conflict (key) do nothing`, [marker]);
    }
  }

  private async q(text: string, params: unknown[] = []) {
    await (this.ready ??= this.migrate().catch((e) => { this.ready = null; throw e; }));
    return this.run(text, params);
  }

  /** Every item, or one module's. */
  async list(module?: string): Promise<ProjectFile[]> {
    return (module
      ? await this.q(`select * from ${this.files} where module = $1 order by created_at desc`, [module])
      : await this.q(`select * from ${this.files} order by created_at desc`)).map(toFile);
  }

  /** Hand-ins staff haven't looked at yet, per item (the red badge in the admin menu, and the admin home). */
  async unseen(): Promise<{ file_id: string; title: string; module: string; count: number }[]> {
    const rows = await this.q(`select f.id as file_id, f.title, f.module, count(*)::int as count, max(e.updated_at) as last
      from ${this.entries} e join ${this.files} f on f.id = e.file_id where not e.seen group by f.id, f.title, f.module order by last desc`);
    return rows.map((r) => ({ file_id: r.file_id, title: r.title, module: r.module || COURSE_MODULE, count: Number(r.count) }));
  }

  /** Staff opened this item's hand-ins: none of them is new any more. */
  async markSeen(fileId: string): Promise<void> {
    await this.q(`update ${this.entries} set seen = true where file_id = $1 and not seen`, [fileId]);
  }

  async get(id: string): Promise<ProjectFile | null> {
    const [row] = await this.q(`select * from ${this.files} where id = $1`, [id]);
    return row ? toFile(row) : null;
  }

  async add(meta: Settings, file: Stored | null, by: string, module = COURSE_MODULE): Promise<ProjectFile> {
    const [row] = await this.q(
      `insert into ${this.files} (id, title, description, kind, due_at, cutoff_at, url, pathname, size, accepting, accept_types, max_mb, published_by, module)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) returning *`,
      [randomUUID(), meta.title, meta.description, meta.kind, meta.dueAt, meta.cutoffAt, file?.url ?? null, file?.pathname ?? null, file?.size ?? null,
        meta.accepting, meta.acceptTypes, meta.maxMb, by, module],
    );
    return toFile(row);
  }

  /**
   * Saves edited settings. `attachment`: undefined keeps the current PDF, null removes it, a value replaces it.
   * Returns the updated item and the previous attachment if it was replaced or removed (to delete from storage).
   */
  async update(id: string, s: Settings, attachment?: Stored | null): Promise<{ file: ProjectFile; dropped: Stored | null } | null> {
    const before = await this.get(id);
    if (!before) return null;
    const keep = attachment === undefined;
    const [row] = await this.q(
      `update ${this.files} set title = $2, description = $3, kind = $4, due_at = $5, cutoff_at = $6, accepting = $7,
         accept_types = $8, max_mb = $9${keep ? '' : ', url = $10, pathname = $11, size = $12'}
       where id = $1 returning *`,
      [id, s.title, s.description, s.kind, s.dueAt, s.cutoffAt, s.accepting, s.acceptTypes, s.maxMb,
        ...(keep ? [] : [attachment?.url ?? null, attachment?.pathname ?? null, attachment?.size ?? null])],
    );
    const dropped = !keep && before.url && before.pathname && before.pathname !== attachment?.pathname
      ? { url: before.url, pathname: before.pathname, size: before.size ?? 0 } : null;
    return { file: toFile(row), dropped };
  }

  /** Removes the item; its hand-ins go with it (cascade). Returns everything whose PDF must be deleted. */
  async remove(id: string): Promise<{ file: ProjectFile; entries: Entry[] } | null> {
    const entries = (await this.q(`select * from ${this.entries} where file_id = $1`, [id])).map(toEntry);
    const [row] = await this.q(`delete from ${this.files} where id = $1 returning *`, [id]);
    if (row) await this.q(`delete from ${this.groups} where key = $1`, [`plan:${id}`]);
    return row ? { file: toFile(row), entries } : null;
  }

  /** Hand-in count and bytes per item. */
  async entryStats(): Promise<Record<string, { count: number; bytes: number }>> {
    const rows = await this.q(`select file_id, count(*)::int as count, coalesce(sum(size), 0)::bigint as bytes from ${this.entries} group by file_id`);
    return Object.fromEntries(rows.map((r) => [r.file_id, { count: Number(r.count), bytes: Number(r.bytes) }]));
  }

  async listEntries(fileId: string): Promise<Entry[]> {
    return (await this.q(`select * from ${this.entries} where file_id = $1 order by updated_at desc`, [fileId])).map(toEntry);
  }

  async findEntry(fileId: string, studentId: string): Promise<(Entry & { device_key: string }) | null> {
    const [row] = await this.q(`select * from ${this.entries} where file_id = $1 and student_id = $2`, [fileId, studentId]);
    return row ? { ...toEntry(row), device_key: row.device_key } : null;
  }

  /** Creates or replaces a student's hand-in. Returns the replaced PDF (to delete) if there was one. */
  async saveEntry(fileId: string, who: EntryInput, file: Stored): Promise<{ entry: Entry; replaced: Stored | null }> {
    const old = await this.findEntry(fileId, who.studentId);
    const [row] = await this.q(
      `insert into ${this.entries} (id, file_id, student_id, name, group_name, note, device_key, url, pathname, size)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       on conflict (file_id, student_id) do update set name = excluded.name, group_name = excluded.group_name,
         note = excluded.note, url = excluded.url, pathname = excluded.pathname, size = excluded.size, updated_at = now(), seen = false
       returning *`,
      [randomUUID(), fileId, who.studentId, who.name, who.group, who.note, who.deviceKey, file.url, file.pathname, file.size],
    );
    return { entry: toEntry(row), replaced: old && old.pathname !== file.pathname ? old : null };
  }

  /** Finds hand-ins across every item by name, student ID, group or note (case-insensitive, newest first). */
  async searchEntries(query: string, limit = 50): Promise<(Entry & { file_title: string; due_at: string | null })[]> {
    // Escape LIKE wildcards so "%" or "_" in the query match literally.
    const like = `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = await this.q(
      `select e.*, f.title as file_title, f.due_at from ${this.entries} e join ${this.files} f on f.id = e.file_id
       where e.name ilike $1 or e.student_id ilike $1 or e.group_name ilike $1 or e.note ilike $1
       order by e.updated_at desc limit $2`,
      [like, limit],
    );
    return rows.map((r) => ({ ...toEntry(r), file_title: r.file_title, due_at: iso(r.due_at) }));
  }

  /** The class list ('roster') or one item's group plan ('plan:<file id>'); null when never saved. */
  async getGroupData<T>(key: string): Promise<T | null> {
    const [row] = await this.q(`select data from ${this.groups} where key = $1`, [key]);
    return row ? (typeof row.data === 'string' ? JSON.parse(row.data) : row.data) : null;
  }

  async listGroupData<T>(keys: string[], fields: string[]): Promise<T[]> {
    if (!keys.length || !fields.length) return [];
    const rows = await this.q(
      `select (select jsonb_object_agg(field, g.data -> field) from unnest($2::text[]) as field) as data
       from ${this.groups} g where g.key = any($1::text[])`, [keys, fields],
    );
    return rows.map((row) => typeof row.data === 'string' ? JSON.parse(row.data) : row.data);
  }

  /** Like listGroupData, by key: only the named fields leave the database (rows may hold large values). */
  async groupDataFields<T>(keys: string[], fields: string[]): Promise<Map<string, T>> {
    if (!keys.length || !fields.length) return new Map();
    const rows = await this.q(
      `select g.key, (select jsonb_object_agg(field, g.data -> field) from unnest($2::text[]) as field) as data
       from ${this.groups} g where g.key = any($1::text[])`, [keys, fields],
    );
    return new Map(rows.map((row) => [row.key as string, (typeof row.data === 'string' ? JSON.parse(row.data) : row.data) as T]));
  }

  async setGroupData(key: string, data: unknown): Promise<void> {
    await this.q(
      `insert into ${this.groups} (key, data) values ($1, $2::jsonb)
       on conflict (key) do update set data = excluded.data, updated_at = now()`,
      [key, JSON.stringify(data)],
    );
  }

  /** Deletes values: exact keys, plus every key under a prefix (e.g. a session's recordings). Returns how many went. */
  async deleteGroupData(keys: string[], prefixes: string[] = []): Promise<number> {
    const like = prefixes.map((p) => `${p.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    const rows = await this.q(`delete from ${this.groups} where key = any($1::text[]) or key like any($2::text[]) returning key`, [keys, like]);
    return rows.length;
  }

  /**
   * Read-change-write of one value without losing a write made at the same moment (two feedback cards saving
   * together, or two staff on one page): the write only lands if nobody wrote since the read, otherwise it reads
   * again and retries.
   */
  async updateGroupData<T>(key: string, change: (current: unknown) => T, tries = 8, attachment?: { key: string; data: unknown }): Promise<T> {
    for (let i = 0; i < tries; i++) {
      // the stamp is compared as text: a JS Date would round away the microseconds and never match
      const [row] = await this.q(`select data, updated_at::text as stamp from ${this.groups} where key = $1`, [key]);
      const next = change(row ? (typeof row.data === 'string' ? JSON.parse(row.data) : row.data) : null);
      const params: unknown[] = [key, JSON.stringify(next)];
      const write = row
        ? `update ${this.groups} set data = $2::jsonb, updated_at = greatest(clock_timestamp(), updated_at + interval '1 microsecond') where key = $1 and updated_at::text = $3 returning key`
        : `insert into ${this.groups} (key, data) values ($1, $2::jsonb) on conflict (key) do nothing returning key`;
      if (row) params.push(row.stamp);
      // A related recording becomes visible in the same statement as its session reference.
      const statement = attachment ? `with saved as (${write}), attached as (
        insert into ${this.groups} (key, data) select $${params.length + 1}, $${params.length + 2}::jsonb from saved
        on conflict (key) do nothing returning key
      ) select key from saved` : write;
      if (attachment) params.push(attachment.key, JSON.stringify(attachment.data));
      const done = await this.q(statement, params);
      if (done.length) return next;
      await new Promise((r) => setTimeout(r, 20 + Math.random() * 60));
    }
    throw new Error('The data is busy. Try again.');
  }

  /** A student looked up their result for this item (one row per student; repeat looks bump the count). */
  async recordView(fileId: string, studentId: string): Promise<void> {
    await this.q(
      `insert into ${this.views} (file_id, student_id) values ($1, $2)
       on conflict (file_id, student_id) do update set last_at = now(), count = ${this.views}.count + 1`,
      [fileId, studentId],
    );
  }

  async listViews(fileId: string): Promise<View[]> {
    const rows = await this.q(`select student_id, first_at, last_at, count from ${this.views} where file_id = $1`, [fileId]);
    return rows.map((r) => ({ studentId: r.student_id, firstAt: iso(r.first_at) ?? '', lastAt: iso(r.last_at) ?? '', count: Number(r.count) }));
  }

  async removeEntry(id: string): Promise<Entry | null> {
    const [row] = await this.q(`delete from ${this.entries} where id = $1 returning *`, [id]);
    return row ? toEntry(row) : null;
  }
}

let store: FilesStore | null | undefined;

export function getFilesStore(): FilesStore | null {
  if (store !== undefined) return store;
  const url = databaseUrl();
  store = url ? new FilesStore(url, env('VERCEL_ENV') === 'production' ? 'project' : 'project_dev', driverFor(url, onVercel())) : null;
  return store;
}

/* ------------------------------------------------------------ blob checks */

/**
 * Confirms a browser upload really landed in our store, inside `folder`, as one of `types` (extension, MIME type
 * and file signature all agree) and no bigger than `maxBytes`. head() only finds blobs in our own store, so links
 * to anywhere else are rejected. A bad upload is deleted.
 */
export async function verifyUpload(url: string, folder: string, maxBytes: number, types: readonly FileType[] = ['pdf']): Promise<{ ok: true; file: Stored } | { ok: false; error: string }> {
  const blob = await head(url, { token: blobToken() }).catch(() => null);
  if (!blob || !blob.pathname.startsWith(`${folder}/`)) return { ok: false, error: 'The uploaded file was not found.' };
  const bad = async (error: string) => { await deleteStored(blob); return { ok: false as const, error }; };
  const kind = typeForName(blob.pathname, types);
  if (!kind || !mimesFor(types).includes(blob.contentType)) return bad('That file type is not accepted here.');
  if (blob.size > maxBytes) return bad(`The file must be ${Math.round(maxBytes / 1024 / 1024)} MB or smaller.`);
  const start = await fetch(blob.url, { headers: { range: 'bytes=0-7' } }).then((r) => r.arrayBuffer()).catch(() => null);
  if (!start || !matchesSignature(kind.ext, new Uint8Array(start), types)) return bad(`That file isn't a real ${kind.ext.toUpperCase()} file.`);
  return { ok: true, file: { url: blob.url, pathname: blob.pathname, size: blob.size } };
}

/* ------------------------------------------------------------ local files */

const LOCAL_DIR = path.resolve('.uploads', 'project-files');
const LOCAL_NAME = /^[0-9a-f-]{36}-[a-z0-9-]+\.(pdf|docx|pptx|zip|png|jpe?g)$/;

export async function saveLocal(name: string, bytes: Uint8Array) {
  const file = `${randomUUID()}-${name}`;
  await mkdir(LOCAL_DIR, { recursive: true });
  await writeFile(path.join(LOCAL_DIR, file), bytes);
  return { url: `/api/project/files/${file}`, pathname: `local/${file}` };
}

export async function readLocal(name: string): Promise<{ bytes: Buffer; type: string } | null> {
  if (!LOCAL_NAME.test(name)) return null;
  const bytes = await readFile(path.join(LOCAL_DIR, name)).catch(() => null);
  return bytes ? { bytes, type: typeForName(name, TYPE_KEYS)?.mime ?? 'application/octet-stream' } : null;
}

/** Removes a stored PDF. Failures are logged, not thrown: the listing is already gone. */
export async function deleteStored(file: { url: string | null; pathname: string | null }) {
  if (!file.url || !file.pathname) return;
  try {
    if (file.pathname.startsWith('local/')) {
      const name = file.pathname.slice('local/'.length);
      if (LOCAL_NAME.test(name)) await unlink(path.join(LOCAL_DIR, name));
    } else if (blobToken()) {
      await del(file.url, { token: blobToken() });
    }
  } catch (error) {
    console.error('[project-files] could not delete stored file', file.pathname, error);
  }
}
