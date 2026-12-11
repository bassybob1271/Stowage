/**
 * BazzyBox for Mac: linking the desktop app to an account.
 *
 *   GET  /desktop/link?state=&name=   The app opens this in a browser sheet (ASWebAuthenticationSession).
 *                                     Signed out → sign-in form. Signed in → "Connect this Mac?" button.
 *   POST /desktop/link                Email + password sign-in from that page.
 *   POST /desktop/link/allow          Creates a device row and sends the browser to
 *                                     bazzybox://auth?token=…&state=…, which only the app's own sheet receives.
 *
 *   GET    /api/desktop/devices       Linked Macs for this account.
 *   DELETE /api/desktop/devices/:id   Unlink one ("current" = the Mac making the call).
 *
 * The token names a `devices` row and carries no expiry of its own: unlinking the row (from the app's
 * Sign out, or from another device) stops it at once.
 */
import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { Hono, type Context } from 'hono';
import { and, eq, isNull } from 'drizzle-orm';
import type { AppContext } from './app.js';
import { clientIp, logFailedLogin } from './auth.js';
import { signToken, verifyToken } from './crypto.js';
import { accountIdOf, userSub } from './box/service.js';
import { setMemberMarker } from './box/bazzy.js';
import { log } from './log.js';

export const DESKTOP_SCHEME = 'bazzybox';
const LINK_TTL_MS = 10 * 60_000;
/** The allow form ends in a redirect to bazzybox://, which form-action must permit. */
const PAGE_CSP = `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${'bazzybox'}:; frame-ancestors 'none'; base-uri 'none'`;

interface DeviceToken {
  k: 'desk';
  d: string;
}
interface AllowToken {
  k: 'allow';
  s: string; // state from the app
  u: string; // session subject that saw the page
  e: number;
}

const esc = (v: string) => v.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
const cleanState = (v: unknown) => (typeof v === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(v) ? v : null);
const cleanName = (v: unknown) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 80) : '') || 'Mac';

/** Cache of live device rows so every API call doesn't hit the DB. */
const seen = new Map<string, { sub: string | null; at: number }>();
const CACHE_MS = 60_000;

/** Subject for an `Authorization: Bearer` desktop token, or null. */
export async function subjectFromBearer(ctx: AppContext, header: string | undefined): Promise<string | null> {
  if (!header?.startsWith('Bearer ')) return null;
  const tok = verifyToken<DeviceToken>(ctx.cfg.SESSION_SECRET, header.slice(7).trim());
  if (!tok || tok.k !== 'desk' || typeof tok.d !== 'string') return null;
  const hit = seen.get(tok.d);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.sub;
  const t = ctx.db.t.devices;
  const [row] = await ctx.db.orm.select().from(t).where(eq(t.id, tok.d));
  const sub = row && !row.revokedAt ? row.sub : null;
  seen.set(tok.d, { sub, at: Date.now() });
  if (sub) {
    const now = new Date().toISOString();
    if (!row!.lastSeenAt || Date.now() - Date.parse(row!.lastSeenAt) > 3600_000)
      ctx.db.orm.update(t).set({ lastSeenAt: now }).where(eq(t.id, tok.d)).catch(() => {});
  }
  return sub;
}

export function deviceIdFromBearer(ctx: AppContext, header: string | undefined): string | null {
  if (!header?.startsWith('Bearer ')) return null;
  const tok = verifyToken<DeviceToken>(ctx.cfg.SESSION_SECRET, header.slice(7).trim());
  return tok?.k === 'desk' ? tok.d : null;
}

