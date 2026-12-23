// Canvas renderer for all widgets. Used for the live preview and, frame by frame, for export,
// so what you see in the editor is exactly what ends up in the video.
import { sample, sampleRange, sampleText, wrap360 } from './series.ts';
import type {
  AutopilotWidget, BandWidget, BarWidget, ClockWidget, CompassWidget, GraphWidget, MapWidget, Series, SparkOpts,
  TextSeries, TextWidget, Theme, ValueWidget, Widget, WindWidget,
} from './types.ts';

export type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface RenderCtx {
  W: number;
  H: number;
  time: number; // UTC data time in ms
  range: [number, number]; // data time span of the clip (map widget)
  theme: Theme;
  series: (channelId: string, smoothing: number, step?: boolean) => Series | undefined;
  text: (channelId: string) => TextSeries | undefined;
}

interface Box { x: number; y: number; w: number; h: number; k: number }

export function renderOverlay(ctx: Ctx, widgets: Widget[], baseRc: RenderCtx) {
  let rc = baseRc;
  ctx.save();
  ctx.clearRect(0, 0, rc.W, rc.H);
  const k = rc.H / 1080;
  const stepRc: RenderCtx = { ...baseRc, series: (id, sm) => baseRc.series(id, sm, true) };
  for (const w of widgets) {
    if (!w.visible) continue;
    const b: Box = { x: w.x * rc.W, y: w.y * rc.H, w: w.w * rc.W, h: w.h * rc.H, k };
    ctx.save();
    try {
      // The map keeps interpolating: its track and boat position need it.
      if (w.interpolate === false && w.type !== 'map') rc = stepRc; else rc = baseRc;
      switch (w.type) {
        case 'value': drawValue(ctx, w, b, rc); break;
        case 'bar': drawBar(ctx, w, b, rc); break;
        case 'graph': drawGraph(ctx, w, b, rc); break;
        case 'compass': drawCompass(ctx, w, b, rc); break;
        case 'wind': drawWind(ctx, w, b, rc); break;
        case 'clock': drawClock(ctx, w, b, rc); break;
        case 'text': drawText(ctx, w, b, rc); break;
        case 'band': drawBand(ctx, w, b); break;
        case 'map': drawMap(ctx, w, b, rc); break;
        case 'autopilot': drawAutopilot(ctx, w, b, rc); break;
      }
    } catch (err) {
      console.error('widget render failed', w, err);
    }
    ctx.restore();
  }
  ctx.restore();
}

// ---------- helpers ----------
const font = (t: Theme, weight: number, px: number) => `${weight} ${px}px ${t.font}`;

function shadow(ctx: Ctx, t: Theme, k: number, on = true) {
  if (on && t.shadow > 0) {
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = t.shadow * k;
    ctx.shadowOffsetY = 1 * k;
  } else {
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
  }
}

/** Draws text with fixed-width digits so numbers don't wobble as they change. Returns width. */
function fixedText(ctx: Ctx, s: string, x: number, y: number, align: 'left' | 'center' | 'right' = 'left', draw = true): number {
  const dw = ctx.measureText('0').width;
  const widths = [...s].map((ch) => (ch >= '0' && ch <= '9' ? dw : ctx.measureText(ch).width));
  const total = widths.reduce((a, b) => a + b, 0);
  if (!draw) return total;
  let cx = align === 'left' ? x : align === 'center' ? x - total / 2 : x - total;
  const prevAlign = ctx.textAlign;
  ctx.textAlign = 'left';
  [...s].forEach((ch, i) => {
    if (ch >= '0' && ch <= '9') ctx.fillText(ch, cx + (dw - ctx.measureText(ch).width) / 2, y);
    else ctx.fillText(ch, cx, y);
    cx += widths[i];
  });
  ctx.textAlign = prevAlign;
  return total;
}

function fmt(v: number, decimals: number, suffix: string, absolute = false): string {
  if (!Number.isFinite(v)) return '--' + suffix;
  const x = absolute ? Math.abs(v) : v;
  let s = x.toFixed(decimals);
  if (/^-0(\.0+)?$/.test(s)) s = s.slice(1);
  return s + suffix;
}

function quantize(time: number, hz: number) {
  if (!hz || hz <= 0) return time;
  const step = 1000 / hz;
  return Math.floor(time / step) * step;
}

function roundRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function withAlpha(color: string, a: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(color);
  if (!m) return color;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

function background(ctx: Ctx, b: Box, color: string) {
  if (!color || color === 'transparent') return;
  ctx.fillStyle = color;
  roundRect(ctx, b.x, b.y, b.w, b.h, 10 * b.k);
  ctx.fill();
}

/**
 * Samples [a, b] in n points and returns a y-range that doesn't jump: the min / max of the shown window, averaged
 * over window positions from half a window earlier to half a window later (weighted towards now). The plain
 * min / max jumps every time a peak enters or leaves the window; this one glides. Needs no state, so the
 * preview and every exported frame agree.
 */
export function steadyRange(s: Series | undefined, a: number, b: number, n: number, shifts = 60) {
  const vals = sampleRange(s, a, b, n);
  const span = b - a, dt = span / (n - 1);
  // Extremes are read from a grid fixed in time (not one that slides with every frame), so they only change
  // when a point enters or leaves a window, not because the samples land slightly differently each frame.
  const g0 = Math.floor((a - span / 2) / dt) * dt;
  const m = Math.ceil((b + span / 2 - g0) / dt) + 1;
  const ext = sampleRange(s, g0, g0 + (m - 1) * dt, m);
  let sw = 0, sl = 0, sh = 0;
  for (let q = 0; q <= shifts; q++) {
    const off = (q / shifts - 0.5) * span; // window shifted by -span/2 … +span/2
    const i0 = Math.ceil((a + off - g0) / dt), i1 = Math.min(m - 1, Math.floor((b + off - g0) / dt));
    let mn = Infinity, mx = -Infinity;
    for (let i = Math.max(0, i0); i <= i1; i++) { const v = ext[i]; if (v === v) { if (v < mn) mn = v; if (v > mx) mx = v; } }
    if (mn === Infinity) continue;
    const w = 1 - Math.abs(q / shifts - 0.5) * 2 + 1 / shifts; // the window at "now" counts most, the far ends least
    sl += w * mn; sh += w * mx; sw += w;
  }
  let lo = sw ? sl / sw : Infinity, hi = sw ? sh / sw : -Infinity;
  // Angles: both grids are unwrapped on their own, so bring the range to the same turn as the plotted line.
  if (s && s.kind !== 'linear' && sw) {
    let c = NaN;
    for (const v of vals) if (v === v) { c = v; break; }
    if (c === c) { const k = Math.round((c - (lo + hi) / 2) / 360) * 360; lo += k; hi += k; }
  }
  return { vals, lo, hi };
}

/** Line chart of a series around `time`. Returns the y-range used. */
function drawSpark(ctx: Ctx, s: Series | undefined, time: number, x: number, y: number, w: number, h: number, o: SparkOpts, k: number, t: Theme) {
  const n = Math.max(2, Math.min(600, Math.floor(w / (2 * k))));
  const a = time - o.past * 1000;
  const bT = time + o.future * 1000;
  // Fixed: the set limits. Auto / symmetric: limits from the data, steadied over the window (see steadyRange).
  let vals: Float64Array, lo: number, hi: number;
  if (o.range === 'fixed') { vals = sampleRange(s, a, bT, n); lo = o.min; hi = o.max; }
  else ({ vals, lo, hi } = steadyRange(s, a, bT, n));
  if (o.range === 'symmetric') { const m = Math.max(Math.abs(lo), Math.abs(hi), 1e-6); lo = -m; hi = m; }
  if (!Number.isFinite(lo)) return null;
  if (hi - lo < 1e-6) { lo -= 0.5; hi += 0.5; }
  const fixed = o.range === 'fixed';
  const pad = (hi - lo) * (fixed ? 0.08 : 0.12);
  const lo0 = lo, hi0 = hi;
  lo -= pad; hi += pad;
  // With a steadied range a peak can briefly go past it: bend it softly into the margin (so it stays visible)
  // instead of cutting it flat at the edge. Fixed limits still cut off.
  const soft = (v: number) => (v > hi0 ? hi0 + pad * Math.tanh((v - hi0) / pad) : v < lo0 ? lo0 - pad * Math.tanh((lo0 - v) / pad) : v);
  const X = (i: number) => x + (w * i) / (n - 1);
  const Y = (v: number) => y + h - ((Math.min(hi, Math.max(lo, fixed ? v : soft(v))) - lo) / (hi - lo)) * h;

  if (o.fill) {
    const g = ctx.createLinearGradient(0, y, 0, y + h);
    g.addColorStop(0, withAlpha(o.color, 0.35));
    g.addColorStop(1, withAlpha(o.color, 0));
    ctx.fillStyle = g;
    let open = false, startX = 0, lastX = 0;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const v = vals[i];
      if (!Number.isFinite(v)) {
        if (open) { ctx.lineTo(lastX, y + h); ctx.lineTo(startX, y + h); ctx.closePath(); open = false; }
        continue;
      }
      if (!open) { ctx.moveTo(X(i), Y(v)); startX = X(i); open = true; } else ctx.lineTo(X(i), Y(v));
      lastX = X(i);
    }
    if (open) { ctx.lineTo(lastX, y + h); ctx.lineTo(startX, y + h); ctx.closePath(); }
    ctx.fill();
  }

  shadow(ctx, t, k);
  ctx.strokeStyle = o.color;
  ctx.lineWidth = o.width * k;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  let pen = false;
  for (let i = 0; i < n; i++) {
    const v = vals[i];
    if (!Number.isFinite(v)) { pen = false; continue; }
    if (pen) ctx.lineTo(X(i), Y(v)); else { ctx.moveTo(X(i), Y(v)); pen = true; }
  }
  ctx.stroke();

  if (o.nowMarker) {
    const nowX = x + (w * o.past) / Math.max(1e-6, o.past + o.future);
    const vi = Math.round(((nowX - x) / w) * (n - 1));
    const v = vals[Math.min(n - 1, Math.max(0, vi))];
    if (o.future > 0) {
      ctx.strokeStyle = 'rgba(255,255,255,0.45)';
      ctx.lineWidth = 1 * k;
      ctx.beginPath(); ctx.moveTo(nowX, y); ctx.lineTo(nowX, y + h); ctx.stroke();
    }
    if (Number.isFinite(v)) {
      ctx.fillStyle = '#ffffff';
      ctx.beginPath(); ctx.arc(nowX, Y(v), Math.max(2, o.width * 1.6) * k, 0, Math.PI * 2); ctx.fill();
    }
  }
  shadow(ctx, t, k, false);
  return { lo, hi };
}

