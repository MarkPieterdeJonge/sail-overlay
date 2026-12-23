// Auto-sync panel: matches the camera's own motion (DJI attitude stream) with the boat's logged roll / pitch
// and sets the day offset, plus a small per-clip fine-tune for the camera's whole-second timestamps.
import { useEffect, useState } from 'react';
import { autoSync, planDay, type SyncMatch } from '../core/autosync.ts';
import { SIGNALK_CHANNELS } from '../core/defaults.ts';
import { dataTime, dayKey, fmtOffset } from '../core/time.ts';
import type { Channel, Clip, DaySync, Project } from '../core/types.ts';
import { DataStore } from '../data.ts';
import { useStore } from '../store.ts';
import { Select } from './fields.tsx';

type Range = '60' | '900' | '3600';
interface Row { clip: Clip; match: SyncMatch | null; total: number; note?: string }

const channelFor = (p: Project, id: 'roll' | 'pitch'): Channel =>
  p.channels.find((c) => c.id === id) ?? SIGNALK_CHANNELS.find((c) => c.id === id)!;

/** Finds the full offset (day offset + fine-tune) for one clip. */
async function matchClip(project: Project, clip: Clip, sync: DaySync, range: number, status: (s: string) => void): Promise<Row> {
  const current = sync.offset + (clip.syncTrim ?? 0);
  status(`${clip.name}: reading camera motion…`);
  const motion = await window.api.cameraMotion(clip.path);
  if (!motion) return { clip, match: null, total: current, note: 'no camera motion in this file (DJI Action 2 only)' };
  status(`${clip.name}: loading boat roll / pitch…`);
  const t0 = dataTime(clip, sync, 0);
  const data = new DataStore();
  const roll = channelFor(project, 'roll'), pitch = channelFor(project, 'pitch');
  await data.ensure(project.influx, [roll, pitch], t0 - range * 1000, t0 + (clip.duration + range) * 1000);
  if (data.status === 'error') throw new Error(data.error);
  const series = { roll: data.series(roll), pitch: data.series(pitch) };
  if (!series.roll?.t.length && !series.pitch?.t.length) return { clip, match: null, total: current, note: 'no roll / pitch data within the search range' };
  status(`${clip.name}: matching…`);
  await new Promise((r) => setTimeout(r, 0)); // let the status line paint before the number crunching
  const match = autoSync(motion, series, t0, range);
  return { clip, match, total: Math.round((current + match.lag) * 1000) / 1000 };
}

/** Short offset for the result list: seconds up to 10 min, h:mm:ss beyond. */
const short = (s: number) => (Math.abs(s) < 600 ? `${s > 0 ? '+' : ''}${s.toFixed(2)} s` : fmtOffset(s));

const label = (r: Row) => {
  if (!r.match) return r.note ?? 'no result';
  const q = Math.abs(r.match.r).toFixed(2);
  if (r.match.confidence === 'none') return `no clear match (${q})`;
  return `${short(r.total)} · match ${q}${r.match.confidence === 'weak' ? ' · weak' : ''}`;
};

