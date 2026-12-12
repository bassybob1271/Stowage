/**
 * Drizzle schema, defined once per dialect with identical column names so the
 * same queries run on SQLite (default) and Postgres (DATABASE_URL=postgres://...).
 */
import * as s from 'drizzle-orm/sqlite-core';
import * as p from 'drizzle-orm/pg-core';

// ---------- SQLite ----------
export const sqliteFiles = s.sqliteTable(
  'files',
  {
    mountId: s.text('mount_id').notNull(),
    path: s.text('path').notNull(),
    parent: s.text('parent').notNull(),
    name: s.text('name').notNull(),
    size: s.integer('size').notNull(),
    mime: s.text('mime').notNull(),
    isDir: s.integer('is_dir', { mode: 'boolean' }).notNull(),
    etag: s.text('etag'),
    cid: s.text('cid'),
    modifiedAt: s.text('modified_at').notNull(),
    indexedAt: s.text('indexed_at').notNull(),
  },
  (t) => [s.primaryKey({ columns: [t.mountId, t.path] }), s.index('files_parent').on(t.mountId, t.parent)],
);

export const sqliteShares = s.sqliteTable('shares', {
  token: s.text('token').primaryKey(),
  mountId: s.text('mount_id').notNull(),
  path: s.text('path').notNull(),
  passwordHash: s.text('password_hash'),
  expiresAt: s.text('expires_at'),
  maxDownloads: s.integer('max_downloads'),
  downloads: s.integer('downloads').notNull().default(0),
  createdAt: s.text('created_at').notNull(),
});

export const sqliteUploads = s.sqliteTable('uploads', {
  id: s.text('id').primaryKey(),
  mountId: s.text('mount_id').notNull(),
  path: s.text('path').notNull(),
  size: s.integer('size'),
  offset: s.integer('offset').notNull().default(0),
  status: s.text('status').notNull(),
  error: s.text('error'),
  createdAt: s.text('created_at').notNull(),
  updatedAt: s.text('updated_at').notNull(),
});

export const sqliteMounts = s.sqliteTable('mounts', {
  id: s.text('id').primaryKey(),
  label: s.text('label').notNull(),
  kind: s.text('kind').notNull(),
  readOnly: s.integer('read_only', { mode: 'boolean' }).notNull(),
  /** AES-256-GCM encrypted JSON config: base64(iv|tag|ciphertext) */
  configEnc: s.text('config_enc').notNull(),
  createdAt: s.text('created_at').notNull(),
});


// ---------- BazzyBox (BAZZYBOX=true) ----------
export const sqliteAccounts = s.sqliteTable('accounts', {
  id: s.text('id').primaryKey(),
  email: s.text('email').notNull().unique(),
  passwordHash: s.text('password_hash').notNull(),
  plan: s.text('plan').notNull(),
  walletMc: s.integer('wallet_mc').notNull().default(0),
  periodStart: s.integer('period_start'),
  periodEnd: s.integer('period_end'),
  usedBytes: s.integer('used_bytes').notNull().default(0),
  usageAt: s.integer('usage_at'),
  meteredAt: s.integer('metered_at'),
  sendBytes: s.integer('send_bytes').notNull().default(0),
  sendPeriodStart: s.integer('send_period_start'),
  createdAt: s.text('created_at').notNull(),
});

export const sqliteLedger = s.sqliteTable('ledger', {
  id: s.text('id').primaryKey(),
  accountId: s.text('account_id').notNull(),
  deltaMc: s.integer('delta_mc').notNull(),
  kind: s.text('kind').notNull(),
  note: s.text('note').notNull(),
  /** External reference (Stripe session id) — unique, makes webhook credits idempotent. */
  ref: s.text('ref').unique(),
  createdAt: s.text('created_at').notNull(),
});

/** Outside sign-ins linked to a BazzyBox account (Bazzy TV today). id = `${provider}:${subject}`. */
/** Linked desktop apps (BazzyBox for Mac). Each holds a bearer token naming its row; revoking the row kills the token. */
export const sqliteDevices = s.sqliteTable('devices', {
  id: s.text('id').primaryKey(),
  sub: s.text('sub').notNull(),
  name: s.text('name').notNull(),
  createdAt: s.text('created_at').notNull(),
  lastSeenAt: s.text('last_seen_at'),
  revokedAt: s.text('revoked_at'),
});

export const sqliteAccountLinks = s.sqliteTable('account_links', {
  id: s.text('id').primaryKey(),
  provider: s.text('provider').notNull(),
  subject: s.text('subject').notNull(),
  accountId: s.text('account_id').notNull(),
  createdAt: s.text('created_at').notNull(),
});

