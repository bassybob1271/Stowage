/** node apps/server/dist/restore.js <backup file> <new database file>   (MASTER_KEY from the environment) */
import { restoreBackup } from './backup.js';

const [src, dest] = process.argv.slice(2);
const key = process.env.MASTER_KEY ?? '';
if (!src || !dest || !/^[0-9a-fA-F]{64}$/.test(key)) {
  console.error('Usage: MASTER_KEY=… node apps/server/dist/restore.js <backup.db.gz.enc> <new.db>');
  process.exit(2);
}
try {
  await restoreBackup(src, dest, key);
  console.log(`✅ Restored and checked: ${dest}`);
} catch (e) {
  console.error(`✗ ${(e as Error).message}`);
  process.exit(1);
}
