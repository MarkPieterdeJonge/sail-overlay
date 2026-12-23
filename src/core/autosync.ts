// Auto-sync: finds the time offset between a clip and the boat data by matching the camera's own motion
// (roll / pitch from the DJI attitude stream) with the logged Signal K attitude. The camera is fixed to the
// boat, so its tilt follows the boat's heel and pitch (mixed, depending on how it is mounted); the lag with the best
// correlation is the clock error.
import { sample } from './series.ts';
import type { Series } from './types.ts';

/** Camera tilt at ~10 Hz: t in video seconds, angles in degrees. */
export interface CameraMotion { t: number[]; roll: number[]; pitch: number[] }
export type Axis = 'roll' | 'pitch';

export interface LagMatch {
  lag: number; // s to add to the day offset
  r: number; // match at that lag: 0..1, the best correlation of any mix of camera roll / pitch with boat roll / pitch
  second: number; // best |r| clearly away from the peak: a high value means the match is ambiguous
  overlap: number; // fraction of the clip that had data to compare
}
export interface SyncMatch extends LagMatch {
  confidence: 'good' | 'weak' | 'none';
}

const CAM_HZ = 10; // camera signal grid
const DATA_HZ = 50; // data grid; also the lag resolution (20 ms)
const STEP = DATA_HZ / CAM_HZ;
const SIDE_LOBE_S = 10; // peaks closer than this to the best one belong to it (wave periods are a few s)

/** Camera values on an even 10 Hz grid starting at video t = 0 (NaN where there is no sample nearby). */
export function cameraGrid(m: CameraMotion, axis: Axis): Float64Array {
  const t = m.t, v = m[axis];
  if (!t.length) return new Float64Array(0);
  const n = Math.floor(t[t.length - 1] * CAM_HZ) + 1;
  const out = new Float64Array(n).fill(NaN);
  let j = 0;
  for (let i = 0; i < n; i++) {
    const ti = i / CAM_HZ;
    while (j < t.length - 1 && t[j + 1] <= ti) j++;
    if (j === t.length - 1 || ti < t[j]) {
      if (Math.abs(ti - t[j]) <= 0.15) out[i] = v[j];
      continue;
    }
    if (t[j + 1] - t[j] > 0.5) continue; // gap in the camera data
    out[i] = v[j] + ((v[j + 1] - v[j]) * (ti - t[j])) / (t[j + 1] - t[j]);
  }
  return out;
}

/** Removes slow changes (moving average over `win` samples, NaN-aware) so the match locks onto wave motion. */
export function highpass(v: Float64Array, win: number): Float64Array {
  const n = v.length;
  const cs = new Float64Array(n + 1), cn = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const ok = Number.isFinite(v[i]);
    cs[i + 1] = cs[i] + (ok ? v[i] : 0);
    cn[i + 1] = cn[i] + (ok ? 1 : 0);
  }
  const h = Math.max(1, Math.floor(win / 2));
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(v[i])) { out[i] = NaN; continue; }
    const a = Math.max(0, i - h), b = Math.min(n, i + h + 1);
    out[i] = v[i] - (cs[b] - cs[a]) / (cn[b] - cn[a]);
  }
  return out;
}

/**
 * Largest correlation between any mix of the x signals and any mix of the y signals (canonical correlation, ≤ 2 each),
 * from sums over n samples. A camera mounted at an angle sees a mix of the boat's roll and pitch, so this is the
 * same whichever way it points. sx/sy: sums; sxx/syy/sxy: sums of products, row-major 2x2.
 */
function canonicalR(n: number, sx: number[], sy: number[], sxx: number[], syy: number[], sxy: number[]): number {
  const cov = (s: number[], a: number[], b: number[]) => [0, 1, 2, 3].map((k) => (s[k] - (a[k >> 1] * b[k & 1]) / n) / n);
  const Cxx = cov(sxx, sx, sx), Cyy = cov(syy, sy, sy), Cxy = cov(sxy, sx, sy);
  const inv = (m: number[]) => {
    // A small ridge keeps a missing or flat axis (zero variance) from blowing up the inverse; it then simply adds nothing.
    const e = (m[0] + m[3]) * 1e-6 + 1e-12;
    const a = m[0] + e, b = m[1], c = m[2], d = m[3] + e, det = a * d - b * c;
    return [d / det, -b / det, -c / det, a / det];
  };
  const mul = (p: number[], q: number[]) => [p[0] * q[0] + p[1] * q[2], p[0] * q[1] + p[1] * q[3], p[2] * q[0] + p[3] * q[2], p[2] * q[1] + p[3] * q[3]];
  const Cyx = [Cxy[0], Cxy[2], Cxy[1], Cxy[3]];
  const M = mul(mul(inv(Cxx), Cxy), mul(inv(Cyy), Cyx));
  const tr = M[0] + M[3], det = M[0] * M[3] - M[1] * M[2];
  const l = tr / 2 + Math.sqrt(Math.max(0, (tr * tr) / 4 - det)); // largest eigenvalue = r²
  return Number.isFinite(l) ? Math.sqrt(Math.min(1, Math.max(0, l))) : NaN;
}

/**
 * Best lag (s) of the boat's attitude against the camera's, searched within ±range s.
 * cams: camera roll / pitch at 10 Hz from video t = 0. data: boat roll / pitch.
 * t0: data time (ms) of video t = 0 with the current offset.
 */