/**
 * Box's side of the shared Bazzy wallet: each push of whole credits to Bazzy TV. `id` is the idempotency
 * ref Bazzy TV sees, so a pending row retried after a crash or timeout is applied there once.
 * state: pending | done | refused (Bazzy TV balance too low; the amount stays owed in accounts.wallet_mc).
 */
export const sqliteSettlements = s.sqliteTable('wallet_settlements', {
  id: s.text('id').primaryKey(),
  accountId: s.text('account_id').notNull(),
  mc: s.integer('mc').notNull(),
  note: s.text('note').notNull(),
  state: s.text('state').notNull(),
  createdAt: s.text('created_at').notNull(),
});

/** Import from Dropbox (and later others): a member's connection, encrypted, and their import jobs. */
export const sqliteImportSources = s.sqliteTable('import_sources', {
  id: s.text('id').primaryKey(), // `${accountId}:${provider}`
  accountId: s.text('account_id').notNull(),
  provider: s.text('provider').notNull(),
  tokenEnc: s.text('token_enc').notNull(),
  label: s.text('label'),
  createdAt: s.text('created_at').notNull(),
});
export const sqliteImportJobs = s.sqliteTable('import_jobs', {
  id: s.text('id').primaryKey(),
  accountId: s.text('account_id').notNull(),
  provider: s.text('provider').notNull(),
  sources: s.text('sources').notNull(), // JSON array of the folders/files picked
  dest: s.text('dest').notNull(),
  state: s.text('state').notNull(), // scanning | running | paused | done | failed | canceled
  totalFiles: s.integer('total_files').notNull().default(0),
  totalBytes: s.integer('total_bytes').notNull().default(0),
  doneFiles: s.integer('done_files').notNull().default(0),
  doneBytes: s.integer('done_bytes').notNull().default(0),
  failedFiles: s.integer('failed_files').notNull().default(0),
  error: s.text('error'),
  createdAt: s.text('created_at').notNull(),
  updatedAt: s.text('updated_at').notNull(),
});
export const sqliteImportItems = s.sqliteTable('import_items', {
  id: s.text('id').primaryKey(),
  jobId: s.text('job_id').notNull(),
  src: s.text('src').notNull(), // provider file id
  dest: s.text('dest').notNull(),
  size: s.integer('size').notNull(),
  state: s.text('state').notNull(), // pending | done | skipped | failed
  tries: s.integer('tries').notNull().default(0),
  error: s.text('error'),
});

export const sqlitePlaylists = s.sqliteTable('playlists', {
  id: s.text('id').primaryKey(),
  accountId: s.text('account_id').notNull(),
  title: s.text('title').notNull(),
  description: s.text('description').notNull(),
  /** JSON array of file paths in the owner's folder, in play order. */
  items: s.text('items').notNull(),
  /** Cover picture, base64 (resized in the browser, at most ~1.5 MB). */
  cover: s.text('cover'),
  coverType: s.text('cover_type'),
  shareToken: s.text('share_token').unique(),
  plays: s.integer('plays').notNull().default(0),
  /** Seconds of each track the share page plays (a preview); 0 = whole tracks, the default.
   *  (An earlier build briefly had preview_sec defaulting to 15; that column is unused.) */
  previewSec: s.integer('clip_sec').notNull().default(0),
  /** 1 once the owner marks the playlist "Release ready": songs, order and cover are final, so Mazzy offers "Send to Bazzy Music". */
  releaseReady: s.integer('release_ready').notNull().default(0),
  createdAt: s.text('created_at').notNull(),
  updatedAt: s.text('updated_at').notNull(),
});

export const sqliteComments = s.sqliteTable('comments', {
  id: s.text('id').primaryKey(),
  mountId: s.text('mount_id').notNull(),
  path: s.text('path').notNull(),
  /** Reply to another comment (one level deep). */
  parentId: s.text('parent_id'),
  /** Session subject (BazzyBox account id or 'owner'); null for a guest on a review link. */
  authorId: s.text('author_id'),
  authorName: s.text('author_name').notNull(),
  body: s.text('body').notNull(),
  /** Position in the media, milliseconds; null = about the whole file. */
  tMs: s.integer('t_ms'),
  tEndMs: s.integer('t_end_ms'),
  resolvedAt: s.text('resolved_at'),
  createdAt: s.text('created_at').notNull(),
  updatedAt: s.text('updated_at').notNull(),
});
/** Review links: a guest can play one file and leave timed comments. */
export const sqliteReviewLinks = s.sqliteTable('review_links', {
  token: s.text('token').primaryKey(),
  accountId: s.text('account_id').notNull(),
  path: s.text('path').notNull(),
  expiresAt: s.text('expires_at').notNull(),
  createdAt: s.text('created_at').notNull(),
});

