import { useEffect, useRef, useState, type SyntheticEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDown, ArrowLeft, ArrowUp, Check, ChevronRight, Copy, ExternalLink, Film, Folder, ImagePlus, Link2, ListMusic, Music, Pause, Rocket, Play, Plus, Trash2, Upload, X,
} from 'lucide-react';
import { mimeFor, type FileStat } from '@stowage/shared';
import { api, rawUrl, type Playlist } from '../api';
import { confirmDialog, promptDialog, toast } from './Dialogs';
import { enqueue, onUploadDone } from '../uploads';

const VIDEO_OK = new Set(['video/mp4', 'video/x-m4v', 'video/webm', 'video/quicktime', 'video/ogg']);
/** Same rule as the server: any audio, plus video a browser can play. */
const playable = (path: string): 'audio' | 'video' | null => {
  const m = mimeFor(path);
  return m.startsWith('audio/') ? 'audio' : VIDEO_OK.has(m) ? 'video' : null;
};
const titleOf = (path: string) => {
  const n = path.split('/').pop() ?? path;
  const d = n.lastIndexOf('.');
  return d > 0 ? n.slice(0, d) : n;
};

/** Shrink a photo to at most 1200 px on the long side as JPEG, so covers upload fast and stay small. */
export async function prepareCover(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/')) throw new Error('Choose a picture (JPEG, PNG, WebP or HEIC).');
  const bmp = await createImageBitmap(file).catch(() => {
    throw new Error('That picture format can’t be read here. Try a JPEG or PNG.');
  });
  const scale = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.86));
  if (!blob) throw new Error('Couldn’t prepare the picture.');
  return blob;
}

function Cover({ p, size = 'full' }: { p: Pick<Playlist, 'coverUrl' | 'title'>; size?: 'full' | 'thumb' }) {
  return p.coverUrl ? (
    <img src={p.coverUrl} alt="" className="w-full h-full object-cover" />
  ) : (
    <div className="w-full h-full grid place-items-center bg-gradient-to-br from-[#3a1420] to-[#15171c]">
      <ListMusic size={size === 'full' ? 48 : 28} className="text-[#ff3d5a] opacity-70" />
    </div>
  );
}