// ---------- widgets ----------
function drawValue(ctx: Ctx, w: ValueWidget, b: Box, rc: RenderCtx) {
  const t = rc.theme, k = b.k;
  const s = rc.series(w.channel, w.smoothing);
  const v = sample(s, quantize(rc.time, w.updateHz));
  const sparkH = w.spark.enabled ? b.h * w.spark.height : 0;
  const fs = w.fontSize * k;
  const numH = b.h - sparkH;
  const baseline = b.y + numH / 2 + fs * 0.36;

  shadow(ctx, t, k);
  ctx.textBaseline = 'alphabetic';
  let x = b.x;
  if (w.label) {
    ctx.font = font(t, 500, Math.max(9, fs * 0.2));
    ctx.fillStyle = t.labelColor;
    ctx.fillText(w.label, x, baseline);
    x += ctx.measureText(w.label).width + fs * 0.15;
  }
  ctx.font = font(t, 600, fs);
  ctx.fillStyle = t.textColor;
  fixedText(ctx, fmt(v, w.decimals, w.suffix, w.absolute), x, baseline);
  shadow(ctx, t, k, false);

  if (w.spark.enabled) drawSpark(ctx, s, rc.time, b.x, b.y + numH, b.w, sparkH * 0.9, w.spark, k, t);
}

function drawBar(ctx: Ctx, w: BarWidget, b: Box, rc: RenderCtx) {
  const t = rc.theme, k = b.k;
  const raw = sample(rc.series(w.channel, w.smoothing), rc.time);
  const v = w.invert ? -raw : raw;
  const labelFs = Math.max(9, b.h * 0.13);
  const trackH = Math.max(4 * k, b.h * 0.1);
  const cy = b.y + b.h * 0.42;
  const cx = b.x + b.w / 2;
  const pos = (val: number) => b.x + ((Math.min(w.max, Math.max(w.min, val)) - w.min) / (w.max - w.min)) * b.w;
  const zero = pos(Math.min(w.max, Math.max(w.min, 0)));

  shadow(ctx, t, k);
  ctx.font = font(t, 500, labelFs);
  ctx.fillStyle = t.labelColor;
  ctx.textBaseline = 'alphabetic';
  if (w.label) ctx.fillText(w.label, b.x, cy - trackH * 1.6);
  shadow(ctx, t, k, false);

  ctx.fillStyle = 'rgba(70,70,74,0.85)';
  roundRect(ctx, b.x, cy - trackH / 2, b.w, trackH, trackH / 2);
  ctx.fill();
  if (Number.isFinite(v)) {
    const p = pos(v);
    ctx.fillStyle = v < 0 ? w.negColor : w.posColor;
    roundRect(ctx, Math.min(p, zero), cy - trackH / 2, Math.abs(p - zero), trackH, trackH / 2);
    ctx.fill();
    shadow(ctx, t, k);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(p, cy, trackH * 1.1, 0, Math.PI * 2); ctx.fill();
    shadow(ctx, t, k, false);
  }
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2 * k;
  ctx.beginPath(); ctx.moveTo(zero, cy - trackH * 1.8); ctx.lineTo(zero, cy + trackH * 1.8); ctx.stroke();

  const by = cy + trackH * 2.8 + labelFs * 0.5;
  ctx.font = font(t, 700, labelFs * 0.8);
  ctx.fillStyle = w.negColor; ctx.textAlign = 'left'; ctx.fillText(w.negLabel, b.x + 4 * k, by);
  ctx.fillStyle = w.posColor; ctx.textAlign = 'right'; ctx.fillText(w.posLabel, b.x + b.w - 4 * k, by);
  shadow(ctx, t, k);
  ctx.font = font(t, 600, labelFs * 1.25);
  ctx.fillStyle = t.textColor;
  fixedText(ctx, fmt(raw, w.decimals, w.suffix), cx, by + labelFs * 0.9, 'center');
  shadow(ctx, t, k, false);
}

