/**
 * Database backups. The database holds accounts, credits, playlists, comments and share links: without
 * it, the files in the bucket can't be matched to their owners. A few times a day this takes a consistent
 * snapshot of the live SQLite file, checks it, compresses and encrypts it, and keeps copies in
 *   - the BazzyBox bucket, under _system/db/ (outside every member's u/<id>/ folder)
 *   - DATA_DIR/backups on this machine
 *   - BACKUP_DIR, when set (a NAS or second drive)
 *
 * File: "BZDB1" | 12-byte IV | AES-256-GCM(gzip(sqlite)) | 16-byte tag. The key comes from MASTER_KEY, so
 * a backup can't be opened without it. Keep a copy of MASTER_KEY somewhere other than this machine.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import Database from 'better-sqlite3';
import type { StorageAdapter } from '@stowage/storage';
import type { Config } from './config.js';
import { log } from './log.js';

const MAGIC = Buffer.from('BZDB1');
const IV = 12;
const TAG = 16;
export const REMOTE_DIR = '_system/db';
const NAME = /^bazzybox-(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})Z\.db\.gz\.enc$/;

const keyOf = (masterKey: string) => Buffer.from(hkdfSync('sha256', Buffer.from(masterKey, 'hex'), Buffer.alloc(0), 'bazzybox-db-backup', 32));
export const backupName = (at: Date) => `bazzybox-${at.toISOString().slice(0, 19).replace(/:/g, '-')}Z.db.gz.enc`;
const timeOf = (name: string) => {
  const m = NAME.exec(name);
  return m ? Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!) : null;
};

/** Every backup from the last 2 days, then the newest of each day for `days` days. Never the newest one. */
export function toDelete(names: string[], now: number, days = 30): string[] {
  const dated = names.flatMap((name) => (timeOf(name) === null ? [] : [{ name, at: timeOf(name)! }])).sort((a, b) => b.at - a.at);
  const seen = new Set<string>();
  return dated
    .filter(({ at }, i) => {
      const day = new Date(at).toISOString().slice(0, 10);
      const first = !seen.has(day);
      seen.add(day);
      const age = (now - at) / 86_400_000;
      return !(i === 0 || age <= 2 || (first && age <= days));
    })
    .map((x) => x.name);
}

function check(file: string) {
  const db = new Database(file, { readonly: true });
  try {
    const r = db.pragma('integrity_check', { simple: true });
    if (r !== 'ok') throw new Error(`database check failed: ${String(r).slice(0, 200)}`);
  } finally {
    db.close();
  }
}

async function seal(src: string, dest: string, masterKey: string) {
  const iv = randomBytes(IV);
  const cipher = createCipheriv('aes-256-gcm', keyOf(masterKey), iv);
  const out = createWriteStream(dest, { mode: 0o600 });
  out.write(Buffer.concat([MAGIC, iv]));
  await pipeline(createReadStream(src), createGzip(), cipher, out);
  const f = await open(dest, 'a');
  try {
    await f.write(cipher.getAuthTag());
    await f.sync();
  } finally {
    await f.close();
  }
}

