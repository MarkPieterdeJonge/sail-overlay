import { useEffect, useRef, useState } from 'react';
import type { OverlayFormat, VideoCodec } from '../api';
import { useShallow } from 'zustand/react/shallow';
import { dayKey, fmtDuration } from '../core/time.ts';
import type { Clip } from '../core/types.ts';
import { defaultOutput, exportData, runExport, type Progress } from '../export.ts';
import { currentClip, daySyncFor, useStore } from '../store.ts';
import { Check, Num, Select } from './fields.tsx';

type Mode = 'overlay' | 'full' | 'data';
type Codec = VideoCodec;

const CODEC_LABELS: Record<Codec, string> = {
  libx264: 'H.264 (CPU, best compatibility)',
  h264_amf: 'H.264 AMD GPU (fast)',
  hevc_amf: 'H.265 AMD GPU (fast, small)',
  h264_nvenc: 'H.264 NVIDIA GPU (fast)',
  hevc_nvenc: 'H.265 NVIDIA GPU (fast, small)',
  h264_qsv: 'H.264 Intel GPU (fast)',
  hevc_qsv: 'H.265 Intel GPU (fast, small)',
};

const FORMAT_LABELS: Record<OverlayFormat, string> = {
  webm: 'WebM VP9 .webm (Kdenlive, Shotcut, Vegas 21+)',
  prores: 'ProRes 4444 .mov (Resolve, Final Cut, Premiere)',
  png: 'PNG sequence, folder of frames (any editor)',
};
const FORMAT_KEY = 'export.overlayFormat';
const savedFormat = (): OverlayFormat => {
  const f = localStorage.getItem(FORMAT_KEY);
  return f === 'webm' || f === 'png' || f === 'prores' ? f : 'webm';
};

const dirOf =(p: string) => p.replace(/[\\/][^\\/]*$/, '');
const sep = (p: string) => (p.includes('\\') ? '\\' : '/');
const baseName = (p: string) => p.split(/[\\/]/).pop()!;

