import { Pause, Play, RotateCcw, RotateCw, Square } from 'lucide-react';

/** Back 15 s · Play/Pause · Stop · Forward 15 s. Icons only; the labels are for screen readers and tooltips. */
export function Transport({ playing, onToggle, onStop, onSkip, className = '' }: {
  playing: boolean;
  onToggle: () => void;
  onStop: () => void;
  onSkip: (seconds: number) => void;
  className?: string;
}) {
  const icon = 'btn btn-icon hover:!bg-white/10';
  return (
    <div className={`flex items-center justify-center gap-3 ${className}`} data-keys>
      <button className={icon} aria-label="Back 15 seconds" title="Back 15 seconds" onClick={() => onSkip(-15)}><RotateCcw size={20} /></button>
      <button className="rounded-full bg-white text-black p-3 hover:scale-105 transition" aria-label={playing ? 'Pause' : 'Play'} title={playing ? 'Pause' : 'Play'} onClick={onToggle}>
        {playing ? <Pause size={22} /> : <Play size={22} />}
      </button>
      <button className={icon} aria-label="Stop" title="Stop (back to the start)" onClick={onStop}><Square size={18} /></button>
      <button className={icon} aria-label="Forward 15 seconds" title="Forward 15 seconds" onClick={() => onSkip(15)}><RotateCw size={20} /></button>
    </div>
  );
}

/** Same controls for a plain media element. */
export const mediaControls = (el: HTMLMediaElement | null) => ({
  toggle: () => { if (!el) return; if (el.paused) void el.play().catch(() => {}); else el.pause(); },
  stop: () => { if (!el) return; el.pause(); el.currentTime = 0; },
  skip: (s: number) => { if (!el) return; el.currentTime = Math.max(0, Math.min((el.duration || Infinity) - 0.1, el.currentTime + s)); },
});
