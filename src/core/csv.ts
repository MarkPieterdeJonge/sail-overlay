// Boat data per moment of the video, as CSV: for finding moments (highlights) in a video editor, a spreadsheet or with AI.
import { sample, sampleText } from './series.ts';
import type { Channel, Series, TextSeries } from './types.ts';

export interface CsvClip {
  file: string;
  fps: number;
  start: number; // s in the clip
  end: number;
  time0: number; // UTC data time (ms) at the first frame of the clip
  series: (c: Channel) => Series | undefined;
  text: (c: Channel) => TextSeries | undefined;
}

const decimals = (c: Channel) => (c.unit === 'none' ? 6 : c.unit === 'nm' ? 3 : 2);

const cell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** Column names such as "SOG (kn)"; channels with the same name get their Signal K path added. */
function headers(channels: Channel[]): string[] {
  const names = channels.map((c) => (c.unit === 'none' ? c.label : `${c.label} (${c.unit})`));
  return names.map((n, i) => (names.indexOf(n) === names.lastIndexOf(n) ? n : `${n} ${channels[i].path}:${channels[i].field}`));
}

/**
 * One row per `step` seconds of every clip: file, video_time_s and frame (both from the first frame of the original
 * clip), utc, then one column per channel in its display unit. Values are not smoothed; no data = empty.
 * Channels without any data are left out. Returns null when there is no data at all.
 */
export function buildCsv(clips: CsvClip[], channels: Channel[], step: number): { csv: string; rows: number; columns: number } | null {
  const rows: string[][] = [];
  const used = channels.map(() => false);
  for (const clip of clips) {
    const get = channels.map((c) => {
      if (c.kind === 'text') { const s = clip.text(c); return (t: number) => sampleText(s, t) ?? ''; }
      const s = clip.series(c), d = decimals(c);
      return (t: number) => { const v = sample(s, t); return Number.isFinite(v) ? String(Number(v.toFixed(d))) : ''; };
    });
    const n = Math.floor((clip.end - clip.start) / step + 1e-6);
    for (let i = 0; i <= n; i++) {
      const vt = clip.start + i * step; // not summed up, so there is no rounding drift
      const t = clip.time0 + vt * 1000;
      const vals = get.map((g, k) => { const v = g(t); if (v) used[k] = true; return v; });
      rows.push([clip.file, String(Number(vt.toFixed(3))), String(Math.round(vt * clip.fps)), new Date(t).toISOString(), ...vals]);
    }
  }
  if (!used.some(Boolean)) return null;
  const keep = [true, true, true, true, ...used];
  const head = ['file', 'video_time_s', 'frame', 'utc', ...headers(channels)];
  const csv = [head, ...rows].map((r) => r.filter((_, k) => keep[k]).map(cell).join(',')).join('\r\n') + '\r\n';
  return { csv, rows: rows.length, columns: used.filter(Boolean).length };
}
