/** Recording from the device's microphone, for demos. No UI in here. */

/** Best first. iPhones, Macs and current Chrome record AAC; the others are for older browsers. */
const FORMATS: [mime: string, ext: string][] = [
  ['audio/mp4;codecs=mp4a.40.2', 'm4a'],
  ['audio/mp4', 'm4a'],
  ['audio/ogg;codecs=opus', 'ogg'],
  ['audio/webm;codecs=opus', 'weba'], // .webm would be listed as a video
];

export function pickFormat(supported: (mime: string) => boolean): { mime: string; ext: string } | null {
  const f = FORMATS.find(([mime]) => supported(mime));
  return f ? { mime: f[0], ext: f[1] } : null;
}

/** "Demo Dec 22, 9.21 PM": no colon, since some computers don't allow one in a file name. */
export function demoName(d = new Date()): string {
  const day = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const h = d.getHours();
  return `Demo ${day}, ${h % 12 || 12}.${String(d.getMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/** A file name that is safe to store and doesn't replace one already in the folder. */
export function freeName(title: string, ext: string, taken: Iterable<string>): string {
  const stem = title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 120).trim() || 'Demo';
  const have = new Set([...taken].map((n) => n.toLowerCase()));
  for (let i = 1; ; i++) {
    const name = `${stem}${i > 1 ? ` (${i})` : ''}.${ext}`;
    if (!have.has(name.toLowerCase())) return name;
  }
}

export const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

/** What to tell someone when the microphone doesn't open. */
export function micError(e: unknown): string {
  const name = (e as { name?: string })?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'The microphone is blocked. Allow it for this site in your browser’s settings, then try again.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone found on this device.';
  if (name === 'NotReadableError') return 'Another app is using the microphone. Close it and try again.';
  return (e as Error)?.message || 'Couldn’t start recording.';
}

export interface Take {
  blob: Blob;
  ext: string;
  seconds: number;
}

export interface Recording {
  /** Seconds since recording started. */
  elapsed(): number;
  /** 0 to 1, for the meter. */
  level(): number;
  stop(): void;
  /** Resolves when recording ends: by stop(), or by the phone taking the microphone away (a call, for instance). */
  done: Promise<Take>;
}

export async function startRecording(): Promise<Recording> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new Error('This browser can’t record. Try Safari or Chrome.');
  const format = pickFormat((m) => MediaRecorder.isTypeSupported(m));
  if (!format) throw new Error('This browser can’t record. Try Safari or Chrome.');
  // Call-style clean-up (echo, noise, automatic volume) chews up music, so it's all off.
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 } },
  });

  let meter: AudioContext | null = null;
  let lock: WakeLockSentinel | null = null;
  let ended = false;
  const release = () => {
    ended = true;
    stream.getTracks().forEach((t) => t.stop());
    void meter?.close().catch(() => {});
    void lock?.release().catch(() => {});
  };

  try {
    const rec = new MediaRecorder(stream, { mimeType: format.mime, audioBitsPerSecond: 256_000 });
    const chunks: Blob[] = [];
    let started = performance.now();
    let seconds = 0;
    const elapsed = () => (ended ? seconds : (performance.now() - started) / 1000);
    const done = new Promise<Take>((resolve, reject) => {
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      rec.onstop = () => {
        seconds = elapsed();
        release();
        if (!chunks.length) return reject(new Error('Nothing was recorded. Try again.'));
        resolve({ blob: new Blob(chunks, { type: format.mime.split(';')[0] }), ext: format.ext, seconds });
      };
    });
    const stop = () => rec.state !== 'inactive' && rec.stop();
    stream.getAudioTracks().forEach((t) => t.addEventListener('ended', stop));

    // The meter is a nicety: recording goes on without it.
    let analyser: AnalyserNode | null = null;
    try {
      meter = new AudioContext();
      analyser = meter.createAnalyser();
      analyser.fftSize = 1024;
      meter.createMediaStreamSource(stream).connect(analyser);
      void meter.resume();
    } catch {
      analyser = null;
    }
    const buf = new Float32Array(1024);
    const level = () => {
      if (!analyser || ended) return 0;
      analyser.getFloatTimeDomainData(buf);
      const peak = buf.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
      return peak ? Math.max(0, Math.min(1, 1 + (20 * Math.log10(peak)) / 60)) : 0; // -60 dB to 0 dB
    };

    rec.start(1000); // hand over sound every second, so an interruption loses almost nothing
    started = performance.now();
    // Keep the screen on: a phone that locks stops the recording
    void navigator.wakeLock?.request('screen').then((l) => (ended ? void l.release() : (lock = l)), () => {});
    return { elapsed, level, stop, done };
  } catch (e) {
    release();
    throw e;
  }
}
