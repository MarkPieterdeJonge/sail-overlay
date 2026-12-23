// Data graph around the playhead. Click to seek; in "match event" mode a click sets the day offset.
import { useEffect, useRef, useState } from 'react';
import { sampleRange } from '../core/series.ts';
import { dataTime, dayKey as dayOf, fmtUtc } from '../core/time.ts';
import { dataStore } from '../data.ts';
import { currentClip, daySyncFor, useStore } from '../store.ts';
import { ChannelSelect, Select } from './fields.tsx';
import { changeDetector, playhead } from './helpers.ts';

type Span = '20' | '60' | '300' | 'clip';

export function Timeline() {
  const clip = useStore(currentClip);
  const channels = useStore((s) => s.project.channels);
  const matchMark = useStore((s) => s.matchMark);
  const [chan, setChan] = useState(() => (channels.some((c) => c.id === 'roll') ? 'roll' : channels[0]?.id ?? ''));
  const [span, setSpan] = useState<Span>('60');
  const ref = useRef<HTMLCanvasElement>(null);
  const view = useRef<{ a: number; b: number }>({ a: 0, b: 1 });

  // The graph's channel may not be on any widget, so it is loaded here (the store skips what's already loaded).
  const sync = useStore((s) => daySyncFor(s, currentClip(s)));
  const influx = useStore((s) => s.project.influx);
  useEffect(() => {
    const ch = channels.find((c) => c.id === chan);
    if (!clip || !ch || !influx.context) return;
    const h = setTimeout(() => dataStore.ensure(influx, [ch], dataTime(clip, sync, 0), dataTime(clip, sync, clip.duration)), 300);
    return () => clearTimeout(h);
  }, [clip, sync, influx, channels, chan]);

  useEffect(() => {
    let raf = 0;
    const changed = changeDetector();
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const canvas = ref.current;
      if (!canvas) return;
      const dpr = window.devicePixelRatio || 1;
      const W = Math.round(canvas.clientWidth * dpr), H = Math.round(canvas.clientHeight * dpr);
      const s0 = useStore.getState();
      if (!changed(playhead.t, s0.project, s0.clipId, s0.matchMark, dataStore.version, dataStore.status, W, H, dpr, document.fonts.status)) return;
      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
      const ctx = canvas.getContext('2d')!;
      ctx.clearRect(0, 0, W, H);
      const st = useStore.getState();
      const c = currentClip(st);
      if (!c) return;
      const sync = daySyncFor(st, c);
      const now = dataTime(c, sync, playhead.t);
      const c0 = dataTime(c, sync, 0), c1 = dataTime(c, sync, c.duration);
      let a: number, b: number;
      if (span === 'clip') { const pad = (c1 - c0) * 0.05; a = c0 - pad; b = c1 + pad; }
      else { const half = (Number(span) * 1000) / 2; a = now - half; b = now + half; }
      view.current = { a, b };
      const X = (t: number) => ((t - a) / (b - a)) * W;

      // clip coverage
      ctx.fillStyle = 'rgba(77,163,255,0.08)';
      ctx.fillRect(X(c0), 0, X(c1) - X(c0), H);

      // time grid
      const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600].map((s) => s * 1000);
      const step = steps.find((s) => (b - a) / s <= 8) ?? 3600e3;
      ctx.strokeStyle = 'rgba(255,255,255,0.07)';
      ctx.fillStyle = '#8f97a8';
      ctx.font = `${11 * dpr}px Inter, sans-serif`;
      for (let t = Math.ceil(a / step) * step; t < b; t += step) {
        ctx.beginPath(); ctx.moveTo(X(t), 0); ctx.lineTo(X(t), H); ctx.stroke();
        ctx.fillText(fmtUtc(t), X(t) + 3 * dpr, H - 4 * dpr);
      }

      // data line
      const ch = st.project.channels.find((x) => x.id === chan);
      const s = dataStore.series(ch, 0);
      const n = Math.min(1500, Math.floor(W / 1.5));
      const vals = sampleRange(s, a, b, n, 10000);
      let lo = Infinity, hi = -Infinity;
      for (const v of vals) if (Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
      if (Number.isFinite(lo)) {
        if (hi - lo < 1e-6) { lo -= 1; hi += 1; }
        const top = 8 * dpr, bottom = H - 20 * dpr;
        const Y = (v: number) => bottom - ((v - lo) / (hi - lo)) * (bottom - top);
        ctx.strokeStyle = '#7fdcff';
        ctx.lineWidth = 1.5 * dpr;
        ctx.beginPath();
        let pen = false;
        for (let i = 0; i < n; i++) {
          const v = vals[i];
          if (!Number.isFinite(v)) { pen = false; continue; }
          const x = (i / (n - 1)) * W;
          if (pen) ctx.lineTo(x, Y(v)); else { ctx.moveTo(x, Y(v)); pen = true; }
        }
        ctx.stroke();
        ctx.fillStyle = '#8f97a8';
        ctx.fillText(hi.toFixed(1), 4 * dpr, 14 * dpr);
        ctx.fillText(lo.toFixed(1), 4 * dpr, bottom);
      } else {
        ctx.fillStyle = '#8f97a8';
        ctx.fillText(dataStore.status === 'loading' ? 'Loading data…' : 'No data in this range — check the sync offset or the data source connection.', 10 * dpr, 20 * dpr);
      }

      // playhead + match marker
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(X(now) - dpr / 2, 0, dpr, H);
      const mark = st.matchMark;
      if (mark !== null) {
        ctx.strokeStyle = '#ffb547';
        ctx.setLineDash([4 * dpr, 3 * dpr]);
        ctx.lineWidth = 1.5 * dpr;
        ctx.beginPath(); ctx.moveTo(X(mark), 0); ctx.lineTo(X(mark), H); ctx.stroke();
        ctx.setLineDash([]);
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [chan, span]);

  const onClick = (e: React.MouseEvent) => {
    const st = useStore.getState();
    const c = currentClip(st);
    if (!c) return;
    const r = ref.current!.getBoundingClientRect();
    const { a, b } = view.current;
    const t = a + ((e.clientX - r.left) / r.width) * (b - a);
    const sync = daySyncFor(st, c);
    if (st.matchMark !== null) {
      // The marked video moment really happened at data time t → shift the whole day.
      const delta = (t - st.matchMark) / 1000;
      st.patchDay(dayOf(c), { offset: Math.round((sync.offset + delta) * 1000) / 1000 });
      st.setMatchMark(null);
      return;
    }
    const vt = (t - dataTime(c, sync, 0)) / 1000;
    st.setPlaying(false);
    st.seek(Math.min(c.duration, Math.max(0, vt)));
  };

  return (
    <div className={'timeline' + (matchMark !== null ? ' matching' : '')}>
      <div className="bar">
        <span>Graph</span>
        <div style={{ width: 260 }}><ChannelSelect value={chan} onChange={setChan} channels={channels} /></div>
        <span>Window</span>
        <Select<Span> value={span} onChange={setSpan} options={[['20', '20 s'], ['60', '1 min'], ['300', '5 min'], ['clip', 'Whole clip']]} />
        <span style={{ flex: 1 }} />
        {matchMark !== null
          ? <span style={{ color: 'var(--warn)' }}>Click where this moment is in the data… <button className="small" onClick={() => useStore.getState().setMatchMark(null)} title="Stop matching without changing the offset">Cancel</button></span>
          : clip && <span>Click to jump · blue area = this clip</span>}
      </div>
      <canvas ref={ref} onClick={onClick} />
    </div>
  );
}