function drawGraph(ctx: Ctx, w: GraphWidget, b: Box, rc: RenderCtx) {
  const t = rc.theme, k = b.k;
  background(ctx, b, w.background);
  const s = rc.series(w.channel, w.smoothing);
  const pad = 12 * k;
  const head = Math.max(12 * k, b.h * 0.16);
  shadow(ctx, t, k);
  ctx.font = font(t, 600, head * 0.75);
  ctx.fillStyle = t.labelColor;
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(w.label, b.x + pad, b.y + pad + head * 0.75);
  if (w.showValue) {
    ctx.fillStyle = t.textColor;
    fixedText(ctx, fmt(sample(s, rc.time), w.decimals, w.suffix), b.x + b.w - pad, b.y + pad + head * 0.75, 'right');
  }
  shadow(ctx, t, k, false);
  const px = b.x + pad + head * 1.6, py = b.y + pad * 1.5 + head, pw = b.w - pad * 2 - head * 1.6, ph = b.h - pad * 2.5 - head;
  if (w.grid) {
    ctx.strokeStyle = 'rgba(255,255,255,0.15)';
    ctx.lineWidth = 1 * k;
    for (let i = 0; i <= 4; i++) {
      const gy = py + (ph * i) / 4;
      ctx.beginPath(); ctx.moveTo(px, gy); ctx.lineTo(px + pw, gy); ctx.stroke();
    }
  }
  const r = drawSpark(ctx, s, rc.time, px, py, pw, ph, w.spark, k, t);
  if (r && w.grid) {
    ctx.font = font(t, 400, head * 0.55);
    ctx.fillStyle = t.labelColor;
    ctx.textAlign = 'right';
    const d = Math.abs(r.hi - r.lo) < 10 ? 1 : 0;
    ctx.fillText(r.hi.toFixed(d), px - 6 * k, py + head * 0.4);
    ctx.fillText(r.lo.toFixed(d), px - 6 * k, py + ph);
  }
}

const CARD = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
function drawCompass(ctx: Ctx, w: CompassWidget, b: Box, rc: RenderCtx) {
  const t = rc.theme, k = b.k;
  background(ctx, b, w.background);
  const hdg = sample(rc.series(w.channel, w.smoothing), rc.time);
  const cx = b.x + b.w / 2;
  const pxPerDeg = b.w / w.span;
  const tickTop = b.y + b.h * 0.42;
  ctx.save();
  ctx.beginPath(); ctx.rect(b.x, b.y, b.w, b.h); ctx.clip();
  if (Number.isFinite(hdg)) {
    ctx.strokeStyle = t.labelColor;
    ctx.fillStyle = t.textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    const from = Math.floor((hdg - w.span / 2) / 5) * 5;
    for (let d = from; d <= hdg + w.span / 2 + 5; d += 5) {
      const x = cx + (d - hdg) * pxPerDeg;
      const dd = wrap360(d);
      const major = dd % 30 === 0, mid = dd % 10 === 0;
      const len = major ? b.h * 0.3 : mid ? b.h * 0.2 : b.h * 0.12;
      ctx.lineWidth = (major ? 2 : 1) * k;
      ctx.beginPath(); ctx.moveTo(x, b.y + b.h - len); ctx.lineTo(x, b.y + b.h); ctx.stroke();
      if (major) {
        const lab = dd % 45 === 0 ? CARD[dd / 45] : String(dd);
        ctx.font = font(t, dd % 90 === 0 ? 700 : 500, b.h * 0.22);
        ctx.fillText(lab, x, b.y + b.h - len - 4 * k);
      }
    }
  }
  ctx.restore();
  // centre marker + value
  ctx.fillStyle = t.accent;
  ctx.beginPath();
  ctx.moveTo(cx - 7 * k, b.y + b.h); ctx.lineTo(cx + 7 * k, b.y + b.h); ctx.lineTo(cx, b.y + b.h - 12 * k); ctx.closePath(); ctx.fill();
  shadow(ctx, t, k);
  ctx.font = font(t, 700, b.h * 0.3);
  ctx.fillStyle = t.textColor;
  fixedText(ctx, Number.isFinite(hdg) ? String(Math.round(wrap360(hdg)) % 360).padStart(3, '0') + '°' : '---°', cx, tickTop - b.h * 0.05, 'center');
  shadow(ctx, t, k, false);
}

