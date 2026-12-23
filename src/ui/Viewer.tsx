import { useEffect, useRef, useState } from 'react';
import { drawSelection, HANDLE, renderOverlay } from '../core/render.ts';
import { bounds, HANDLES, handlePos, snapMove, snapResize, type Box, type Guide, type Handle } from '../core/layout.ts';
import { dataTime, fmtDuration, fmtUtc } from '../core/time.ts';
import type { Widget } from '../core/types.ts';
import { currentClip, daySyncFor, useStore } from '../store.ts';
import { dataStore } from '../data.ts';
import { buildRenderCtx, changeDetector, fps, mediaUrl, playhead } from './helpers.ts';

type Drag = { mode: 'move' | 'resize' | 'box'; sx: number; sy: number; ids: string[]; orig: Widget[]; handle?: Handle; moved: boolean; clicked?: string };

const SNAP_PX = 6; // snapping distance on screen

/** Guide lines and the selection box, drawn by the render loop while dragging. */
const overlay: { guides: Guide[]; box: Box | null; v: number } = { guides: [], box: null, v: 0 };
function setOverlay(guides: Guide[], box: Box | null) {
  if (!guides.length && !box && !overlay.guides.length && !overlay.box) return;
  overlay.guides = guides; overlay.box = box; overlay.v++;
}

function drawGuides(ctx: CanvasRenderingContext2D, W: number, H: number) {
  ctx.save();
  ctx.strokeStyle = '#ff4fd8';
  ctx.lineWidth = 1;
  for (const g of overlay.guides) {
    ctx.beginPath();
    const p = Math.round(g.pos * (g.axis === 'x' ? W : H)) + 0.5;
    if (g.axis === 'x') { ctx.moveTo(p, g.a * H - 8); ctx.lineTo(p, g.b * H + 8); }
    else { ctx.moveTo(g.a * W - 8, p); ctx.lineTo(g.b * W + 8, p); }
    ctx.stroke();
  }
  const b = overlay.box;
  if (b) {
    ctx.fillStyle = 'rgba(77,163,255,0.12)';
    ctx.strokeStyle = '#4da3ff';
    ctx.setLineDash([4, 3]);
    ctx.fillRect(b.x * W, b.y * H, b.w * W, b.h * H);
    ctx.strokeRect(b.x * W + 0.5, b.y * H + 0.5, b.w * W, b.h * H);
  }
  ctx.restore();
}

