import { describe, expect, it } from 'vitest';
import { clock, demoName, freeName, micError, pickFormat } from './recorder';

describe('demo recorder', () => {
  it('prefers AAC in an .m4a, and never names a sound recording .webm', () => {
    expect(pickFormat(() => true)).toEqual({ mime: 'audio/mp4;codecs=mp4a.40.2', ext: 'm4a' });
    expect(pickFormat((m) => m.startsWith('audio/webm'))?.ext).toBe('weba');
    expect(pickFormat(() => false)).toBeNull();
  });
  it('names a demo by date and time', () => {
    expect(demoName(new Date(2026, 11, 22, 21, 5))).toBe('Demo Dec 22, 9.05 PM');
    expect(demoName(new Date(2026, 11, 22, 0, 30))).toBe('Demo Dec 22, 12.30 AM');
  });
  it('never replaces an earlier demo', () => {
    expect(freeName('Hook', 'm4a', [])).toBe('Hook.m4a');
    expect(freeName('hook', 'm4a', ['Hook.m4a', 'Hook (2).m4a'])).toBe('hook (3).m4a');
  });
  it('keeps names inside the folder', () => {
    expect(freeName('../../a/b: c?', 'm4a', [])).toBe('a b c.m4a');
    expect(freeName(' // ', 'm4a', [])).toBe('Demo.m4a');
  });
  it('shows minutes and seconds, and explains a blocked microphone', () => {
    expect(clock(75.9)).toBe('1:15');
    expect(micError({ name: 'NotAllowedError' })).toContain('blocked');
  });
});
