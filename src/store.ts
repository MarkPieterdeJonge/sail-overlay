import { create } from 'zustand';
import type { InfluxInfo } from './api';
import { newProject, newWidget, uid, withDefaultChannels } from './core/defaults.ts';
import { dataTime, dayKey, defaultDaySync } from './core/time.ts';
import type { Channel, Clip, DaySync, Project, Widget, WidgetType } from './core/types.ts';

const AUTOSAVE = 'sail-overlay:autosave';

function loadAutosave(): { project: Project; path: string | null } | null {
  try {
    const raw = localStorage.getItem(AUTOSAVE);
    if (!raw) return null;
    const j = JSON.parse(raw);
    if (j?.project?.version === 1) return { ...j, project: withDefaultChannels(j.project) };
  } catch { /* ignore */ }
  return null;
}

interface State {
  project: Project;
  projectPath: string | null;
  dirty: boolean;
  clipId: string | null;
  widgetId: string | null;
  /** Further selected widgets besides widgetId (Shift+click / box select); widgetId is the one edited on the right. */
  extraIds: string[];
  videoTime: number; // s within the current clip
  playing: boolean;
  seekRequest: { t: number; n: number } | null;
  proxyProgress: Record<string, number>;
  /** Event matching: data time (ms) of the marked video moment, waiting for a click on the timeline. */
  matchMark: number | null;
  setMatchMark(t: number | null): void;
  influxInfo: InfluxInfo | null;
  setInfluxInfo(i: InfluxInfo | null): void;
  setProxyProgress(file: string, p: number | null): void;

  setProject(p: Project, path?: string | null): void;
  update(fn: (p: Project) => Project): void;
  /** Undo / redo history of project states. */
  past: Project[];
  future: Project[];
  undo(): void;
  redo(): void;
  markSaved(path: string): void;
  selectClip(id: string | null): void;
  selectWidget(id: string | null): void;
  /** Adds / removes a widget from the selection (Shift+click). */
  toggleWidget(id: string): void;
  /** Selects several widgets; the first becomes the primary one. */
  selectWidgets(ids: string[]): void;
  setVideoTime(t: number): void;
  setPlaying(p: boolean): void;
  /** Preview sound (not part of the project, no undo; remembered between runs). Exports always keep the full audio. */
  volume: number; // 0..1
  muted: boolean;
  setAudio(a: { volume?: number; muted?: boolean }): void;
  seek(t: number): void;

  addClips(clips: Omit<Clip, 'id'>[]): void;
  removeClip(id: string): void;
  patchClip(id: string, patch: Partial<Clip>): void;
  patchDay(day: string, patch: Partial<DaySync>): void;

  addWidget(type: WidgetType): void;
  patchWidget(id: string, patch: Partial<Widget>): void;
  /** Changes several widgets in one undo step. */
  patchWidgets(patches: Record<string, Partial<Widget>>): void;
  removeWidget(id: string): void;
  duplicateWidget(id: string): void;
  reorderWidget(id: string, dir: -1 | 1): void;

  patchChannel(id: string, patch: Partial<Channel>): void;
  addChannel(c?: Partial<Channel>): void;
  removeChannel(id: string): void;
}

const initial = loadAutosave();

const AUDIO = 'sail-overlay:audio';
function loadAudio(): { volume: number; muted: boolean } {
  try {
    const j = JSON.parse(localStorage.getItem(AUDIO) ?? '');
    return { volume: typeof j.volume === 'number' ? Math.min(1, Math.max(0, j.volume)) : 1, muted: !!j.muted };
  } catch { return { volume: 1, muted: false }; }
}

const HISTORY = 200;
let lastChange = 0;

/** After undo / redo, drop selections that point at widgets or clips that no longer exist. */
function keepSelection(s: { widgetId: string | null; extraIds: string[]; clipId: string | null }, p: Project) {
  return {
    widgetId: p.widgets.some((w) => w.id === s.widgetId) ? s.widgetId : null,
    extraIds: s.extraIds.filter((id) => p.widgets.some((w) => w.id === id)),
    clipId: p.clips.some((c) => c.id === s.clipId) ? s.clipId : p.clips[0]?.id ?? null,
  };
}

