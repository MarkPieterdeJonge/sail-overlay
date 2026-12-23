import assert from 'node:assert/strict';
import { test } from 'node:test';
import { convert, makeSeries, makeTextSeries, pickSource, sample, sampleRange, sampleText, smooth } from '../src/core/series.ts';
import { autopilotText, packRegions, widgetRegions } from '../src/core/render.ts';
import { defaultWidgets, newProject, withDefaultChannels } from '../src/core/defaults.ts';
import { usedChannels } from '../src/ui/helpers.ts';
import { autoSync, planDay, type CameraMotion } from '../src/core/autosync.ts';
import { createRequire } from 'node:module';
import { cameraStart, dataTime, dayKey, fmtDuration, fmtOffset, parseCameraTime } from '../src/core/time.ts';
import { DataStore } from '../src/data.ts';
import type { Clip } from '../src/core/types.ts';

const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('unit conversion from Signal K SI units', () => {
  close(convert(1, 'kn'), 1.9438444924);
  close(convert(Math.PI, 'deg'), 180);
  close(convert(0.99, 'pct'), 99);
  close(convert(293.15, 'degC'), 20);
});

test('linear interpolation and gaps', () => {
  const s = makeSeries([0, 1000, 2000, 20000], [0, 1, 2, 3], 'none', 'linear');
  close(sample(s, 500), 0.5);
  close(sample(s, 1500), 1.5);
  assert.ok(Number.isNaN(sample(s, 10000)), 'inside an 18 s gap there is no data');
  assert.ok(Number.isNaN(sample(s, 60000)), 'after the end');
});

test('bearing interpolation wraps through north', () => {
  const s = makeSeries([0, 1000], [(350 * Math.PI) / 180, (10 * Math.PI) / 180], 'deg', 'bearing');
  close(sample(s, 500), 0);
  close(sample(s, 250), 355);
});

test('angle interpolation wraps through ±180', () => {
  const s = makeSeries([0, 1000], [(170 * Math.PI) / 180, (-170 * Math.PI) / 180], 'deg', 'angle');
  close(Math.abs(sample(s, 500)), 180);
});

test('unsorted and duplicate timestamps are cleaned up', () => {
  const s = makeSeries([2000, 0, 1000, 1000], [2, 0, 1, 9], 'none', 'linear');
  assert.deepEqual([...s.t], [0, 1000, 2000]);
});

test('trailing smoothing', () => {
  const s = makeSeries([0, 1000, 2000, 3000], [0, 10, 0, 10], 'none', 'linear');
  const sm = smooth(s, 1);
  close(sm.v[3], 5);
});

test('angle smoothing averages as vectors', () => {
  const s = makeSeries([0, 1000], [(350 * Math.PI) / 180, (10 * Math.PI) / 180], 'deg', 'bearing');
  const sm = smooth(s, 2);
  close(Math.min(sm.v[1], 360 - sm.v[1]), 0, 1e-6);
});

test('sampleRange unwraps bearings for sparklines', () => {
  const s = makeSeries([0, 1000, 2000], [355, 5, 15].map((d) => (d * Math.PI) / 180), 'deg', 'bearing');
  const r = sampleRange(s, 0, 2000, 3);
  close(r[0], 355); close(r[1], 365); close(r[2], 375);
});

test('pickSource prefers the requested source, else most points', () => {
  const by = { 'can0.2': { t: [1, 2, 3], v: [1, 2, 3] }, 'ais.GP': { t: [1], v: [1] } };
  assert.equal(pickSource(by, null), 'can0.2');
  assert.equal(pickSource(by, 'ais.GP'), 'ais.GP');
  assert.equal(pickSource(by, 'missing'), 'can0.2');
});

const clip: Clip = {
  id: 'c', path: 'x', name: 'DJI_20260926143000_0001_D.MP4', duration: 60, fpsNum: 30000, fpsDen: 1001, width: 3840, height: 2160,
  codec: 'hevc', hasAudio: true,
  times: { metadata: '2026-09-26T14:30:00.000000Z', filename: '2026-09-26T14:30:00', srt: null },
};