export function Viewer() {
  const clip = useStore(currentClip);
  const sync = useStore((s) => daySyncFor(s, currentClip(s)));
  const playing = useStore((s) => s.playing);
  const seekRequest = useStore((s) => s.seekRequest);
  const proxyProgress = useStore((s) => (clip ? s.proxyProgress[clip.path] : undefined));
  const wrapRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 960, h: 540 });
  const [videoError, setVideoError] = useState<string | null>(null);
  const drag = useRef<Drag | null>(null);
  const aspect = clip ? clip.width / clip.height : 16 / 9;

  // Fit the stage into the available space.
  useEffect(() => {
    const el = wrapRef.current!;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      const pad = 16;
      let w = r.width - pad * 2, h = w / aspect;
      if (h > r.height - pad * 2) { h = r.height - pad * 2; w = h * aspect; }
      setSize({ w: Math.max(100, Math.floor(w)), h: Math.max(56, Math.floor(h)) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [aspect]);

  useEffect(() => { setVideoError(null); playhead.t = 0; }, [clip?.id, clip?.proxyPath]);

  // Play / pause
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    if (playing) v.play().catch(() => useStore.getState().setPlaying(false));
    else v.pause();
  }, [playing]);

  // Preview sound
  const volume = useStore((s) => s.volume);
  const muted = useStore((s) => s.muted);
  useEffect(() => {
    const v = videoRef.current;
    if (v) { v.volume = volume; v.muted = muted; }
  }, [volume, muted, clip?.id, clip?.proxyPath]);

  // Seek requests from transport / timeline / keyboard
  useEffect(() => {
    const v = videoRef.current;
    if (v && seekRequest) { v.currentTime = seekRequest.t; playhead.t = seekRequest.t; }
  }, [seekRequest]);

  // Render loop
  useEffect(() => {
    let raf = 0;
    let lastStore = 0;
    const changed = changeDetector();
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const canvas = canvasRef.current;
      if (!canvas) return;
      const v = videoRef.current;
      const st = useStore.getState();
      if (v && !v.paused) {
        playhead.t = v.currentTime;
        const now = performance.now();
        if (now - lastStore > 100) { lastStore = now; st.setVideoTime(v.currentTime); }
      }
      const dpr = window.devicePixelRatio || 1;
      const W = Math.round(canvas.clientWidth * dpr), H = Math.round(canvas.clientHeight * dpr);
      // Paused and nothing edited: keep the last frame instead of redrawing 60 times a second.
      if (!changed(playhead.t, st.project, st.widgetId, st.extraIds, overlay.v, st.clipId, dataStore.version, W, H, document.fonts.status)) return;
      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
      const ctx = canvas.getContext('2d')!;
      const c = currentClip(st);
      renderOverlay(ctx, st.project.widgets, buildRenderCtx(st.project, c, daySyncFor(st, c), playhead.t, W, H));
      const one = !st.extraIds.length;
      for (const w of st.project.widgets) {
        if (!w.visible) continue;
        const sel = w.id === st.widgetId || st.extraIds.includes(w.id);
        drawSelection(ctx, w, W, H, sel, sel && one); // handles only when a single widget is selected
      }
      drawGuides(ctx, W, H);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  // ----- widget dragging: move (also several at once), resize from any side, box select, smart snapping -----
  const toFrac = (e: React.PointerEvent) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height, r };
  };
  const selection = (st: ReturnType<typeof useStore.getState>) => [st.widgetId, ...st.extraIds].filter((x): x is string => !!x);
  /** The handle of the selected widget under the pointer, if exactly one widget is selected. */
  const handleAt = (x: number, y: number, r: DOMRect) => {
    const st = useStore.getState();
    const sel = st.project.widgets.find((w) => w.id === st.widgetId);
    if (!sel || st.extraIds.length) return null;
    const hx = HANDLE / r.width, hy = HANDLE / r.height;
    return HANDLES.find((h) => { const p = handlePos(sel, h); return Math.abs(x - p.x) < hx && Math.abs(y - p.y) < hy; }) ?? null;
  };
  const onDown = (e: React.PointerEvent) => {
    const { x, y, r } = toFrac(e);
    const st = useStore.getState();
    const ws = st.project.widgets;
    const h = handleAt(x, y, r);
    if (h) {
      const sel = ws.find((w) => w.id === st.widgetId)!;
      drag.current = { mode: 'resize', sx: x, sy: y, ids: [sel.id], orig: [sel], handle: h, moved: false };
    } else {
      // Topmost hit, but prefer small widgets over big background bands.
      const hits = ws.filter((w) => w.visible && x >= w.x && x <= w.x + w.w && y >= w.y && y <= w.y + w.h);
      const hit = hits.sort((a, b) => a.w * a.h - b.w * b.h)[0];
      if (!hit) {
        // Empty space: drag a box to select the widgets inside it (Shift adds to the selection).
        if (!e.shiftKey) st.selectWidget(null);
        drag.current = { mode: 'box', sx: x, sy: y, ids: e.shiftKey ? selection(st) : [], orig: [], moved: false };
      } else if (e.shiftKey) {
        st.toggleWidget(hit.id);
        return;
      } else {
        const sel = selection(st);
        const ids = sel.includes(hit.id) ? sel : [hit.id];
        if (!sel.includes(hit.id)) st.selectWidget(hit.id);
        drag.current = { mode: 'move', sx: x, sy: y, ids, orig: ws.filter((w) => ids.includes(w.id)), moved: false, clicked: hit.id };
      }
    }
    try { (e.target as HTMLElement).setPointerCapture(e.pointerId); } catch { /* pen / synthetic pointer: drag still works inside the canvas */ }
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    const canvas = canvasRef.current!;
    const { x, y, r } = toFrac(e);
    if (!d) {
      canvas.style.cursor = handleAt(x, y, r)?.cursor ?? 'default';
      return;
    }
    const dx = x - d.sx, dy = y - d.sy;
    if (!d.moved && Math.hypot(dx * r.width, dy * r.height) < 3) return; // still a click, not a drag
    d.moved = true;
    const st = useStore.getState();
    const tolX = SNAP_PX / r.width, tolY = SNAP_PX / r.height;
    const others = st.project.widgets.filter((w) => w.visible && !d.ids.includes(w.id));
    if (d.mode === 'box') {
      const b = { x: Math.min(d.sx, x), y: Math.min(d.sy, y), w: Math.abs(dx), h: Math.abs(dy) };
      setOverlay([], b);
      const inside = st.project.widgets.filter((w) => w.visible && w.x >= b.x && w.y >= b.y && w.x + w.w <= b.x + b.w && w.y + w.h <= b.y + b.h).map((w) => w.id);
      st.selectWidgets([...new Set([...d.ids, ...inside])]);
    } else if (d.mode === 'move') {
      const box = bounds(d.orig);
      const s = e.altKey ? { x: box.x + dx, y: box.y + dy, guides: [] } : snapMove(box, dx, dy, others, tolX, tolY);
      setOverlay(s.guides, null);
      const mx = s.x - box.x, my = s.y - box.y;
      st.patchWidgets(Object.fromEntries(d.orig.map((w) => [w.id, { x: w.x + mx, y: w.y + my }])));
    } else {
      const s = snapResize(d.orig[0], d.handle!, dx, dy, others, tolX, tolY, { keepRatio: e.shiftKey, fromCenter: e.ctrlKey, snap: !e.altKey });
      setOverlay(s.guides, null);
      st.patchWidget(d.ids[0], s.box);
    }
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    setOverlay([], null);
    // A plain click on one of several selected widgets makes it the only selected one.
    if (d && d.mode === 'move' && !d.moved && d.clicked && d.ids.length > 1) useStore.getState().selectWidget(d.clicked);
  };

  const makeProxy = async () => {
    if (!clip) return;
    const st = useStore.getState();
    st.setProxyProgress(clip.path, 0);
    try {
      const p = await window.api.makeProxy(clip.path);
      st.patchClip(clip.id, { proxyPath: p });
    } catch (e) {
      setVideoError((e as Error).message);
    } finally {
      st.setProxyProgress(clip.path, null);
    }
  };

  return (
    <div className="viewer" ref={wrapRef}>
      {videoError !== null && clip && (
        <div className="banner">
          {proxyProgress !== undefined ? (
            <span>Making preview copy… {Math.round(proxyProgress * 100)}%</span>
          ) : (
            <>
              <span>This video can't be played in the preview{videoError ? ` (${videoError.slice(0, 120)})` : ''}.</span>
              <button className="primary" onClick={makeProxy} title="Make a copy the preview can play. Exports still use the original video.">Make preview copy</button>
            </>
          )}
        </div>
      )}
      <div className="stage" style={{ width: size.w, height: size.h }}>
        {clip ? (
          <video
            ref={videoRef}
            key={clip.id + (clip.proxyPath ?? '')}
            src={mediaUrl(clip.proxyPath || clip.path)}
            preload="auto"
            onError={(e) => setVideoError((e.currentTarget.error?.message || 'unsupported format'))}
            onLoadedMetadata={(e) => {
              const st = useStore.getState();
              e.currentTarget.currentTime = st.videoTime;
              e.currentTarget.volume = st.volume; e.currentTarget.muted = st.muted;
            }}
            onEnded={() => useStore.getState().setPlaying(false)}
            onSeeked={(e) => { if (e.currentTarget.paused) { playhead.t = e.currentTarget.currentTime; useStore.getState().setVideoTime(playhead.t); } }}
          />
        ) : (
          <div className="placeholder" />
        )}
        <canvas ref={canvasRef} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} />
      </div>
      {!clip && (
        <div className="empty" style={{ position: 'absolute' }}>
          <b>No video selected</b><br />Add videos on the left. The widgets are already laid out — drag them to rearrange.
        </div>
      )}
    </div>
  );
}