// ---------- Postgres ----------
export const pgFiles = p.pgTable(
  'files',
  {
    mountId: p.text('mount_id').notNull(),
    path: p.text('path').notNull(),
    parent: p.text('parent').notNull(),
    name: p.text('name').notNull(),
    size: p.bigint('size', { mode: 'number' }).notNull(),
    mime: p.text('mime').notNull(),
    isDir: p.boolean('is_dir').notNull(),
    etag: p.text('etag'),
    cid: p.text('cid'),
    modifiedAt: p.text('modified_at').notNull(),
    indexedAt: p.text('indexed_at').notNull(),
  },
  (t) => [p.primaryKey({ columns: [t.mountId, t.path] }), p.index('files_parent').on(t.mountId, t.parent)],
);

export const pgShares = p.pgTable('shares', {
  token: p.text('token').primaryKey(),
  mountId: p.text('mount_id').notNull(),
  path: p.text('path').notNull(),
  passwordHash: p.text('password_hash'),
  expiresAt: p.text('expires_at'),
  maxDownloads: p.integer('max_downloads'),
  downloads: p.integer('downloads').notNull().default(0),
  createdAt: p.text('created_at').notNull(),
});

export const pgUploads = p.pgTable('uploads', {
  id: p.text('id').primaryKey(),
  mountId: p.text('mount_id').notNull(),
  path: p.text('path').notNull(),
  size: p.bigint('size', { mode: 'number' }),
  offset: p.bigint('offset', { mode: 'number' }).notNull().default(0),
  status: p.text('status').notNull(),
  error: p.text('error'),
  createdAt: p.text('created_at').notNull(),
  updatedAt: p.text('updated_at').notNull(),
});

export const pgMounts = p.pgTable('mounts', {
  id: p.text('id').primaryKey(),
  label: p.text('label').notNull(),
  kind: p.text('kind').notNull(),
  readOnly: p.boolean('read_only').notNull(),
  configEnc: p.text('config_enc').notNull(),
  createdAt: p.text('created_at').notNull(),
});


export const pgAccounts = p.pgTable('accounts', {
  id: p.text('id').primaryKey(),
  email: p.text('email').notNull().unique(),
  passwordHash: p.text('password_hash').notNull(),
  plan: p.text('plan').notNull(),
  walletMc: p.bigint('wallet_mc', { mode: 'number' }).notNull().default(0),
  periodStart: p.bigint('period_start', { mode: 'number' }),
  periodEnd: p.bigint('period_end', { mode: 'number' }),
  usedBytes: p.bigint('used_bytes', { mode: 'number' }).notNull().default(0),
  usageAt: p.bigint('usage_at', { mode: 'number' }),
  meteredAt: p.bigint('metered_at', { mode: 'number' }),
  sendBytes: p.bigint('send_bytes', { mode: 'number' }).notNull().default(0),
  sendPeriodStart: p.bigint('send_period_start', { mode: 'number' }),
  createdAt: p.text('created_at').notNull(),
});

export const pgLedger = p.pgTable('ledger', {
  id: p.text('id').primaryKey(),
  accountId: p.text('account_id').notNull(),
  deltaMc: p.bigint('delta_mc', { mode: 'number' }).notNull(),
  kind: p.text('kind').notNull(),
  note: p.text('note').notNull(),
  ref: p.text('ref').unique(),
  createdAt: p.text('created_at').notNull(),
});

export const pgDevices = p.pgTable('devices', {
  id: p.text('id').primaryKey(),
  sub: p.text('sub').notNull(),
  name: p.text('name').notNull(),
  createdAt: p.text('created_at').notNull(),
  lastSeenAt: p.text('last_seen_at'),
  revokedAt: p.text('revoked_at'),
});

export const pgAccountLinks = p.pgTable('account_links', {
  id: p.text('id').primaryKey(),
  provider: p.text('provider').notNull(),
  subject: p.text('subject').notNull(),
  accountId: p.text('account_id').notNull(),
  createdAt: p.text('created_at').notNull(),
});

