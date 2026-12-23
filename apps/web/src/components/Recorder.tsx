import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ListMusic, Mic, RotateCcw, Square, X } from 'lucide-react';
import { api, ApiError } from '../api';
import { local, useStore } from '../lib/store';
import { clock, demoName, freeName, micError, startRecording, type Recording, type Take } from '../lib/recorder';
import { audio } from '../player';
import { enqueue, onUploadDone, uploadsStore } from '../uploads';
import { confirmDialog } from './Dialogs';

/** Demos land here, at the top of the member's BazzyBox. */
const FOLDER = 'Demos';
const NEW = '+new';
const NONE = '';
const LAST = 'recorder.playlist';

type Saved = { path: string; playlist: { id: string; title: string } | null };

/** Record a demo with the microphone, listen back, then save it to Demos and into a Mazzy playlist of your choice. */
export function Recorder({ mount, onClose }: { mount: string; onClose: () => void }) {
  const qc = useQueryClient();
  const lists = useQuery({ queryKey: ['playlists'], queryFn: () => api.box.playlists.list() });
  const [rec, setRec] = useState<Recording | null>(null);
  const [starting, setStarting] = useState(false);
  const [take, setTake] = useState<(Take & { url: string }) | null>(null);
  const [name, setName] = useState('');
  const [target, setTarget] = useState<string | null>(null); // null = not chosen yet, use the default
  const [newTitle, setNewTitle] = useState('Demos');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [stored, setStored] = useState<string | null>(null); // this take's file, once it is uploaded
  const [saved, setSaved] = useState<Saved | null>(null);
  const live = useRef<Recording | null>(null);
  const open = useRef(true);

  const playlists = lists.data?.playlists ?? [];
  const last = local.get<string>(LAST, NEW);
  const choice = target ?? (last === NONE || playlists.some((p) => p.id === last) ? last : playlists[0]?.id ?? NEW);

  // Leaving the screen lets go of the microphone
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
      live.current?.stop();
    };
  }, []);
  useEffect(() => () => void (take && URL.revokeObjectURL(take.url)), [take]);
  const unsaved = Boolean(rec || (take && !saved));
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, [unsaved]);

  async function record() {
    setError('');
    setStarting(true);
    audio.pause();
    try {
      const r = await startRecording();
      if (!open.current) return r.stop();
      live.current = r;
      setTake(null);
      setSaved(null);
      setStored(null);
      setName(demoName());
      setRec(r);
      r.done
        .then((t) => open.current && setTake({ ...t, url: URL.createObjectURL(t.blob) }))
        .catch((e) => open.current && setError((e as Error).message))
        .finally(() => {
          live.current = null;
          if (open.current) setRec(null);
        });
    } catch (e) {
      if (open.current) setError(micError(e));
    } finally {
      if (open.current) setStarting(false);
    }
  }

  async function again() {
    if (await confirmDialog({ title: 'Record over this take?', message: 'This take hasn’t been saved and will be gone.', confirm: 'Record again', danger: true })) void record();
  }

  async function close() {
    if (saving) return;
    if (unsaved && !(await confirmDialog({ title: 'Throw away this recording?', message: 'It hasn’t been saved.', confirm: 'Throw away', danger: true }))) return;
    onClose();
  }

  async function save() {
    if (!take) return;
    setSaving(true);
    setError('');
    try {
      let path = stored;
      if (!path) {
        const there = await api.listAll(mount, FOLDER).catch((e) => {
          if (e instanceof ApiError && e.status === 404) return []; // the first demo makes the folder
          throw e;
        });
        const file = new File([take.blob], freeName(name, take.ext, there.map((f) => f.name)), { type: take.blob.type });
        path = `${FOLDER}/${file.name}`;
        await upload(file, mount, path);
        setStored(path);
      }
      let playlist: Saved['playlist'] = null;
      if (choice === NEW) {
        playlist = await api.box.playlists.create(newTitle.trim() || 'Demos', [path]);
      } else if (choice !== NONE) {
        const p = await api.box.playlists.get(choice); // fresh, so nothing added elsewhere is lost
        playlist = await api.box.playlists.update(p.id, { items: [...p.tracks.map((t) => t.path).filter((x) => x !== path), path] });
      }
      local.set(LAST, playlist?.id ?? NONE);
      setTarget(null);
      setSaved({ path, playlist });
      void qc.invalidateQueries({ queryKey: ['playlists'] });
      if (playlist) void qc.invalidateQueries({ queryKey: ['playlist', playlist.id] });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-black/50 px-3" onMouseDown={(e) => e.target === e.currentTarget && void close()}>
      <div role="dialog" aria-modal="true" aria-labelledby="rec-title" onKeyDown={(e) => e.key === 'Escape' && void close()}
           className="w-full max-w-md max-h-[92dvh] overflow-y-auto rounded-2xl bg-panel border border-line p-5 shadow-2xl">
        <div className="flex items-center gap-2 mb-4">
          <h2 id="rec-title" className="font-semibold flex-1">{saved ? 'Demo saved' : take ? 'Listen back' : 'Record a demo'}</h2>
          <button className="btn btn-icon" onClick={() => void close()} disabled={saving} aria-label="Close recorder"><X size={18} /></button>
        </div>

        {saved && take ? (
          <div className="flex flex-col gap-4">
            <p className="text-sm flex gap-2">
              <Check size={18} className="text-emerald-500 shrink-0" />
              <span className="min-w-0 break-words">
                <b>{saved.path.slice(FOLDER.length + 1)}</b> is in your {FOLDER} folder{saved.playlist && <> and in the playlist <b>{saved.playlist.title}</b></>}.
              </span>
            </p>
            <div className="flex flex-wrap gap-2">
              {saved.playlist && (
                <button className="btn btn-primary" onClick={() => {
                  dispatchEvent(new CustomEvent('bazzybox:open-playlist', { detail: saved.playlist!.id }));
                  onClose();
                }}><ListMusic size={16} /> Open playlist</button>
              )}
              <button className="btn border border-line" disabled={starting} onClick={() => void record()}><Mic size={16} /> Record another</button>
            </div>
          </div>
        ) : take ? (
          <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
            <audio controls src={take.url} className="w-full" aria-label="Your recording" />
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted">Name</span>
              <input className="input text-base" value={name} maxLength={120} disabled={saving || Boolean(stored)} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted">Add to playlist</span>
              <select className="input text-base" value={choice} disabled={saving || lists.isPending} onChange={(e) => setTarget(e.target.value)}>
                {playlists.map((p) => <option key={p.id} value={p.id}>{p.title} ({p.tracks.length})</option>)}
                <option value={NEW}>+ New playlist</option>
                <option value={NONE}>No playlist, just save it</option>
              </select>
            </label>
            {choice === NEW && (
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-muted">New playlist’s name</span>
                <input className="input text-base" value={newTitle} maxLength={120} disabled={saving} onChange={(e) => setNewTitle(e.target.value)} />
              </label>
            )}
            <div className="flex items-center gap-2">
              <button className="btn btn-primary" disabled={saving || lists.isPending}>{saving ? <Progress /> : `Save (${clock(take.seconds)})`}</button>
              {!stored && <button type="button" className="btn" disabled={saving || starting} onClick={() => void again()}><RotateCcw size={16} /> Record again</button>}
            </div>
          </form>
        ) : (
          <div className="flex flex-col items-center gap-4 py-2 text-center">
            {rec ? <Live rec={rec} /> : (
              <button onClick={() => void record()} disabled={starting} aria-label="Start recording"
                      className="w-24 h-24 rounded-full bg-[#ff3d5a] text-white grid place-items-center hover:brightness-110 disabled:opacity-50"><Mic size={38} /></button>
            )}
            <p className="text-sm text-muted">
              {rec ? 'Keep this screen open while you play. Tap the square to stop.' : starting ? 'Waiting for the microphone…' : 'Tap to record. Next you can listen back, name it and pick a playlist.'}
            </p>
          </div>
        )}
        {error && <p role="alert" className="mt-4 text-sm text-red-500">{error}</p>}
      </div>
    </div>
  );
}

