// Data source settings: InfluxDB 1.x / 2.x, CSV / GPX files, or demo data. Used by the setup screen and the Data tab.
import { useEffect, useState } from 'react';
import type { InfluxInfo } from '../api';
import type { InfluxConfig, SourceKind } from '../core/types.ts';
import { useStore } from '../store.ts';
import { Select, Text } from './fields.tsx';

export const SOURCE_LABELS: Record<SourceKind, string> = {
  influx1: 'InfluxDB 1.x (signalk-to-influxdb)',
  influx2: 'InfluxDB 2.x (signalk-to-influxdb2)',
  file: 'CSV / GPX files',
  demo: 'Demo data (try the app)',
};

/** Key under which a password / token is stored encrypted, next to the server URL. */
export const secretUser = (cfg: InfluxConfig) => (cfg.kind === 'influx2' ? 'token@' + (cfg.org ?? '') : cfg.username ?? '');

/** Writes source settings. Setup, not an edit: Ctrl+Z doesn't undo it, and loaded data is dropped. */
export function patchSource(patch: Partial<InfluxConfig>) {
  useStore.setState((s) => ({ project: { ...s.project, influx: { ...s.project.influx, ...patch } } }));
}

/** Tests the connection; on success remembers what the source offers and picks the own vessel. */
export async function testSource(cfg: InfluxConfig): Promise<InfluxInfo> {
  const info = await window.api.influxInfo(cfg);
  useStore.getState().setInfluxInfo(info);
  if (info.selfContext && (!cfg.context || !info.contexts.includes(cfg.context))) patchSource({ context: info.selfContext });
  return info;
}

export function SourceForm({ onConnected }: { onConnected?: (info: InfluxInfo) => void }) {
  const cfg = useStore((s) => s.project.influx);
  const info = useStore((s) => s.influxInfo);
  const kind: SourceKind = cfg.kind ?? 'influx1';
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const c = patchSource;

  const test = async () => {
    setBusy(true); setErr('');
    try { onConnected?.(await testSource(useStore.getState().project.influx)); }
    catch (e) { setErr((e as Error).message); useStore.getState().setInfluxInfo(null); }
    setBusy(false);
  };
  // Files and demo data need no typing: check them straight away.
  useEffect(() => { if (kind === 'demo' || (kind === 'file' && cfg.files?.length)) test(); }, [kind, cfg.files]); // eslint-disable-line react-hooks/exhaustive-deps

  // Is a password / token stored (encrypted) for this server? Then an empty field means "use the saved one".
  const [saved, setSaved] = useState(false);
  const user = secretUser(cfg);
  useEffect(() => {
    let live = true;
    if (!user || (kind !== 'influx1' && kind !== 'influx2')) { setSaved(false); return; }
    window.api.passwordHas(cfg.url, user).then((h) => { if (live) setSaved(h); }).catch(() => {});
    return () => { live = false; };
  }, [cfg.url, user, cfg.password, kind]);

  const addFiles = async () => {
    const f = await window.api.openDataFiles();
    if (f.length) c({ files: [...new Set([...(cfg.files ?? []), ...f])] });
  };

  return (
    <>
      <div className="form">
        <label>Source</label>
        <Select<SourceKind> value={kind} onChange={(k) => { c({ kind: k, context: '' }); useStore.getState().setInfluxInfo(null); setErr(''); }}
          options={(Object.keys(SOURCE_LABELS) as SourceKind[]).map((k) => [k, SOURCE_LABELS[k]] as [SourceKind, string])} />
        {(kind === 'influx1' || kind === 'influx2') && (<>
          <label>URL</label><Text value={cfg.url} placeholder="http://localhost:8086" onChange={(v) => c({ url: v })} />
          {kind === 'influx2' && (<><label>Organization</label><Text value={cfg.org ?? ''} onChange={(v) => c({ org: v })} /></>)}
          {kind === 'influx1'
            ? (<><label>User</label><Text value={cfg.username ?? ''} placeholder="(none)" onChange={(v) => c({ username: v })} />
              <label>Password</label><input type="password" value={cfg.password ?? ''} placeholder={saved ? 'saved, encrypted' : ''} onChange={(e) => c({ password: e.target.value })} /></>)
            : (<><label>API token</label><input type="password" value={cfg.password ?? ''} placeholder={saved ? 'saved, encrypted' : 'read access to the bucket'} onChange={(e) => c({ password: e.target.value })} /></>)}
          <label>{kind === 'influx2' ? 'Bucket' : 'Database'}</label>
          {info?.databases.length
            ? <Select value={cfg.db} onChange={(v) => c({ db: v })} options={[...new Set([cfg.db, ...info.databases.filter((d) => d !== '_internal')])].filter(Boolean)} />
            : <Text value={cfg.db} placeholder={kind === 'influx2' ? 'signalk' : 'signalk'} onChange={(v) => c({ db: v })} />}
          <label>Vessel</label>
          <select value={cfg.context} onChange={(e) => c({ context: e.target.value })}>
            <option value="">(all — not recommended)</option>
            {[...new Set([cfg.context, ...(info?.contexts ?? [])])].filter(Boolean).map((x) => (
              <option key={x} value={x}>{x === info?.selfContext ? '★ ' : ''}{x}</option>
            ))}
          </select>
        </>)}
      </div>
      {kind === 'file' && (
        <div style={{ marginTop: 8 }}>
          {(cfg.files ?? []).map((f) => (
            <div key={f} className="row" style={{ alignItems: 'center' }}>
              <span className="mono" style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={f}>{f.split(/[\\/]/).pop()}</span>
              <button onClick={() => c({ files: cfg.files!.filter((x) => x !== f) })} title="Remove this file from the list">Remove</button>
            </div>
          ))}
          <button onClick={addFiles} title="Choose CSV or GPX files with boat data">+ Add CSV / GPX files</button>
          <div className="hint">CSV: a <span className="mono">time</span> column (UTC) and one column per Signal K path in Signal K units, e.g. <span className="mono">navigation.speedOverGround</span> in m/s; <span className="mono">path:field</span> for other fields. GPX: the track gives position, speed and course.</div>
        </div>
      )}
      {kind === 'demo' && <div className="hint">A made-up boat sailing upwind and tacking every 10 minutes, on any date: try the widgets without your own data. Auto-sync won't match it.</div>}
      {kind !== 'demo' && (
        <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
          <button className="primary" onClick={test} disabled={busy} title={kind === 'file' ? 'Read the files and show which data they contain' : 'Connect and show which data the source has'}>{kind === 'file' ? 'Read files' : 'Test connection'}</button>
        </div>
      )}
      {info && <div className="hint">{kind === 'file' || kind === 'demo' ? `Ready: ${info.version}` : `Connected: InfluxDB ${info.version ?? ''}`} · {info.measurements.length} Signal K paths{info.selfContext && kind.startsWith('influx') ? ' · ★ = own vessel' : ''}</div>}
      {err && <div className="err">{err}</div>}
    </>
  );
}
