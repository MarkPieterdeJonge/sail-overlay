// Renders the overlay frame by frame at the video's own resolution and frame rate and streams it to ffmpeg.
import type { ExportOptions, OverlayFormat, VideoCodec } from './api';
import { buildCsv, type CsvClip } from './core/csv.ts';
import { packRegions, renderOverlay, widgetRegions } from './core/render.ts';
import { dataTime } from './core/time.ts';
import type { Clip, DaySync, Project } from './core/types.ts';
import { DataStore } from './data.ts';
import { buildRenderCtx, usedChannels } from './ui/helpers.ts';

export interface ExportJob {
  mode: 'overlay' | 'full';
  clip: Clip;
  sync: DaySync;
  output: string;
  start: number; // s in clip
  end: number;
  codec: VideoCodec;
  quality: number;
  proresQ: number;
  overlayFormat: OverlayFormat;
  webmQ: number;
  /** Draw the overlay at half the frame rate (each frame shown twice): about twice as fast. */
  halfRate?: boolean;
}

export interface Progress { frame: number; frames: number; fps: number; eta: number }

export async function runExport(project: Project, job: ExportJob, onProgress: (p: Progress) => void, cancelled: () => boolean) {
  const { clip, sync } = job;
  // A private store, so the preview loading another time window can't swap the data out mid-export.
  // Query results are disk-cached, so this costs little.
  const data = new DataStore();
  await data.ensure(project.influx, usedChannels(project),dataTime(clip, sync, job.start), dataTime(clip, sync, job.end));
  if (data.status === 'error') throw new Error('Could not load data from InfluxDB:\n' + data.error);

  const W = clip.width, H = clip.height;
  const half = !!job.halfRate;
  const fps = clip.fpsNum / clip.fpsDen / (half ? 2 : 1);
  const duration = job.end - job.start;
  const frames = Math.max(1, Math.round(duration * fps));
  // Only the parts of the frame that have widgets are drawn, stacked into one small frame; ffmpeg puts them back.
  const regions = widgetRegions(project.widgets, W, H);
  const pack = packRegions(regions);
  const canvas = new OffscreenCanvas(pack.w, pack.h);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const draw = (t: number) => {
    ctx.clearRect(0, 0, pack.w, pack.h);
    const rc = buildRenderCtx(project, clip, sync, t, W, H, data);
    regions.forEach((r, k) => {
      ctx.save();
      ctx.beginPath(); ctx.rect(0, pack.at[k], r.w, r.h); ctx.clip();
      ctx.translate(-r.x, pack.at[k] - r.y);
      renderOverlay(ctx, r.widgets, rc);
      ctx.restore();
    });
  };

  const opts: ExportOptions = {
    mode: job.mode, input: clip.path, output: job.output, width: W, height: H, fpsNum: clip.fpsNum, fpsDen: clip.fpsDen,
    start: job.start, duration, codec: job.codec, quality: job.quality, proresQ: job.proresQ, halfRate: half,
    overlayFormat: job.overlayFormat, webmQ: job.webmQ,
    regions: regions.map((r, k) => ({ x: r.x, y: r.y, w: r.w, h: r.h, py: pack.at[k] })), packW: pack.w, packH: pack.h,
  };
  const id = await window.api.exportStart(opts);
  const t0 = performance.now();
  let pending: Promise<boolean> | null = null;
  try {
    for (let i = 0; i < frames; i++) {
      if (cancelled()) { await pending?.catch(() => {}); await window.api.exportCancel(id); return { ok: false, cancelled: true, log: '' }; }
      const t = job.start + i / fps;
      draw(t);
      const buf = ctx.getImageData(0, 0, pack.w, pack.h).data.buffer;
      if (pending) await pending; // keep one frame in flight while drawing the next
      pending = window.api.exportFrame(id, buf);
      if (i % 5 === 0 || i === frames - 1) {
        const el = (performance.now() - t0) / 1000;
        const rate = (i + 1) / el;
        onProgress({ frame: i + 1, frames, fps: rate, eta: (frames - i - 1) / rate });
        await new Promise((r) => setTimeout(r, 0)); // let the UI breathe
      }
    }
    if (pending) await pending;
  } catch (e) {
    await window.api.exportCancel(id).catch(() => {});
    throw e;
  }
  const r = await window.api.exportFinish(id);
  return { ok: r.ok, cancelled: false, log: r.log };
}

/**
 * Writes the boat data of the clips to one CSV file, with the time in the video on every row. All channels are included,
 * also ones the overlay doesn't use; a channel that can't be loaded is left empty and named in `skipped`.
 */
export async function exportData(project: Project, clips: { clip: Clip; sync: DaySync; start: number; end: number }[], step: number, output: string,
  onClip: (c: Clip) => void, cancelled: () => boolean) {
  const parts: CsvClip[] = [];
  const skipped = new Map<string, string>(); // channel label -> reason
  const channels = project.channels.filter((c) => c.path); // a newly added channel can still be empty
  for (const { clip, sync, start, end } of clips) {
    if (cancelled()) return null;
    onClip(clip);
    const data = new DataStore();
    await data.ensure(project.influx, channels, dataTime(clip, sync, start), dataTime(clip, sync, end));
    const failed = channels.filter((c) => data.failed.has(`${c.path}|${c.field}`));
    // Nothing loads: the server is off or the settings are wrong, not a missing channel.
    if (failed.length && failed.length === channels.length) throw new Error('Could not load the boat data:\n' + data.error);
    for (const c of failed) skipped.set(c.label || c.path, data.failed.get(`${c.path}|${c.field}`)!);
    parts.push({ file: clip.path, fps: clip.fpsNum / clip.fpsDen, start, end, time0: dataTime(clip, sync, 0), series: (c) => data.series(c), text: (c) => data.text(c) });
  }
  if (cancelled()) return null;
  const r = buildCsv(parts, channels, step);
  const list = [...skipped].map(([label, reason]) => `${label}: ${reason}`);
  if (!r) throw new Error(['There is no boat data at the time of this video. Check the time sync and the Data tab.', ...list].join('\n'));
  await window.api.saveText(output, r.csv);
  return { ...r, skipped: list };
}

/** PNG frames go into a folder (this path), named frame_000000.png, frame_000001.png, … */
export function defaultOutput(clip: Clip, mode: 'overlay' | 'full' | 'data', format: OverlayFormat = 'webm') {
  const base = clip.path.replace(/\.[^.\\/]+$/, '');
  if (mode === 'data') return `${base}_data.csv`;
  if (mode === 'full') return `${base}_overlay_render.mp4`;
  return format === 'webm' ? `${base}_overlay.webm` : format === 'png' ? `${base}_overlay_png` : `${base}_overlay.mov`;
}
