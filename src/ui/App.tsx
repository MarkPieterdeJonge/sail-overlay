import { useEffect, useState } from 'react';
import { newProject } from '../core/defaults.ts';
import { dataTime } from '../core/time.ts';
import type { Project } from '../core/types.ts';
import { dataStore } from '../data.ts';
import { currentClip, daySyncFor, useStore } from '../store.ts';
import { ExportDialog } from './ExportDialog.tsx';
import { SETUP_KEY, SetupDialog } from './SetupDialog.tsx';
import { secretUser } from './SourceForm.tsx';
import { fps, playhead, useDataVersion, usedChannels } from './helpers.ts';
import { LeftPanel } from './LeftPanel.tsx';
import { RightPanel } from './RightPanel.tsx';
import { Timeline } from './Timeline.tsx';
import { Transport, Viewer } from './Viewer.tsx';

export function App() {
  const [exporting, setExporting] = useState(false);
  const [setup, setSetup] = useState(() => !localStorage.getItem(SETUP_KEY));
  useDataLoader();
  useAutoConnect();
  usePasswordKeeper();
  useKeyboard();
  return (
    <div className="app">
      <TopBar onExport={() => setExporting(true)} />
      <div className="main">
        <LeftPanel />
        <div className="center">
          <Viewer />
          <div><Transport /><Timeline /></div>
        </div>
        <RightPanel />
      </div>
      {exporting && <ExportDialog onClose={() => setExporting(false)} />}
      {setup && <SetupDialog onClose={() => { localStorage.setItem(SETUP_KEY, '1'); setSetup(false); }} />}
    </div>
  );
}

function TopBar({ onExport }: { onExport: () => void }) {
  const path = useStore((s) => s.projectPath);
  const dirty = useStore((s) => s.dirty);
  const hasClip = useStore((s) => !!currentClip(s));
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  useDataVersion();
  const st = useStore.getState();

  return (
    <div className="topbar">
      <span className="title">⛵ Sail Overlay</span>
      <button title="Start a new, empty project" onClick={() => { if (!dirty || confirm('Discard unsaved changes?')) st.setProject(newProject()); }}>New</button>
      <button onClick={openProject} title="Open a saved project">Open…</button>
      <button onClick={() => saveProject(false)} title="Save the project (Ctrl+S)">Save</button>
      <button onClick={() => saveProject(true)} title="Save the project under a new name (Ctrl+Shift+S)">Save as…</button>
      <button onClick={() => st.undo()} disabled={!canUndo} title="Undo (Ctrl+Z)">↶ Undo</button>
      <button onClick={() => st.redo()} disabled={!canRedo} title="Redo (Ctrl+Y / Ctrl+Shift+Z)">↷ Redo</button>
      <span className="status" title={path ?? ''}>{path ? path.split(/[\\/]/).pop() : 'Unsaved project'}{dirty ? ' •' : ''}</span>
      <span className="spacer" />
      <span className="status">
        <span className={'dot ' + (dataStore.status === 'ok' ? 'ok' : dataStore.status === 'error' ? 'err' : dataStore.status === 'loading' ? 'loading' : '')} />
        {dataStore.status === 'loading' ? 'Loading data…' : dataStore.status === 'error' ? 'Data error (see Data tab)' : dataStore.status === 'ok' ? 'Data loaded' : 'No data yet'}
      </span>
      <button className="primary" disabled={!hasClip} onClick={onExport} title={hasClip ? 'Save the overlay, or the video with overlay, to a file' : 'Add a video first'}>Export…</button>
    </div>
  );
}

async function saveProject(as: boolean) {
  const st = useStore.getState();
  let file = st.projectPath;
  if (as || !file) {
    file = await window.api.saveFileDialog({ title: 'Save project', defaultPath: file ?? 'sailing.sailoverlay.json', filters: [{ name: 'Sail Overlay project', extensions: ['json'] }] });
    if (!file) return;
  }
  // Don't store the InfluxDB password in project files.
  const p: Project = { ...st.project, influx: { ...st.project.influx, password: undefined } };
  await window.api.saveProject(file, JSON.stringify(p, null, 2));
  st.markSaved(file);
}

