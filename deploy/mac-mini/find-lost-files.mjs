#!/usr/bin/env node
// Find files in the BazzyBox bucket by name, including ones that were deleted (Backblaze keeps
// deleted files as hidden versions), and optionally bring deleted ones back.
//
//   node deploy/mac-mini/find-lost-files.mjs "Jason A" "PRODIGAL SON"          # look (changes nothing)
//   node deploy/mac-mini/find-lost-files.mjs --restore "Jason A" "PRODIGAL SON" # bring deleted matches back
//
// Restoring removes only the 0-byte "deleted" marker on top of a file; the file's data is never touched.
// Reads BOX_B2_* from ~/Stowage/.env.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(join(root, 'packages', 'storage', 'package.json'));
const { S3Client, ListObjectVersionsCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');

const env = Object.fromEntries(
  readFileSync(join(root, '.env'), 'utf8')
    .split('\n')
    .map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/))
    .filter(Boolean)
    .map((m) => [m[1], m[2].replace(/^["']|["']$/g, '')]),
);
const args = process.argv.slice(2);
const restore = args.includes('--restore');
const words = args.filter((a) => a !== '--restore').map((w) => w.toLowerCase());
if (!words.length) {
  console.log('Give one or more parts of the file names, e.g.  node deploy/mac-mini/find-lost-files.mjs "Jason A"');
  process.exit(1);
}
for (const k of ['BOX_B2_ENDPOINT', 'BOX_B2_BUCKET', 'BOX_B2_KEY_ID', 'BOX_B2_APP_KEY']) {
  if (!env[k]) { console.log(`Missing ${k} in ${join(root, '.env')}`); process.exit(1); }
}
const Bucket = env.BOX_B2_BUCKET;
const s3 = new S3Client({
  endpoint: env.BOX_B2_ENDPOINT,
  region: env.BOX_B2_REGION || /s3\.([a-z0-9-]+)\./.exec(env.BOX_B2_ENDPOINT)?.[1] || 'us-east-1',
  forcePathStyle: true,
  credentials: { accessKeyId: env.BOX_B2_KEY_ID, secretAccessKey: env.BOX_B2_APP_KEY },
});

// Every version of every matching name, newest first per name.
const byKey = new Map();
let KeyMarker, VersionIdMarker, scanned = 0;
do {
  const r = await s3.send(new ListObjectVersionsCommand({ Bucket, KeyMarker, VersionIdMarker, MaxKeys: 1000 }));
  for (const v of r.Versions ?? []) {
    scanned++;
    if (words.some((w) => v.Key.toLowerCase().includes(w))) {
      (byKey.get(v.Key) ?? byKey.set(v.Key, []).get(v.Key)).push({ kind: 'file', id: v.VersionId, latest: v.IsLatest, size: v.Size, at: v.LastModified });
    }
  }
  for (const d of r.DeleteMarkers ?? []) {
    if (words.some((w) => d.Key.toLowerCase().includes(w))) {
      (byKey.get(d.Key) ?? byKey.set(d.Key, []).get(d.Key)).push({ kind: 'deleted', id: d.VersionId, latest: d.IsLatest, at: d.LastModified });
    }
  }
  KeyMarker = r.IsTruncated ? r.NextKeyMarker : undefined;
  VersionIdMarker = r.IsTruncated ? r.NextVersionIdMarker : undefined;
} while (KeyMarker);

const gb = (n) => (n / 1e9).toFixed(n > 1e9 ? 2 : 3) + ' GB';
console.log(`Looked through ${scanned} stored file versions in ${Bucket}.\n`);
if (!byKey.size) {
  console.log('No file, current or deleted, has those words in its name. They never reached Backblaze: upload them again.');
  process.exit(0);
}
let toRestore = [];
for (const [key, versions] of [...byKey].sort()) {
  versions.sort((a, b) => new Date(b.at) - new Date(a.at));
  const top = versions[0];
  const data = versions.find((v) => v.kind === 'file');
  const account = key.match(/^u\/([^/]+)\//)?.[1] ?? '(outside accounts)';
  let state;
  if (top.kind === 'file') state = 'IN BAZZYBOX';
  else if (data) { state = `DELETED ${new Date(top.at).toLocaleString()} — can be restored`; toRestore.push({ key, markers: versions.filter((v) => v.kind === 'deleted') }); }
  else state = 'deleted, no data left';
  console.log(`${state}\n   ${key}\n   account ${account}${data ? ` · ${gb(data.size)}` : ''}\n`);
}
if (!toRestore.length) { console.log('Nothing to restore.'); process.exit(0); }
if (!restore) {
  console.log(`${toRestore.length} deleted file(s) can come back. Run the same command with --restore to bring them back.`);
  process.exit(0);
}
for (const { key, markers } of toRestore) {
  for (const m of markers) await s3.send(new DeleteObjectCommand({ Bucket, Key: key, VersionId: m.id }));
  console.log(`restored  ${key}`);
}
console.log(`\nDone: ${toRestore.length} file(s) are back. Refresh BazzyBox; re-add them to the playlist if they were dropped from it.`);