export function matchLag(cams: Float64Array[], data: Series[], t0: number, range: number, highpassS = 30): LagMatch {
  const none: LagMatch = { lag: 0, r: NaN, second: NaN, overlap: 0 };
  const len = cams[0]?.length ?? 0;
  if (len < CAM_HZ * 20 || !data.length || data.every((s) => !s.t.length)) return none;
  const pad = Math.ceil(range) + 2; // s of data before video t = 0 at the most negative lag
  const A = t0 - pad * 1000;
  const nD = Math.ceil((2 * pad + len / CAM_HZ) * DATA_HZ) + 1;
  const ys = data.slice(0, 2).map((s) => {
    const d = new Float64Array(nD);
    for (let k = 0; k < nD; k++) d[k] = sample(s, A + (k * 1000) / DATA_HZ, 5000);
    return highpassS > 0 ? highpass(d, highpassS * DATA_HZ) : d;
  });
  const xs = cams.slice(0, 2).map((x) => (highpassS > 0 ? highpass(x, highpassS * CAM_HZ) : x));
  // Pad to two signals each with zeros (no variance: they add nothing to the match).
  const zx = new Float64Array(len), zy = new Float64Array(nD);
  const [x1, x2 = zx] = xs, [y1, y2 = zy] = ys;
  const base0 = pad * DATA_HZ; // data index of video t = 0 at lag 0
  const minN = Math.max(100, len * 0.3);

  const corr = (m: number): [number, number] => {
    let n = 0;
    const sx = [0, 0], sy = [0, 0], sxx = [0, 0, 0, 0], syy = [0, 0, 0, 0], sxy = [0, 0, 0, 0];
    for (let i = 0, j = base0 + m; i < len; i++, j += STEP) {
      if (j < 0 || j >= nD) continue;
      const a = x1[i], b = x2[i], c = y1[j], d = y2[j];
      if (a !== a || b !== b || c !== c || d !== d) continue; // NaN
      n++;
      sx[0] += a; sx[1] += b; sy[0] += c; sy[1] += d;
      sxx[0] += a * a; sxx[1] += a * b; sxx[3] += b * b;
      syy[0] += c * c; syy[1] += c * d; syy[3] += d * d;
      sxy[0] += a * c; sxy[1] += a * d; sxy[2] += b * c; sxy[3] += b * d;
    }
    if (n < minN) return [NaN, n];
    sxx[2] = sxx[1]; syy[2] = syy[1];
    return [canonicalR(n, sx, sy, sxx, syy, sxy), n];
  };

  // Coarse scan over the whole range, then a 20 ms fine scan around the best coarse lag.
  const mMax = Math.round(range * DATA_HZ);
  const cstep = Math.max(STEP, Math.min(25, Math.round(range / 75)));
  const coarse: [number, number][] = [];
  let best = NaN, bestR = 0;
  for (let m = -mMax; m <= mMax; m += cstep) {
    const [r] = corr(m);
    coarse.push([m, r]);
    if (r > bestR) { bestR = r; best = m; }
  }
  if (!Number.isFinite(best)) return none;
  let fine = best;
  for (let m = best - cstep; m <= best + cstep; m++) {
    const [r] = corr(m);
    if (r > bestR) { bestR = r; fine = m; }
  }
  let second = 0;
  for (const [m, r] of coarse) if (Math.abs(m - fine) > SIDE_LOBE_S * DATA_HZ && r > second) second = r;
  const [, n] = corr(fine);
  return { lag: fine / DATA_HZ, r: bestR, second, overlap: n / len };
}
export function confidenceOf(m: LagMatch): SyncMatch['confidence'] {
  const r = Math.abs(m.r);
  // Fitting the best mix of two axes lifts the score of unrelated motion too (to ~0.3), so a peak must also
  // stand out from the best one elsewhere to count at all.
  if (!(r >= 0.3) || r - m.second < 0.08) return 'none';
  return r >= 0.5 && r - m.second >= 0.15 && m.overlap >= 0.5 ? 'good' : 'weak';
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;

/**
 * Whole-day result. `total` is each clip's full offset (day offset + fine-tune) found by auto-sync.
 * The median of the good clips becomes the day offset; each good clip keeps the remainder as its fine-tune,
 * the others get none. Returns null when no clip matched well.
 */
export function planDay(clips: { id: string; total: number; good: boolean }[]): { offset: number; trims: Record<string, number>; spread: number } | null {
  const good = clips.filter((c) => c.good).map((c) => c.total).sort((a, b) => a - b);
  if (!good.length) return null;
  const mid = good.length >> 1;
  const offset = round3(good.length % 2 ? good[mid] : (good[mid - 1] + good[mid]) / 2);
  const trims: Record<string, number> = {};
  for (const c of clips) trims[c.id] = c.good ? round3(c.total - offset) : 0;
  return { offset, trims, spread: good[good.length - 1] - good[0] };
}

/** Matches the camera's roll and pitch together against the boat's roll and pitch, whatever way the camera points. */
export function autoSync(motion: CameraMotion, data: Partial<Record<Axis, Series>>, t0: number, range: number): SyncMatch {
  const series = [data.roll, data.pitch].filter((s): s is Series => !!s);
  const m = matchLag([cameraGrid(motion, 'roll'), cameraGrid(motion, 'pitch')], series, t0, range);
  if (!Number.isFinite(m.r)) return { lag: 0, r: NaN, second: NaN, overlap: 0, confidence: 'none' };
  return { ...m, confidence: confidenceOf(m) };
}