test('camera times and day sync', () => {
  assert.equal(parseCameraTime('2026-09-26T14:30:00'), Date.UTC(2026, 8, 26, 14, 30));
  assert.equal(dayKey(clip), '2026-09-26');
  const sync = { offset: -7200, timeSource: 'metadata' as const, timeRef: 'start' as const };
  assert.equal(dataTime(clip, sync, 10), Date.UTC(2026, 8, 26, 12, 30, 10));
  assert.equal(cameraStart(clip, { ...sync, timeRef: 'end' }), Date.UTC(2026, 8, 26, 14, 29));
  assert.equal(cameraStart(clip, { ...sync, timeSource: 'filename', timeRef: 'end' }), Date.UTC(2026, 8, 26, 14, 30));
  assert.equal(fmtOffset(-7200.5), '-02:00:00.500');
});

test('step series hold values instead of interpolating', () => {
  const s = makeSeries([0, 1000, 2000], [0, 10, 20], 'none', 'linear');
  close(sample(s, 500), 5);
  close(sample({ ...s, step: true }, 500), 0);
  close(sample({ ...s, step: true }, 1999), 10);
  close(sample({ ...s, step: true }, 2000), 20);
});

test('text series: sorted, held, and dropped after a gap', () => {
  const s = makeTextSeries([2000, 0, 1000, 1500], ['wind', 'standby', 'auto', 3 as unknown as string]);
  assert.deepEqual(s.s, ['standby', 'auto', 'wind']);
  assert.equal(sampleText(s, -1), null);
  assert.equal(sampleText(s, 1999), 'auto');
  assert.equal(sampleText(s, 2000 + 9000), 'wind');
  assert.equal(sampleText(s, 2000 + 11000), null);
});

test('autopilot text', () => {
  assert.deepEqual(autopilotText('auto', 214.6, NaN), { mode: 'AUTO', target: '215°M', kind: 'auto' });
  assert.deepEqual(autopilotText('wind', NaN, -45.4), { mode: 'WIND', target: '45° P', kind: 'wind' });
  assert.equal(autopilotText('standby', 1, 1).kind, 'standby');
  assert.equal(autopilotText('route', 1, 1).mode, 'ROUTE');
  assert.equal(autopilotText(null, 1, 1).kind, 'none');
});

test('older projects get the new default channels', () => {
  const p = newProject();
  const old = { ...p, channels: p.channels.filter((c) => !c.id.startsWith('ap_')) };
  const up = withDefaultChannels(old);
  assert.ok(up.channels.some((c) => c.id === 'ap_state' && c.kind === 'text'));
  assert.equal(withDefaultChannels(p), p);
});
// ---------- auto-sync ----------
function rng(seed: number) { let s = seed; return () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296); }
/** Irregular wave-like boat motion (a noise-driven oscillator, ~4 s period) plus a slow heel change, on t = -3000..3000 s. */
function motionFn(seed: number) {
  const r = rng(seed), HZ = 10, n = 6000 * HZ;
  const x = new Float64Array(n);
  const w = (2 * Math.PI) / (4 * HZ), d = 0.99;
  for (let i = 2; i < n; i++) {
    x[i] = 2 * d * Math.cos(w) * x[i - 1] - d * d * x[i - 2] + (r() - 0.5);
  }
  return (t: number) => { const k = Math.min(n - 2, Math.max(0, (t + 3000) * HZ)); const i = Math.floor(k); return x[i] + (x[i + 1] - x[i]) * (k - i) + 0.002 * i; };
}
function synth(lag: number, gain: number, seed = 1, dataSeed = seed) {
  const f = motionFn(seed), g = motionFn(dataSeed), noise = rng(99);
  const T0 = Date.parse('2024-06-15T11:07:43Z');
  const cam: CameraMotion = { t: [], roll: [], pitch: [] };
  for (let i = 0; i < 2880; i++) { const t = i / 10 + 0.05; cam.t.push(t); cam.roll.push(-30 + f(t) + (noise() - 0.5)); cam.pitch.push(noise() * 2); }
  const dt: number[] = [], dv: number[] = [];
  for (let tau = T0 - 1200e3; tau < T0 + 1500e3; tau += 500 + noise() * 100) {
    const t = (tau - T0) / 1000 - lag; // video time this data sample belongs to
    dt.push(tau); dv.push(((gain * g(t) - 20) * Math.PI) / 180);
  }
  return { cam, roll: makeSeries(dt, dv, 'deg', 'linear'), T0 };
}

