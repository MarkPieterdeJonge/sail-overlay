import { useSyncExternalStore } from 'react';
import { dataStore, type DataStore } from '../data.ts';
import type { RenderCtx } from '../core/render.ts';
import { dataTime } from '../core/time.ts';
import type { Channel, Clip, DaySync, Project } from '../core/types.ts';

export function buildRenderCtx(project: Project, clip: Clip | null, sync: DaySync, videoTime: number, W: number, H: number, data: DataStore = dataStore): RenderCtx {
  const chans = new Map(project.channels.map((c) => [c.id, c]));
  const time = clip ? dataTime(clip, sync, videoTime) : NaN;
  const range: [number, number] = clip ? [dataTime(clip, sync, 0), dataTime(clip, sync, clip.duration)] : [NaN, NaN];
  return {
    W, H, time, range, theme: project.theme,
    series: (id, sm, step) => data.series(chans.get(id), sm, step),
    text: (id) => data.text(chans.get(id)),
  };
}

export const mediaUrl = (p: string) => 'media://local/' + encodeURIComponent(p);

/** Precise playhead shared between the video loop and canvases without React re-renders. */
export const playhead = { t: 0 };

export function useDataVersion() {
  return useSyncExternalStore((cb) => dataStore.subscribe(cb), () => dataStore.version);
}

export const fps = (c: Clip) => c.fpsNum / c.fpsDen;

/**
 * For draw loops: returns true when any of the given values differs from the previous call, so a canvas is only
 * redrawn when something it shows has changed (playhead, project edit, new data, size, fonts, …).
 */
export function changeDetector() {
  let prev: unknown[] = [];
  return (...keys: unknown[]) => {
    const changed = keys.length !== prev.length || keys.some((k, i) => !Object.is(k, prev[i]));
    prev = keys;
    return changed;
  };
}

/** Channels the visible widgets read (any `channel`, `…Channel` or `channels` field), plus extra ids; only these are loaded. */
export function usedChannels(project: Project, extra: string[] = []): Channel[] {
  const ids = new Set(extra);
  for (const w of project.widgets) {
    if (!w.visible) continue;
    for (const [k, v] of Object.entries(w)) {
      if ((k === 'channel' || k.endsWith('Channel')) && typeof v === 'string' && v) ids.add(v);
      if (k === 'channels' && Array.isArray(v)) for (const x of v) if (typeof x === 'string') ids.add(x);
    }
  }
  return project.channels.filter((c) => ids.has(c.id));
}
