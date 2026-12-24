import { afterEach, describe, expect, it } from 'vitest';
import { DropboxClient, dropboxHttp } from '../src/box/dropbox.js';

const real = dropboxHttp.fetch;
afterEach(() => {
  dropboxHttp.fetch = real;
});

/** A Dropbox whose folders depend on which root the request names. */
function fake(account: () => Response) {
  const seen: { url: string; root: string | null }[] = [];
  dropboxHttp.fetch = async (url: string, init?: RequestInit) => {
    const root = new Headers(init?.headers).get('dropbox-api-path-root');
    seen.push({ url, root });
    if (url.endsWith('/oauth2/token')) return Response.json({ access_token: 'at', expires_in: 14400 });
    if (url.endsWith('/users/get_current_account')) return account();
    if (url.endsWith('/files/download')) return new Response('bytes');
    const names = root ? ['Bob Brockmann', 'Greenhouse Sessions'] : ['VIDEO'];
    return Response.json({ entries: names.map((n) => ({ '.tag': 'folder', id: `id:${n}`, name: n, path_display: `/${n}` })), cursor: 'c', has_more: false });
  };
  return seen;
}
const info = (root: string, home: string) => () => Response.json({ root_info: { root_namespace_id: root, home_namespace_id: home } });
const client = () => new DropboxClient({ key: 'k', secret: 's' }, 'rt');

describe('Dropbox team space', () => {
  it('lists the team space for a team member, and downloads from it', async () => {
    const seen = fake(info('100', '7'));
    const c = client();
    expect((await c.listFolder('')).map((e) => e.name)).toEqual(['Bob Brockmann', 'Greenhouse Sessions']);
    await c.download('id:x');
    const want = JSON.stringify({ '.tag': 'root', root: '100' });
    expect(seen.filter((s) => /\/files\//.test(s.url)).map((s) => s.root)).toEqual([want, want]);
    expect(seen.filter((s) => s.url.endsWith('get_current_account'))).toHaveLength(1); // looked up once
  });

  it('leaves personal accounts as they were', async () => {
    fake(info('7', '7'));
    expect((await client().listFolder('')).map((e) => e.name)).toEqual(['VIDEO']);
  });

  it('falls back to the member folder when the app may not read account info', async () => {
    fake(() => new Response('{"error_summary":"missing_scope/."}', { status: 401 }));
    expect((await client().listFolder('')).map((e) => e.name)).toEqual(['VIDEO']);
  });

  it('retries the lookup after a hiccup instead of listing the wrong place', async () => {
    let n = 0;
    fake(() => (n++ ? info('100', '7')() : new Response('busy', { status: 503 })));
    const c = client();
    await expect(c.listFolder('')).rejects.toThrow(/503/);
    expect(await c.listFolder('')).toHaveLength(2);
  });
});