export function ExportDialog({ onClose }: { onClose: () => void }) {
  const clip = useStore(currentClip)!;
  const dayClips = useStore(useShallow((s) => s.project.clips.filter((c) => dayKey(c) === dayKey(clip))));
  const [mode, setMode] = useState<Mode>('overlay');
  const [allDay, setAllDay] = useState(false);
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(clip.duration);
  const [codec, setCodec] = useState<Codec>('libx264');
  const [quality, setQuality] = useState(18);
  const [codecs, setCodecs] = useState<Codec[] | null>(null);
  useEffect(() => {
    let live = true;
    window.api.exportEncoders().then((c) => { if (live) setCodecs(c); }).catch(() => { if (live) setCodecs(['libx264']); });
    return () => { live = false; };
  }, []);
  const [proresQ, setProresQ] = useState(9);
  const [webmQ, setWebmQ] = useState(24);
  const [format, setFormat] = useState<OverlayFormat>(savedFormat);
  const [step, setStep] = useState(1); // s between CSV rows
  const [halfRate, setHalfRate] = useState(false);
  const [output, setOutput] = useState(defaultOutput(clip, 'overlay', format));
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [current, setCurrent] = useState('');
  const [result, setResult] = useState<{ ok: boolean; text: string; log?: string; file?: string } | null>(null);
  const cancel = useRef(false);

  // The data of all clips of a day goes into one file, named after the day.
  const defaultFor = (m: Mode, all: boolean) => {
    const o = defaultOutput(clip, m, format);
    return m === 'data' && all ? dirOf(o) + sep(o) + `${dayKey(clip)}_data.csv` : o;
  };
  const switchMode = (m: Mode) => {
    if (m === mode) return;
    setMode(m);
    setResult(null);
    // Keep a name the user chose, except between a video and a data file: that would get the wrong file type.
    const toOrFromData = m === 'data' || mode === 'data';
    setOutput((o) => (toOrFromData || o === defaultFor(mode, allDay) ? defaultFor(m, allDay) : o));
  };
  const switchAllDay = (all: boolean) => {
    setAllDay(all);
    setOutput((o) => (o === defaultFor(mode, allDay) ? defaultFor(mode, all) : o));
  };
  const switchFormat = (f: OverlayFormat) => {
    setFormat(f);
    localStorage.setItem(FORMAT_KEY, f);
    setOutput((o) => (o === defaultOutput(clip, mode, format) ? defaultOutput(clip, mode, f) : o.replace(/(\.(mov|webm))?$/i, f === 'png' ? '' : `.${f === 'webm' ? 'webm' : 'mov'}`)));
  };
  const png = mode === 'overlay' && format === 'png';

  const browse = async () => {
    const filter = mode === 'data' ? { name: 'CSV data', extensions: ['csv'] }
      : mode === 'full' ? { name: 'MP4 video', extensions: ['mp4'] }
      : format === 'webm' ? { name: 'WebM VP9 (.webm)', extensions: ['webm'] }
      : format === 'prores' ? { name: 'ProRes 4444 (.mov)', extensions: ['mov'] } : null;
    const f = await window.api.saveFileDialog({ title: png ? 'Folder for the PNG frames' : 'Export to', defaultPath: output, filters: filter ? [filter] : [] });
    if (f) setOutput(png ? f.replace(/\.png$/i, '') : f);
  };

  const go = async () => {
    cancel.current = false;
    setRunning(true); setResult(null);
    const st = useStore.getState();
    const project = st.project;
    const clips: Clip[] = allDay ? dayClips : [clip];
    const outDir = dirOf(output);
    const outFor = (c: Clip) => (allDay && mode !== 'data' ? outDir + sep(output) + baseName(defaultOutput(c, mode, format)) : output);
    // Don't silently replace earlier exports.
    const existing: string[] = [];
    for (const c of mode === 'data' ? [clip] : clips) if (await window.api.fileExists(outFor(c))) existing.push(baseName(outFor(c)));
    if (existing.length && !confirm(`${existing.length === 1 ? 'This file already exists' : `${existing.length} files already exist`}:\n\n${existing.slice(0, 8).join('\n')}${existing.length > 8 ? '\n…' : ''}\n\nReplace ${existing.length === 1 ? 'it' : 'them'}?`)) {
      setRunning(false);
      return;
    }
    try {
      if (mode === 'data') {
        setProgress(null);
        const parts = clips.map((c) => ({ clip: c, sync: daySyncFor(st, c), start: allDay ? 0 : start, end: allDay ? c.duration : end }));
        const r = await exportData(project, parts, step, output, (c) => setCurrent(c.name), () => cancel.current);
        const missing = r?.skipped.length ? `These channels could not be loaded for every clip, so their data is missing or incomplete:\n${r.skipped.join('\n')}` : undefined;
        setResult(r ? { ok: true, text: `Saved ${output} (${r.rows} rows, ${r.columns} data columns)`, log: missing, file: output } : { ok: false, text: 'Cancelled.' });
        return;
      }
      for (const c of clips) {
        const out = outFor(c);
        setCurrent(clips.length > 1 ? `${c.name} (${clips.indexOf(c) + 1}/${clips.length})` : c.name);
        setProgress(null);
        const r = await runExport(project, {
          mode, clip: c, sync: daySyncFor(st, c), output: out,
          start: allDay ? 0 : start, end: allDay ? c.duration : end,
          codec, quality, proresQ, halfRate, overlayFormat: format, webmQ,
        }, setProgress, () => cancel.current);
        if (r.cancelled) { setResult({ ok: false, text: 'Cancelled.' }); return; }
        if (!r.ok) { setResult({ ok: false, text: `ffmpeg failed on ${c.name}.`, log: r.log }); return; }
        setResult({ ok: true, text: `Saved ${out}`, file: out });
      }
      if (clips.length > 1) setResult({ ok: true, text: `Exported ${clips.length} clips to ${outDir}`, file: outDir + sep(output) + baseName(defaultOutput(clips[0], mode, format)) });
    } catch (e) {
      setResult({ ok: false, text: (e as Error).message });
    } finally {
      setRunning(false);
    }
  };

  const frames = Math.round((end - start) * (clip.fpsNum / clip.fpsDen));
  return (
    <div className="modal-bg">
      <div className="modal">
        <h2>Export</h2>
        <div className="seg" style={{ marginBottom: 12 }}>
          <button className={mode === 'overlay' ? 'on' : ''} onClick={() => switchMode('overlay')} disabled={running} title="Only the widgets on a transparent background, to place over the video in a video editor">Overlay only (transparent)</button>
          <button className={mode === 'full' ? 'on' : ''} onClick={() => switchMode('full')} disabled={running} title="The original video with the widgets on top, ready to share">Video with overlay</button>
          <button className={mode === 'data' ? 'on' : ''} onClick={() => switchMode('data')} disabled={running} title="The boat data as a table with the time in the video on every row, to find moments while editing">Data (CSV)</button>
        </div>
        <div className="hint" style={{ marginTop: 0 }}>
          {mode === 'data'
            ? 'A table with the boat data at each moment of the original clip: file, time in the video, frame, UTC time and every channel that has data. Use it to find highlights: in a spreadsheet, or with an AI assistant that controls your video editor.'
            : mode === 'overlay'
            ? png
              ? 'Transparent PNG frames (frame_000000.png, …) at the clip\'s resolution. Import the folder as an image sequence at the clip\'s frame rate, on the track above the clip, both starting at frame 0.'
              : 'Transparent video at the clip\'s resolution and frame rate. Put it on the track above the clip in your editor, both starting at frame 0.'
            : 'Burns the overlay into the video and keeps the audio.'}
        </div>
        <div className="form">
          <label>Clips</label>
          <Check value={allDay} onChange={switchAllDay} label={`all ${dayClips.length} clip(s) of ${dayKey(clip)}`} />
          {!allDay && (<>
            <label>Range (s)</label>
            <div className="row"><Num value={start} step={1} min={0} onChange={(v) => setStart(Math.max(0, Math.min(v, end)))} /><Num value={end} step={1} onChange={(v) => setEnd(Math.min(clip.duration, Math.max(v, start)))} /></div>
            <label />
            <span className="hint" style={{ margin: 0 }}>{fmtDuration(end - start)}{mode !== 'data' && ` · ${frames} frames · ${clip.width}×${clip.height}`}</span>
          </>)}
          {mode === 'data' && (<>
            <label>One row per</label>
            <Select value={String(step)} onChange={(v) => setStep(Number(v))} options={[['1', 'second (best for finding highlights)'], ['0.5', 'half second'], ['0.1', '0.1 second (big file)']]} />
          </>)}
          {mode === 'full' && (<>
            <label>Encoder</label>
            <div className="row">
              <Select<Codec> value={codec} onChange={setCodec} options={(codecs ?? ['libx264']).map((c) => [c, CODEC_LABELS[c]] as [Codec, string])} />
              {!codecs && <span className="hint" style={{ margin: 0, flex: '0 0 auto' }}>checking GPU…</span>}
            </div>
            <label>Quality</label>
            <div className="row"><Num value={quality} min={10} max={35} onChange={setQuality} /><span className="hint" style={{ margin: 0 }}>lower = better (18 ≈ visually lossless)</span></div>
          </>)}
          {mode === 'overlay' && (<>
            <label>Format</label>
            <Select<OverlayFormat> value={format} onChange={switchFormat} options={(Object.keys(FORMAT_LABELS) as OverlayFormat[]).map((f) => [f, FORMAT_LABELS[f]] as [OverlayFormat, string])} />
          </>)}
          {mode === 'overlay' && format === 'prores' && (<>
            <label>ProRes q</label>
            <div className="row"><Num value={proresQ} min={2} max={31} onChange={setProresQ} /><span className="hint" style={{ margin: 0 }}>lower = bigger file</span></div>
          </>)}
          {mode === 'overlay' && format === 'webm' && (<>
            <label>Quality</label>
            <div className="row"><Num value={webmQ} min={4} max={50} onChange={setWebmQ} /><span className="hint" style={{ margin: 0 }}>lower = better, bigger file</span></div>
          </>)}
          {mode !== 'data' && (<>
            <label>Overlay rate</label>
            <Check value={halfRate} onChange={setHalfRate} label={`half (${Math.round(clip.fpsNum / clip.fpsDen / 2)} fps, each frame twice): about twice as fast`} />
          </>)}
          <label>{allDay && mode !== 'data' ? 'Folder of' : png ? 'Frames folder' : 'Save to'}</label>
          <div className="row"><input type="text" value={output} onChange={(e) => setOutput(e.target.value)} /><button onClick={browse} title="Choose where to save the file" style={{ flex: '0 0 auto' }}>Browse…</button></div>
        </div>

        {running && (
          <div>
            <div className="progress"><div style={{ width: `${progress ? (progress.frame / progress.frames) * 100 : 0}%` }} /></div>
            <div className="hint">{current} — {progress ? `frame ${progress.frame}/${progress.frames} · ${progress.fps.toFixed(1)} fps · ${fmtDuration(progress.eta)} left` : 'loading data…'}</div>
          </div>
        )}
        {result && (
          <div style={{ marginTop: 10 }}>
            <div className={result.ok ? 'hint' : 'err'} style={{ color: result.ok ? 'var(--ok)' : undefined }}>{result.text}</div>
            {result.log && <pre className="log">{result.log}</pre>}
          </div>
        )}
        <div className="actions">
          {result?.ok && result.file && <button onClick={() => window.api.showItem(result.file!)} title="Show the exported file in Explorer">Show in folder</button>}
          {running
            ? <button onClick={() => { cancel.current = true; }} title="Stop the export">Cancel export</button>
            : <><button onClick={onClose} title="Close this window">Close</button><button className="primary" onClick={go} title="Start the export with these settings">Export</button></>}
        </div>
      </div>
    </div>
  );
}
