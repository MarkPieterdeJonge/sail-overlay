// Loads Signal K series from InfluxDB for a time range and serves converted / smoothed series to the renderer.
import type { RawBySource } from './api';
import { makeSeries, makeTextSeries, pickSource, smooth } from './core/series.ts';
import type { Channel, InfluxConfig, Series, TextSeries } from './core/types.ts';

const PAD = 15 * 60 * 1000; // fetch 15 min either side so offset tweaks don't refetch
const MINUTE = 60 * 1000;

interface Loaded { start: number; end: number; raw: RawBySource }

export class DataStore {
  private cfgKey = '';
  private loaded = new Map<string, Loaded>(); // key path|field
  private derived = new Map<string, Series>();
  private texts = new Map<string, TextSeries>();
  private inflight = new Map<string, { p: Promise<void>; seq: number }>();
  private latest = new Map<string, number>(); // path|field -> sequence number of the newest request
  private seq = 0;
  version = 0;
  status: 'idle' | 'loading' | 'ok' | 'error' = 'idle';
  error = '';
  /** Channels (path|field) the last ensure() could not load, with the reason. */
  failed = new Map<string, string>();
  private listeners = new Set<() => void>();

  subscribe(fn: () => void) { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  private emit() { this.version++; for (const l of this.listeners) l(); }

  setConfig(cfg: InfluxConfig) {
    const key = JSON.stringify([cfg.url, cfg.db, cfg.context, cfg.username]);
    if (key !== this.cfgKey) {
      this.cfgKey = key;
      this.loaded.clear();
      this.derived.clear(); this.texts.clear(); this.latest.clear(); this.inflight.clear(); // results of the old connection are dropped
      this.emit();
    }
  }

  reset() { this.loaded.clear(); this.derived.clear(); this.texts.clear(); this.latest.clear(); this.inflight.clear(); this.emit(); }

  /** Make sure every channel has data covering [start, end] (ms). */
  async ensure(cfg: InfluxConfig, channels: Channel[], start: number, end: number) {
    this.setConfig(cfg);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return;
    const keys = new Map<string, Channel>();
    for (const c of channels) keys.set(`${c.path}|${c.field}`, c);
    const missing: [string, Channel][] = [];
    for (const [key, c] of keys) {
      const l = this.loaded.get(key);
      if (!l || l.start > start || l.end < end) missing.push([key, c]);
    }
    if (!missing.length) return;
    const a = Math.floor((start - PAD) / MINUTE) * MINUTE;
    const b = Math.ceil((end + PAD) / MINUTE) * MINUTE;
    this.status = 'loading';
    this.emit();
    const errors: string[] = [];
    const failed = new Map<string, string>();
    const queue = [...missing];
    const worker = async () => {
      for (let item = queue.shift(); item; item = queue.shift()) {
        const [key, c] = item;
        const flightKey = `${key}|${a}|${b}`;
        let f = this.inflight.get(flightKey);
        if (f) {
          this.latest.set(key, f.seq); // joining a running request for this window makes it the newest again
        } else {
          const seq = ++this.seq;
          this.latest.set(key, seq);
          const p: Promise<void> = window.api.influxSeries(cfg, { path: c.path, field: c.field, start: a, end: b }).then((r) => {
            // A slower, older request must not replace the data of a newer one (e.g. after switching clips quickly).
            if (this.latest.get(key) !== seq) return;
            this.loaded.set(key, { start: a, end: b, raw: r.bySource });
            for (const k of [...this.derived.keys()]) if (k.startsWith(key + '|')) this.derived.delete(k);
            for (const k of [...this.texts.keys()]) if (k.startsWith(key + '|')) this.texts.delete(k);
          }).finally(() => { if (this.inflight.get(flightKey)?.p === p) this.inflight.delete(flightKey); });
          f = { p, seq };
          this.inflight.set(flightKey, f);
        }
        try { await f.p; } catch (e) { errors.push(`${c.path}: ${(e as Error).message}`); failed.set(key, (e as Error).message); }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    this.failed = failed;
    this.status = errors.length ? 'error' : 'ok';
    this.error = errors.slice(0, 3).join('\n');
    this.emit();
  }

  sources(c: Channel): { source: string; count: number }[] {
    const l = this.loaded.get(`${c.path}|${c.field}`);
    if (!l) return [];
    return Object.entries(l.raw).map(([source, d]) => ({ source, count: d.t.length })).sort((x, y) => y.count - x.count);
  }

  series(c: Channel | undefined, smoothing = 0, step = false): Series | undefined {
    if (!c || c.kind === 'text') return undefined;
    const base = `${c.path}|${c.field}`;
    const l = this.loaded.get(base);
    if (!l) return undefined;
    const src = pickSource(l.raw, c.source);
    if (!src) return undefined;
    const key = `${base}|${src}|${c.unit}|${c.kind}|${smoothing}|${step}`;
    let s = this.derived.get(key);
    if (!s) {
      const rawKey = `${base}|${src}|${c.unit}|${c.kind}|0|false`;
      let raw = this.derived.get(rawKey);
      if (!raw) {
        raw = makeSeries(l.raw[src].t, l.raw[src].v as number[], c.unit, c.kind);
        this.derived.set(rawKey, raw);
      }
      s = smoothing > 0 ? smooth(raw, smoothing) : raw;
      if (step) s = { ...s, step: true };
      this.derived.set(key, s);
    }
    return s;
  }

  /** Text values (kind 'text'), e.g. the autopilot state. */
  text(c: Channel | undefined): TextSeries | undefined {
    if (!c) return undefined;
    const base = `${c.path}|${c.field}`;
    const l = this.loaded.get(base);
    if (!l) return undefined;
    const src = pickSource(l.raw, c.source);
    if (!src) return undefined;
    const key = `${base}|${src}`;
    let s = this.texts.get(key);
    if (!s) { s = makeTextSeries(l.raw[src].t, l.raw[src].v); this.texts.set(key, s); }
    return s;
  }
}

export const dataStore = new DataStore();
