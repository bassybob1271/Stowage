import { describe, expect, it } from 'vitest';
import type { FileStat } from '@stowage/shared';
import { publishKind, tvPublishUrl } from './PublishDialog';

const f = (name: string, mime: string, isDir = false) => ({ path: name, name, size: 1, mime, modifiedAt: '', isDir }) as FileStat;

describe('Publish', () => {
  it('knows songs from videos', () => {
    expect(publishKind(f('a.wav', 'audio/wav'))).toBe('audio');
    expect(publishKind(f('show.mp4', 'video/mp4'))).toBe('video');
    expect(publishKind(f('show.mkv', 'video/x-matroska'))).toBeNull();
    expect(publishKind(f('folder', 'inode/directory', true))).toBeNull();
  });
  it('opens Bazzy TV with the link, title and destination filled in', () => {
    const u = new URL(tvPublishUrl('https://video.bazzy.tv', 'https://box.bazzy.tv/p/abc123XYZ00', 'Live at the Greenhouse', 'live_concerts'));
    expect(u.origin + u.pathname).toBe('https://video.bazzy.tv/filmmaker/upload');
    expect(u.searchParams.get('box')).toBe('https://box.bazzy.tv/p/abc123XYZ00');
    expect(u.searchParams.get('title')).toBe('Live at the Greenhouse');
    expect(u.searchParams.get('dest')).toBe('live_concerts');
  });
});