/** Timer, level meter and the stop button, redrawn on their own so the rest of the screen isn't. */
function Live({ rec }: { rec: Recording }) {
  const [t, setT] = useState(0);
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      setT(Math.floor(rec.elapsed()));
      if (bar.current) bar.current.style.transform = `scaleX(${rec.level()})`;
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [rec]);
  return (
    <>
      <button onClick={() => rec.stop()} aria-label="Stop recording" className="w-24 h-24 rounded-full border-4 border-[#ff3d5a] text-[#ff3d5a] grid place-items-center">
        <Square size={34} fill="currentColor" />
      </button>
      <div className="text-3xl font-semibold tabular-nums" role="timer">{clock(t)}</div>
      <div className="w-full h-2 rounded-full bg-app overflow-hidden" aria-hidden="true">
        <div ref={bar} className="h-full w-full origin-left bg-[#ff3d5a]" style={{ transform: 'scaleX(0)' }} />
      </div>
    </>
  );
}

function Progress() {
  const u = useStore(uploadsStore, (l) => l.findLast((x) => x.dir === '' && x.relPath.startsWith(`${FOLDER}/`)));
  return <>{u?.status === 'uploading' && u.size ? `Saving… ${Math.floor((u.bytes / u.size) * 100)}%` : 'Saving…'}</>;
}

/** Through the normal upload queue (resumes over a bad connection); resolves once the file is stored. */
function upload(file: File, mount: string, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let id = '';
    const stop = () => (offDone(), offStore());
    const offDone = onUploadDone((u) => {
      if (u.id === id) stop(), resolve();
    });
    enqueue([{ file, relPath: path }], mount, '');
    id = uploadsStore.get().at(-1)!.id;
    const offStore = uploadsStore.subscribe(() => {
      const u = uploadsStore.get().find((x) => x.id === id);
      // Cancelled in the tray, or failed: the take is still here, so Save can be pressed again
      if (!u) stop(), reject(new Error('The upload was cancelled. Your recording is still here.'));
      else if (u.status === 'error') stop(), uploadsStore.set((l) => l.filter((x) => x.id !== id)), reject(new Error(u.error || 'The upload failed. Try again.'));
    });
  });
}
