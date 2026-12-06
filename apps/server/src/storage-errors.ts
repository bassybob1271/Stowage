/**
 * Errors that mean the storage provider itself refused, not that BazzyBox broke.
 * Backblaze B2 answers "Cannot upload files, storage cap exceeded…", "Download cap exceeded" or
 * "Transaction cap exceeded" once the account's daily caps (Caps & Alerts) are reached.
 */
export const PROVIDER_LIMIT_MESSAGE =
  'Storage provider limit reached. Uploads and playback are paused until the daily storage caps are raised (Backblaze → Caps & Alerts) or reset at midnight GMT.';

export function isProviderLimit(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { message?: unknown; name?: unknown; Code?: unknown };
  const text = [e.message, e.name, e.Code].filter((v) => typeof v === 'string').join(' ');
  return /cap(s)? (has been )?exceeded|exceeded (the|your) .*cap/i.test(text);
}
