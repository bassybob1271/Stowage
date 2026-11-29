/**
 * Move everything from one BazzyBox account to another: files (server-side, inside the storage bucket:
 * nothing is downloaded), playlists, timed comments, review links and share links.
 *
 *   node --env-file=.env apps/server/dist/tools/transfer.js --from demo@bazzy.tv --to you@example.com           (shows the plan)
 *   node --env-file=.env apps/server/dist/tools/transfer.js --from demo@bazzy.tv --to you@example.com --apply   (does it)
 *
 * A file that already exists in the destination with the same name goes to "From <old email>/<path>" instead,
 * so nothing is overwritten. Back up the database first (the Mac mini command does).
 */
import { and, eq, sql } from 'drizzle-orm';
import { loadConfig } from '../config.js';
import { openDb } from '../db/index.js';
import { MountRegistry } from '../mounts.js';
import { createContext } from '../app.js';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const fromEmail = arg('from')?.trim().toLowerCase();
const toEmail = arg('to')?.trim().toLowerCase();
const apply = process.argv.includes('--apply');
if (!fromEmail || !toEmail || fromEmail === toEmail) {
  console.error('Usage: transfer.js --from <email> --to <email> [--apply]');
  process.exit(2);
}

const cfg = loadConfig();
const db = await openDb(cfg.DATABASE_URL);
const mounts = new MountRegistry(db, cfg.MASTER_KEY);
await mounts.load(cfg.MOUNTS_FILE);
const ctx = await createContext(cfg, db, mounts);
const box = ctx.box;
if (!box) throw new Error('BAZZYBOX=true is not set in .env');

const A = db.t.accounts;
const [from] = await db.orm.select().from(A).where(eq(A.email, fromEmail));
const [to] = await db.orm.select().from(A).where(eq(A.email, toEmail));
if (!from) throw new Error(`No BazzyBox account ${fromEmail}`);
if (!to) throw new Error(`No BazzyBox account ${toEmail}. Sign in to BazzyBox with it once first.`);

const base = mounts.get(cfg.BOX_MOUNT)!.adapter;
const src = box.mountFor(from.id).adapter;
const dst = box.mountFor(to.id).adapter;

// 1. Files
const plan: { path: string; to: string; size: number }[] = [];
for await (const e of src.walk('')) {
  if (e.isDir) continue;
  const clash = await dst.stat(e.path).catch(() => null);
  plan.push({ path: e.path, to: clash ? `From ${fromEmail}/${e.path}` : e.path, size: e.size });
}
const gb = (n: number) => (n / 1e9).toFixed(2) + ' GB';
console.log(`${apply ? 'Moving' : 'Would move'} ${plan.length} file(s), ${gb(plan.reduce((a, p) => a + p.size, 0))}, from ${fromEmail} to ${toEmail}:`);
for (const p of plan) console.log(`  ${p.path}${p.to !== p.path ? `  →  ${p.to}` : ''}  (${gb(p.size)})`);
const renamed = new Map(plan.filter((p) => p.to !== p.path).map((p) => [p.path, p.to]));
const remap = (path: string) => renamed.get(path) ?? path;

// 2. What points at them
const P = db.t.playlists;
const playlists = await db.orm.select().from(P).where(eq(P.accountId, from.id));
console.log(`${apply ? 'Moving' : 'Would move'} ${playlists.length} playlist(s): ${playlists.map((p) => p.title).join(', ') || 'none'}`);
const C = db.t.comments;
const [{ n: comments }] = (await db.orm.select({ n: sql<number>`count(*)` }).from(C).where(eq(C.mountId, `box-${from.id}`))) as [{ n: number }];
const R = db.t.reviewLinks;
const S = db.t.shares;
console.log(`and ${comments} timed comment(s), plus review and share links.`);

if (!apply) {
  console.log('\nNothing changed. Run again with --apply to do it.');
  process.exit(0);
}

let moved = 0;
for (const p of plan) {
  try {
    await base.move!(`u/${from.id}/${p.path}`, `u/${to.id}/${p.to}`);
    moved++;
    console.log(`  ✓ ${p.to}`);
  } catch (e) {
    console.error(`  ✗ ${p.path}: ${(e as Error).message}`);
  }
}
for (const p of playlists) {
  const items = (JSON.parse(p.items) as string[]).map(remap);
  await db.orm.update(P).set({ accountId: to.id, items: JSON.stringify(items), updatedAt: new Date().toISOString() }).where(eq(P.id, p.id));
}
for (const [a, b] of renamed) await db.orm.update(C).set({ path: b }).where(and(eq(C.mountId, `box-${from.id}`), eq(C.path, a)));
await db.orm.update(C).set({ mountId: `box-${to.id}` }).where(eq(C.mountId, `box-${from.id}`));
await db.orm.update(R).set({ accountId: to.id }).where(eq(R.accountId, from.id));
for (const [a, b] of renamed) await db.orm.update(S).set({ path: b }).where(and(eq(S.mountId, `box-${from.id}`), eq(S.path, a)));
await db.orm.update(S).set({ mountId: `box-${to.id}` }).where(eq(S.mountId, `box-${from.id}`));
// The listing cache refills itself on the next browse.
const F = db.t.files;
await db.orm.delete(F).where(eq(F.mountId, `box-${from.id}`));
await db.orm.delete(F).where(eq(F.mountId, `box-${to.id}`));
await box.refreshUsage(from.id).catch(() => {});
await box.refreshUsage(to.id).catch(() => {});
console.log(`\nDone: ${moved}/${plan.length} file(s) and ${playlists.length} playlist(s) are now in ${toEmail}.`);
process.exit(moved === plan.length ? 0 : 1);
