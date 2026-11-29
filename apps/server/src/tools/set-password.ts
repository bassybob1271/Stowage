/**
 * Set the BazzyBox password of an account, on the server itself (no email needed). Reads the email and
 * the new password from stdin, one per line, so the password never appears in the command line.
 *
 *   printf '%s\n%s\n' you@example.com 'new password' | node --env-file=.env apps/server/dist/tools/set-password.js
 *
 * The Mac mini wrapper (deploy/mac-mini/box-password.sh) asks for both, hiding the password.
 */
import { createInterface } from 'node:readline';
import { eq } from 'drizzle-orm';
import { hash } from '@node-rs/argon2';
import { loadConfig } from '../config.js';
import { openDb } from '../db/index.js';

const lines: string[] = [];
for await (const l of createInterface({ input: process.stdin })) lines.push(l);
const email = (lines[0] ?? '').trim().toLowerCase();
const password = lines[1] ?? '';
if (!email || password.length < 10) {
  console.error('✗ Give an email, and a password of at least 10 characters.');
  process.exit(2);
}
const cfg = loadConfig();
const db = await openDb(cfg.DATABASE_URL);
const A = db.t.accounts;
const [a] = await db.orm.select({ id: A.id }).from(A).where(eq(A.email, email));
if (!a) {
  console.error(`✗ No BazzyBox account with ${email}.`);
  process.exit(1);
}
// Same settings as sign-up (argon2id, OWASP minimums).
const passwordHash = await hash(password, { algorithm: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 });
await db.orm.update(A).set({ passwordHash }).where(eq(A.id, a.id));
console.log(`✓ BazzyBox password set for ${email}. Sign in at box.bazzy.tv under "or sign in with a BazzyBox password".`);
process.exit(0);
