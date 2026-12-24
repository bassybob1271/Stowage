import { useEffect, useState } from 'react';
import { Clapperboard, Mic2, Music, Rocket, X } from 'lucide-react';
import type { FileStat } from '@stowage/shared';
import { api, rawUrl } from '../api';
import { musicStudioUrl, prepareCover } from './PlaylistMaker';
import { toast } from './Dialogs';

/**
 * Publish: send one song or video from BazzyBox to where it's sold.
 *   songs  → Bazzy Music (the studio opens on "New release → From Mazzy", like Mazzy's "Send to Bazzy Music")
 *   videos → Bazzy TV, in Live Concerts (a recorded show) or Films
 *   a folder of videos → one show on Bazzy TV, cut up by song (its videos in name order; single-camera ISOs left out)
 *   a folder with songs → a Bazzy Music release (single, EP or album): its songs in name order, its videos on the
 *              artist page, and its cover picture (cover/folder/artwork.jpg, or the first picture) as artwork
 * The files stay in BazzyBox. They're shared as a Mazzy link, which the other site copies from.
 */

export type Destination = 'music' | 'live_concerts' | 'films';

const isVideo = (f: FileStat) => /^video\/(mp4|x-m4v|webm|quicktime|ogg)$/.test(f.mime);
export const publishKind = (f: FileStat): 'audio' | 'video' | 'release' | null =>
  f.isDir ? 'release' : f.mime.startsWith('audio/') ? 'audio' : isVideo(f) ? 'video' : null;

export type ReleaseKind = 'single' | 'ep' | 'album';
export const releaseKindFor = (songs: number): ReleaseKind => (songs <= 3 ? 'single' : songs <= 6 ? 'ep' : 'album');
const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** What a folder holds for a release: songs and videos in name order ("01 …", "02 …"), and its cover picture. */
export function releaseFromFolder(entries: FileStat[]) {
  const files = entries.filter((e) => !e.isDir && !e.name.startsWith('.')).sort((a, b) => natural.compare(a.name, b.name));
  const songs = files.filter((e) => e.mime.startsWith('audio/'));
  const videos = files.filter(isVideo);
  const pics = files.filter((e) => /^image\/(jpeg|png|webp|heic|heif)$/.test(e.mime));
  const cover = pics.find((e) => /^(cover|folder|artwork|front|album)\b/i.test(e.name)) ?? pics[0] ?? null;
  return { songs, videos, cover };
}

/** A single camera's unedited recording ("CAM 3 ISO.mp4", "Show CAM 2 01.mp4"): never part of a published show. */
export const isIso = (name: string) => /(?<![a-z])(?:isos?(?![a-z])|cam(?:era)?[ _\-.]*\d)/i.test(name);
export const MAX_SHOW_SONGS = 60;

/** Bazzy TV's publish page with the link, title and destination filled in. */
export function tvPublishUrl(tvUrl: string, shareUrl: string, title: string, dest: 'live_concerts' | 'films', set = false) {
  const u = new URL('/filmmaker/upload', tvUrl);
  u.searchParams.set('box', shareUrl);
  if (title) u.searchParams.set('title', title);
  u.searchParams.set('dest', dest);
  if (set) u.searchParams.set('set', '1'); // a folder: a show cut up by song, named after the folder
  return u.toString();
}

const stem = (name: string) => (name.lastIndexOf('.') > 0 ? name.slice(0, name.lastIndexOf('.')) : name);

export function PublishDialog({ file, mount, sites, onClose }: { file: FileStat; mount: string; sites: { tv?: string | null; music?: string | null }; onClose: () => void }) {
  return publishKind(file) === 'release'
    ? <PublishFolder folder={file} mount={mount} sites={sites} onClose={onClose} />
    : <PublishFile file={file} sites={sites} onClose={onClose} />;
}