async function openProject() {
  const r = await window.api.openProject();
  if (!r) return;
  try {
    const p = JSON.parse(r.json) as Project;
    if (p.version !== 1 || !Array.isArray(p.widgets)) throw new Error('Not a Sail Overlay project');
    const st = useStore.getState();
    p.influx = { ...p.influx, password: p.influx.password ?? st.project.influx.password };
    st.setProject(p, r.path);
  } catch (e) {
    alert((e as Error).message);
  }
}

/** Keep the data for the current clip (with the current offset) loaded. */
function useDataLoader() {
  const clip = useStore(currentClip);
  const sync = useStore((s) => daySyncFor(s, currentClip(s)));
  const influx = useStore((s) => s.project.influx);
  const channels = useStore((s) => s.project.channels);
  // Only the channels that visible widgets show (as a string, so moving a widget doesn't trigger a reload).
  const used = useStore((s) => usedChannels(s.project).map((c) => c.id).join('\n'));
  useEffect(() => {
    dataStore.setConfig(influx);
    if (!clip || !influx.context) return;
    const ids = new Set(used.split('\n'));
    const h = setTimeout(() => {
      dataStore.ensure(influx, channels.filter((c) => ids.has(c.id)), dataTime(clip, sync, 0), dataTime(clip, sync, clip.duration));
    }, 250);
    return () => clearTimeout(h);
  }, [clip, sync, influx, channels, used]);
}

/**
 * Saves a typed InfluxDB password encrypted for this Windows user (main process), instead of in the autosave.
 * A password from an older autosave is moved there too: the next autosave no longer contains it.
 */
function usePasswordKeeper() {
  const url = useStore((s) => s.project.influx.url);
  const user = useStore((s) => secretUser(s.project.influx)); // InfluxDB 1.x user, or the 2.x token's organization
  const password = useStore((s) => s.project.influx.password);
  useEffect(() => {
    if (password === undefined || !user) return;
    const h = setTimeout(() => {
      window.api.passwordSet(url, user, password).catch((e: Error) => console.warn(e.message));
    }, 600);
    return () => clearTimeout(h);
  }, [url, user, password]);
}

/** On start, detect the own vessel's Signal K context so data can load without any setup. */
function useAutoConnect() {
  useEffect(() => {
    const st = useStore.getState();
    window.api.influxInfo(st.project.influx).then((info) => {
      st.setInfluxInfo(info);
      const cur = useStore.getState().project.influx;
      // Not through update(): this is setup, not an edit, so Ctrl+Z must not undo it.
      if (!cur.context && info.selfContext) useStore.setState((s) => ({ project: { ...s.project, influx: { ...s.project.influx, context: info.selfContext! } } }));
    }).catch(() => { /* shown when the user tests the connection */ });
  }, []);
}

function useKeyboard() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Undo / redo work everywhere, also while a settings field has focus.
      if (e.ctrlKey && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'z' && !e.shiftKey) { e.preventDefault(); useStore.getState().undo(); return; }
        if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); useStore.getState().redo(); return; }
        if (k === 's') { e.preventDefault(); saveProject(e.shiftKey); return; } // also while typing in a field
      }
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      const st = useStore.getState();
      const clip = currentClip(st);
      if (e.key === ' ' && clip) { e.preventDefault(); st.setPlaying(!st.playing); return; }
      if (e.key.toLowerCase() === 'm' && !e.ctrlKey && !e.altKey) { st.setAudio({ muted: !st.muted }); return; }
      if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && clip && !st.widgetId) {
        e.preventDefault();
        const d = (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 1 : 1 / fps(clip));
        st.setPlaying(false);
        st.seek(Math.max(0, Math.min(clip.duration, playhead.t + d)));
        return;
      }
      if (e.ctrlKey && e.key.toLowerCase() === 'a') { e.preventDefault(); st.selectWidgets(st.project.widgets.filter((w) => w.visible).map((w) => w.id)); return; }
      if (st.widgetId) {
        const ids = [st.widgetId, ...st.extraIds];
        const sel = st.project.widgets.filter((x) => ids.includes(x.id));
        if (!sel.length) return;
        const step = e.shiftKey ? 0.01 : 0.001;
        const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
        if (moves[e.key]) {
          e.preventDefault();
          const [dx, dy] = moves[e.key];
          st.patchWidgets(Object.fromEntries(sel.map((w) => [w.id, { x: w.x + dx, y: w.y + dy }])));
        } else if (e.key === 'Delete') for (const w of sel) st.removeWidget(w.id);
        else if (e.key === 'Escape') st.selectWidget(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
