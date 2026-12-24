import type { Context } from 'hono';
import { BoxError } from './service.js';

/**
 * Countries Bazzy isn't open in yet: no new accounts and no buying credits from there. The EU and UK privacy
 * rules need their own policy first. Members already in keep signing in and using their files. Same list as
 * bazzy-tv's app/core/regions.py. Cloudflare names the country (CF-IPCountry); without it nothing is blocked.
 */
const EU = 'AT BE BG HR CY CZ DE DK EE ES FI FR GR HU IE IT LT LU LV MT NL PL PT RO SE SI SK AX GF GP MF MQ RE YT IS LI NO'.split(' ');
export const NOT_OPEN = 'Bazzy isn’t open in your country yet. We’re starting in the US and will open in Europe and the UK later.';

export function isClosed(c: Context, closed: string): boolean {
  const country = c.req.header('cf-ipcountry')?.trim().toUpperCase();
  if (!country) return false;
  return closed.toUpperCase().split(/[\s,]+/).filter(Boolean).some((p) => (p === 'EU' ? EU.includes(country) : p === 'UK' ? country === 'GB' : p === country));
}

export function openHere(c: Context, closed: string): void {
  if (isClosed(c, closed)) throw new BoxError(451, NOT_OPEN, 'country_closed');
}
