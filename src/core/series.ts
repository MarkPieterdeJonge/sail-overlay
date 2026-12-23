import type { ChannelKind, Series, TextSeries, Unit } from './types.ts';

// Signal K stores SI units (m/s, rad, K, ratio). Convert to display units.
export function convert(v: number, unit: Unit): number {
  switch (unit) {
    case 'kn': return v * 1.9438444924;
    case 'kmh': return v * 3.6;
    case 'deg': return (v * 180) / Math.PI;
    case 'degC': return v - 273.15;
    case 'pct': return v * 100;
    case 'ft': return v * 3.280839895;
    case 'nm': return v / 1852;
    default: return v;
  }
}

export const wrap180 = (a: number) => ((((a + 180) % 360) + 360) % 360) - 180;
export const wrap360 = (a: number) => ((a % 360) + 360) % 360;

export function normalize(v: number, kind: ChannelKind): number {
  if (kind === 'angle') return wrap180(v);
  if (kind === 'bearing') return wrap360(v);
  return v;
}

export function makeSeries(t: number[], v: number[], unit: Unit, kind: ChannelKind): Series {
  // Sort by time (multiple writers can interleave) and drop duplicates.
  const idx = t.map((_, i) => i).sort((a, b) => t[a] - t[b]);
  const tt: number[] = [];
  const vv: number[] = [];
  for (const i of idx) {
    if (tt.length && t[i] === tt[tt.length - 1]) continue;
    const c = convert(v[i], unit);
    if (!Number.isFinite(c)) continue;
    tt.push(t[i]);
    vv.push(kind === 'linear' ? c : normalize(c, kind));
  }
  return { t: Float64Array.from(tt), v: Float64Array.from(vv), kind };
}

/** Index of the last sample with t <= time, or -1. */
export function bisect(t: Float64Array, time: number): number {
  let lo = 0, hi = t.length - 1;
  if (hi < 0 || time < t[0]) return -1;
  if (time >= t[hi]) return hi;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (t[mid] <= time) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Value at time (ms), linear interpolation; angles take the short way round. NaN inside gaps > maxGap ms. */
export function sample(s: Series | undefined, time: number, maxGap = 5000): number {
  if (!s || s.t.length === 0) return NaN;
  const i = bisect(s.t, time);
  if (i < 0) return time >= s.t[0] - maxGap / 2 ? s.v[0] : NaN;
  if (i === s.t.length - 1) return time - s.t[i] <= maxGap / 2 ? s.v[i] : NaN;
  const t0 = s.t[i], t1 = s.t[i + 1];
  if (t1 - t0 > maxGap) {
    // Hold the last value a little, then show "no data".
    return time - t0 <= maxGap / 2 ? s.v[i] : NaN;
  }
  if (s.step) return s.v[i]; // no interpolation: hold each logged value until the next one
  const f = (time - t0) / (t1 - t0);
  const v0 = s.v[i], v1 = s.v[i + 1];
  if (s.kind === 'linear') return v0 + (v1 - v0) * f;
  const d = wrap180(v1 - v0);
  return normalize(v0 + d * f, s.kind);
}

/**
 * Trailing moving average over `window` seconds. Deterministic (does not depend on playback order),
 * so preview and export always match. Angles are averaged as unit vectors.
 */
export function smooth(s: Series, window: number): Series {
  if (window <= 0 || s.t.length < 2) return s;
  const w = window * 1000;
  const n = s.t.length;
  const out = new Float64Array(n);
  if (s.kind === 'linear') {
    let sum = 0, j = 0;
    for (let i = 0; i < n; i++) {
      sum += s.v[i];
      while (s.t[j] < s.t[i] - w) sum -= s.v[j++];
      out[i] = sum / (i - j + 1);
    }
  } else {
    let sx = 0, sy = 0, j = 0;
    const r = Math.PI / 180;
    for (let i = 0; i < n; i++) {
      sx += Math.cos(s.v[i] * r); sy += Math.sin(s.v[i] * r);
      while (s.t[j] < s.t[i] - w) { sx -= Math.cos(s.v[j] * r); sy -= Math.sin(s.v[j] * r); j++; }
      out[i] = normalize(Math.atan2(sy, sx) / r, s.kind);
    }
  }
  return { t: s.t, v: out, kind: s.kind };
}

/** Evenly spaced samples between a and b (ms). Angles are unwrapped so the line doesn't jump at ±180/0-360. */
export function sampleRange(s: Series | undefined, a: number, b: number, n: number, maxGap = 5000): Float64Array {
  const out = new Float64Array(n);
  let prev = NaN;
  for (let i = 0; i < n; i++) {
    let v = sample(s, a + ((b - a) * i) / (n - 1), maxGap);
    if (s && s.kind !== 'linear' && Number.isFinite(v) && Number.isFinite(prev)) v = prev + wrap180(v - prev);
    out[i] = v;
    if (Number.isFinite(v)) prev = v;
  }
  return out;
}

/** Text values (e.g. autopilot state), sorted; repeats of the same value are kept so gaps can be detected. */
export function makeTextSeries(t: number[], v: unknown[]): TextSeries {
  const idx = t.map((_, i) => i).sort((a, b) => t[a] - t[b]);
  const tt: number[] = [];
  const ss: string[] = [];
  for (const i of idx) {
    const s = v[i];
    if (typeof s !== 'string' || !s) continue;
    if (tt.length && t[i] === tt[tt.length - 1]) { ss[ss.length - 1] = s; continue; }
    tt.push(t[i]);
    ss.push(s);
  }
  return { t: Float64Array.from(tt), s: ss };
}

/** Last text value at or before `time`, or null if there is none within `maxHold` ms. */
export function sampleText(s: TextSeries | undefined, time: number, maxHold = 10000): string | null {
  if (!s || !s.t.length) return null;
  const i = bisect(s.t, time);
  if (i < 0 || time - s.t[i] > maxHold) return null;
  return s.s[i];
}

/** Pick the source with the most points unless one is requested. */
export function pickSource(bySource: Record<string, { t: number[]; v: unknown[] }>, wanted: string | null): string | null {
  if (wanted && bySource[wanted]) return wanted;
  let best: string | null = null, n = -1;
  for (const [k, d] of Object.entries(bySource)) if (d.t.length > n) { best = k; n = d.t.length; }
  return best;
}