function PublishFile({ file, sites, onClose }: { file: FileStat; sites: { tv?: string | null; music?: string | null }; onClose: () => void }) {
  const kind = publishKind(file);
  const options: { id: Destination; label: string; sub: string; icon: typeof Music; url: string | null | undefined }[] =
    kind === 'audio'
      ? [{ id: 'music', label: 'Bazzy Music', sub: 'Sell and stream the song. Credits and splits next.', icon: Music, url: sites.music }]
      : [
          { id: 'live_concerts', label: 'Bazzy TV · Live Concerts', sub: 'A recorded show, in its own row on Bazzy TV.', icon: Mic2, url: sites.tv },
          { id: 'films', label: 'Bazzy TV · Films', sub: 'Rent and buy. Needs a filmmaker account.', icon: Clapperboard, url: sites.tv },
        ];
  const [dest, setDest] = useState<Destination>(options[0]!.id);
  const [title, setTitle] = useState(stem(file.name));
  const [busy, setBusy] = useState(false);
  const chosen = options.find((o) => o.id === dest)!;

  async function publish() {
    if (!chosen.url || !title.trim()) return;
    // Open the tab now, while this is still the click: browsers block windows opened after a wait.
    const tab = window.open('', '_blank');
    if (tab) tab.opener = null;
    setBusy(true);
    try {
      const p = await api.box.playlists.create(`Published · ${title.trim()}`.slice(0, 120), [file.path]);
      const { url } = await api.box.playlists.share(p.id);
      const target = dest === 'music' ? musicStudioUrl(chosen.url, url, title.trim(), 1) : tvPublishUrl(chosen.url, url, title.trim(), dest);
      if (tab) tab.location.href = target;
      else window.location.href = target;
      toast(`Opening ${chosen.label}. “${file.name}” stays in your BazzyBox.`);
      onClose();
    } catch (e) {
      tab?.close();
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  if (!kind) return null;
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 px-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="pub-title"
        className="w-full max-w-md rounded-xl bg-panel border border-line p-5 shadow-2xl flex flex-col gap-4"
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
        onSubmit={(e) => {
          e.preventDefault();
          void publish();
        }}
      >
        <div className="flex items-center gap-2">
          <Rocket size={18} className="text-[#ff3d5a]" />
          <h2 id="pub-title" className="font-semibold flex-1">Publish “{file.name}”</h2>
          <button type="button" className="btn btn-icon" aria-label="Close" onClick={onClose}><X size={16} /></button>
        </div>

        <div className="flex flex-col gap-2" role="radiogroup" aria-label="Where to publish">
          {options.map((o) => (
            <button
              type="button"
              role="radio"
              aria-checked={dest === o.id}
              key={o.id}
              disabled={!o.url}
              onClick={() => setDest(o.id)}
              className={`flex items-start gap-3 rounded-lg border p-3 text-left transition-colors disabled:opacity-40 ${dest === o.id ? 'border-[#ff3d5a] bg-[#ff3d5a]/10' : 'border-line hover:border-muted'}`}
            >
              <o.icon size={18} className="mt-0.5 shrink-0 text-[#ff3d5a]" />
              <span>
                <span className="block text-sm font-semibold">{o.label}</span>
                <span className="block text-xs text-muted">{o.sub}</span>
              </span>
            </button>
          ))}
        </div>

        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted">Title</span>
          <input className="input" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} autoFocus />
        </label>

        <p className="text-xs text-muted">
          {dest === 'music'
            ? 'Opens your Bazzy Music studio with this song. You add credits, publishing and splits there.'
            : 'Opens Bazzy TV with this video. Bazzy TV copies it, converts it and sends it to review.'}{' '}
          The file stays here, and you can delete it any time. This makes a share link for it under Playlists.
        </p>

        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy || !title.trim() || !chosen.url}>
            <Rocket size={16} /> {busy ? 'Publishing…' : `Publish to ${dest === 'music' ? 'Bazzy Music' : 'Bazzy TV'}`}
          </button>
        </div>
      </form>
    </div>
  );
}

type FolderContents = ReturnType<typeof releaseFromFolder>;

/** A folder: with only videos it's a show for Bazzy TV; with songs it's a release for Bazzy Music. */
function PublishFolder({ folder, mount, sites, onClose }: { folder: FileStat; mount: string; sites: { tv?: string | null; music?: string | null }; onClose: () => void }) {
  const [found, setFound] = useState<FolderContents | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    api.listAll(mount, folder.path).then((entries) => setFound(releaseFromFolder(entries))).catch((e) => setErr((e as Error).message));
  }, [mount, folder.path]);
  return found && found.videos.length > 0 && found.songs.length === 0 && sites.tv
    ? <PublishShow folder={folder} found={found} tvUrl={sites.tv} onClose={onClose} />
    : <PublishRelease folder={folder} mount={mount} found={found} err={err} musicUrl={sites.music} onClose={onClose} />;
}

