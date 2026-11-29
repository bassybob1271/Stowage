import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { internalKey, isInternal } from '../src/box/internal-key.js';

describe('internal key', () => {
  it('is made once, private, and only matches itself', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ik-'));
    const k = internalKey(dir).toString();
    expect(readFileSync(join(dir, 'internal.key'), 'utf8').trim()).toBe(k);
    expect(statSync(join(dir, 'internal.key')).mode & 0o077).toBe(0);
    expect(isInternal(dir, k)).toBe(true);
    expect(isInternal(dir, k + 'x')).toBe(false);
    expect(isInternal(dir, undefined)).toBe(false);
  });
});