/** Mazzy, BazzyBox's playlist maker: playlists of your audio and video, with a cover picture and a public link. */
export function PlaylistMaker({ mount, onClose, initialId = null, musicUrl = null }: { mount: string; onClose: () => void; initialId?: string | null; musicUrl?: string | null }) {
  const [openId, setOpenId] = useState<string | null>(initialId);
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['playlists'], queryFn: api.box.playlists.list });

  const create = useMutation({
    mutationFn: (title: string) => api.box.playlists.create(title),
    onSuccess: (p) => {
      void qc.invalidateQueries({ queryKey: ['playlists'] });
      setOpenId(p.id);
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });

  async function newPlaylist() {
    const title = await promptDialog({ title: 'New playlist', label: 'Name', value: '', confirm: 'Create' });
    if (title?.trim()) create.mutate(title.trim());
  }

  return (
    <div className="fixed inset-0 z-40 bg-black/50 grid place-items-center p-2 sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Mazzy playlists"
        className="w-full max-w-3xl h-full max-h-[min(860px,100%)] flex flex-col rounded-xl bg-panel border border-line shadow-2xl overflow-hidden"
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
      >
        <header className="flex items-center gap-2 px-4 py-3 border-b border-line">
          {openId && (
            <button className="btn btn-icon" onClick={() => setOpenId(null)} aria-label="Back to playlists">
              <ArrowLeft size={18} />
            </button>
          )}
          <ListMusic size={18} className="text-[#ff3d5a]" />
          <h2 className="font-semibold flex-1">Mazzy <span className="font-normal text-muted">playlists</span></h2>
          {!openId && (
            <button className="btn btn-primary" onClick={() => void newPlaylist()} disabled={create.isPending}>
              <Plus size={16} /> New playlist
            </button>
          )}
          <button className="btn btn-icon" aria-label="Close" onClick={onClose}>
            <X size={18} />
          </button>
        </header>
        <div className="flex-1 min-h-0 overflow-y-auto">
          {openId ? (
            <Editor id={openId} mount={mount} musicUrl={musicUrl} onDeleted={() => setOpenId(null)} />
          ) : list.isPending ? (
            <p className="p-6 text-sm text-muted">Loading…</p>
          ) : list.isError ? (
            <p className="p-6 text-sm text-red-500">{(list.error as Error).message}</p>
          ) : list.data.playlists.length === 0 ? (
            <div className="p-10 text-center flex flex-col items-center gap-3">
              <ListMusic size={40} className="text-[#ff3d5a]" />
              <h3 className="text-lg font-semibold">Make your first playlist</h3>
              <p className="text-sm text-muted max-w-sm">
                Pick mixes, stems, demos or video from your BazzyBox, add a cover picture, and send one link. Anyone can listen without an account.
              </p>
              <button className="btn btn-primary mt-2" onClick={() => void newPlaylist()}>
                <Plus size={16} /> New playlist
              </button>
            </div>
          ) : (
            <ul className="p-4 grid grid-cols-2 sm:grid-cols-3 gap-4">
              {list.data.playlists.map((p) => (
                <li key={p.id}>
                  <button className="w-full text-left group" onClick={() => setOpenId(p.id)}>
                    <div className="aspect-square rounded-lg overflow-hidden border border-line group-hover:border-[#ff3d5a] transition-colors">
                      <Cover p={p} />
                    </div>
                    <div className="mt-2 font-semibold truncate">{p.title}</div>
                    <div className="text-xs text-muted flex items-center gap-1.5">
                      {p.tracks.length} {p.tracks.length === 1 ? 'track' : 'tracks'}
                      {p.shareUrl && (
                        <span className="inline-flex items-center gap-1 text-[#ff3d5a]">
                          · <Link2 size={12} /> Shared
                        </span>
                      )}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

/** The Bazzy Music studio, opened on "New release → From Mazzy" with the link, title and type filled in. */
export function musicStudioUrl(musicUrl: string, shareUrl: string, title: string, songs: number) {
  const u = new URL('/studio', musicUrl);
  u.searchParams.set('mazzy', shareUrl);
  if (title) u.searchParams.set('title', title);
  u.searchParams.set('kind', songs <= 3 ? 'single' : songs <= 6 ? 'ep' : 'album');
  return u.toString();
}

function Editor({ id, mount, musicUrl, onDeleted }: { id: string; mount: string; musicUrl: string | null; onDeleted: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['playlist', id], queryFn: () => api.box.playlists.get(id) });
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [items, setItems] = useState<string[]>([]);
  const [picking, setPicking] = useState(false);
  const [busyCover, setBusyCover] = useState(false);
  const coverInput = useRef<HTMLInputElement>(null);
  // Play the playlist right here, from your own files (not through the share link).
  const [playingPath, setPlayingPath] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const player = useRef<HTMLMediaElement | null>(null);
  // Why the current track won't play, in plain words (missing file, storage limit, format…).
  const [playError, setPlayError] = useState<string | null>(null);
  const explainError = (path: string) => {
    fetch(rawUrl(mount, path), { headers: { range: 'bytes=0-0' } })
      .then(async (r) => {
        if (r.ok) return 'This file is in your BazzyBox but this browser can’t play its format. Try another browser, or upload an MP3 or AAC copy.';
        if (r.status === 404) return 'This file isn’t in your BazzyBox any more. Upload it again, then add it back.';
        const body = await r.json().catch(() => null);
        return body?.error ?? `BazzyBox couldn’t load this file (error ${r.status}).`;
      })
      .catch(() => 'Couldn’t reach BazzyBox. Check your connection.')
      .then((msg) => setPlayError(msg));
  };
  const playIndex = playingPath ? items.indexOf(playingPath) : -1;
  const playAt = (i: number) => {
    const next = items[i];
    setPaused(false);
    setPlayError(null);
    setPlayingPath(next ?? null);
  };
  // Previews: like the share page, play previewSec seconds of each track (from 30 s in when it's long enough).
  const previewSec = q.data?.previewSec ?? 0;
  const clipStart = useRef(0);
  // The listener's own volume (native player slider). Fades scale it instead of overriding it.
  const userVolume = useRef(1);
  const setByUs = useRef(-1);
  const setVol = (el: HTMLMediaElement, v: number) => {
    setByUs.current = v;
    el.volume = v;
  };
  const nextTrack = () => (playIndex + 1 < items.length ? playAt(playIndex + 1) : setPlayingPath(null));
  const clipProps = previewSec
    ? {
        onLoadedMetadata: (e: SyntheticEvent<HTMLMediaElement>) => {
          const el = e.currentTarget, d = el.duration;
          clipStart.current = isFinite(d) && d > previewSec + 45 ? 30 : 0;
          if (clipStart.current) el.currentTime = clipStart.current;
          setVol(el, userVolume.current);
        },
        onVolumeChange: (e: SyntheticEvent<HTMLMediaElement>) => {
          const v = e.currentTarget.volume;
          if (Math.abs(v - setByUs.current) > 0.001) userVolume.current = v;
        },
        onTimeUpdate: (e: SyntheticEvent<HTMLMediaElement>) => {
          const el = e.currentTarget;
          if (el.paused) return;
          const t = el.currentTime, start = clipStart.current, end = start + previewSec;
          if (t < start - 1 || t > end + 1) { el.currentTime = start; return; }
          setVol(el, userVolume.current * Math.max(0, Math.min(1, end - t)));
          if (t >= end) { el.pause(); setVol(el, userVolume.current); nextTrack(); }
        },
      }
    : {};
  const toggleTrack = (path: string) => {
    if (playingPath !== path) return playAt(items.indexOf(path));
    const el = player.current;
    if (!el) return;
    if (el.paused) void el.play(); else el.pause();
  };

  const p = q.data;
  // Fill the form once, when this playlist first loads. Later server updates (cover, share link)
  // must not overwrite name, description or track edits that haven't been saved yet.
  const loaded = useRef<string | null>(null);
  useEffect(() => {
    if (!p || loaded.current === p.id) return;
    loaded.current = p.id;
    setTitle(p.title);
    setDescription(p.description);
    setItems(p.tracks.map((t) => t.path));
  }, [p]);

  const audioCount = items.filter((x) => playable(x) === 'audio').length;
  const dirty = !!p && (title !== p.title || description !== p.description || items.join('\n') !== p.tracks.map((t) => t.path).join('\n'));
  const fresh = (np: Playlist) => {
    qc.setQueryData(['playlist', id], np);
    void qc.invalidateQueries({ queryKey: ['playlists'] });
  };

  const save = useMutation({
    mutationFn: () => api.box.playlists.update(id, { title: title.trim(), description, items }),
    onSuccess: (np) => {
      fresh(np);
      toast('Playlist saved.');
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const share = useMutation({
    mutationFn: async () => {
      if (dirty) fresh(await api.box.playlists.update(id, { title: title.trim(), description, items }));
      return api.box.playlists.share(id);
    },
    onSuccess: () => void q.refetch().then(() => qc.invalidateQueries({ queryKey: ['playlists'] })),
    onError: (e) => toast((e as Error).message, 'error'),
  });

  const setPreview = useMutation({
    mutationFn: (sec: number) => api.box.playlists.update(id, { previewSec: sec }),
    onSuccess: (np) => {
      fresh(np);
      toast(np.previewSec ? `Listeners hear ${np.previewSec}-second previews.` : 'Listeners hear whole tracks.');
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });

  const setReady = useMutation({
    mutationFn: (ready: boolean) => api.box.playlists.update(id, { releaseReady: ready }),
    onSuccess: (np) => {
      fresh(np);
      toast(np.releaseReady ? 'Marked release ready.' : 'No longer marked release ready.');
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });

  // Send to Bazzy Music: save, make sure the share link is on (Bazzy Music copies the songs from it),
  // then open the Bazzy Music studio with the link, title and release type filled in.
  const [sending, setSending] = useState(false);
  async function sendToMusic() {
    if (!musicUrl) return;
    // Open the tab now, while this is still the click: browsers block windows opened after a wait.
    const tab = window.open('', '_blank');
    if (tab) tab.opener = null;
    setSending(true);
    try {
      if (dirty) fresh(await api.box.playlists.update(id, { title: title.trim(), description, items }));
      const url = p?.shareUrl ?? (await api.box.playlists.share(id)).url;
      void q.refetch().then(() => qc.invalidateQueries({ queryKey: ['playlists'] }));
      const target = musicStudioUrl(musicUrl, url, title.trim(), audioCount);
      if (tab) tab.location.href = target;
      else window.location.href = target;
    } catch (e) {
      tab?.close();
      toast((e as Error).message, 'error');
    } finally {
      setSending(false);
    }
  }

  async function stopSharing() {
    const ok = await confirmDialog({ title: 'Stop sharing?', message: 'The current link stops working right away. You can make a new link later.', confirm: 'Stop sharing', danger: true });
    if (!ok) return;
    await api.box.playlists.unshare(id).catch((e) => toast((e as Error).message, 'error'));
    void q.refetch();
    void qc.invalidateQueries({ queryKey: ['playlists'] });
  }

  async function remove() {
    const ok = await confirmDialog({ title: 'Delete playlist?', message: 'The playlist and its share link go away. Your files stay in BazzyBox.', confirm: 'Delete', danger: true });
    if (!ok) return;
    await api.box.playlists.remove(id);
    void qc.invalidateQueries({ queryKey: ['playlists'] });
    onDeleted();
  }

  async function onCover(file: File | undefined) {
    if (!file) return;
    setBusyCover(true);
    try {
      fresh(await api.box.playlists.setCover(id, await prepareCover(file)));
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusyCover(false);
      if (coverInput.current) coverInput.current.value = '';
    }
  }

  const move = (i: number, d: -1 | 1) =>
    setItems((xs) => {
      const j = i + d;
      if (j < 0 || j >= xs.length) return xs;
      const next = [...xs];
      [next[i], next[j]] = [next[j]!, next[i]!];
      return next;
    });

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast('Link copied.');
    } catch {
      toast('Copy didn’t work here. Select the link and copy it.', 'error');
    }
  }

  if (q.isPending) return <p className="p-6 text-sm text-muted">Loading…</p>;
  if (q.isError || !p) return <p className="p-6 text-sm text-red-500">{(q.error as Error)?.message ?? 'Not found'}</p>;
  if (picking)
    return (
      <Picker
        mount={mount}
        already={new Set(items)}
        onCancel={() => setPicking(false)}
        onAdd={(paths) => {
          setItems((xs) => [...xs, ...paths.filter((x) => !xs.includes(x))]);
          setPicking(false);
        }}
      />
    );

  return (
    <div className="p-4 flex flex-col gap-6 text-sm">
      <section className="grid grid-cols-1 sm:grid-cols-[200px_minmax(0,1fr)] gap-5">
        <div>
          <button
            className="relative w-full aspect-square rounded-lg overflow-hidden border border-line hover:border-[#ff3d5a] transition-colors group"
            onClick={() => coverInput.current?.click()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              void onCover(e.dataTransfer.files[0]);
            }}
            aria-label={p.coverUrl ? 'Change cover picture' : 'Add a cover picture'}
          >
            <Cover p={p} />
            <span className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-1.5 py-2 bg-black/60 text-white text-xs font-semibold opacity-90 group-hover:opacity-100">
              <ImagePlus size={14} /> {busyCover ? 'Uploading…' : p.coverUrl ? 'Change picture' : 'Add picture'}
            </span>
          </button>
          {p.coverUrl && (
            <button className="text-xs text-muted underline mt-2" onClick={() => void api.box.playlists.removeCover(id).then(fresh)}>
              Remove picture
            </button>
          )}
          <input ref={coverInput} type="file" accept="image/*" hidden onChange={(e) => void onCover(e.currentTarget.files?.[0])} />
        </div>
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1">
            <span className="text-muted">Name</span>
            <input id="pl-title" className="input text-base font-semibold" maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-muted">Description (optional)</span>
            <textarea id="pl-desc" className="input min-h-[84px]" maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Rough mixes for the label, final cut for the client…" />
          </label>
          <div className="flex flex-wrap gap-2">
            <button className="btn btn-primary" disabled={!dirty || !title.trim() || save.isPending} onClick={() => save.mutate()}>
              {save.isPending ? 'Saving…' : dirty ? 'Save changes' : <><Check size={16} /> Saved</>}
            </button>
            <button className="btn" onClick={() => setPicking(true)}>
              <Plus size={16} /> Add tracks
            </button>
          </div>
        </div>
      </section>

      <section className="rounded-lg border border-line p-3 flex flex-col gap-2" aria-label="Share link">
        <div className="flex items-center gap-2">
          <Link2 size={16} className="text-[#ff3d5a]" />
          <h3 className="font-semibold flex-1">Share link</h3>
          {p.shareUrl && <span className="text-xs text-muted">{p.views} {p.views === 1 ? 'view' : 'views'}</span>}
        </div>
        {p.shareUrl ? (
          <>
            <div className="flex gap-2">
              <input className="input flex-1 text-xs" readOnly value={p.shareUrl} onFocus={(e) => e.currentTarget.select()} aria-label="Share link" />
              <button className="btn" onClick={() => void copy(p.shareUrl!)}>
                <Copy size={16} /> Copy
              </button>
              <a className="btn btn-icon" href={p.shareUrl} target="_blank" rel="noreferrer" aria-label="Open the shared page">
                <ExternalLink size={16} />
              </a>
            </div>
            <p className="text-xs text-muted">
              Anyone with the link can listen. Their plays count toward your monthly share-link allowance; yours don’t.{' '}
              <button className="underline" onClick={() => void stopSharing()}>Stop sharing</button>
            </p>
          </>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <button className="btn btn-primary" disabled={!items.length || share.isPending} onClick={() => share.mutate()}>
              {share.isPending ? 'Creating…' : 'Create share link'}
            </button>
            <span className="text-xs text-muted">{items.length ? 'One link with the cover, track list and a player.' : 'Add tracks first.'}</span>
          </div>
        )}
      </section>

      <section className="rounded-lg border border-line p-3 flex flex-wrap items-center gap-3" aria-label="Previews">
        <label className="flex items-center gap-2 cursor-pointer flex-1 min-w-[220px]">
          <input
            type="checkbox"
            className="accent-[#ff3d5a] w-4 h-4"
            checked={previewSec > 0}
            disabled={setPreview.isPending}
            onChange={(e) => setPreview.mutate(e.currentTarget.checked ? 15 : 0)}
          />
          <span>
            <span className="font-semibold">15-second previews</span>
            <span className="block text-xs text-muted">
              {previewSec > 0 ? `On: listeners hear ${previewSec} s of each track, from 30 s in. They can tap “Play full songs”.` : 'Off: full songs. Turn on for teaser reels.'}
            </span>
          </span>
        </label>
      </section>

      <section className="rounded-lg border border-line p-3 flex flex-col gap-3" aria-label="Release">
        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            className="accent-[#ff3d5a] w-4 h-4"
            checked={p.releaseReady}
            disabled={setReady.isPending}
            onChange={(e) => setReady.mutate(e.currentTarget.checked)}
          />
          <span>
            <span className="font-semibold">Release ready</span>
            <span className="block text-xs text-muted">
              {p.releaseReady ? 'The songs, order and cover are final.' : 'Tick this when the songs, order and cover are final.'}
            </span>
          </span>
        </label>
        {p.releaseReady && musicUrl && (
          <div className="flex flex-wrap items-center gap-3">
            <button className="btn btn-primary" disabled={!audioCount || !title.trim() || sending} onClick={() => void sendToMusic()}>
              <Rocket size={16} /> {sending ? 'Opening Bazzy Music…' : 'Send to Bazzy Music'}
            </button>
            <span className="text-xs text-muted">
              {!audioCount
                ? 'Add songs first: Bazzy Music takes the audio tracks.'
                : `Opens your Bazzy Music studio with ${audioCount} ${audioCount === 1 ? 'song' : 'songs'} in this order${p.coverUrl ? ' and this cover as the artwork' : '. Add a cover picture to use it as the artwork'}.${items.length > audioCount ? ' Videos stay in Mazzy.' : ''}${p.shareUrl ? '' : ' This turns on the share link, which Bazzy Music copies the songs from.'}`}
            </span>
          </div>
        )}
      </section>

      <section aria-label="Tracks">
        <div className="flex items-center gap-3 mb-2">
          <h3 className="font-semibold flex-1">
            {items.length} {items.length === 1 ? 'track' : 'tracks'}
            {dirty && <span className="text-xs font-normal text-muted"> · unsaved changes</span>}
          </h3>
          {items.length > 0 && (
            playingPath ? (
              <button className="btn" onClick={() => setPlayingPath(null)}><X size={16} /> Stop</button>
            ) : (
              <button className="btn btn-primary" onClick={() => playAt(0)}><Play size={16} /> Play</button>
            )
          )}
        </div>
        {playingPath && (
          <div className="mb-3 rounded-lg overflow-hidden border border-line bg-black">
            {playable(playingPath) === 'video' ? (
              <video
                key={playingPath}
                ref={(el) => { player.current = el; }}
                className="w-full max-h-[50vh] bg-black"
                src={rawUrl(mount, playingPath)}
                controls
                autoPlay
                playsInline
                onPlay={() => setPaused(false)}
                onPause={() => setPaused(true)}
                onEnded={nextTrack}
                onError={() => explainError(playingPath)}
                {...clipProps}
              />
            ) : (
              <audio
                key={playingPath}
                ref={(el) => { player.current = el; }}
                className="w-full"
                src={rawUrl(mount, playingPath)}
                controls
                autoPlay
                onPlay={() => setPaused(false)}
                onPause={() => setPaused(true)}
                onEnded={nextTrack}
                onError={() => explainError(playingPath)}
                {...clipProps}
              />
            )}
            <p className="px-3 py-1.5 text-xs text-white/80 bg-black truncate">
              {playIndex + 1}/{items.length} · {titleOf(playingPath)}
            </p>
            {playError && (
              <p role="alert" className="px-3 py-2 text-sm text-[#ffb3be] bg-[#2a0a12] border-t border-[#ff3d5a]/40">
                {playError}
              </p>
            )}
          </div>
        )}
        {items.length === 0 ? (
          <button className="w-full rounded-lg border border-dashed border-line p-6 text-muted hover:border-[#ff3d5a]" onClick={() => setPicking(true)}>
            <Plus size={16} className="inline -mt-0.5" /> Add tracks from your BazzyBox
          </button>
        ) : (
          <ol className="flex flex-col">
            {items.map((path, i) => (
              <li key={path} className={`flex items-center gap-2 py-1.5 border-b border-line/60 ${playingPath === path ? 'text-[#ff3d5a]' : ''}`}>
                <button
                  className="btn btn-icon"
                  aria-label={playingPath === path && !paused ? `Pause ${titleOf(path)}` : `Play ${titleOf(path)}`}
                  onClick={() => toggleTrack(path)}
                >
                  {playingPath === path && !paused ? <Pause size={14} /> : <Play size={14} />}
                </button>
                <span className="w-6 text-right text-muted tabular-nums">{i + 1}</span>
                {playable(path) === 'video' ? <Film size={14} className="text-muted shrink-0" /> : <Music size={14} className="text-muted shrink-0" />}
                <span className="flex-1 truncate" title={path}>{titleOf(path)}</span>
                <button className="btn btn-icon" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp size={14} /></button>
                <button className="btn btn-icon" aria-label="Move down" disabled={i === items.length - 1} onClick={() => move(i, 1)}><ArrowDown size={14} /></button>
                <button className="btn btn-icon" aria-label="Remove from playlist" onClick={() => { if (playingPath === path) setPlayingPath(null); setItems((xs) => xs.filter((x) => x !== path)); }}><X size={14} /></button>
              </li>
            ))}
          </ol>
        )}
      </section>

      <button className="self-start text-xs text-red-500 inline-flex items-center gap-1" onClick={() => void remove()}>
        <Trash2 size={14} /> Delete playlist
      </button>
    </div>
  );
}

/** Browse your BazzyBox and tick audio/video files to add. */
function Picker({ mount, already, onAdd, onCancel }: { mount: string; already: Set<string>; onAdd: (paths: string[]) => void; onCancel: () => void }) {
  const [path, setPath] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const q = useQuery({ queryKey: ['list-all', mount, path], queryFn: () => api.listAll(mount, path) });
  const entries = (q.data ?? [])
    .filter((f: FileStat) => f.isDir || playable(f.path))
    .sort((a: FileStat, b: FileStat) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  const files = entries.filter((f) => !f.isDir && !already.has(f.path));
  const crumbs = path ? path.split('/') : [];
  const toggle = (p: string) => setChosen((xs) => (xs.includes(p) ? xs.filter((x) => x !== p) : [...xs, p]));
  // Upload from this computer straight into the folder being shown, then tick the new tracks.
  const input = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState(0);
  useEffect(
    () =>
      onUploadDone((u) => {
        if (u.mount !== mount || u.dir !== path) return;
        const p = [u.dir, u.relPath].filter(Boolean).join('/');
        setSending((n) => Math.max(0, n - 1));
        void q.refetch();
        if (playable(p)) setChosen((xs) => (xs.includes(p) ? xs : [...xs, p]));
      }),
    [mount, path, q],
  );
  const upload = (list: FileList | null) => {
    const picked = [...(list ?? [])].filter((f) => playable(f.name));
    if (!picked.length) return toast('Pick audio or video files');
    setSending((n) => n + picked.length);
    enqueue(picked.map((file) => ({ file, relPath: file.name })), mount, path);
    if (input.current) input.current.value = '';
  };

  return (
    <div className="flex flex-col h-full text-sm">
      <div className="px-4 py-2 border-b border-line flex items-center gap-1 flex-wrap">
        <button className="underline" onClick={() => setPath('')}>My files</button>
        {crumbs.map((c, i) => (
          <span key={i} className="inline-flex items-center gap-1">
            <ChevronRight size={14} className="text-muted" />
            <button className="underline" onClick={() => setPath(crumbs.slice(0, i + 1).join('/'))}>{c}</button>
          </span>
        ))}
        {files.length > 0 && (
          <button className="ml-auto text-xs underline" onClick={() => setChosen((xs) => [...new Set([...xs, ...files.map((f) => f.path)])])}>
            Select all here
          </button>
        )}
      </div>
      <ul className="flex-1 overflow-y-auto">
        {q.isPending && <li className="p-4 text-muted">Loading…</li>}
        {q.isError && <li className="p-4 text-red-500">{(q.error as Error).message}</li>}
        {q.data && entries.length === 0 && <li className="p-4 text-muted">No audio, video or folders here.</li>}
        {entries.map((f) =>
          f.isDir ? (
            <li key={f.path}>
              <button className="w-full flex items-center gap-2 px-4 py-2 hover:bg-app text-left" onClick={() => setPath(f.path)}>
                <Folder size={16} className="text-muted" /> <span className="flex-1 truncate">{f.name}</span> <ChevronRight size={14} className="text-muted" />
              </button>
            </li>
          ) : (
            <li key={f.path}>
              <label className={`flex items-center gap-2 px-4 py-2 hover:bg-app ${already.has(f.path) ? 'opacity-50' : 'cursor-pointer'}`}>
                <input type="checkbox" className="w-4 h-4 accent-[#ff3d5a]" disabled={already.has(f.path)} checked={already.has(f.path) || chosen.includes(f.path)} onChange={() => toggle(f.path)} />
                {playable(f.path) === 'video' ? <Film size={16} className="text-muted" /> : <Music size={16} className="text-muted" />}
                <span className="flex-1 truncate">{f.name}</span>
                {already.has(f.path) && <span className="text-xs text-muted">In playlist</span>}
              </label>
            </li>
          ),
        )}
      </ul>
      <div className="px-4 py-3 border-t border-line flex items-center gap-2 flex-wrap">
        <button className="btn" onClick={onCancel}>Cancel</button>
        <button className="btn" onClick={() => input.current?.click()} title="Upload songs or videos from this computer into this folder">
          <Upload size={16} /> {sending ? `Uploading ${sending}…` : 'From computer'}
        </button>
        <input ref={input} type="file" multiple hidden accept="audio/*,video/*,.flac,.m4a,.aac,.opus,.wav,.mp3,.mp4,.mov,.m4v,.webm" onChange={(e) => upload(e.currentTarget.files)} />
        <button className="btn btn-primary ml-auto" disabled={!chosen.length} onClick={() => onAdd(chosen)}>
          Add {chosen.length || ''} {chosen.length === 1 ? 'track' : 'tracks'}
        </button>
      </div>
    </div>
  );
}