function arrow(ctx: Ctx, cx: number, cy: number, r: number, angDeg: number, color: string, size: number, inward: boolean) {
  const a = ((angDeg - 90) * Math.PI) / 180;
  const ox = cx + Math.cos(a) * r, oy = cy + Math.sin(a) * r;
  const ix = cx + Math.cos(a) * (r * 0.55), iy = cy + Math.sin(a) * (r * 0.55);
  ctx.strokeStyle = color; ctx.fillStyle = color;
  ctx.lineWidth = size * 0.35; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(ox, oy); ctx.lineTo(ix, iy); ctx.stroke();
  const [tx, ty] = inward ? [ix, iy] : [ox, oy];
  const dir = inward ? a + Math.PI : a;
  ctx.beginPath();
  ctx.moveTo(tx + Math.cos(dir) * -size * 0.2, ty + Math.sin(dir) * -size * 0.2);
  ctx.lineTo(tx - Math.cos(dir - 0.5) * size, ty - Math.sin(dir - 0.5) * size);
  ctx.lineTo(tx - Math.cos(dir + 0.5) * size, ty - Math.sin(dir + 0.5) * size);
  ctx.closePath(); ctx.fill();
}

function drawWind(ctx: Ctx, w: WindWidget, b: Box, rc: RenderCtx) {
  const t = rc.theme, k = b.k;
  background(ctx, b, w.background);
  const size = Math.min(b.w, b.h);
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2, r = size * 0.4;
  ctx.lineWidth = 2 * k;
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
  // close-hauled sectors
  ctx.lineWidth = 5 * k;
  ctx.strokeStyle = 'rgba(230,70,60,0.8)';
  ctx.beginPath(); ctx.arc(cx, cy, r, ((-60 - 90) * Math.PI) / 180, ((-20 - 90) * Math.PI) / 180); ctx.stroke();
  ctx.strokeStyle = 'rgba(70,200,110,0.8)';
  ctx.beginPath(); ctx.arc(cx, cy, r, ((20 - 90) * Math.PI) / 180, ((60 - 90) * Math.PI) / 180); ctx.stroke();
  ctx.strokeStyle = 'rgba(255,255,255,0.5)';
  ctx.lineWidth = 1.5 * k;
  for (let d = 0; d < 360; d += 30) {
    const a = ((d - 90) * Math.PI) / 180;
    ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * r * 0.92, cy + Math.sin(a) * r * 0.92); ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r); ctx.stroke();
  }
  // boat
  const bl = r * 0.5;
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.beginPath();
  ctx.moveTo(cx, cy - bl);
  ctx.bezierCurveTo(cx + bl * 0.42, cy - bl * 0.35, cx + bl * 0.36, cy + bl * 0.6, cx + bl * 0.26, cy + bl * 0.75);
  ctx.lineTo(cx - bl * 0.26, cy + bl * 0.75);
  ctx.bezierCurveTo(cx - bl * 0.36, cy + bl * 0.6, cx - bl * 0.42, cy - bl * 0.35, cx, cy - bl);
  ctx.fill();

  shadow(ctx, t, k);
  const twa = w.twaChannel ? sample(rc.series(w.twaChannel, w.smoothing), rc.time) : NaN;
  if (Number.isFinite(twa)) arrow(ctx, cx, cy, r * 1.08, twa, w.twaColor, 14 * k, true);
  const awa = sample(rc.series(w.awaChannel, w.smoothing), rc.time);
  if (Number.isFinite(awa)) arrow(ctx, cx, cy, r * 1.08, awa, w.awaColor, 16 * k, true);

  const fs = Math.max(10, size * 0.085);
  ctx.textBaseline = 'alphabetic';
  const corner = (label: string, val: string, color: string, x: number, y: number, align: 'left' | 'right') => {
    ctx.textAlign = align;
    ctx.font = font(t, 500, fs * 0.75); ctx.fillStyle = color; ctx.fillText(label, x, y);
    ctx.font = font(t, 600, fs); ctx.fillStyle = t.textColor;
    fixedText(ctx, val, x, y + fs * 1.1, align);
  };
  const pad = 8 * k;
  corner('AWA', fmt(awa, 0, '°', true), w.awaColor, b.x + pad, b.y + pad + fs, 'left');
  if (w.twaChannel) corner('TWA', fmt(twa, 0, '°', true), w.twaColor, b.x + b.w - pad, b.y + pad + fs, 'right');
  if (w.awsChannel) corner('AWS', fmt(sample(rc.series(w.awsChannel, w.smoothing), rc.time), 1, ''), w.awaColor, b.x + pad, b.y + b.h - pad - fs * 1.3, 'left');
  if (w.twsChannel) corner('TWS', fmt(sample(rc.series(w.twsChannel, w.smoothing), rc.time), 1, ''), w.twaColor, b.x + b.w - pad, b.y + b.h - pad - fs * 1.3, 'right');
  shadow(ctx, t, k, false);
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function zoneFmt(tz: string, date: boolean) {
  const key = tz + date;
  let f = fmtCache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz, hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit',
      ...(date ? { year: 'numeric', month: '2-digit', day: '2-digit' } : {}),
    });
    fmtCache.set(key, f);
  }
  return f;
}