function page(title: string, body: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)}</title><style>
:root{color-scheme:dark}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0b0d;color:#eee;font:15px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
.card{width:min(380px,90vw);padding:32px;border:1px solid #26262c;border-radius:16px;background:#141418}
h1{font-size:20px;margin:0 0 6px}p{color:#aaa;margin:0 0 20px}label{display:block;font-size:13px;color:#bbb;margin:12px 0 4px}
input{width:100%;box-sizing:border-box;padding:10px 12px;border-radius:9px;border:1px solid #33333a;background:#0e0e11;color:#fff;font:inherit}
button,.btn{display:block;width:100%;box-sizing:border-box;margin-top:18px;padding:11px;border:0;border-radius:9px;background:#d4a72c;color:#111;font:600 15px inherit;text-align:center;text-decoration:none;cursor:pointer}
.alt{background:#24242a;color:#eee}.err{color:#ff8a80;margin:0 0 12px}.logo{font-weight:800;letter-spacing:.04em;color:#d4a72c;margin-bottom:18px}
</style></head><body><div class="card"><div class="logo">BazzyBox</div>${body}</div></body></html>`;
}

function sameOrigin(c: Context, ctx: AppContext) {
  const origin = c.req.header('origin');
  if (!origin || origin === 'null') return true; // some sheets omit it; the allow token still binds the request
  try {
    const host = new URL(origin).host;
    return host === c.req.header('host') || (ctx.cfg.APP_ORIGIN ? host === new URL(ctx.cfg.APP_ORIGIN).host : false);
  } catch {
    return false;
  }
}

export function desktopRoutes(ctx: AppContext, opts: { bazzySignIn: boolean }) {
  const app = new Hono();
  const t = () => ctx.db.t.devices;

  const who = async (sub: string) => {
    const id = accountIdOf(sub);
    if (id && ctx.box) return (await ctx.box.get(id)).email;
    return sub === 'owner' ? 'the owner account' : sub;
  };

  const linkPage = async (c: Context, state: string, name: string, error?: string) => {
    const s = await ctx.sessions.read(c);
    c.header('Cache-Control', 'no-store');
    c.header('Content-Security-Policy', PAGE_CSP);
    if (!s) {
      const here = `/desktop/link?state=${encodeURIComponent(state)}&name=${encodeURIComponent(name)}`;
      const bazzy = opts.bazzySignIn ? `<a class="btn" href="/api/auth/bazzy/start?next=${encodeURIComponent(here)}">Sign in with Bazzy TV</a><p style="margin:16px 0 0;text-align:center">or with your BazzyBox password</p>` : '';
      return c.html(
        page(
          'Sign in · BazzyBox for Mac',
          `<h1>Connect your Mac</h1><p>Sign in to put your BazzyBox folder on ${esc(name)}.</p>${error ? `<p class="err">${esc(error)}</p>` : ''}${bazzy}
<form method="post" action="/desktop/link"><input type="hidden" name="state" value="${esc(state)}"><input type="hidden" name="name" value="${esc(name)}">
<label>Email</label><input name="email" type="email" autocomplete="username" required><label>Password</label><input name="password" type="password" autocomplete="current-password" required>
<button class="${opts.bazzySignIn ? 'alt' : ''}" type="submit">Sign in</button></form>`,
        ),
      );
    }
    const allow = signToken(ctx.cfg.SESSION_SECRET, { k: 'allow', s: state, u: s.sub, e: Date.now() + LINK_TTL_MS } satisfies AllowToken);
    return c.html(
      page(
        'Connect · BazzyBox for Mac',
        `<h1>Connect ${esc(name)}?</h1><p>BazzyBox for Mac will be able to read, add and delete files in <b>${esc(await who(s.sub))}</b>'s BazzyBox. You can unlink it any time from the app.</p>
<form method="post" action="/desktop/link/allow"><input type="hidden" name="allow" value="${esc(allow)}"><input type="hidden" name="name" value="${esc(name)}"><button type="submit">Connect this Mac</button></form>`,
      ),
    );
  };

  app.get('/desktop/link', async (c) => {
    const state = cleanState(c.req.query('state'));
    if (!state) return c.text('Open this page from the BazzyBox app.', 400);
    return linkPage(c, state, cleanName(c.req.query('name')), c.req.query('error'));
  });

  app.post('/desktop/link', async (c) => {
    if (!sameOrigin(c, ctx)) return c.text('cross-origin request blocked', 403);
    const body = await c.req.parseBody();
    const state = cleanState(body.state);
    const name = cleanName(body.name);
    if (!state) return c.text('Open this page from the BazzyBox app.', 400);
    if (!ctx.box) return linkPage(c, state, name, 'Password sign-in is not available on this server.');
    const ip = clientIp(c, ctx.cfg.TRUST_PROXY);
    const gate = ctx.limiter.check(ip);
    if (!gate.allowed) return linkPage(c, state, name, `Too many attempts. Try again in ${gate.retryAfterSec} seconds.`);
    const a = await ctx.box.login(String(body.email ?? ''), String(body.password ?? ''));
    if (!a) {
      logFailedLogin(ip, ctx.limiter.fail(ip));
      return linkPage(c, state, name, 'Wrong email or password.');
    }
    ctx.limiter.succeed(ip);
    await ctx.sessions.issue(c, userSub(a.id));
    setMemberMarker(c, ctx.cfg, true);
    return c.redirect(`/desktop/link?state=${encodeURIComponent(state)}&name=${encodeURIComponent(name)}`, 303);
  });

  app.post('/desktop/link/allow', async (c) => {
    if (!sameOrigin(c, ctx)) return c.text('cross-origin request blocked', 403);
    const s = await ctx.sessions.read(c);
    const body = await c.req.parseBody();
    const allow = verifyToken<AllowToken>(ctx.cfg.SESSION_SECRET, String(body.allow ?? ''));
    if (!s || !allow || allow.k !== 'allow' || allow.e < Date.now() || allow.u !== s.sub || !cleanState(allow.s))
      return c.text('This link expired. Start again from the BazzyBox app.', 400);
    const id = randomBytes(16).toString('hex');
    const name = cleanName(body.name);
    await ctx.db.orm.insert(t()).values({ id, sub: s.sub, name, createdAt: new Date().toISOString() });
    log.info('desktop.linked', { device: id, name });
    const token = signToken(ctx.cfg.SESSION_SECRET, { k: 'desk', d: id } satisfies DeviceToken);
    c.header('Cache-Control', 'no-store');
    c.header('Content-Security-Policy', PAGE_CSP);
    return c.redirect(`${DESKTOP_SCHEME}://auth?token=${encodeURIComponent(token)}&state=${encodeURIComponent(allow.s)}`, 303);
  });

  return app;
}

/** Authenticated: list and unlink this account's Macs. Mounted under /api. */
export function desktopApiRoutes(ctx: AppContext) {
  const app = new Hono();
  const t = () => ctx.db.t.devices;
  const sub = (c: Context) => c.get('user' as never) as string;

  app.get('/desktop/devices', async (c) => {
    const current = deviceIdFromBearer(ctx, c.req.header('authorization'));
    const rows = await ctx.db.orm.select().from(t()).where(and(eq(t().sub, sub(c)), isNull(t().revokedAt)));
    return c.json({ devices: rows.map((r) => ({ id: r.id, name: r.name, createdAt: r.createdAt, lastSeenAt: r.lastSeenAt, current: r.id === current })) });
  });

  app.delete('/desktop/devices/:id', async (c) => {
    const raw = c.req.param('id');
    const id = raw === 'current' ? deviceIdFromBearer(ctx, c.req.header('authorization')) : raw;
    if (!id) return c.json({ error: 'not a desktop session' }, 400);
    const [row] = await ctx.db.orm.select().from(t()).where(eq(t().id, id));
    if (!row || row.sub !== sub(c)) return c.json({ error: 'not found' }, 404);
    await ctx.db.orm.update(t()).set({ revokedAt: new Date().toISOString() }).where(eq(t().id, id));
    seen.delete(id);
    return c.json({ ok: true });
  });

  return app;
}

// ---------- downloads: the Mac installer ----------

/**
 * BazzyBox for Mac on the website.
 *
 *   GET /mac                  Download page (button, requirements, how it works).
 *   GET /download/mac         The notarized BazzyBox.dmg, if apps/mac/release.sh has published one.
 *   GET /download/mac.json    {version, bytes, sha256, publishedAt} of that build.
 *
 * release.sh copies the DMG and its JSON into DATA_DIR/downloads; nothing else is needed on the server.
 */
interface MacRelease {
  version: string;
  bytes: number;
  sha256: string;
  publishedAt: string;
}

const MAC_PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

export function downloadRoutes(ctx: AppContext) {
  const app = new Hono();
  const dir = () => resolve(ctx.cfg.DATA_DIR, 'downloads');
  const dmg = () => join(dir(), 'BazzyBox.dmg');

  const release = async (): Promise<MacRelease | null> => {
    try {
      const st = await stat(dmg());
      const meta = JSON.parse(await readFile(join(dir(), 'BazzyBox.json'), 'utf8').catch(() => '{}')) as Partial<MacRelease>;
      return {
        version: typeof meta.version === 'string' ? meta.version : '',
        bytes: st.size,
        sha256: typeof meta.sha256 === 'string' ? meta.sha256 : '',
        publishedAt: typeof meta.publishedAt === 'string' ? meta.publishedAt : st.mtime.toISOString(),
      };
    } catch {
      return null;
    }
  };

  app.get('/download/mac.json', async (c) => {
    const r = await release();
    c.header('Cache-Control', 'no-cache');
    return r ? c.json(r) : c.json({ error: 'not published yet' }, 404);
  });

  app.on(['GET', 'HEAD'], '/download/mac', async (c) => {
    const r = await release();
    if (!r) return c.redirect('/mac', 302);
    log.info('download.mac', { version: r.version });
    const headers = {
      'Content-Type': 'application/x-apple-diskimage',
      'Content-Length': String(r.bytes),
      'Content-Disposition': `attachment; filename="BazzyBox${r.version ? `-${r.version.replace(/[^0-9A-Za-z.]/g, '')}` : ''}.dmg"`,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    };
    if (c.req.method === 'HEAD') return new Response(null, { headers });
    return new Response(Readable.toWeb(createReadStream(dmg())) as ReadableStream<Uint8Array>, { headers });
  });

  app.get('/mac', async (c) => {
    const r = await release();
    c.header('Cache-Control', 'no-cache');
    c.header('Content-Security-Policy', MAC_PAGE_CSP);
    const mb = r ? `${(r.bytes / 1e6).toFixed(1)} MB` : '';
    const button = r
      ? `<a class="btn" href="/download/mac">Download for Mac</a><p class="meta">${r.version ? `Version ${esc(r.version)} · ` : ''}${mb} · macOS 14 Sonoma or later · Apple silicon and Intel</p>`
      : `<span class="btn off">Coming soon</span><p class="meta">The Mac app is in testing. Your files are always at <a href="/">box.bazzy.io</a>.</p>`;
    return c.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>BazzyBox for Mac</title><meta name="description" content="Your BazzyBox as a folder in Finder. Online-only files take no space; keep what you need offline.">
<style>
:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;background:#0b0b0d;color:#eee;font:16px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
a{color:#d4a72c}.wrap{max-width:920px;margin:0 auto;padding:0 24px}nav{display:flex;align-items:center;gap:12px;padding:18px 0}
nav img{width:34px;height:34px;border-radius:8px}nav .brand{font-weight:800;color:#d4a72c;text-decoration:none;letter-spacing:.03em}nav .sp{flex:1}nav a.lnk{color:#ccc;text-decoration:none;font-size:14px}
header{padding:56px 0 40px;text-align:center}h1{font-size:clamp(32px,6vw,52px);line-height:1.1;margin:0 0 14px}.lede{color:#aaa;font-size:19px;max-width:620px;margin:0 auto 28px}
.btn{display:inline-block;padding:15px 30px;border-radius:12px;background:#d4a72c;color:#111;font-weight:700;font-size:17px;text-decoration:none}.btn.off{background:#2a2a30;color:#aaa}
.meta{color:#888;font-size:14px;margin:14px 0 0}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:16px;padding:24px 0 48px}
.card{background:#141418;border:1px solid #26262c;border-radius:16px;padding:22px}.card h3{margin:0 0 8px;font-size:17px}.card p{margin:0;color:#aaa;font-size:15px}
h2{font-size:24px;margin:8px 0 16px}ol{color:#bbb;padding-left:22px}ol li{margin:8px 0}footer{border-top:1px solid #222;color:#777;font-size:14px;padding:24px 0 40px;margin-top:32px}
</style></head><body>
<div class="wrap">
<nav><a href="/"><img src="/brand/bazzy-logo.webp" alt="Bazzy"></a><a class="brand" href="/">BazzyBox</a><span class="sp"></span><a class="lnk" href="/">Website</a><a class="lnk" href="/login">Sign in</a></nav>
<header>
  <h1>BazzyBox for Mac</h1>
  <p class="lede">Your whole BazzyBox as a folder in Finder, right next to iCloud Drive. Files stay in the cloud until you open them, so a 16 TB library takes no room on your Mac.</p>
  ${button}
</header>
<div class="grid">
  <div class="card"><h3>Online-only by default</h3><p>Every file shows in Finder with a cloud badge and downloads when you open it. Or keep everything on the Mac for working offline.</p></div>
  <div class="card"><h3>Keep the folders you're working on</h3><p>Pin a session or the project in the edit and it stays downloaded. Right-click any file for Download Now or Remove Download.</p></div>
  <div class="card"><h3>Free up space, keep the file</h3><p>Remove Download clears it off your disk. It stays in BazzyBox and your bill doesn't change.</p></div>
  <div class="card"><h3>Delete and your bill drops</h3><p>Choose what Finder's Delete does: move to BazzyBox Trash so it can be restored, or delete for good so your storage drops the next day.</p></div>
</div>
<h2>Install</h2>
<ol>
  <li>Download and open <b>BazzyBox.dmg</b>, then drag BazzyBox into Applications.</li>
  <li>Open BazzyBox. A box appears in the menu bar. Click it, then <b>Sign In</b>.</li>
  <li>Sign in with your BazzyBox account and click <b>Connect this Mac</b>.</li>
  <li>If Finder shows “BazzyBox is not enabled”, click <b>Enable</b>. BazzyBox then appears in the sidebar under Locations.</li>
</ol>
<footer>BazzyBox from Bazzy TV · <a href="/">box.bazzy.io</a></footer>
</div></body></html>`);
  });

  return app;
}
