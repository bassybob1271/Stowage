/**
 * Give a BazzyBox account (and all its files, playlists and credits) a new owner email, without copying a byte.
 * The account that had that email keeps its own files and is renamed to <name>+old-<date>@<domain>.
 * The adopted account's old "Sign in with Bazzy TV" link is removed, so its previous login (for example a
 * public demo login) no longer opens it; the new owner signs in with their password, or with Bazzy TV once
 * their own Bazzy TV email is confirmed.
 *
 *   node --env-file=.env apps/server/dist/tools/adopt.js --account demo@bazzy.tv --as you@example.com           (shows the plan)
 *   node --env-file=.env apps/server/dist/tools/adopt.js --account demo@bazzy.tv --as you@example.com --apply   (does it)
 */
import { eq } from 'drizzle-orm';
import { loadConfig } from '../config.js';
import { openDb } from '../db/index.js';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1]?.trim().toLowerCase() : undefined;
};
const from = arg('account');
const owner = arg('as');
const apply = process.argv.includes('--apply');
if (!from || !owner || from === owner || !owner.includes('@')) {
  console.error('Usage: adopt.js --account <email of the account with the files> --as <your email> [--apply]');
  process.exit(2);
}

const cfg = loadConfig();
const db = await openDb(cfg.DATABASE_URL);
const A = db.t.accounts;
const L = db.t.accountLinks;
const P = db.t.playlists;
const [acct] = await db.orm.select().from(A).where(eq(A.email, from));
if (!acct) throw new Error(`No BazzyBox account ${from}`);
const [mine] = await db.orm.select().from(A).where(eq(A.email, owner));
const links = await db.orm.select().from(L).where(eq(L.accountId, acct.id));
const pls = await db.orm.select({ title: P.title }).from(P).where(eq(P.accountId, acct.id));
const [name, domain] = owner.split('@') as [string, string];
const parked = `${name}+old-${new Date().toISOString().slice(0, 10)}@${domain}`;

console.log(`${apply ? '' : 'Would: '}Make the account ${from} (${(acct.usedBytes / 1e9).toFixed(2)} GB; playlists: ${pls.map((p) => p.title).join(', ') || 'none'}) belong to ${owner}.`);
if (mine) console.log(`${apply ? '' : 'Would: '}Rename your current ${owner} account (${(mine.usedBytes / 1e9).toFixed(2)} GB) to ${parked}; it keeps its files and password.`);
console.log(`${apply ? '' : 'Would: '}${mine ? `Give it ${owner}'s password` : 'Keep its password'}, and remove ${links.length} old "Sign in with Bazzy TV" link(s), so the ${from} login no longer opens it.`);
if (!apply) {
  console.log('\nNothing changed. Run again with --apply to do it.');
  process.exit(0);
}

if (mine) await db.orm.update(A).set({ email: parked }).where(eq(A.id, mine.id));
await db.orm.update(A).set({ email: owner, ...(mine ? { passwordHash: mine.passwordHash } : {}) }).where(eq(A.id, acct.id));
await db.orm.delete(L).where(eq(L.accountId, acct.id));
// If you already signed in to BazzyBox with Bazzy TV as yourself, that sign-in now opens this account.
if (mine) await db.orm.update(L).set({ accountId: acct.id }).where(eq(L.accountId, mine.id));
console.log(`\n✓ Done. ${owner} now opens the account with the files.${mine ? ` Your earlier files are in ${parked}.` : ''}`);
process.exit(0);