export function formatClock(ms: number, tz: string, showDate: boolean, showZone: boolean): string {
  if (!Number.isFinite(ms)) return '--:--:--';
  let s: string;
  try {
    const parts = Object.fromEntries(zoneFmt(tz || 'UTC', showDate).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
    s = `${parts.hour === '24' ? '00' : parts.hour}:${parts.minute}:${parts.second}`;
    if (showDate) s = `${parts.year}-${parts.month}-${parts.day} ${s}`;
  } catch {
    s = new Date(ms).toISOString().slice(11, 19);
  }
  if (showZone) s += ' ' + (tz === 'UTC' || !tz ? 'UTC' : tz.split('/').pop()!.replace(/_/g, ' '));
  return s;
}

function drawClock(ctx: Ctx, w: ClockWidget, b: Box, rc: RenderCtx) {
  const t = rc.theme, k = b.k;
  shadow(ctx, t, k);
  ctx.font = font(t, 600, w.fontSize * k);
  ctx.fillStyle = t.textColor;
  ctx.textBaseline = 'middle';
  fixedText(ctx, formatClock(rc.time, w.timezone, w.showDate, w.showZone), b.x, b.y + b.h / 2);
}

function drawText(ctx: Ctx, w: TextWidget, b: Box, rc: RenderCtx) {
  const t = rc.theme, k = b.k;
  shadow(ctx, t, k);
  ctx.font = font(t, w.bold ? 700 : 500, w.fontSize * k);
  ctx.fillStyle = w.color;
  ctx.textBaseline = 'middle';
  ctx.textAlign = w.align;
  const x = w.align === 'left' ? b.x : w.align === 'center' ? b.x + b.w / 2 : b.x + b.w;
  ctx.fillText(w.text, x, b.y + b.h / 2);
}

function drawBand(ctx: Ctx, w: BandWidget, b: Box) {
  if (w.fade === 'none') ctx.fillStyle = withAlpha(w.color, w.opacity);
  else {
    const g = ctx.createLinearGradient(0, b.y, 0, b.y + b.h);
    const [a0, a1] = w.fade === 'up' ? [0, w.opacity] : [w.opacity, 0];
    g.addColorStop(0, withAlpha(w.color, a0));
    g.addColorStop(w.fade === 'up' ? 0.35 : 0.65, withAlpha(w.color, (a0 + a1) / 2 + (w.fade === 'up' ? 0.25 : -0.25) * w.opacity));
    g.addColorStop(1, withAlpha(w.color, a1));
    ctx.fillStyle = g;
  }
  roundRect(ctx, b.x, b.y, b.w, b.h, w.radius * b.k);
  ctx.fill();
}

function drawMap(ctx: Ctx, w: MapWidget, b: Box, rc: RenderCtx) {
  const t = rc.theme, k = b.k;
  background(ctx, b, w.background);
  const lat = rc.series(w.latChannel, 0), lon = rc.series(w.lonChannel, 0);
  if (!lat || !lon || !lat.t.length) return;
  const n = 600;
  const [a, z] = rc.range;
  const la = sampleRange(lat, a, z, n, 30000), lo = sampleRange(lon, a, z, n, 30000);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  let lat0 = NaN;
  for (let i = 0; i < n; i++) if (Number.isFinite(la[i])) { lat0 = la[i]; break; }
  if (!Number.isFinite(lat0)) return;
  const cos = Math.cos((lat0 * Math.PI) / 180);
  const P = (i: number) => [lo[i] * cos, la[i]] as const;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(la[i]) || !Number.isFinite(lo[i])) continue;
    const [x, y] = P(i);
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  const pad = 14 * k;
  const span = Math.max(maxX - minX, maxY - minY, 1e-6);
  const scale = Math.min((b.w - pad * 2) / Math.max(maxX - minX, span * 0.05), (b.h - pad * 2) / Math.max(maxY - minY, span * 0.05));
  const ox = b.x + b.w / 2 - ((minX + maxX) / 2) * scale;
  const oy = b.y + b.h / 2 + ((minY + maxY) / 2) * scale;
  const S = (x: number, y: number) => [ox + x * scale, oy - y * scale] as const;
  const nowI = Math.round(((rc.time - a) / Math.max(1, z - a)) * (n - 1));
  const path = (from: number, to: number) => {
    ctx.beginPath();
    let pen = false;
    for (let i = from; i <= to; i++) {
      if (!Number.isFinite(la[i]) || !Number.isFinite(lo[i])) { pen = false; continue; }
      const [x, y] = S(...P(i));
      if (pen) ctx.lineTo(x, y); else { ctx.moveTo(x, y); pen = true; }
    }
    ctx.stroke();
  };
  ctx.lineJoin = 'round';
  ctx.lineWidth = 2 * k; ctx.strokeStyle = w.trackColor; path(0, n - 1);
  ctx.lineWidth = 3 * k; ctx.strokeStyle = w.pastColor; path(0, Math.max(0, Math.min(n - 1, nowI)));
  const cla = sample(lat, rc.time, 30000), clo = sample(lon, rc.time, 30000);
  if (Number.isFinite(cla) && Number.isFinite(clo)) {
    const [x, y] = S(clo * cos, cla);
    const hdg = w.headingChannel ? sample(rc.series(w.headingChannel, 0), rc.time) : NaN;
    shadow(ctx, t, k);
    ctx.fillStyle = '#ffffff';
    if (Number.isFinite(hdg)) {
      ctx.translate(x, y); ctx.rotate((hdg * Math.PI) / 180);
      ctx.beginPath(); ctx.moveTo(0, -11 * k); ctx.lineTo(7 * k, 8 * k); ctx.lineTo(-7 * k, 8 * k); ctx.closePath(); ctx.fill();
    } else {
      ctx.beginPath(); ctx.arc(x, y, 6 * k, 0, Math.PI * 2); ctx.fill();
    }
  }
}

