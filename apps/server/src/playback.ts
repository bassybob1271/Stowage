/**
 * Playback copies: many edit exports (MOV with 24-bit PCM sound) and iPhone HEVC 10-bit videos won't play in
 * Chrome or Firefox. For those, BazzyBox makes a browser-friendly copy (H.264 + AAC MP4, fast start) on this
 * Mac's disk, and the players, share pages and playlists play that instead. The original is never touched and
 * is what Download gives. Copies are keyed by the file's etag and size, so the same object seen through two
 * mounts shares one copy, and a changed file gets a fresh one.
 *
 * If only the sound is the problem, the picture is copied as is (keeps 4K, takes seconds). Otherwise the video
 * is re-encoded to at most 1080p with the Mac's hardware encoder (libx264 when that isn't available).
 */
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rename, rm, stat as fsStat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Context } from 'hono';
import { and, eq, like } from 'drizzle-orm';
import type { FileStat } from '@stowage/shared';
import type { EmulatedAdapter } from '@stowage/storage';
import type { AppContext } from './app.js';
import { signToken } from './crypto.js';
import { log } from './log.js';
import { serveFile, serveLocalFile } from './serve.js';
import { thumbTools } from './thumbs.js';

const isVideo = (st: FileStat) => st.mime.startsWith('video/') && !/mpegurl|mp2t/.test(st.mime);
const dirOf = (ctx: AppContext) => join(ctx.cfg.DATA_DIR, 'playback');
const keyOf = (st: FileStat) => createHash('sha1').update(`${st.etag ?? st.modifiedAt}:${st.size}`).digest('hex');

/** The ready playback copy for this file, if there is one. */
export function playbackCopy(ctx: AppContext, st: FileStat): string | null {
  if (!isVideo(st)) return null;
  const f = join(dirOf(ctx), `${keyOf(st)}.mp4`);
  return existsSync(f) ? f : null;
}

type Job = { mountId: string; path: string; st: FileStat };
const queue: Job[] = [];
const queued = new Set<string>();
let running = false;

/** Check this video and make a playback copy if browsers can't play it (in the background, one at a time). */
export function wantPlayback(ctx: AppContext, mountId: string, st: FileStat) {
  if (!isVideo(st) || !thumbTools.ffmpeg || !thumbTools.ffprobe) return;
  const k = keyOf(st), d = dirOf(ctx);
  if (queued.has(k) || ['mp4', 'ok', 'fail'].some((x) => existsSync(join(d, `${k}.${x}`)))) return;
  queued.add(k);
  queue.push({ mountId, path: st.path, st });
  void pump(ctx);
}

async function pump(ctx: AppContext) {
  if (running) return;
  running = true;
  try {
    for (let j = queue.shift(); j; j = queue.shift()) {
      try { await make(ctx, j); } catch (e) { log.warn('playback.error', { path: j.path, err: String(e).slice(0, 300) }); }
      queued.delete(keyOf(j.st));
    }
  } finally {
    running = false;
  }
}

function run(cmd: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    const t = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.stdout.on('data', (d: Buffer) => (out += d.toString()));
    p.stderr.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-2000)));
    p.on('error', reject);
    p.on('close', (code) => { clearTimeout(t); code === 0 ? resolve(out) : reject(new Error(`${cmd} exited ${code}: ${err.slice(-300)}`)); });
  });
}

/** Download the whole original to this Mac first, resuming after drops (the object store sometimes answers 503
 *  mid-file, which would otherwise leave a cut-off copy). */
async function download(url: string, size: number, file: string) {
  let got = 0, fails = 0;
  await rm(file, { force: true });
  while (got < size) {
    try {
      const r = await fetch(url, { headers: { range: `bytes=${got}-` } });
      if (r.status !== 206 && !(r.status === 200 && got === 0)) throw new Error(`HTTP ${r.status}`);
      await pipeline(Readable.fromWeb(r.body as never), createWriteStream(file, { flags: got ? 'a' : 'w' }));
    } catch (e) {
      if (++fails > 20) throw e;
      await new Promise((ok) => setTimeout(ok, Math.min(30_000, 2000 * fails)));
    }
    got = (await fsStat(file).catch(() => ({ size: 0 }))).size;
  }
  if (got !== size) throw new Error(`downloaded ${got} of ${size} bytes`);
}
const duration = async (f: string) => Number((await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f], 120_000)).trim()) || 0;