export function Transport() {
  const clip = useStore(currentClip);
  const sync = useStore((s) => daySyncFor(s, currentClip(s)));
  const t = useStore((s) => s.videoTime);
  const playing = useStore((s) => s.playing);
  const volume = useStore((s) => s.volume);
  const muted = useStore((s) => s.muted);
  const { setPlaying, seek, setAudio } = useStore.getState();
  if (!clip) return <div className="transport"><span className="status">—</span></div>;
  const f = 1 / fps(clip);
  const silent = muted || volume === 0;
  const noAudio = !clip.hasAudio; // preview copies keep the clip's sound
  const audio = (
    <div className="audio" title={noAudio ? 'This clip has no sound' : 'Preview volume (M = mute). Exports always keep the full sound.'}>
      <button disabled={noAudio} onClick={() => setAudio(silent && volume === 0 ? { volume: 0.5, muted: false } : { muted: !muted })} aria-label={silent ? 'Unmute' : 'Mute'} title={silent ? 'Unmute (M)' : 'Mute (M)'}>
        {silent ? '🔇' : volume < 0.5 ? '🔉' : '🔊'}
      </button>
      <input type="range" disabled={noAudio} min={0} max={1} step={0.05} value={muted ? 0 : volume} aria-label="Volume"
        onChange={(e) => setAudio({ volume: Number(e.target.value), muted: false })} />
    </div>
  );
  return (
    <div className="transport">
      <button onClick={() => seek(Math.max(0, t - f))} title="Previous frame (←). Shift+← jumps 1 s." aria-label="Previous frame">⏮</button>
      <button className="primary" style={{ width: 70 }} onClick={() => setPlaying(!playing)} title="Play / pause (Space)">{playing ? 'Pause' : 'Play'}</button>
      <button onClick={() => seek(Math.min(clip.duration, t + f))} title="Next frame (→). Shift+→ jumps 1 s." aria-label="Next frame">⏭</button>
      <span className="mono">{fmtDuration(t)} / {fmtDuration(clip.duration)}</span>
      <input type="range" min={0} max={clip.duration} step={f} value={t} onChange={(e) => { setPlaying(false); seek(Number(e.target.value)); }} />
      <span className="mono" title="UTC data time at this frame">{fmtUtc(dataTime(clip, sync, t), true, true)} UTC</span>
      {audio}
    </div>
  );
}
