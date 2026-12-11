import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db/index.js';
import { MountRegistry } from '../src/mounts.js';
import { createApp, createContext } from '../src/app.js';

const dir = mkdtempSync(join(tmpdir(), 'bazzybox-desktop-'));
writeFileSync(join(dir, 'mounts.yaml'), `mounts:\n  - id: box\n    label: b2\n    kind: local\n    config: { root: "${join(dir, 'files')}" }\n`);
const cfg = loadConfig({
  NODE_ENV: 'test',
  SESSION_SECRET: 'x'.repeat(48),
  MASTER_KEY: 'a'.repeat(64),
  DATABASE_URL: 'file::memory:',
  MOUNTS_FILE: join(dir, 'mounts.yaml'),
  DATA_DIR: join(dir, 'data'),
  RECONCILE_INTERVAL_SEC: '0',
  WEB_DIST: join(dir, 'no-web'),
  BAZZYBOX: 'true',
  BOX_METER_INTERVAL_SEC: '0',
} as NodeJS.ProcessEnv);

let app: ReturnType<typeof createApp>;
let cookie = '';
let mount = '';
const STATE = 'abcdefghijklmnopqrstuvwx';
const json = { 'content-type': 'application/json' };
const form = (o: Record<string, string>) => ({ 'content-type': 'application/x-www-form-urlencoded', body: new URLSearchParams(o).toString() });

beforeAll(async () => {
  const db = await openDb(cfg.DATABASE_URL);
  const mounts = new MountRegistry(db, cfg.MASTER_KEY);
  await mounts.load(cfg.MOUNTS_FILE);
  await mounts.checkHealth(0);
  app = createApp(await createContext(cfg, db, mounts));
  const r = await app.request('/api/auth/box/signup', { method: 'POST', headers: json, body: JSON.stringify({ email: 'mac@example.com', password: 'correct horse battery' }) });
  expect(r.status).toBe(201);
  cookie = r.headers.get('set-cookie')!.split(';')[0]!;
  mount = ((await (await app.request('/api/mounts', { headers: { cookie } })).json()) as { mounts: { id: string }[] }).mounts[0]!.id;
});

async function link(): Promise<string> {
  const page = await (await app.request(`/desktop/link?state=${STATE}&name=Studio%20Mac`, { headers: { cookie } })).text();
  expect(page).toContain('Connect Studio Mac?');
  const allow = /name="allow" value="([^"]+)"/.exec(page)![1]!.replace(/&amp;/g, '&');
  const { body, ...h } = form({ allow, name: 'Studio Mac' });
  const r = await app.request('/desktop/link/allow', { method: 'POST', headers: { cookie, ...h }, body });
  expect(r.status).toBe(303);
  const loc = new URL(r.headers.get('location')!);
  expect(loc.protocol).toBe('bazzybox:');
  expect(loc.searchParams.get('state')).toBe(STATE);
  return loc.searchParams.get('token')!;
}

describe('BazzyBox for Mac linking', () => {
  it('asks signed-out visitors to sign in, then signs in with a password', async () => {
    const page = await (await app.request(`/desktop/link?state=${STATE}`)).text();
    expect(page).toContain('name="password"');
    const { body, ...h } = form({ state: STATE, name: 'Mac', email: 'mac@example.com', password: 'correct horse battery' });
    const r = await app.request('/desktop/link', { method: 'POST', headers: h, body });
    expect(r.status).toBe(303);
    expect(r.headers.get('set-cookie')).toContain('stowage_session');
  });

  it('rejects bad state and forged allow tokens', async () => {
    expect((await app.request('/desktop/link?state=x')).status).toBe(400);
    const { body, ...h } = form({ allow: 'nope.nope' });
    expect((await app.request('/desktop/link/allow', { method: 'POST', headers: { cookie, ...h }, body })).status).toBe(400);
  });

  it('issues a bearer token that works on the API and can be unlinked', async () => {
    const token = await link();
    const bearer = { authorization: `Bearer ${token}` };
    expect((await app.request('/api/mounts', { headers: bearer })).status).toBe(200);
    const devs = (await (await app.request('/api/desktop/devices', { headers: bearer })).json()) as { devices: { current: boolean; name: string }[] };
    expect(devs.devices.find((d) => d.current)?.name).toBe('Studio Mac');
    expect((await app.request('/api/desktop/devices/current', { method: 'DELETE', headers: bearer })).status).toBe(200);
    expect((await app.request('/api/mounts', { headers: bearer })).status).toBe(401);
  });

  it('refuses made-up bearer tokens', async () => {
    expect((await app.request('/api/mounts', { headers: { authorization: 'Bearer abc.def' } })).status).toBe(401);
  });
});

describe('tree', () => {
  it('streams every entry as NDJSON and ends with a done marker', async () => {
    const token = await link();
    const h = { authorization: `Bearer ${token}` };
    for (const p of ['Songs/a.wav', 'Songs/Mixes/b.wav', 'notes.txt'])
      expect((await app.request(`/api/fs/${mount}/upload?path=${encodeURIComponent(p)}`, { method: 'POST', headers: { ...h, 'content-length': '2' }, body: 'hi' })).status).toBe(201);
    const text = await (await app.request(`/api/fs/${mount}/tree`, { headers: h })).text();
    const lines = text.trim().split('\n').map((l) => JSON.parse(l) as { path?: string; done?: boolean });
    expect(lines.at(-1)).toEqual({ done: true });
    expect(lines.map((l) => l.path).filter(Boolean).sort()).toEqual(['Songs', 'Songs/Mixes', 'Songs/Mixes/b.wav', 'Songs/a.wav', 'notes.txt']);
  });
});

describe('Mac download', () => {
  it('shows "coming soon" and redirects the download until a build is published', async () => {
    const page = await (await app.request('/mac')).text();
    expect(page).toContain('Coming soon');
    const r = await app.request('/download/mac');
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe('/mac');
    expect((await app.request('/download/mac.json')).status).toBe(404);
  });

  it('serves the published DMG with its version', async () => {
    const { mkdirSync } = await import('node:fs');
    const d = join(cfg.DATA_DIR, 'downloads');
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, 'BazzyBox.dmg'), Buffer.alloc(2048, 7));
    writeFileSync(join(d, 'BazzyBox.json'), JSON.stringify({ version: '0.1.0', sha256: 'ab'.repeat(32), publishedAt: '2026-12-11T18:00:00.000Z' }));
    const page = await (await app.request('/mac')).text();
    expect(page).toContain('href="/download/mac"');
    expect(page).toContain('Version 0.1.0');
    const r = await app.request('/download/mac');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('application/x-apple-diskimage');
    expect(r.headers.get('content-disposition')).toContain('BazzyBox-0.1.0.dmg');
    expect((await r.arrayBuffer()).byteLength).toBe(2048);
    const meta = (await (await app.request('/download/mac.json')).json()) as { version: string; bytes: number };
    expect(meta).toMatchObject({ version: '0.1.0', bytes: 2048 });
  });
});