type Stream = { codec_type?: string; codec_name?: string; pix_fmt?: string };
async function make(ctx: AppContext, j: Job) {
  const d = dirOf(ctx), k = keyOf(j.st);
  await mkdir(d, { recursive: true });
  // ffmpeg reads the original over HTTP (Range seeks) through a signed link to ourselves, good for 12 hours
  const token = signToken(ctx.cfg.SESSION_SECRET, { m: j.mountId, p: j.path, e: Date.now() + 12 * 3600_000 });
  const url = `http://127.0.0.1:${ctx.cfg.PORT}/c/${token}/v`;
  const info = JSON.parse(await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,pix_fmt', '-of', 'json', url], 120_000)) as { streams?: Stream[] };
  const v = info.streams?.find((s) => s.codec_type === 'video');
  const a = info.streams?.find((s) => s.codec_type === 'audio');
  const videoOk = !!v && v.codec_name === 'h264' && /^yuvj?420p$/.test(v.pix_fmt ?? '');
  const audioOk = !a || ['aac', 'mp3'].includes(a.codec_name ?? '');
  if (!v) return writeFile(join(d, `${k}.fail`), 'no video stream');
  if (videoOk && audioOk) return writeFile(join(d, `${k}.ok`), `${v.codec_name} ${a?.codec_name ?? 'silent'}`);

  // Never fill the disk: this Mac also records the shows. Needs room for the original and the copy, plus 20 GB spare.
  const { statfs } = await import('node:fs/promises');
  const fs = await statfs(d);
  const free = fs.bavail * fs.bsize;
  if (free < 2.2 * j.st.size + 20e9) {
    log.warn('playback.no_space', { path: j.path, freeGB: Math.round(free / 1e9), needGB: Math.round((2.2 * j.st.size + 20e9) / 1e9) });
    return; // no marker: tried again at the next sweep
  }
  const tmp = join(d, `${k}.part.mp4`), src = join(d, `${k}.source`);
  await download(url, j.st.size, src);
  const want = await duration(src);
  const audio = !a ? ['-an'] : audioOk ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '256k', '-ac', '2'];
  const scale = ['-vf', 'scale=1920:1920:force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p'];
  const encoders = videoOk
    ? [['-c:v', 'copy']]
    : [[...scale, '-c:v', 'h264_videotoolbox', '-b:v', '10M', '-maxrate', '14M', '-profile:v', 'high'], [...scale, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20']];
  log.info('playback.start', { path: j.path, video: `${v.codec_name}/${v.pix_fmt}`, audio: a?.codec_name ?? 'none', copyVideo: videoOk });
  const t0 = Date.now();
  let lastErr: unknown;
  for (const enc of encoders) {
    try {
      await run('ffmpeg', ['-v', 'error', '-y', '-i', src, '-map', '0:v:0', '-map', '0:a:0?', ...enc, ...audio, '-tag:v', 'avc1', '-movflags', '+faststart', '-f', 'mp4', tmp], 6 * 3600_000);
      const got = await duration(tmp);
      if (want > 0 && got < want - 2) throw new Error(`copy is ${got.toFixed(1)}s, original ${want.toFixed(1)}s`);
      await rename(tmp, join(d, `${k}.mp4`));
      await rm(src, { force: true });
      const size = (await fsStat(join(d, `${k}.mp4`))).size;
      log.info('playback.ready', { path: j.path, mb: Math.round(size / 1e6), sec: Math.round((Date.now() - t0) / 1000) });
      return;
    } catch (e) {
      lastErr = e;
      await rm(tmp, { force: true });
    }
  }
  await rm(src, { force: true });
  await writeFile(join(d, `${k}.fail`), String(lastErr).slice(0, 500));
  throw lastErr;
}

/**
 * Serve a file for playing in the browser: the playback copy when there is one (never for downloads),
 * otherwise the original, and queue a check so the next play is the copy.
 */
export async function servePlayable(c: Context, ctx: AppContext, a: EmulatedAdapter, st: FileStat, opts: { download?: boolean } = {}) {
  if (!opts.download && isVideo(st)) {
    const copy = playbackCopy(ctx, st);
    if (copy) return serveLocalFile(c, copy, st.name.replace(/\.[^.]+$/, '') + '.mp4', `pb-${keyOf(st)}`);
    wantPlayback(ctx, a.id, st);
  }
  return serveFile(c, a, st, opts);
}

/** Every 15 minutes (and at start), check BazzyBox videos and make the copies they need. */
export function startPlaybackSweep(ctx: AppContext) {
  const sweep = async () => {
    const f = ctx.db.t.files;
    const id = ctx.cfg.BOX_MOUNT;
    const rows = await ctx.db.orm.select().from(f).where(and(eq(f.mountId, id), like(f.mime, 'video/%')));
    const m = ctx.mounts.get(id);
    if (!m) return;
    for (const r of rows) {
      if (r.isDir) continue;
      const st = await m.adapter.stat(r.path).catch(() => null);
      if (st) wantPlayback(ctx, id, st);
    }
  };
  setTimeout(() => void sweep().catch((e) => log.warn('playback.sweep', { err: String(e) })), 20_000);
  return setInterval(() => void sweep().catch((e) => log.warn('playback.sweep', { err: String(e) })), 15 * 60_000);
}
