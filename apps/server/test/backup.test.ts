import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';
import { Backups, backupName, REMOTE_DIR, restoreBackup, toDelete } from '../src/backup.js';
import { MountRegistry } from '../src/mounts.js';
import { openDb } from '../src/db/index.js';

const KEY = 'ab'.repeat(32);
let dir: string;
let live: Database.Database;
let bucket: NonNullable<ReturnType<MountRegistry['get']>>['adapter'];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'bazzybox-backup-'));
  live = new Database(join(dir, 'live.db'));
  live.pragma('journal_mode = WAL');
  live.exec('CREATE TABLE accounts (email TEXT, credits INTEGER)');
  live.prepare('INSERT INTO accounts VALUES (?, ?)').run('artist@example.com', 1500);
  writeFileSync(join(dir, 'mounts.yaml'), `mounts:\n  - id: box\n    label: b2\n    kind: local\n    config: { root: "${join(dir, 'bucket')}" }\n`);
  const reg = new MountRegistry(await openDb('file::memory:'), KEY);
  await reg.load(join(dir, 'mounts.yaml'));
  bucket = reg.get('box')!.adapter;
});
const cfg = (more = {}) => ({ DATABASE_URL: `file:${join(dir, 'live.db')}`, DATA_DIR: join(dir, 'data'), MASTER_KEY: KEY, BACKUP_DIR: undefined, BACKUP_KEEP_DAYS: 30, ...more });

describe('database backups', () => {
  it('saves an encrypted copy to the bucket, locally and to a second drive, and restores it', async () => {
    const nas = join(dir, 'nas');
    mkdirSync(nas);
    const r = await new Backups(cfg({ BACKUP_DIR: nas }), bucket).run(); // the live database is still open, with rows in its WAL
    expect(r.failed).toEqual([]);
    expect(r.saved.sort()).toEqual(['backup-dir', 'bucket', 'local']);
    expect(readdirSync(join(dir, 'data/backups'))).toEqual([r.name]); // no plain snapshot left behind
    expect(readdirSync(nas)).toEqual([r.name]);

    const remote = join(dir, 'bucket', REMOTE_DIR, r.name);
    expect(readFileSync(remote).includes('artist@example.com')).toBe(false);
    await restoreBackup(remote, join(dir, 'back.db'), KEY);
    expect(new Database(join(dir, 'back.db')).prepare('SELECT * FROM accounts').all()).toEqual([{ email: 'artist@example.com', credits: 1500 }]);
  });

  it('refuses a wrong key, a damaged file and an existing target', async () => {
    const r = await new Backups(cfg(), null).run();
    const f = join(dir, 'data/backups', r.name);
    await expect(restoreBackup(f, join(dir, 'a.db'), 'cd'.repeat(32))).rejects.toThrow(/MASTER_KEY/);
    const bytes = readFileSync(f);
    bytes[40]! ^= 1;
    writeFileSync(join(dir, 'bad.enc'), bytes);
    await expect(restoreBackup(join(dir, 'bad.enc'), join(dir, 'a.db'), KEY)).rejects.toThrow();
    expect(readdirSync(dir).filter((n) => n.startsWith('a.db'))).toEqual([]);
    await expect(restoreBackup(f, join(dir, 'live.db'), KEY)).rejects.toThrow(/already exists/);
  });

  it('still saves the other copies when the NAS is unplugged or the bucket is down', async () => {
    const down = { ...bucket, write: async () => Promise.reject(new Error('bucket down')) } as unknown as typeof bucket;
    const r = await new Backups(cfg({ BACKUP_DIR: join(dir, 'not-mounted') }), down).run();
    expect(r.saved).toEqual(['local']);
    expect(r.failed.map((f) => f.where)).toEqual(['bucket', 'backup-dir']);
    expect(readdirSync(dir)).not.toContain('not-mounted');
  });

  it('runs only when one is due', async () => {
    let now = Date.UTC(2026, 11, 24);
    const b = new Backups(cfg(), null, () => now);
    expect(await b.runIfDue(21600)).not.toBeNull();
    now += 3600_000;
    expect(await b.runIfDue(21600)).toBeNull();
    now += 5 * 3600_000;
    expect(await b.runIfDue(21600)).not.toBeNull();
  });

  it('keeps two days of everything, then one a day for a month, and leaves other files alone', () => {
    const now = Date.UTC(2026, 11, 31, 12);
    const at = (days: number, h = 0) => backupName(new Date(now - days * 86_400_000 - h * 3600_000));
    const gone = toDelete([at(0), at(1), at(1, 6), at(10), at(10, 6), at(40), 'notes.txt'], now);
    expect(gone.sort()).toEqual([at(10, 6), at(40)].sort());
    expect(toDelete([at(90)], now)).toEqual([]); // the only backup there is
  });
});