test('auto-sync finds a known clock error', () => {
  const { cam, roll, T0 } = synth(-51.34, 0.8);
  const m = autoSync(cam, { roll }, T0, 900);
  close(m.lag, -51.34, 0.05);
  assert.equal(m.confidence, 'good');
  assert.ok(m.r > 0.8);
});

test('auto-sync handles a camera mounted the other way round', () => {
  const { cam, roll, T0 } = synth(12.5, -0.8);
  const m = autoSync(cam, { roll }, T0, 60);
  close(m.lag, 12.5, 0.05);
  assert.ok(m.r > 0.8); // the match score has no sign: any mounting direction scores the same
  assert.equal(m.confidence, 'good');
});

test('auto-sync handles a camera mounted at 45° (sees a mix of roll and pitch)', () => {
  const lag = -51.34, rollF = motionFn(1), pitchF = motionFn(2), noise = rng(5);
  const T0 = Date.parse('2024-06-15T11:07:43Z');
  const cam: CameraMotion = { t: [], roll: [], pitch: [] };
  for (let i = 0; i < 2880; i++) {
    const t = i / 10 + 0.05, r = rollF(t), p = pitchF(t);
    cam.t.push(t);
    cam.roll.push((r + p) / Math.SQRT2 + (noise() - 0.5));
    cam.pitch.push((p - r) / Math.SQRT2 + (noise() - 0.5));
  }
  const rt: number[] = [], rv: number[] = [], pv: number[] = [];
  for (let tau = T0 - 1200e3; tau < T0 + 1500e3; tau += 500) {
    const t = (tau - T0) / 1000 - lag;
    rt.push(tau); rv.push((rollF(t) * Math.PI) / 180); pv.push((pitchF(t) * Math.PI) / 180);
  }
  const m = autoSync(cam, { roll: makeSeries(rt, rv, 'deg', 'linear'), pitch: makeSeries(rt, pv, 'deg', 'linear') }, T0, 900);
  close(m.lag, lag, 0.05);
  assert.ok(m.r > 0.8, `r ${m.r}`);
  assert.equal(m.confidence, 'good');
});

test('auto-sync does not claim a match for unrelated motion', () => {
  const { cam, roll, T0 } = synth(0, 0.8, 1, 7);
  assert.notEqual(autoSync(cam, { roll }, T0, 900).confidence, 'good');
});

test('day plan: median offset, per-clip fine-tune, bad clips untouched', () => {
  const p = planDay([{ id: 'a', total: -51.32, good: true }, { id: 'b', total: -51.82, good: true }, { id: 'c', total: 300, good: false }])!;
  close(p.offset, -51.57);
  close(p.trims.a, 0.25); close(p.trims.b, -0.25);
  assert.equal(p.trims.c, 0);
  assert.equal(planDay([{ id: 'a', total: 1, good: false }]), null);
});

test('clip fine-tune is added to the day offset', () => {
  const clip = { times: { metadata: '2024-06-15T11:07:43Z', filename: null, srt: null }, duration: 10, syncTrim: 0.25 } as unknown as Clip;
  assert.equal(dataTime(clip, { offset: -51.5, timeSource: 'metadata', timeRef: 'start' }, 2), Date.parse('2024-06-15T11:07:43Z') + (-51.5 + 0.25 + 2) * 1000);
});