/** A folder of videos → one show on Bazzy TV and Bazzy Live, with a track list. */
function PublishShow({ folder, found, tvUrl, onClose }: { folder: FileStat; found: FolderContents; tvUrl: string; onClose: () => void }) {
  const finals = found.videos.filter((v) => !isIso(v.name));
  const isos = found.videos.length - finals.length;
  const [busy, setBusy] = useState(false);

  async function publish() {
    const tab = window.open('', '_blank');
    if (tab) tab.opener = null;
    setBusy(true);
    try {
      const p = await api.box.playlists.create(`Published · ${folder.name}`.slice(0, 120), finals.map((f) => f.path));
      const { url } = await api.box.playlists.share(p.id);
      const target = tvPublishUrl(tvUrl, url, folder.name, 'live_concerts', true);
      if (tab) tab.location.href = target;
      else window.location.href = target;
      toast(`Opening Bazzy TV with “${folder.name}”. The files stay in your BazzyBox.`);
      onClose();
    } catch (e) {
      tab?.close();
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 px-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form role="dialog" aria-modal="true" aria-labelledby="pubs-title"
            className="w-full max-w-md rounded-xl bg-panel border border-line p-5 shadow-2xl flex flex-col gap-4"
            onKeyDown={(e) => e.key === 'Escape' && onClose()}
            onSubmit={(e) => { e.preventDefault(); void publish(); }}>
        <div className="flex items-center gap-2">
          <Mic2 size={18} className="text-[#ff3d5a]" />
          <h2 id="pubs-title" className="font-semibold flex-1">Publish “{folder.name}” as a show</h2>
          <button type="button" className="btn btn-icon" aria-label="Close" onClick={onClose}><X size={16} /></button>
        </div>
        <p className="text-sm"><b>{finals.length}</b> song{finals.length === 1 ? '' : 's'}, one card and one ticket on Bazzy TV and Bazzy Live.</p>
        {finals.length > 0 && (
          <ol className="text-xs text-muted max-h-48 overflow-y-auto list-decimal pl-6">
            {finals.map((f) => <li key={f.path} className="truncate">{stem(f.name)}</li>)}
          </ol>
        )}
        {isos > 0 && <p className="text-sm text-amber-400">{isos} single-camera ISO{isos === 1 ? '' : 's'} left out.</p>}
        {finals.length > MAX_SHOW_SONGS && <p className="text-sm text-amber-400">A show holds up to {MAX_SHOW_SONGS} songs. Split the folder.</p>}
        <p className="text-xs text-muted">
          Songs go in the folder’s order (name them “01 …”, “02 …”). You check names, order, date and price on Bazzy TV next.
          The files stay here. This makes a share link for them under Playlists; keep it until the show is ready.
        </p>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" autoFocus disabled={busy || finals.length === 0 || finals.length > MAX_SHOW_SONGS}>
            <Rocket size={16} /> {busy ? 'Publishing…' : 'Publish to Bazzy TV'}
          </button>
        </div>
      </form>
    </div>
  );
}

/** A folder → one Bazzy Music release with its songs, videos and artwork. */
function PublishRelease({ folder, mount, found, err, musicUrl, onClose }: { folder: FileStat; mount: string; found: FolderContents | null; err: string; musicUrl?: string | null; onClose: () => void }) {
  const [title, setTitle] = useState(stem(folder.name));
  const [rkind, setRkind] = useState<ReleaseKind>('album');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (found) setRkind(releaseKindFor(found.songs.length));
  }, [found]);

  async function publish() {
    if (!found || !musicUrl || !title.trim() || !found.songs.length) return;
    const tab = window.open('', '_blank');
    if (tab) tab.opener = null;
    setBusy(true);
    try {
      const p = await api.box.playlists.create(title.trim().slice(0, 120), [...found.songs, ...found.videos].map((f) => f.path));
      if (found.cover) {
        try {
          const blob = await fetch(rawUrl(mount, found.cover.path), { credentials: 'same-origin' }).then((r) => r.blob());
          await api.box.playlists.setCover(p.id, await prepareCover(new File([blob], found.cover.name, { type: found.cover.mime })));
        } catch {
          toast('Couldn’t use the cover picture; you can add artwork in Bazzy Music.', 'error');
        }
      }
      const { url } = await api.box.playlists.share(p.id);
      const u = new URL(musicStudioUrl(musicUrl, url, title.trim(), found.songs.length));
      u.searchParams.set('kind', rkind);
      if (tab) tab.location.href = u.toString();
      else window.location.href = u.toString();
      toast(`Opening Bazzy Music with “${title.trim()}”. The files stay in your BazzyBox.`);
      onClose();
    } catch (e) {
      tab?.close();
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  const n = found?.songs.length ?? 0;
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 px-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form role="dialog" aria-modal="true" aria-labelledby="pubr-title"
            className="w-full max-w-md rounded-xl bg-panel border border-line p-5 shadow-2xl flex flex-col gap-4"
            onKeyDown={(e) => e.key === 'Escape' && onClose()}
            onSubmit={(e) => { e.preventDefault(); void publish(); }}>
        <div className="flex items-center gap-2">
          <Rocket size={18} className="text-[#ff3d5a]" />
          <h2 id="pubr-title" className="font-semibold flex-1">{found ? `Release “${folder.name}” on Bazzy Music` : `Publish “${folder.name}”`}</h2>
          <button type="button" className="btn btn-icon" aria-label="Close" onClick={onClose}><X size={16} /></button>
        </div>

        {err ? <p className="text-sm text-red-400">{err}</p> : !found ? <p className="text-sm text-muted">Reading the folder…</p> : (
          <>
            <div className="flex gap-3 items-start">
              {found.cover
                ? <img src={rawUrl(mount, found.cover.path)} alt="" className="w-20 h-20 rounded-md object-cover border border-line shrink-0" />
                : <div className="w-20 h-20 rounded-md border border-dashed border-line grid place-items-center text-[10px] text-muted shrink-0 text-center px-1">No cover picture</div>}
              <ul className="text-sm flex flex-col gap-0.5 min-w-0">
                <li><b>{n}</b> song{n === 1 ? '' : 's'}</li>
                <li><b>{found.videos.length}</b> video{found.videos.length === 1 ? '' : 's'} <span className="text-muted">(on the artist page)</span></li>
                <li className="text-muted truncate">Artwork: {found.cover ? found.cover.name : 'add it in Bazzy Music'}</li>
              </ul>
            </div>
            {n > 0 && (
              <ol className="text-xs text-muted max-h-32 overflow-y-auto list-decimal pl-5">
                {found.songs.map((f) => <li key={f.path} className="truncate">{stem(f.name)}</li>)}
              </ol>
            )}
            {n === 0 && <p className="text-sm text-amber-400">This folder has no songs or videos directly inside it.</p>}
            {n > 60 && <p className="text-sm text-amber-400">A release holds up to 60 songs. Split the folder.</p>}
          </>
        )}

        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted">Title</span>
          <input className="input" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} autoFocus />
        </label>
        <div className="flex gap-2" role="radiogroup" aria-label="Release type">
          {(['single', 'ep', 'album'] as const).map((k) => (
            <button type="button" role="radio" aria-checked={rkind === k} key={k} onClick={() => setRkind(k)}
                    className={`flex-1 rounded-lg border px-3 py-2 text-sm font-semibold ${rkind === k ? 'border-[#ff3d5a] bg-[#ff3d5a]/10' : 'border-line hover:border-muted'}`}>
              {k === 'ep' ? 'EP' : k === 'single' ? 'Single' : 'Album'}
            </button>
          ))}
        </div>
        <p className="text-xs text-muted">
          Opens your Bazzy Music studio with a draft of this release, songs in the folder’s order (name them “01 …”, “02 …”).
          You add credits, publishing and splits there before it goes out. The files stay here.
        </p>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy || !found || n === 0 || n > 60 || !title.trim() || !musicUrl}>
            <Rocket size={16} /> {busy ? 'Publishing…' : 'Publish to Bazzy Music'}
          </button>
        </div>
      </form>
    </div>
  );
}
