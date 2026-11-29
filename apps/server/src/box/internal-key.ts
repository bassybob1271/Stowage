import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';

/**
 * A secret only programs on this machine can read: DATA_DIR/internal.key (mode 600), made on first use.
 * Tools here (the Bazzy Live replay reel) send it as X-Box-Internal so their own reads of shared
 * playlists aren't billed to the owner as share-link downloads.
 */
let cached: Buffer | null = null;
export function internalKey(dataDir: string): Buffer {
  if (cached) return cached;
  const file = join(dataDir, 'internal.key');
  if (!existsSync(file)) {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, randomBytes(32).toString('hex') + '\n', { mode: 0o600, flag: 'wx' });
  }
  cached = Buffer.from(readFileSync(file, 'utf8').trim());
  return cached;
}

export function isInternal(dataDir: string, header: string | undefined): boolean {
  if (!header) return false;
  const want = internalKey(dataDir);
  const got = Buffer.from(header.trim());
  return got.length === want.length && timingSafeEqual(got, want);
}