/** Autopilot mode (from a text channel) with its target: "AUTO 215°M", "WIND 45° S", "STANDBY". */
export function autopilotText(state: string | null, targetHdg: number, targetWind: number): { mode: string; target: string; kind: 'standby' | 'auto' | 'wind' | 'other' | 'none' } {
  if (!state) return { mode: '--', target: '', kind: 'none' };
  const s = state.toLowerCase();
  if (s === 'standby' || s === 'off') return { mode: 'STANDBY', target: '', kind: 'standby' };
  if (s === 'wind' || s === 'vane') {
    const t = Number.isFinite(targetWind) ? `${Math.round(Math.abs(targetWind))}° ${targetWind < 0 ? 'P' : 'S'}` : '';
    return { mode: 'WIND', target: t, kind: 'wind' };
  }
  if (s === 'auto' || s === 'compass' || s === 'heading') {
    const t = Number.isFinite(targetHdg) ? String(Math.round(wrap360(targetHdg)) % 360).padStart(3, '0') + '°M' : '';
    return { mode: 'AUTO', target: t, kind: 'auto' };
  }
  return { mode: state.toUpperCase(), target: '', kind: 'other' };
}

function drawAutopilot(ctx: Ctx, w: AutopilotWidget, b: Box, rc: RenderCtx) {
  const t = rc.theme, k = b.k;
  const state = sampleText(rc.text(w.stateChannel), rc.time);
  const hdg = w.headingChannel ? sample(rc.series(w.headingChannel, 0), rc.time) : NaN;
  const wind = w.windChannel ? sample(rc.series(w.windChannel, 0), rc.time) : NaN;
  const ap = autopilotText(state, hdg, wind);
  if (ap.kind === 'standby' && !w.showStandby) return;
  const color = { standby: w.standbyColor, auto: w.autoColor, wind: w.windColor, other: w.otherColor, none: w.standbyColor }[ap.kind];
  background(ctx, b, w.background);
  const fs = w.fontSize * k;
  const pad = Math.min(b.h * 0.18, 14 * k);
  // mode colour stripe
  ctx.fillStyle = color;
  roundRect(ctx, b.x + pad, b.y + pad, Math.max(4 * k, fs * 0.12), b.h - pad * 2, 3 * k);
  ctx.fill();
  const x = b.x + pad + Math.max(4 * k, fs * 0.12) + fs * 0.35;
  shadow(ctx, t, k);
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  const labelFs = Math.max(9, fs * 0.32);
  const hasLabel = !!w.label;
  const top = b.y + b.h / 2 - (hasLabel ? (labelFs + fs) / 2 : fs / 2);
  if (hasLabel) {
    ctx.font = font(t, 500, labelFs);
    ctx.fillStyle = t.labelColor;
    ctx.fillText(w.label, x, top + labelFs);
  }
  const base = top + (hasLabel ? labelFs * 1.15 : 0) + fs * 0.85;
  ctx.font = font(t, 700, fs);
  ctx.fillStyle = ap.kind === 'standby' || ap.kind === 'none' ? withAlpha(t.textColor, 0.6) : color;
  ctx.fillText(ap.mode, x, base);
  if (ap.target) {
    const mw = ctx.measureText(ap.mode + ' ').width;
    ctx.font = font(t, 600, fs);
    ctx.fillStyle = t.textColor;
    fixedText(ctx, ap.target, x + mw, base);
  }
  shadow(ctx, t, k, false);
}

