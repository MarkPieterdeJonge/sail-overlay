import type { Clip, DaySync } from './types.ts';

/** Parse a camera timestamp. Times without a zone are read as UTC; the day offset corrects time zones. */
export function parseCameraTime(s: string | null | undefined): number | null {
  if (!s) return null;
  const iso = /[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? s : s + 'Z';
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}

export function cameraStart(clip: Clip, sync: DaySync): number | null {
  const order = [sync.timeSource, 'metadata', 'filename', 'srt'] as const;
  for (const src of order) {
    const t = parseCameraTime(clip.times[src]);
    if (t === null) continue;
    // Only container metadata can mark the end of recording; filename / SRT are start times.
    if (src === 'metadata' && sync.timeRef === 'end') return t - clip.duration * 1000;
    return t;
  }
  return null;
}

/** Day key a clip is grouped under (camera date, before any offset). */
export function dayKey(clip: Clip): string {
  for (const src of ['metadata', 'filename', 'srt'] as const) {
    const t = parseCameraTime(clip.times[src]);
    if (t !== null) return new Date(t).toISOString().slice(0, 10);
  }
  return 'unknown';
}

export const defaultDaySync = (): DaySync => ({ offset: 0, timeSource: 'metadata', timeRef: 'start' });

/** UTC data time (ms) for a position (s) in the clip: camera time + day offset + the clip's fine-tune. */
export function dataTime(clip: Clip, sync: DaySync, videoTime: number): number {
  const start = cameraStart(clip, sync) ?? 0;
  return start + (sync.offset + (clip.syncTrim ?? 0) + videoTime) * 1000;
}

export function fmtOffset(sec: number): string {
  const sign = sec < 0 ? '-' : '+';
  let a = Math.round(Math.abs(sec) * 1000) / 1000; // round first so 59.9996 shows as 00:01:00.000, not 00:00:60.000
  const h = Math.floor(a / 3600); a -= h * 3600;
  const m = Math.floor(a / 60); a -= m * 60;
  return `${sign}${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${a.toFixed(3).padStart(6, '0')}`;
}

export function fmtUtc(ms: number, withDate = false, ms3 = false): string {
  if (!Number.isFinite(ms)) return '--:--:--';
  const iso = new Date(ms).toISOString();
  const time = iso.slice(11, ms3 ? 23 : 19);
  return withDate ? `${iso.slice(0, 10)} ${time}` : time;
}

export function fmtDuration(s: number): string {
  const tenths = Math.round(Math.max(0, s) * 10); // round first so 59.96 s shows as 1:00.0, not 0:60.0
  const m = Math.floor(tenths / 600);
  return `${m}:${((tenths - m * 600) / 10).toFixed(1).padStart(4, '0')}`;
}
