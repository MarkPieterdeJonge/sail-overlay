import { useState } from 'react';
import { sample } from '../core/series.ts';
import { cameraStart, dataTime, dayKey, defaultDaySync, fmtDuration, fmtOffset, fmtUtc } from '../core/time.ts';
import type { Clip, TimeSource } from '../core/types.ts';
import { dataStore } from '../data.ts';
import { currentClip, daySyncFor, useStore } from '../store.ts';
import { AutoSync } from './AutoSync.tsx';
import { Num, Select } from './fields.tsx';
import { fps, playhead, useDataVersion, usedChannels } from './helpers.ts';

export function LeftPanel() {
  return (
    <div className="side">
      <Clips />
      <SyncPanel />
    </div>
  );
}

function Clips() {
  const clips = useStore((s) => s.project.clips);
  const days = useStore((s) => s.project.days);
  const clipId = useStore((s) => s.clipId);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState('');

  const add = async () => {
    const files = await window.api.openVideos();
    if (!files.length) return;
    setErr('');
    const out: Omit<Clip, 'id'>[] = [];
    for (const [i, f] of files.entries()) {
      setBusy(`Reading ${i + 1}/${files.length}…`);
      try {
        const p = await window.api.probe(f);
        out.push({ path: p.path, name: p.name, duration: p.duration, fpsNum: p.fpsNum, fpsDen: p.fpsDen, width: p.width, height: p.height, codec: p.codec, hasAudio: p.hasAudio, times: p.times, proxyPath: null });
      } catch (e) {
        setErr((x) => x + `${f}: ${(e as Error).message}\n`);
      }
    }
    setBusy(null);
    useStore.getState().addClips(out);
  };

  const groups = new Map<string, Clip[]>();
  for (const c of clips) {
    const d = dayKey(c);
    if (!groups.has(d)) groups.set(d, []);
    groups.get(d)!.push(c);
  }

  return (
    <div className="section">
      <h3><span className="grow">Videos</span><button className="small" onClick={add} disabled={!!busy} title="Add video clips (MP4 / MOV)">+ Add videos</button></h3>
      {busy && <div className="hint">{busy}</div>}
      {err && <div className="err">{err}</div>}
      {!clips.length && !busy && <div className="hint">Add your video clips. Clips from the same day share one time sync.</div>}
      {[...groups].map(([day, cs]) => (
        <div className="day" key={day}>
          <div className="dayhead">{day} · offset {fmtOffset((days[day] ?? defaultDaySync()).offset)}</div>
          {cs.map((c) => {
            const start = cameraStart(c, days[day] ?? defaultDaySync());
            return (
              <div key={c.id} className={'clip' + (c.id === clipId ? ' sel' : '')} onClick={() => useStore.getState().selectClip(c.id)}>
                <span className="name" title={c.path}>{c.name}</span>
                <button className="small ghost" title="Remove from project" onClick={(e) => { e.stopPropagation(); useStore.getState().removeClip(c.id); }}>×</button>
                <span className="meta">
                  {start !== null ? fmtUtc(start) : <span className="warn">no timestamp</span>} · {fmtDuration(c.duration)} · {c.width}×{c.height} · {fps(c).toFixed(2)} fps
                  {c.syncTrim ? <span title="Fine-tune from auto-sync, on top of the day offset"> · {c.syncTrim > 0 ? '+' : ''}{c.syncTrim.toFixed(2)} s</span> : null}
                </span>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function SyncPanel() {
  const clip = useStore(currentClip);
  const sync = useStore((s) => daySyncFor(s, currentClip(s)));
  const nClips = useStore((s) => { const c = currentClip(s); return c ? s.project.clips.filter((x) => dayKey(x) === dayKey(c)).length : 0; });
  const channels = useStore((s) => s.project.channels);
  const videoTime = useStore((s) => s.videoTime);
  const matchMark = useStore((s) => s.matchMark);
  useDataVersion();
  const [clock, setClock] = useState('');
  const [clockErr, setClockErr] = useState('');
  if (!clip) return null;
  const day = dayKey(clip);
  const patch = useStore.getState().patchDay;
  const set = (offset: number) => patch(day, { offset: Math.round(offset * 1000) / 1000 });
  const frame = 1 / fps(clip);
  const nudges: [string, number][] = [['-1h', -3600], ['-1m', -60], ['-10s', -10], ['-1s', -1], ['+1h', 3600], ['+1m', 60], ['+10s', 10], ['+1s', 1], ['-0.1s', -0.1], ['-1f', -frame], ['+1f', frame], ['+0.1s', 0.1]];

  const now = dataTime(clip, sync, videoTime);
  const tzMin = new Date(now).getTimezoneOffset(); // local machine zone at that date, e.g. -120 in CEST
  const shown = usedChannels(useStore.getState().project); // only these are loaded
  const probe = shown.find((c) => c.id === 'sog') ?? shown[0] ?? channels[0];
  const hasData = Number.isFinite(sample(dataStore.series(probe), now, 10000));

  const setFromClock = () => {
    const m = /^(\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?$/.exec(clock.trim());
    if (!m) { setClockErr('Use HH:MM:SS'); return; }
    const secs = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] ?? 0);
    const d = new Date(now);
    const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    // Pick the candidate (yesterday / today / tomorrow) closest to the current guess.
    const target = [-1, 0, 1].map((k) => midnight + k * 86400e3 + secs * 1000).sort((x, y) => Math.abs(x - now) - Math.abs(y - now))[0];
    set(sync.offset + (target - now) / 1000);
    setClockErr('');
  };

  const sourceLabel = (s: TimeSource) => `${s === 'metadata' ? 'File metadata' : s === 'filename' ? 'File name' : 'SRT sidecar'}: ${clip.times[s] ?? '—'}`;

  return (
    <div className="section">
      <h3>Time sync · {day} · {nClips} clip{nClips === 1 ? '' : 's'}</h3>
      <div className="form">
        <label>Camera time</label>
        <Select<TimeSource> value={sync.timeSource} onChange={(v) => patch(day, { timeSource: v })} options={(['metadata', 'filename', 'srt'] as const).map((s) => [s, sourceLabel(s)])} />
        {sync.timeSource === 'metadata' && (<>
          <label>Time marks</label>
          <Select value={sync.timeRef} onChange={(v) => patch(day, { timeRef: v as 'start' | 'end' })} options={[['start', 'start of recording'], ['end', 'end of recording']]} />
        </>)}
      </div>

      <div className="offset mono" title="Added to the camera time to get UTC">{fmtOffset(sync.offset)}</div>
      <div className="nudges">
        {nudges.map(([l, d]) => <button key={l} onClick={() => set(sync.offset + d)} title={`Change the offset by ${l.replace(/f$/, ' frame').replace(/h$/, ' hour').replace(/m$/, ' minute').replace(/s$/, ' s')}`}>{l}</button>)}
      </div>
      <div className="form" style={{ marginTop: 8 }}>
        <label>Offset (s)</label>
        <Num value={sync.offset} step={0.1} onChange={set} />
      </div>

      <div className="hint" style={{ marginTop: 10 }}>
        Data at this frame: {hasData ? <span style={{ color: 'var(--ok)' }}>yes</span> : <span style={{ color: 'var(--warn)' }}>{dataStore.status === 'loading' ? 'loading…' : 'none — check the offset'}</span>}
      </div>

      <AutoSync clip={clip} sync={sync} />

      <h3 style={{ marginTop: 12 }}>Manual sync</h3>
      <div className="hint" style={{ marginTop: 0 }}>
        DJI clips store UTC at the start of recording, but the camera clock can be a minute off: Auto-sync finds that. Only use the button below if a camera writes local time labelled as UTC (data is then hours off).
      </div>
      <button style={{ width: '100%' }} onClick={() => set(tzMin * 60)} title="Sets the offset to this PC's time zone difference. Only for cameras that write local time labelled as UTC.">
        Camera clock is local time (UTC{tzMin <= 0 ? '+' : '-'}{Math.abs(tzMin / 60)})
      </button>
      <div className="hint">At this frame the real UTC time is (e.g. read from a GPS / phone clock in the shot):</div>
      <div className="form" style={{ gridTemplateColumns: '1fr auto' }}>
        <input type="text" placeholder="HH:MM:SS" value={clock} onChange={(e) => setClock(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && setFromClock()} />
        <button onClick={setFromClock} title="Set the offset so this frame matches the UTC time you typed">Set</button>
      </div>
      {clockErr && <div className="err">{clockErr}</div>}
      <div className="hint">Or match an event (a tack, a wave, a gust): pause on it, then click the same moment in the graph below.</div>
      <button style={{ width: '100%' }} className={matchMark !== null ? 'primary' : ''} title="Pause on a clear moment (a tack, a wave), click this, then click the same moment in the graph below"
        onClick={() => useStore.getState().setMatchMark(matchMark !== null ? null : dataTime(clip, sync, playhead.t))}>
        {matchMark !== null ? 'Cancel matching' : 'Match event at this frame'}
      </button>
      <div className="hint">The offset applies to every clip from {day}.</div>
    </div>
  );
}