export const useStore = create<State>((set, get) => ({
  project: initial?.project ?? newProject(),
  projectPath: initial?.path ?? null,
  dirty: false,
  clipId: initial?.project.clips[0]?.id ?? null,
  widgetId: null,
  extraIds: [],
  videoTime: 0,
  playing: false,
  seekRequest: null,
  proxyProgress: {},
  matchMark: null,
  setMatchMark: (t) => set({ matchMark: t }),
  influxInfo: null,
  setInfluxInfo: (i) => set({ influxInfo: i }),
  setProxyProgress: (file, p) => set((s) => {
    const next = { ...s.proxyProgress };
    if (p === null) delete next[file]; else next[file] = p;
    return { proxyProgress: next };
  }),

  setProject: (p, path = null) => set({ project: withDefaultChannels(p), projectPath: path, dirty: false, clipId: p.clips[0]?.id ?? null, widgetId: null, extraIds: [], videoTime: 0, past: [], future: [] }),
  update: (fn) => set((s) => {
    const next = fn(s.project);
    if (next === s.project) return {};
    // Changes that follow each other quickly (a drag, typing in a field) become one undo step.
    const now = performance.now();
    const burst = now - lastChange < 500;
    lastChange = now;
    const past = burst && s.past.length ? s.past : [...s.past, s.project].slice(-HISTORY);
    return { project: next, dirty: true, past, future: [] };
  }),
  past: [],
  future: [],
  undo: () => set((s) => {
    if (!s.past.length) return {};
    lastChange = 0;
    const prev = s.past[s.past.length - 1];
    return { project: prev, past: s.past.slice(0, -1), future: [s.project, ...s.future], dirty: true, ...keepSelection(s, prev) };
  }),
  redo: () => set((s) => {
    if (!s.future.length) return {};
    lastChange = 0;
    const next = s.future[0];
    return { project: next, past: [...s.past, s.project], future: s.future.slice(1), dirty: true, ...keepSelection(s, next) };
  }),
  markSaved: (path) => set({ projectPath: path, dirty: false }),
  selectClip: (id) => set({ clipId: id, videoTime: 0, playing: false }),
  selectWidget: (id) => set({ widgetId: id, extraIds: [] }),
  toggleWidget: (id) => set((s) => {
    const all = [s.widgetId, ...s.extraIds].filter((x): x is string => !!x);
    const next = all.includes(id) ? all.filter((x) => x !== id) : [...all, id];
    return { widgetId: next[0] ?? null, extraIds: next.slice(1) };
  }),
  selectWidgets: (ids) => set({ widgetId: ids[0] ?? null, extraIds: ids.slice(1) }),
  setVideoTime: (t) => set({ videoTime: t }),
  setPlaying: (p) => set({ playing: p }),
  ...loadAudio(),
  setAudio: (a) => set((s) => {
    const next = { volume: Math.min(1, Math.max(0, a.volume ?? s.volume)), muted: a.muted ?? s.muted };
    localStorage.setItem(AUDIO, JSON.stringify(next));
    return next;
  }),
  seek: (t) => set((s) => ({ seekRequest: { t, n: (s.seekRequest?.n ?? 0) + 1 }, videoTime: t })),

  addClips: (clips) => {
    const existing = new Set(get().project.clips.map((c) => c.path));
    const fresh: Clip[] = clips.filter((c) => !existing.has(c.path)).map((c) => ({ ...c, id: uid() }));
    if (!fresh.length) return;
    get().update((p) => {
      const days = { ...p.days };
      for (const c of fresh) { const d = dayKey(c); if (!days[d]) days[d] = defaultDaySync(); }
      const all = [...p.clips, ...fresh].sort((a, b) => dataTime(a, defaultDaySync(), 0) - dataTime(b, defaultDaySync(), 0));
      return { ...p, clips: all, days };
    });
    if (!get().clipId) set({ clipId: fresh[0].id });
  },
  removeClip: (id) => {
    get().update((p) => ({ ...p, clips: p.clips.filter((c) => c.id !== id) }));
    if (get().clipId === id) set({ clipId: get().project.clips[0]?.id ?? null });
  },
  patchClip: (id, patch) => get().update((p) => ({ ...p, clips: p.clips.map((c) => (c.id === id ? { ...c, ...patch } : c)) })),
  patchDay: (day, patch) => get().update((p) => ({ ...p, days: { ...p.days, [day]: { ...(p.days[day] ?? defaultDaySync()), ...patch } } })),

  addWidget: (type) => {
    const w = newWidget(type, get().project.channels);
    get().update((p) => ({ ...p, widgets: [...p.widgets, w] }));
    set({ widgetId: w.id, extraIds: [] });
  },
  patchWidget: (id, patch) => get().update((p) => ({ ...p, widgets: p.widgets.map((w) => (w.id === id ? ({ ...w, ...patch } as Widget) : w)) })),
  patchWidgets: (patches) => get().update((p) => ({ ...p, widgets: p.widgets.map((w) => (patches[w.id] ? ({ ...w, ...patches[w.id] } as Widget) : w)) })),
  removeWidget: (id) => {
    get().update((p) => ({ ...p, widgets: p.widgets.filter((w) => w.id !== id) }));
    set((s) => ({ ...(s.widgetId === id ? { widgetId: s.extraIds[0] ?? null, extraIds: s.extraIds.slice(1) } : { extraIds: s.extraIds.filter((x) => x !== id) }) }));
  },
  duplicateWidget: (id) => {
    const w = get().project.widgets.find((x) => x.id === id);
    if (!w) return;
    const copy = { ...structuredClone(w), id: uid(), x: Math.min(0.95, w.x + 0.02), y: Math.min(0.95, w.y + 0.02) } as Widget;
    get().update((p) => ({ ...p, widgets: [...p.widgets, copy] }));
    set({ widgetId: copy.id, extraIds: [] });
  },
  reorderWidget: (id, dir) => get().update((p) => {
    const ws = [...p.widgets];
    const i = ws.findIndex((w) => w.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= ws.length) return p;
    [ws[i], ws[j]] = [ws[j], ws[i]];
    return { ...p, widgets: ws };
  }),

  patchChannel: (id, patch) => get().update((p) => ({ ...p, channels: p.channels.map((c) => (c.id === id ? { ...c, ...patch } : c)) })),
  addChannel: (c = {}) => get().update((p) => ({
    ...p,
    channels: [...p.channels, { id: uid(), label: 'New', path: 'navigation.speedOverGround', field: 'value', source: null, unit: 'none', kind: 'linear', ...c }],
  })),
  removeChannel: (id) => get().update((p) => ({ ...p, channels: p.channels.filter((c) => c.id !== id) })),
}));

// Autosave the working project so closing the app never loses work.
let saveTimer: number | undefined;
useStore.subscribe((s, prev) => {
  if (s.project === prev.project && s.projectPath === prev.projectPath) return;
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    // The password is never written here: it is stored encrypted by the main process (see usePasswordKeeper).
    const project = { ...s.project, influx: { ...s.project.influx, password: undefined } };
    localStorage.setItem(AUTOSAVE, JSON.stringify({ project, path: s.projectPath }));
  }, 500);
});

export const currentClip = (s: State) => s.project.clips.find((c) => c.id === s.clipId) ?? null;
// Stable fallback object: selectors must not return a fresh object on every call.
const FALLBACK_SYNC: DaySync = Object.freeze(defaultDaySync());
export const daySyncFor = (s: State, clip: Clip | null): DaySync => (clip ? s.project.days[dayKey(clip)] ?? FALLBACK_SYNC : FALLBACK_SYNC);