export const pgSettlements = p.pgTable('wallet_settlements', {
  id: p.text('id').primaryKey(),
  accountId: p.text('account_id').notNull(),
  mc: p.bigint('mc', { mode: 'number' }).notNull(),
  note: p.text('note').notNull(),
  state: p.text('state').notNull(),
  createdAt: p.text('created_at').notNull(),
});

/** Import from Dropbox (and later others): a member's connection, encrypted, and their import jobs. */
export const pgImportSources = p.pgTable('import_sources', {
  id: p.text('id').primaryKey(), // `${accountId}:${provider}`
  accountId: p.text('account_id').notNull(),
  provider: p.text('provider').notNull(),
  tokenEnc: p.text('token_enc').notNull(),
  label: p.text('label'),
  createdAt: p.text('created_at').notNull(),
});
export const pgImportJobs = p.pgTable('import_jobs', {
  id: p.text('id').primaryKey(),
  accountId: p.text('account_id').notNull(),
  provider: p.text('provider').notNull(),
  sources: p.text('sources').notNull(), // JSON array of the folders/files picked
  dest: p.text('dest').notNull(),
  state: p.text('state').notNull(), // scanning | running | paused | done | failed | canceled
  totalFiles: p.integer('total_files').notNull().default(0),
  totalBytes: p.bigint('total_bytes', { mode: 'number' }).notNull().default(0),
  doneFiles: p.integer('done_files').notNull().default(0),
  doneBytes: p.bigint('done_bytes', { mode: 'number' }).notNull().default(0),
  failedFiles: p.integer('failed_files').notNull().default(0),
  error: p.text('error'),
  createdAt: p.text('created_at').notNull(),
  updatedAt: p.text('updated_at').notNull(),
});
export const pgImportItems = p.pgTable('import_items', {
  id: p.text('id').primaryKey(),
  jobId: p.text('job_id').notNull(),
  src: p.text('src').notNull(), // provider file id
  dest: p.text('dest').notNull(),
  size: p.bigint('size', { mode: 'number' }).notNull(),
  state: p.text('state').notNull(), // pending | done | skipped | failed
  tries: p.integer('tries').notNull().default(0),
  error: p.text('error'),
});

export const pgPlaylists = p.pgTable('playlists', {
  id: p.text('id').primaryKey(),
  accountId: p.text('account_id').notNull(),
  title: p.text('title').notNull(),
  description: p.text('description').notNull(),
  items: p.text('items').notNull(),
  cover: p.text('cover'),
  coverType: p.text('cover_type'),
  shareToken: p.text('share_token').unique(),
  plays: p.bigint('plays', { mode: 'number' }).notNull().default(0),
  previewSec: p.integer('clip_sec').notNull().default(0),
  releaseReady: p.integer('release_ready').notNull().default(0),
  createdAt: p.text('created_at').notNull(),
  updatedAt: p.text('updated_at').notNull(),
});

/** Columns added after a table first shipped: [table, column, definition]. Added at boot when missing. */
export const ADDED_COLUMNS: [string, string, string][] = [
  ['playlists', 'clip_sec', 'INTEGER NOT NULL DEFAULT 0'],
  ['playlists', 'release_ready', 'INTEGER NOT NULL DEFAULT 0'],
];

/** Idempotent DDL. Kept as plain SQL so boot needs no migration tool. */
export const pgComments = p.pgTable('comments', {
  id: p.text('id').primaryKey(),
  mountId: p.text('mount_id').notNull(),
  path: p.text('path').notNull(),
  parentId: p.text('parent_id'),
  authorId: p.text('author_id'),
  authorName: p.text('author_name').notNull(),
  body: p.text('body').notNull(),
  tMs: p.bigint('t_ms', { mode: 'number' }),
  tEndMs: p.bigint('t_end_ms', { mode: 'number' }),
  resolvedAt: p.text('resolved_at'),
  createdAt: p.text('created_at').notNull(),
  updatedAt: p.text('updated_at').notNull(),
});
export const pgReviewLinks = p.pgTable('review_links', {
  token: p.text('token').primaryKey(),
  accountId: p.text('account_id').notNull(),
  path: p.text('path').notNull(),
  expiresAt: p.text('expires_at').notNull(),
  createdAt: p.text('created_at').notNull(),
});

