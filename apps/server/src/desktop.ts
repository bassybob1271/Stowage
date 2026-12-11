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
