import { describe, expect, it } from 'vitest';
import type { FileStat } from '@stowage/shared';
import { isIso, publishKind, releaseFromFolder, releaseKindFor, tvPublishUrl } from './PublishDialog';

const f = (name: string, mime: string, isDir = false) => ({ path: name, name, size: 1, mime, modifiedAt: '', isDir }) as FileStat;

describe('Publish', () => {
  it('knows songs from videos', () => {
    expect(publishKind(f('a.wav', 'audio/wav'))).toBe('audio');
    expect(publishKind(f('show.mp4', 'video/mp4'))).toBe('video');
    expect(publishKind(f('show.mkv', 'video/x-matroska'))).toBeNull();
    expect(publishKind(f('folder', 'inode/directory', true))).toBe('release');
  });
  it('opens Bazzy TV with the link, title and destination filled in', () => {
    const u = new URL(tvPublishUrl('https://video.bazzy.tv', 'https://box.bazzy.tv/p/abc123XYZ00', 'Live at the Greenhouse', 'live_concerts'));
    expect(u.origin + u.pathname).toBe('https://video.bazzy.tv/filmmaker/upload');
    expect(u.searchParams.get('box')).toBe('https://box.bazzy.tv/p/abc123XYZ00');
    expect(u.searchParams.get('title')).toBe('Live at the Greenhouse');
    expect(u.searchParams.get('dest')).toBe('live_concerts');
  });
  it('reads a folder as a release: songs in name order, videos, and the cover picture', () => {
    const r = releaseFromFolder([
      f('10 Outro.wav', 'audio/wav'), f('02 Second.mp3', 'audio/mpeg'), f('01 First.flac', 'audio/flac'),
      f('Live at the Greenhouse.mov', 'video/quicktime'), f('photo.jpg', 'image/jpeg'), f('Cover.png', 'image/png'),
      f('.DS_Store', 'application/octet-stream'), f('stems', 'inode/directory', true), f('notes.txt', 'text/plain'),
    ]);
    expect(r.songs.map((x) => x.name)).toEqual(['01 First.flac', '02 Second.mp3', '10 Outro.wav']);
    expect(r.videos.map((x) => x.name)).toEqual(['Live at the Greenhouse.mov']);
    expect(r.cover?.name).toBe('Cover.png');
    expect(releaseFromFolder([f('a.jpg', 'image/jpeg')]).cover?.name).toBe('a.jpg');
  });
  it('picks single, EP or album by song count', () => {
    expect([1, 3, 4, 6, 7].map(releaseKindFor)).toEqual(['single', 'single', 'ep', 'ep', 'album']);
  });
});

describe('a folder of videos', () => {
  it('opens Bazzy TV as a set and leaves single-camera ISOs out', () => {
    const u = new URL(tvPublishUrl('https://video.bazzy.tv', 'https://box.bazzy.tv/p/abc', 'Big Yuki - 2026-05-02', 'live_concerts', true));
    expect(u.searchParams.get('set')).toBe('1');
    expect(u.searchParams.get('title')).toBe('Big Yuki - 2026-05-02');
    for (const n of ['CAM 3 ISO.mp4', 'show_iso2.mov', 'Isos.mp4', '9_25ShowGH CAM 2 01.mp4']) expect(isIso(n)).toBe(true);
    for (const n of ['Isolation.mp4', 'Paradiso.mp4', 'LEW edit colored.mp4', '9_25ShowGH 01.mp4', 'Camera Shy.mp4']) expect(isIso(n)).toBe(false);
  });
});
