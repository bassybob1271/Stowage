import { useState } from 'react';
import { Clapperboard, Mic2, Music, Rocket, X } from 'lucide-react';
import type { FileStat } from '@stowage/shared';
import { api } from '../api';
import { musicStudioUrl } from './PlaylistMaker';
import { toast } from './Dialogs';

/**
 * Publish: send one song or video from BazzyBox to where it's sold.
 *   songs  → Bazzy Music (the studio opens on "New release → From Mazzy", like Mazzy's "Send to Bazzy Music")
 *   videos → Bazzy TV, in Live Concerts (a recorded show) or Films
 * The file stays in BazzyBox. It's shared as a one-track Mazzy link, which the other site copies from.
 */

export type Destination = 'music' | 'live_concerts' | 'films';

export const publishKind = (f: FileStat): 'audio' | 'video' | null =>
  f.isDir ? null : f.mime.startsWith('audio/') ? 'audio' : /^video\/(mp4|x-m4v|webm|quicktime|ogg)$/.test(f.mime) ? 'video' : null;

/** Bazzy TV's publish page with the link, title and destination filled in. */
export function tvPublishUrl(tvUrl: string, shareUrl: string, title: string, dest: 'live_concerts' | 'films') {
  const u = new URL('/filmmaker/upload', tvUrl);
  u.searchParams.set('box', shareUrl);
  if (title) u.searchParams.set('title', title);
  u.searchParams.set('dest', dest);
  return u.toString();
}

const stem = (name: string) => (name.lastIndexOf('.') > 0 ? name.slice(0, name.lastIndexOf('.')) : name);

export function PublishDialog({ file, sites, onClose }: { file: FileStat; sites: { tv?: string | null; music?: string | null }; onClose: () => void }) {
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