export interface Rect { x: number; y: number; w: number; h: number }

/**
 * The parts of the frame the visible widgets draw on: one rectangle per group of overlapping widgets, with a
 * margin for shadows and text that runs past a widget's box. Export draws and sends only these parts.
 * Coordinates are even so they line up with yuv420 chroma.
 */
export function widgetRegions(widgets: Widget[], W: number, H: number, margin = 0.05): (Rect & { widgets: Widget[] })[] {
  const m = margin * H;
  const even = (v: number, up: boolean) => (up ? Math.ceil(v / 2) * 2 : Math.floor(v / 2) * 2);
  let rs = widgets.filter((w) => w.visible && w.w > 0 && w.h > 0).map((w) => {
    const x0 = even(Math.max(0, w.x * W - m), false), y0 = even(Math.max(0, w.y * H - m), false);
    const x1 = even(Math.min(W, (w.x + w.w) * W + m), true), y1 = even(Math.min(H, (w.y + w.h) * H + m), true);
    return { x0, y0, x1: Math.max(x1, x0 + 2), y1: Math.max(y1, y0 + 2), widgets: [w] };
  });
  // Merge overlapping rectangles until none overlap.
  for (let merged = true; merged;) {
    merged = false;
    outer: for (let a = 0; a < rs.length; a++) for (let b = a + 1; b < rs.length; b++) {
      const A = rs[a], B = rs[b];
      if (A.x0 < B.x1 && B.x0 < A.x1 && A.y0 < B.y1 && B.y0 < A.y1) {
        rs[a] = { x0: Math.min(A.x0, B.x0), y0: Math.min(A.y0, B.y0), x1: Math.max(A.x1, B.x1), y1: Math.max(A.y1, B.y1), widgets: [...A.widgets, ...B.widgets] };
        rs.splice(b, 1);
        merged = true;
        break outer;
      }
    }
  }
  // Keep the layer order within each region.
  rs = rs.map((r) => ({ ...r, widgets: widgets.filter((w) => r.widgets.includes(w)) }));
  return rs.map((r) => ({ x: r.x0, y: r.y0, w: Math.min(W, r.x1) - r.x0, h: Math.min(H, r.y1) - r.y0, widgets: r.widgets }));
}

/** Where each region goes in the packed frame that is sent to ffmpeg: stacked top to bottom. */
export function packRegions(regions: Rect[]): { w: number; h: number; at: number[] } {
  const at: number[] = [];
  let h = 0;
  for (const r of regions) { at.push(h); h += r.h; }
  return { w: Math.max(2, ...regions.map((r) => r.w)), h: Math.max(2, h), at };
}
// ---------- editor-only decorations ----------
export const HANDLE = 10;
/** Editor outline of a widget; `handles` adds the eight resize squares (corners and edge middles). */
export function drawSelection(ctx: Ctx, w: Widget, W: number, H: number, selected: boolean, handles = selected) {
  const x = w.x * W, y = w.y * H, ww = w.w * W, hh = w.h * H;
  ctx.save();
  ctx.setLineDash(selected ? [] : [4, 4]);
  ctx.strokeStyle = selected ? '#4da3ff' : 'rgba(255,255,255,0.35)';
  ctx.lineWidth = selected ? 1.5 : 1;
  ctx.strokeRect(x + 0.5, y + 0.5, ww, hh);
  if (handles) {
    const s = HANDLE * 0.8;
    ctx.fillStyle = '#ffffff';
    ctx.lineWidth = 1.5;
    for (let k = 0; k < 8; k++) {
      const fx = [0, 0.5, 1, 1, 1, 0.5, 0, 0][k], fy = [0, 0, 0, 0.5, 1, 1, 1, 0.5][k];
      ctx.fillRect(x + fx * ww - s / 2, y + fy * hh - s / 2, s, s);
      ctx.strokeRect(x + fx * ww - s / 2, y + fy * hh - s / 2, s, s);
    }
  }
  ctx.restore();
}