test('DJI protobuf reader finds the attitude quaternion', () => {
  const { pbGet, rollPitch } = createRequire(import.meta.url)('../electron/djimotion.cjs');
  const vi = (n: number) => { const o: number[] = []; while (n >= 128) { o.push((n % 128) | 128); n = Math.floor(n / 128); } o.push(n); return o; };
  const ld = (fn: number, body: number[]) => [...vi(fn * 8 + 2), ...vi(body.length), ...body];
  const q = Buffer.alloc(16); const h = Math.sin(-0.3); q.writeFloatLE(Math.cos(-0.3), 0); q.writeFloatLE(h, 4); q.writeFloatLE(0, 8); q.writeFloatLE(0, 12);
  // frame: 1 { 1 { 2: camera clock }, 11 { 7 { 4: quaternion } } }
  const msg = Buffer.from(ld(1, [...ld(1, [...vi(2 * 8), ...vi(7109300)]), ...ld(11, ld(7, ld(4, [...q])))]));
  assert.equal(pbGet(msg, 1, 1, 2), 7109300);
  const qq: Buffer = pbGet(msg, 1, 11, 7, 4);
  const [roll] = rollPitch(qq.readFloatLE(0), qq.readFloatLE(4), qq.readFloatLE(8), qq.readFloatLE(12));
  close(roll, -0.6 * 180 / Math.PI, 1e-3);
});
test('durations and offsets round before splitting minutes', () => {
  assert.equal(fmtDuration(59.96), '1:00.0');
  assert.equal(fmtDuration(287.77), '4:47.8');
  assert.equal(fmtOffset(-59.9996), '-00:01:00.000');
  assert.equal(fmtOffset(-51.56), '-00:00:51.560');
});

test('an older, slower data request does not overwrite a newer one', async () => {
  const pending: { start: number; resolve: (v: unknown) => void }[] = [];
  (globalThis as unknown as { window: unknown }).window = {
    api: { influxSeries: (_cfg: unknown, req: { start: number }) => new Promise((resolve) => pending.push({ start: req.start, resolve })) },
  };
  const ds = new DataStore();
  const cfg = { url: 'x', db: 'y', context: 'z' };
  const ch = [{ id: 'roll', label: 'Roll', path: 'navigation.attitude.roll', field: 'value', source: null, unit: 'none' as const, kind: 'linear' as const }];
  const day = Date.parse('2024-06-15T00:00:00Z');
  const first = ds.ensure(cfg, ch, day + 10 * 3600e3, day + 10.1 * 3600e3); // clip A
  const second = ds.ensure(cfg, ch, day + 12 * 3600e3, day + 12.1 * 3600e3); // clip B, selected right after
  const data = (v: number) => ({ bySource: { s: { t: [day + 12 * 3600e3], v: [v] } } });
  pending[1].resolve(data(2)); // B's answer arrives first
  await second;
  pending[0].resolve(data(1)); // then A's late answer
  await first;
  assert.equal(ds.series(ch[0])!.v[0], 2);
});
test('export regions: overlapping widgets merge, separate ones stay apart, nothing left out', () => {
  const ws = defaultWidgets();
  const rs = widgetRegions(ws, 3840, 2160);
  assert.equal(rs.length, 2); // bottom band with its values, and the clock
  assert.equal(rs.reduce((n, r) => n + r.widgets.length, 0), ws.length);
  for (const r of rs) for (const v of [r.x, r.y, r.w, r.h]) assert.equal(v % 2, 0);
  for (const r of rs) assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= 3840 && r.y + r.h <= 2160);
  const p = packRegions(rs);
  assert.deepEqual(p.at, [0, rs[0].h]);
  assert.equal(p.h, rs[0].h + rs[1].h);
  assert.equal(widgetRegions(ws.map((w) => ({ ...w, visible: false })), 3840, 2160).length, 0);
});

test('only channels on visible widgets are loaded', () => {
  const p = newProject();
  const ids = usedChannels(p).map((c) => c.id);
  assert.ok(ids.includes('awa') && ids.includes('rudder') && ids.includes('tws'));
  assert.ok(!ids.includes('ap_state'));
  const hidden = { ...p, widgets: p.widgets.map((w) => ({ ...w, visible: false })) };
  assert.deepEqual(usedChannels(hidden, ['roll']).map((c) => c.id), ['roll']);
});