export function AutoSync({ clip, sync }: { clip: Clip; sync: DaySync }) {
  const [range, setRange] = useState<Range>('900');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [summary, setSummary] = useState('');
  const [forced, setForced] = useState(false);
  const day = dayKey(clip);
  const nDay = useStore((s) => s.project.clips.filter((c) => dayKey(c) === day).length);

  useEffect(() => window.api.onMotionProgress(({ progress }) => {
    setStatus((s) => s.replace(/reading camera motion….*/, `reading camera motion… ${Math.round(progress * 100)}%`));
  }), []);
  useEffect(() => { setRows([]); setSummary(''); setStatus(''); }, [day]);

  const run = async (all: boolean) => {
    setBusy(true); setRows([]); setSummary(''); setStatus(''); setForced(false);
    const st = useStore.getState();
    const project = st.project;
    const clips = all ? project.clips.filter((c) => dayKey(c) === day) : [clip];
    const out: Row[] = [];
    try {
      for (const c of clips) {
        out.push(await matchClip(project, c, sync, Number(range), setStatus));
        setRows([...out]);
      }
      if (all) applyDay(out);
      else applyClip(out[0], false);
    } catch (e) {
      setSummary('Auto-sync failed: ' + (e as Error).message);
    } finally {
      setBusy(false); setStatus('');
    }
  };

  /** One clip: its result becomes the day offset; its own fine-tune resets. Other clips keep theirs. */
  const applyClip = (r: Row, force: boolean) => {
    if (!r.match || r.match.confidence === 'none' || (r.match.confidence === 'weak' && !force)) {
      setSummary(r.match?.confidence === 'weak' ? 'Weak match: not applied. Check it on the graph, or apply anyway.' : 'Nothing applied.');
      return;
    }
    useStore.getState().update((p) => ({
      ...p,
      days: { ...p.days, [day]: { ...(p.days[day] ?? sync), offset: r.total } },
      clips: p.clips.map((c) => (c.id === r.clip.id ? { ...c, syncTrim: undefined } : c)),
    }));
    if (force) setForced(true);
    setSummary(`Day offset set to ${fmtOffset(r.total)} (Ctrl+Z to undo).`);
  };

  /** Whole day: median of the good clips → day offset; each good clip keeps the rest as fine-tune. */
  const applyDay = (rs: Row[]) => {
    const plan = planDay(rs.map((r) => ({ id: r.clip.id, total: r.total, good: r.match?.confidence === 'good' })));
    if (!plan) { setSummary('No clip matched clearly, so nothing was changed. Try a wider search range.'); return; }
    useStore.getState().update((p) => ({
      ...p,
      days: { ...p.days, [day]: { ...(p.days[day] ?? sync), offset: plan.offset } },
      clips: p.clips.map((c) => (c.id in plan.trims ? { ...c, syncTrim: plan.trims[c.id] || undefined } : c)),
    }));
    const nGood = rs.filter((r) => r.match?.confidence === 'good').length;
    setSummary(`Day offset set to ${fmtOffset(plan.offset)} from ${nGood} of ${rs.length} clips; each fine-tuned by up to ${Math.max(...Object.values(plan.trims).map(Math.abs)).toFixed(2)} s (Ctrl+Z to undo).`
      + (plan.spread > 2 ? ` Clips differ by ${plan.spread.toFixed(1)} s: check them.` : ''));
  };

  const single = rows.length === 1 && !busy ? rows[0] : null;
  return (
    <>
      <h3 style={{ marginTop: 12 }}>Auto-sync</h3>
      <div className="hint" style={{ marginTop: 0 }}>Matches the camera's own motion (DJI Action, GoPro HERO9 or later) with the boat's logged roll and pitch, whichever way the camera is mounted.</div>
      <div className="form" style={{ marginTop: 6 }}>
        <label>Search</label>
        <Select<Range> value={range} onChange={setRange} options={[['60', '±1 min around the current offset'], ['900', '±15 min'], ['3600', '±1 hour']]} />
      </div>
      <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
        <button className="primary" style={{ flex: 1 }} disabled={busy} onClick={() => run(false)} title="Finds the time offset from this clip's camera motion">This clip</button>
        <button style={{ flex: 1 }} disabled={busy || nDay < 2} onClick={() => run(true)} title="Sets the day offset from all clips and fine-tunes each clip">All {nDay} clips of the day</button>
      </div>
      {status && <div className="hint">{status}</div>}
      {rows.length > 0 && (
        <div style={{ marginTop: 6 }}>
          {rows.map((r) => (
            <div key={r.clip.id} className="hint" style={{ margin: '2px 0', display: 'flex', gap: 6 }}>
              <span style={{ flex: '0 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.clip.name}>{r.clip.name}</span>
              <span className="mono" style={{ marginLeft: 'auto', whiteSpace: 'nowrap', color: r.match?.confidence === 'good' ? 'var(--ok)' : 'var(--warn)' }}>{label(r)}</span>
            </div>
          ))}
        </div>
      )}
      {summary && <div className="hint">{summary}</div>}
      {single?.match?.confidence === 'weak' && !forced && <button style={{ width: '100%' }} onClick={() => applyClip(single, true)} title="Use this offset although the match is uncertain. Check the result in the preview.">Apply anyway</button>}
    </>
  );
}
