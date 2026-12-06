import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { isProviderLimit, PROVIDER_LIMIT_MESSAGE } from '../src/storage-errors.js';

describe('storage provider limits', () => {
  it('recognises Backblaze cap errors', () => {
    const b2 = Object.assign(new Error('Cannot upload files, storage cap exceeded. See the Caps & Alerts page to increase your cap.'), { name: 'AccessDenied' });
    expect(isProviderLimit(b2)).toBe(true);
    expect(isProviderLimit(new Error('Download cap exceeded'))).toBe(true);
    expect(isProviderLimit(new Error('Transaction cap exceeded'))).toBe(true);
    expect(isProviderLimit(new Error('Malformed Access Key Id'))).toBe(false);
    expect(isProviderLimit(new Error('not entitled'))).toBe(false);
    expect(isProviderLimit(null)).toBe(false);
  });

  it('is reported as 503 with a plain explanation, not "internal error"', async () => {
    // Same handler shape as app.ts, on a tiny app so the test needs no storage.
    const app = new Hono();
    app.onError((err, c) =>
      isProviderLimit(err) ? c.json({ error: PROVIDER_LIMIT_MESSAGE, code: 'provider_limit' }, 503) : c.json({ error: 'internal error' }, 500),
    );
    app.get('/x', () => {
      throw new Error('Cannot upload files, storage cap exceeded.');
    });
    const r = await app.request('/x');
    expect(r.status).toBe(503);
    expect((await r.json()).error).toMatch(/Storage provider limit reached/);
  });
});
