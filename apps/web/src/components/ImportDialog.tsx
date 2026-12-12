import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, File as FileIcon, Folder, Pause, Play, Search, Square, Unplug, X } from 'lucide-react';
import { api, type DropboxEntry, type ImportJob } from '../api';
import { confirmDialog, toast } from './Dialogs';

const fmtBytes = (n: number) =>
  n >= 1e12 ? `${(n / 1e12).toFixed(2)} TB` : n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(0)} MB` : `${Math.max(0, Math.round(n / 1e3))} KB`;

const fmtLeft = (sec: number) => {
  if (sec < 60) return 'under a minute';
  const m = Math.round(sec / 60);
  if (m < 60) return `about ${m} min`;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  if (h < 48) return `about ${h} hr${mm >= 5 ? ` ${mm} min` : ''}`;
  return `about ${Math.round(h / 24)} days`;
};
const fmtDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';

/** Copy speed from recent progress samples (bytes/second), or null until there's enough to go on. */
function useCopyRate(job: ImportJob) {
  const samples = useRef<{ t: number; b: number }[]>([]);
  const copied = job.doneBytes + (job.copyingBytes ?? 0);
  useEffect(() => {
    samples.current = [];
  }, [job.id]);
  if (job.state !== 'running') {
    samples.current = [];
    return null;
  }
  const now = Date.now();
  const list = samples.current;
  const prev = list.at(-1);
  if (!prev || prev.b !== copied || now - prev.t > 2500) list.push({ t: now, b: copied });
  // Keep about the last 2 minutes, so the estimate follows the line's current speed.
  while (list.length > 2 && now - (list[0]?.t ?? now) > 120_000) list.shift();
  const first = list[0];
  const last = list.at(-1);
  if (!first || !last) return null;
  const secs = (last.t - first.t) / 1000;
  if (secs < 8 || last.b <= first.b) return null;
  return (last.b - first.b) / secs;
}

const DATE_FILTERS = {
  any: { label: 'Any date', days: 0 },
  week: { label: 'Past week', days: 7 },
  month: { label: 'Past month', days: 31 },
  year: { label: 'Past year', days: 366 },
  older: { label: 'Older than a year', days: -366 },
} as const;
const SIZE_FILTERS = {
  any: { label: 'Any size', min: 0, max: Infinity },
  small: { label: 'Under 100 MB', min: 0, max: 100e6 },
  mid: { label: '100 MB – 1 GB', min: 100e6, max: 1e9 },
  big: { label: 'Over 1 GB', min: 1e9, max: Infinity },
  huge: { label: 'Over 10 GB', min: 10e9, max: Infinity },
} as const;
type DateFilter = keyof typeof DATE_FILTERS;
type SizeFilter = keyof typeof SIZE_FILTERS;

const ACTIVE = new Set(['scanning', 'running', 'paused']);
const STATE_LABEL: Record<ImportJob['state'], string> = {
  scanning: 'Counting files…',
  running: 'Copying',
  paused: 'Paused',
  done: 'Done',
  failed: 'Stopped',
  canceled: 'Cancelled',
};

/** Copy folders from a member's Dropbox into their BazzyBox. The server does the copying, so the tab can close. */
export function ImportDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const status = useQuery({
    queryKey: ['box-import'],
    queryFn: api.box.importer.status,
    refetchInterval: (q) => (q.state.data?.jobs.some((j) => ACTIVE.has(j.state)) ? 3000 : false),
  });

  useEffect(() => {
    const q = new URLSearchParams(location.search).get('import');
    if (q === 'connected') toast('Dropbox connected. Pick what to bring over.');
    if (q === 'cancelled') toast('Dropbox connection cancelled.');
    if (q === 'expired') toast('That sign-in took too long. Try Connect again.', 'error');
    if (q === 'failed') toast('Dropbox did not accept the connection. Try again.', 'error');
  }, []);

  const s = status.data;
  const active = s?.jobs.find((j) => ACTIVE.has(j.state));
  const past = s?.jobs.filter((j) => j !== active && !(j === s.jobs[0] && j.state === 'failed')).slice(0, 5) ?? [];

  const disconnect = useMutation({
    mutationFn: api.box.importer.disconnect,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['box-import'] }),
    onError: (e) => toast((e as Error).message, 'error'),
  });

  return (
    <div className="fixed inset-0 z-40 bg-black/40 grid place-items-center p-3" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Import from Dropbox" className="w-full max-w-2xl max-h-full overflow-y-auto rounded-xl bg-panel border border-line shadow-2xl" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
        <header className="flex items-center px-4 py-3 border-b border-line gap-2">
          <h2 className="font-semibold flex-1">Bring your files from Dropbox</h2>
          {s?.dropbox.connected && !active && (
            <button
              className="btn btn-icon"
              title="Disconnect Dropbox"
              aria-label="Disconnect Dropbox"
              onClick={async () => {
                if (await confirmDialog({ title: 'Disconnect Dropbox?', message: 'Files already copied stay in your BazzyBox. You can connect again any time.', confirm: 'Disconnect' })) disconnect.mutate();
              }}
            >
              <Unplug size={16} />
            </button>
          )}
          <button className="btn btn-icon" aria-label="Close" onClick={onClose}><X size={18} /></button>
        </header>

        {status.isPending && <div className="p-6 text-sm text-muted">Loading…</div>}
        {status.isError && <div className="p-6 text-sm text-red-500">{(status.error as Error).message}</div>}

        {s && (
          <div className="p-4 flex flex-col gap-5 text-sm">
            {!s.dropbox.available && (
              <p className="text-muted">Dropbox import isn’t switched on for this BazzyBox yet. The admin needs to add the Dropbox app keys.</p>
            )}

            {s.dropbox.available && !s.dropbox.connected && (
              <div className="flex flex-col gap-3 items-start">
                <p className="text-muted">
                  Connect your Dropbox and pick the folders you want. BazzyBox copies them into <b>From Dropbox</b> in the background. Nothing in your
                  Dropbox is changed or deleted, and you can close this window while it runs.
                </p>
                <a className="btn btn-primary" href="/api/box/import/dropbox/start">Connect Dropbox</a>
              </div>
            )}

            {active && <Progress job={active} />}
            {!active && s.jobs[0]?.state === 'failed' && <Failed job={s.jobs[0]} onDone={() => qc.invalidateQueries({ queryKey: ['box-import'] })} />}

            {s.dropbox.available && s.dropbox.connected && !active && (
              <Picker label={s.dropbox.label} onStarted={() => qc.invalidateQueries({ queryKey: ['box-import'] })} />
            )}

            {past.length > 0 && (
              <section className="flex flex-col gap-2">
                <h3 className="font-semibold">Earlier imports</h3>
                {past.map((j) => (
                  <div key={j.id} className="flex items-baseline gap-2">
                    <span className="truncate flex-1">{j.sources.map((p) => p.split('/').pop() || 'Dropbox').join(', ')}</span>
                    <span className="text-xs text-muted tabular-nums whitespace-nowrap">
                      {j.doneFiles}/{j.totalFiles} files · {fmtBytes(j.doneBytes)}
                      {j.failedFiles ? ` · ${j.failedFiles} failed` : ''}
                    </span>
                    <span className={`text-xs ${j.state === 'done' ? 'text-emerald-500' : 'text-muted'}`}>{STATE_LABEL[j.state]}</span>
                  </div>
                ))}
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Progress({ job }: { job: ImportJob }) {
  const qc = useQueryClient();
  const act = useMutation({
    mutationFn: (a: 'pause' | 'resume' | 'cancel') => api.box.importer.act(job.id, a),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['box-import'] }),
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const copied = Math.min(job.totalBytes, job.doneBytes + (job.copyingBytes ?? 0));
  const pct = job.totalBytes ? Math.min(100, (copied / job.totalBytes) * 100) : 0;
  const rate = useCopyRate(job);
  const left = rate ? (job.totalBytes - copied) / rate : null;
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-baseline gap-2">
        <h3 className="font-semibold">{STATE_LABEL[job.state]}</h3>
        <span className="ml-auto text-xs text-muted tabular-nums">
          {job.state === 'scanning' ? 'Checking sizes and your space…' : `${job.doneFiles}/${job.totalFiles} files · ${fmtBytes(copied)} of ${fmtBytes(job.totalBytes)}`}
        </span>
      </div>
      <div className="relative h-3 rounded-full bg-[var(--hover)] overflow-hidden">
        <div
          className={`absolute inset-y-0 left-0 rounded-full bg-[var(--color-accent)] transition-[width] duration-700 ${job.state === 'scanning' ? 'w-1/3 animate-pulse' : ''}`}
          style={job.state === 'scanning' ? undefined : { width: `${pct}%` }}
        />
      </div>
      {job.state !== 'scanning' && (
        <p className="text-xs text-muted tabular-nums flex gap-2">
          <span>
            {job.state === 'paused'
              ? 'Paused'
              : left !== null
                ? `Time left: ${fmtLeft(left)}`
                : 'Working out time left…'}
          </span>
          {rate && job.state === 'running' && <span className="ml-auto">{fmtBytes(rate)}/s · {Math.round(pct)}%</span>}
        </p>
      )}
      {job.failedFiles > 0 && <p className="text-xs text-amber-500">{job.failedFiles} file(s) couldn’t be copied after 3 tries. They’re skipped; the rest keeps going.</p>}
      {job.failedFiles > 0 && job.error && <p className="text-xs text-muted break-words">{job.error}</p>}
      <div className="flex gap-2">
        {job.state === 'running' && (
          <button className="btn" onClick={() => act.mutate('pause')}><Pause size={14} /> Pause</button>
        )}
        {job.state === 'paused' && (
          <button className="btn btn-primary" onClick={() => act.mutate('resume')}><Play size={14} /> Resume</button>
        )}
        <button
          className="btn"
          onClick={async () => {
            if (await confirmDialog({ title: 'Stop this import?', message: 'Files already copied stay in your BazzyBox.', confirm: 'Stop import', danger: true })) act.mutate('cancel');
          }}
        >
          <Square size={14} /> Stop
        </button>
      </div>
      <p className="text-xs text-muted">Copying into <b>{job.dest}</b>. You can close this window; it keeps going.</p>
    </section>
  );
}

function Failed({ job, onDone }: { job: ImportJob; onDone: () => void }) {
  const retry = useMutation({
    mutationFn: () => api.box.importer.act(job.id, 'resume'),
    onSuccess: onDone,
    onError: (e) => toast((e as Error).message, 'error'),
  });
  return (
    <section className="flex flex-col gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3">
      <h3 className="font-semibold">Some files didn’t come over</h3>
      <p className="text-xs text-muted tabular-nums">{job.doneFiles}/{job.totalFiles} files copied from {job.sources.map((p) => p.split('/').pop() || 'Dropbox').join(', ')}</p>
      {job.error && <p className="text-xs text-amber-500 break-words">{job.error}</p>}
      <div className="flex gap-2">
        <button className="btn btn-primary" disabled={retry.isPending} onClick={() => retry.mutate()}>Retry failed files</button>
      </div>
    </section>
  );
}

function Picker({ label, onStarted }: { label?: string | null; onStarted: () => void }) {
  const [path, setPath] = useState('');
  const [picked, setPicked] = useState<Map<string, DropboxEntry>>(new Map());
  const [find, setFind] = useState('');
  const [when, setWhen] = useState<DateFilter>('any');
  const [size, setSize] = useState<SizeFilter>('any');
  const filtering = when !== 'any' || size !== 'any';
  const [sort, setSort] = useState<{ by: 'name' | 'date' | 'size'; desc: boolean }>({ by: 'name', desc: false });
  const list = useQuery({ queryKey: ['dropbox-list', path], queryFn: () => api.box.importer.list(path) });
  useEffect(() => setFind(''), [path]);

  const start = useMutation({
    mutationFn: () => api.box.importer.start([...picked.keys()]),
    onSuccess: () => {
      toast('Import started. Counting files first.');
      setPicked(new Map());
      onStarted();
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });

  const toggle = (e: DropboxEntry) =>
    setPicked((m) => {
      const n = new Map(m);
      if (n.has(e.path)) n.delete(e.path);
      else n.set(e.path, e);
      return n;
    });

  const crumbs = path.split('/').filter(Boolean);
  const all = list.data?.entries;
  const entries = useMemo(() => {
    const q = find.trim().toLowerCase();
    const d = DATE_FILTERS[when].days;
    const cut = Date.now() - Math.abs(d) * 86_400_000;
    const sz = SIZE_FILTERS[size];
    const rows = (all ?? []).filter((e) => {
      if (q && !e.name.toLowerCase().includes(q)) return false;
      // A date or size filter is about files: folders have neither, so they step aside while one is on.
      if ((d || size !== 'any') && e.folder) return false;
      if (d) {
        const t = e.modified ? Date.parse(e.modified) : NaN;
        if (Number.isNaN(t) || (d > 0 ? t < cut : t >= cut)) return false;
      }
      if (size !== 'any' && (e.size < sz.min || e.size >= sz.max)) return false;
      return true;
    });
    const dir = sort.desc ? -1 : 1;
    const cmp = (a: DropboxEntry, b: DropboxEntry) => {
      if (sort.by === 'date') return ((a.modified ?? '') < (b.modified ?? '') ? -1 : (a.modified ?? '') > (b.modified ?? '') ? 1 : 0) * dir || a.name.localeCompare(b.name);
      if (sort.by === 'size') return (a.size - b.size) * dir || a.name.localeCompare(b.name);
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) * dir;
    };
    // Folders stay on top (they have no date or size of their own); each group follows the chosen order.
    return [...rows].sort((a, b) => (a.folder === b.folder ? cmp(a, b) : a.folder ? -1 : 1));
  }, [all, find, sort, when, size]);
  const filteredSize = filtering ? entries.reduce((n, e) => n + e.size, 0) : 0;
  const sortBy = (by: 'name' | 'date' | 'size') =>
    setSort((s) => (s.by === by ? { by, desc: !s.desc } : { by, desc: by !== 'name' }));
  const Head = ({ by, label, className }: { by: 'name' | 'date' | 'size'; label: string; className: string }) => (
    <button className={`flex items-center gap-1 hover:text-[var(--color-text,inherit)] ${sort.by === by ? 'font-semibold' : ''} ${className}`} onClick={() => sortBy(by)} title={`Sort by ${label.toLowerCase()}`}>
      {label}
      {sort.by === by && (sort.desc ? <ArrowDown size={11} /> : <ArrowUp size={11} />)}
    </button>
  );
  const allHere = entries.length > 0 && entries.every((e) => picked.has(e.path));
  const knownBytes = [...picked.values()].reduce((a, e) => a + (e.folder ? 0 : e.size), 0);
  const folders = [...picked.values()].filter((e) => e.folder).length;

  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center gap-1 text-xs text-muted flex-wrap">
        {label && label !== 'Dropbox' && <span className="mr-2">{label} ·</span>}
        <button className="hover:underline" onClick={() => setPath('')}>Dropbox</button>
        {crumbs.map((c, i) => (
          <span key={i} className="flex items-center gap-1">
            <ChevronRight size={12} />
            <button className="hover:underline" onClick={() => setPath('/' + crumbs.slice(0, i + 1).join('/'))}>{c}</button>
          </span>
        ))}
      </div>

      <div className="flex items-center gap-2 text-xs flex-wrap">
        <select className="rounded-md border border-line bg-panel px-2 py-1" aria-label="Filter by date" value={when} onChange={(e) => setWhen(e.target.value as DateFilter)}>
          {Object.entries(DATE_FILTERS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
        <select className="rounded-md border border-line bg-panel px-2 py-1" aria-label="Filter by size" value={size} onChange={(e) => setSize(e.target.value as SizeFilter)}>
          {Object.entries(SIZE_FILTERS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
        {filtering && (
          <>
            <span className="text-muted">Files only · {entries.length} match · {fmtBytes(filteredSize)}</span>
            <button className="hover:underline text-muted" onClick={() => { setWhen('any'); setSize('any'); }}>Clear</button>
          </>
        )}
      </div>

      <div className="rounded-lg border border-line max-h-80 overflow-y-auto">
        <div className="flex items-center gap-2 px-3 py-2 border-b border-line text-xs text-muted sticky top-0 bg-panel">
          <input
            type="checkbox"
            aria-label="Select everything here"
            checked={allHere}
            onChange={() =>
              setPicked((m) => {
                const n = new Map(m);
                for (const e of entries) allHere ? n.delete(e.path) : n.set(e.path, e);
                return n;
              })
            }
          />
          {path && (
            <button className="flex items-center gap-1 hover:underline" onClick={() => setPath(path.split('/').slice(0, -1).join('/'))}>
              <ChevronLeft size={12} /> Up
            </button>
          )}
          <label className="flex items-center gap-1 flex-1 min-w-0 rounded-md border border-line px-2 py-0.5 ml-1">
            <Search size={12} className="shrink-0" />
            <input
              className="bg-transparent outline-none flex-1 min-w-0 text-xs"
              placeholder="Search this folder"
              aria-label="Search this folder"
              value={find}
              onChange={(e) => setFind(e.target.value)}
            />
          </label>
          <span className="whitespace-nowrap">{list.isFetching ? 'Loading…' : find || filtering ? `${entries.length} of ${all?.length ?? 0}` : `${entries.length} items`}</span>
        </div>
        <div className="flex items-center gap-2 px-3 py-1 border-b border-line text-[11px] uppercase tracking-wide text-muted sticky top-[37px] bg-panel">
          <span className="w-[13px] shrink-0" />
          <Head by="name" label="Name" className="flex-1 min-w-0 text-left" />
          <Head by="date" label="Date" className="w-24 justify-end shrink-0" />
          <Head by="size" label="Size" className="w-16 justify-end shrink-0" />
        </div>
        {list.isError && <div className="p-3 text-red-500">{(list.error as Error).message}</div>}
        {!list.isPending && entries.length === 0 && !list.isError && <div className="p-3 text-muted">{find || filtering ? 'Nothing in this folder matches.' : 'This folder is empty.'}</div>}
        {entries.map((e) => (
          <div key={e.path} className="flex items-center gap-2 px-3 py-1.5 hover:bg-[var(--hover)]">
            <input type="checkbox" aria-label={`Select ${e.name}`} checked={picked.has(e.path)} onChange={() => toggle(e)} />
            {e.folder ? (
              <button className="flex items-center gap-2 flex-1 min-w-0 text-left" onClick={() => setPath(e.path)} title="Open folder">
                <Folder size={16} className="shrink-0 text-[var(--color-accent)]" />
                <span className="truncate">{e.name}</span>
              </button>
            ) : (
              <label className="flex items-center gap-2 flex-1 min-w-0 cursor-pointer" onClick={() => toggle(e)}>
                <FileIcon size={16} className="shrink-0 text-muted" />
                <span className="truncate">{e.name}</span>
              </label>
            )}
            <span className="w-24 shrink-0 text-right text-xs text-muted tabular-nums">{fmtDate(e.modified)}</span>
            <span className="w-16 shrink-0 text-right text-xs text-muted tabular-nums">{e.folder ? '—' : fmtBytes(e.size)}</span>
          </div>
        ))}
      </div>

      <div className="flex items-center gap-3">
        <span className="text-xs text-muted flex-1">
          {picked.size === 0
            ? 'Tick folders or files. Folders come over with everything inside.'
            : `${picked.size} picked${folders ? ` (${folders} folder${folders > 1 ? 's' : ''})` : ''}${knownBytes ? ` · ${fmtBytes(knownBytes)}+` : ''}. We check your space before copying.`}
        </span>
        <button className="btn btn-primary" disabled={picked.size === 0 || start.isPending} onClick={() => start.mutate()}>
          Start import
        </button>
      </div>
    </section>
  );
}