/** Decrypt and unpack a backup to `dest`, then check it. Refuses to replace an existing file. */
export async function restoreBackup(src: string, dest: string, masterKey: string) {
  if (await stat(dest).catch(() => null)) throw new Error(`${dest} already exists. Move it aside first.`);
  const { size } = await stat(src);
  const head = Buffer.alloc(MAGIC.length + IV);
  const tag = Buffer.alloc(TAG);
  const f = await open(src, 'r');
  try {
    await f.read(head, 0, head.length, 0);
    await f.read(tag, 0, TAG, Math.max(0, size - TAG));
  } finally {
    await f.close();
  }
  if (size <= head.length + TAG || !head.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('not a BazzyBox backup');
  const d = createDecipheriv('aes-256-gcm', keyOf(masterKey), head.subarray(MAGIC.length));
  d.setAuthTag(tag);
  const tmp = `${dest}.restoring`;
  try {
    await pipeline(createReadStream(src, { start: head.length, end: size - TAG - 1 }), d, createGunzip(), createWriteStream(tmp, { mode: 0o600 }));
    check(tmp);
    await rename(tmp, dest);
  } catch (e) {
    await rm(tmp, { force: true });
    throw /auth|decrypt/i.test((e as Error).message) ? new Error('wrong MASTER_KEY, or the backup is damaged') : e;
  }
}

export interface BackupResult {
  name: string;
  bytes: number;
  saved: string[];
  failed: { where: string; error: string }[];
}

export class Backups {
  private running?: Promise<BackupResult>;

  constructor(
    private readonly cfg: Pick<Config, 'DATABASE_URL' | 'DATA_DIR' | 'MASTER_KEY' | 'BACKUP_DIR' | 'BACKUP_KEEP_DAYS'>,
    private readonly bucket: Pick<StorageAdapter, 'write' | 'stat' | 'list' | 'delete'> | null,
    private readonly now: () => number = Date.now,
  ) {}

  /** Only a SQLite file can be snapshotted here. Postgres has its own tools (pg_dump). */
  get supported() {
    return !/^postgres(ql)?:/.test(this.cfg.DATABASE_URL) && !this.cfg.DATABASE_URL.includes(':memory:');
  }

  private get localDir() {
    return resolve(this.cfg.DATA_DIR, 'backups');
  }

  /** Back up if the newest local copy is older than everySec (so restarts neither skip nor repeat one). */
  async runIfDue(everySec: number): Promise<BackupResult | null> {
    const names = await readdir(this.localDir).catch(() => [] as string[]);
    const newest = Math.max(0, ...names.map((n) => timeOf(n) ?? 0));
    return this.now() - newest >= everySec * 1000 ? this.run() : null;
  }

  run(): Promise<BackupResult> {
    this.running ??= this.backup().finally(() => (this.running = undefined));
    return this.running;
  }

  private async backup(): Promise<BackupResult> {
    if (!this.supported) throw new Error('backups need a SQLite database file');
    const name = backupName(new Date(this.now()));
    await mkdir(this.localDir, { recursive: true, mode: 0o700 });
    const plain = join(this.localDir, `.${name}.snapshot`);
    const sealed = join(this.localDir, `.${name}.part`);
    const r: BackupResult = { name, bytes: 0, saved: [], failed: [] };
    try {
      const live = new Database(resolve(this.cfg.DATABASE_URL.replace(/^file:/, '')), { readonly: true, fileMustExist: true });
      try {
        await live.backup(plain); // SQLite's online backup: consistent while the server keeps writing
      } finally {
        live.close();
      }
      // The copy inherits WAL mode; switch it off so the snapshot is one self-contained file.
      const copy = new Database(plain);
      copy.pragma('journal_mode = DELETE');
      copy.close();
      check(plain);
      await seal(plain, sealed, this.cfg.MASTER_KEY);
      r.bytes = (await stat(sealed)).size;

      const to = async (where: string, save: () => Promise<void>) => {
        try {
          await save();
          r.saved.push(where);
        } catch (e) {
          r.failed.push({ where, error: (e as Error).message });
        }
      };
      if (this.bucket) await to('bucket', () => this.toBucket(sealed, name, r.bytes));
      if (this.cfg.BACKUP_DIR) await to('backup-dir', () => this.toDir(this.cfg.BACKUP_DIR!, sealed, name));
      await rename(sealed, join(this.localDir, name));
      r.saved.push('local');
      await this.prune(this.localDir);
    } finally {
      for (const f of [plain, `${plain}-wal`, `${plain}-shm`]) await rm(f, { force: true });
      await rm(sealed, { force: true });
    }
    if (r.failed.length) log.error('backup.partial', { ...r });
    else log.info('backup.done', { ...r });
    return r;
  }

  private async toBucket(file: string, name: string, size: number) {
    const b = this.bucket!;
    const path = `${REMOTE_DIR}/${name}`;
    await b.write(path, Readable.toWeb(createReadStream(file)) as ReadableStream<Uint8Array>, { size, mime: 'application/octet-stream' });
    const got = await b.stat(path);
    if (got?.size !== size) throw new Error(`the stored copy is ${got?.size ?? 0} bytes, expected ${size}`);
    const names: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await b.list(REMOTE_DIR, { cursor });
      names.push(...page.entries.map((e) => e.name));
      cursor = page.cursor;
    } while (cursor);
    for (const old of toDelete(names, this.now(), this.cfg.BACKUP_KEEP_DAYS)) await b.delete(`${REMOTE_DIR}/${old}`).catch(() => {});
  }

  private async toDir(dir: string, file: string, name: string) {
    // The folder must already be there: creating it would write to this Mac's own disk when the NAS isn't mounted.
    if (!(await stat(dir).catch(() => null))?.isDirectory()) throw new Error(`${dir} isn't there (is the drive connected?)`);
    const tmp = join(dir, `.${name}.part`);
    try {
      await copyFile(file, tmp);
      await rename(tmp, join(dir, name));
    } finally {
      await rm(tmp, { force: true }).catch(() => {});
    }
    await this.prune(dir);
  }

  private async prune(dir: string) {
    for (const old of toDelete(await readdir(dir), this.now(), this.cfg.BACKUP_KEEP_DAYS)) await rm(join(dir, old), { force: true });
  }
}
