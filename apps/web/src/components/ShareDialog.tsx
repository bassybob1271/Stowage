import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, ExternalLink, Share2, X } from 'lucide-react';
import type { FileStat } from '@stowage/shared';
import { api } from '../api';
import { toast } from './Dialogs';

const DAYS = [7, 30, 90] as const;
const until = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : 'never');

/** Share one file (a song for a client, a film edit): a page that plays it, with a Download button, for 7, 30
 *  or 90 days. No account needed to open it. Shows the link already made for this file, if there is one. */
export function ShareDialog({ file, onClose }: { file: FileStat; onClose: () => void }) {
  const qc = useQueryClient();
  const shares = useQuery({ queryKey: ['box-shares'], queryFn: api.box.shares });
  const live = shares.data?.shares.filter((s) => s.path === file.path && (!s.expiresAt || Date.parse(s.expiresAt) > Date.now()));
  const current = live?.sort((a, b) => Date.parse(b.expiresAt ?? '9999') - Date.parse(a.expiresAt ?? '9999'))[0];
  const [days, setDays] = useState<number>(7);
  const [busy, setBusy] = useState(false);
  const link = current ? location.origin + current.url : null;

  async function create() {
    setBusy(true);
    try {
      const { url } = await api.box.share(file.path, days);
      await qc.invalidateQueries({ queryKey: ['box-shares'] });
      const full = location.origin + url;
      await navigator.clipboard.writeText(full).then(() => toast('Share link copied'), () => {});
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  async function stop() {
    if (!current) return;
    await api.box.unshare(current.token).catch((e) => toast((e as Error).message, 'error'));
    await qc.invalidateQueries({ queryKey: ['box-shares'] });
  }
  const copy = (u: string) => navigator.clipboard.writeText(u).then(() => toast('Link copied'), () => toast(u));

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 px-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby="share-title" tabIndex={-1}
        className="w-full max-w-md rounded-xl bg-panel border border-line p-5 shadow-2xl flex flex-col gap-4"
        onKeyDown={(e) => e.key === 'Escape' && onClose()}>
        <div className="flex items-start gap-2">
          <Share2 size={18} className="mt-0.5 text-accent" />
          <div className="flex-1 min-w-0">
            <h2 id="share-title" className="font-semibold">Share this file</h2>
            <p className="text-sm text-muted truncate">{file.name}</p>
          </div>
          <button className="btn btn-icon" aria-label="Close" onClick={onClose}><X size={18} /></button>
        </div>

        {link ? (
          <>
            <div className="flex gap-2">
              <input className="input flex-1 text-xs" readOnly value={link} onFocus={(e) => e.currentTarget.select()} aria-label="Share link" />
              <button className="btn btn-primary" onClick={() => void copy(link)}><Copy size={15} /> Copy</button>
              <a className="btn btn-icon" href={link} target="_blank" rel="noreferrer" aria-label="Open the share page"><ExternalLink size={16} /></a>
            </div>
            <p className="text-xs text-muted">
              Opens a page that plays it, with a Download button. No account needed. Works until {until(current!.expiresAt)} ·{' '}
              {current!.downloads} {current!.downloads === 1 ? 'download' : 'downloads'}.
            </p>
            <button className="btn self-start text-red-500" onClick={() => void stop()}>Stop sharing</button>
          </>
        ) : (
          <>
            <p className="text-sm text-muted">Anyone with the link can play it and download it, no account needed. Their downloads count toward your monthly share-link allowance.</p>
            <div className="flex items-center gap-2 text-sm" role="radiogroup" aria-label="How long the link works">
              <span className="text-muted">Link works for</span>
              {DAYS.map((d) => (
                <button key={d} role="radio" aria-checked={days === d} onClick={() => setDays(d)}
                  className={`px-3 py-1 rounded-full border ${days === d ? 'border-accent text-accent bg-accent-soft' : 'border-line'}`}>
                  {d} days
                </button>
              ))}
            </div>
            <button className="btn btn-primary self-start" disabled={busy || shares.isLoading} onClick={() => void create()}>
              {busy ? 'Creating…' : 'Create share link'}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