export function ddl(dialect: 'sqlite' | 'pg'): string[] {
  const big = dialect === 'pg' ? 'BIGINT' : 'INTEGER';
  const bool = dialect === 'pg' ? 'BOOLEAN' : 'INTEGER';
  return [
    `CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY, sub TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL,
      last_seen_at TEXT, revoked_at TEXT)`,
    `CREATE TABLE IF NOT EXISTS files (
      mount_id TEXT NOT NULL, path TEXT NOT NULL, parent TEXT NOT NULL, name TEXT NOT NULL,
      size ${big} NOT NULL, mime TEXT NOT NULL, is_dir ${bool} NOT NULL, etag TEXT, cid TEXT,
      modified_at TEXT NOT NULL, indexed_at TEXT NOT NULL, PRIMARY KEY (mount_id, path))`,
    `CREATE INDEX IF NOT EXISTS files_parent ON files (mount_id, parent)`,
    `CREATE TABLE IF NOT EXISTS shares (
      token TEXT PRIMARY KEY, mount_id TEXT NOT NULL, path TEXT NOT NULL, password_hash TEXT,
      expires_at TEXT, max_downloads INTEGER, downloads INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS uploads (
      id TEXT PRIMARY KEY, mount_id TEXT NOT NULL, path TEXT NOT NULL, size ${big}, "offset" ${big} NOT NULL DEFAULT 0,
      status TEXT NOT NULL, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS mounts (
      id TEXT PRIMARY KEY, label TEXT NOT NULL, kind TEXT NOT NULL, read_only ${bool} NOT NULL,
      config_enc TEXT NOT NULL, created_at TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, plan TEXT NOT NULL,
      wallet_mc ${big} NOT NULL DEFAULT 0, period_start ${big}, period_end ${big}, used_bytes ${big} NOT NULL DEFAULT 0,
      usage_at ${big}, metered_at ${big}, send_bytes ${big} NOT NULL DEFAULT 0, send_period_start ${big}, created_at TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS ledger (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, delta_mc ${big} NOT NULL, kind TEXT NOT NULL, note TEXT NOT NULL,
      ref TEXT UNIQUE, created_at TEXT NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS ledger_account ON ledger (account_id, created_at)`,
    `CREATE TABLE IF NOT EXISTS account_links (
      id TEXT PRIMARY KEY, provider TEXT NOT NULL, subject TEXT NOT NULL, account_id TEXT NOT NULL, created_at TEXT NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS account_links_account ON account_links (account_id)`,
    `CREATE TABLE IF NOT EXISTS wallet_settlements (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, mc ${big} NOT NULL, note TEXT NOT NULL, state TEXT NOT NULL, created_at TEXT NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS wallet_settlements_open ON wallet_settlements (account_id, state)`,
    `CREATE TABLE IF NOT EXISTS import_sources (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, provider TEXT NOT NULL, token_enc TEXT NOT NULL, label TEXT, created_at TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS import_jobs (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, provider TEXT NOT NULL, sources TEXT NOT NULL, dest TEXT NOT NULL, state TEXT NOT NULL,
      total_files INTEGER NOT NULL DEFAULT 0, total_bytes ${big} NOT NULL DEFAULT 0, done_files INTEGER NOT NULL DEFAULT 0,
      done_bytes ${big} NOT NULL DEFAULT 0, failed_files INTEGER NOT NULL DEFAULT 0, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS import_jobs_account ON import_jobs (account_id, created_at)`,
    `CREATE TABLE IF NOT EXISTS import_items (
      id TEXT PRIMARY KEY, job_id TEXT NOT NULL, src TEXT NOT NULL, dest TEXT NOT NULL, size ${big} NOT NULL, state TEXT NOT NULL,
      tries INTEGER NOT NULL DEFAULT 0, error TEXT)`,
    `CREATE INDEX IF NOT EXISTS import_items_job ON import_items (job_id, state)`,
    `CREATE TABLE IF NOT EXISTS playlists (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL, items TEXT NOT NULL,
      cover TEXT, cover_type TEXT, share_token TEXT UNIQUE, plays ${big} NOT NULL DEFAULT 0, clip_sec INTEGER NOT NULL DEFAULT 0,
      release_ready INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS playlists_account ON playlists (account_id, updated_at)`,
    `CREATE TABLE IF NOT EXISTS comments (
      id TEXT PRIMARY KEY, mount_id TEXT NOT NULL, path TEXT NOT NULL, parent_id TEXT, author_id TEXT, author_name TEXT NOT NULL,
      body TEXT NOT NULL, t_ms ${big}, t_end_ms ${big}, resolved_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS comments_file ON comments (mount_id, path)`,
    `CREATE TABLE IF NOT EXISTS review_links (
      token TEXT PRIMARY KEY, account_id TEXT NOT NULL, path TEXT NOT NULL, expires_at TEXT NOT NULL, created_at TEXT NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS review_links_account ON review_links (account_id)`,
  ];
}
