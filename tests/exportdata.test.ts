import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newProject } from '../src/core/defaults.ts';
import { defaultDaySync } from '../src/core/time.ts';
import type { Clip } from '../src/core/types.ts';
import { exportData } from '../src/export.ts';

const start = '2024-06-15T10:00:00Z';
const clip: Clip = {
  id: 'c', path: 'C:\\v\\a.mp4', name: 'a.mp4', duration: 3, fpsNum: 30, fpsDen: 1, width: 1280, height: 720, codec: 'h264', hasAudio: false,
  times: { metadata: start, filename: null, srt: null },
};
type Req = { path: string; start: number; end: number };

/** Runs the export with a stand-in for the data source; returns the result and the saved text. */
type Reply = { bySource: Record<string, { t: number[]; v: number[] }> };
async function run(series: (r: Req) => Reply) {
  let saved = '';
  (globalThis as { window?: unknown }).window = {
    api: { influxSeries: async (_c: unknown, r: Req) => series(r), saveText: async (_f: string, text: string) => { saved = text; return ''; } },
  };
  const job = { clip, sync: defaultDaySync(), start: 0, end: 3 };
  const r = await exportData(newProject(), [job], 1, 'out.csv', () => {}, () => false);
  return { r: r!, saved };
}
const t = [0, 1, 2, 3].map((s) => Date.parse(start) + s * 1000);

test('CSV export goes on when some channels fail or have no data, and names the failed ones', async () => {
  const { r, saved } = await run(({ path }): Reply => {
    if (path === 'navigation.speedOverGround') return { bySource: { gps: { t, v: [1, 2, 3, 4] } } };
    if (path === 'performance.polarSpeedRatio') throw new Error('field type conflict');
    return { bySource: {} };
  });
  assert.equal(saved.split('\r\n')[0], 'file,video_time_s,frame,utc,SOG (kn)');
  assert.equal(r.rows, 4);
  assert.deepEqual(r.skipped, ['Polar ratio: field type conflict']);
});

test('CSV export stops with the reason when nothing can be loaded', async () => {
  await assert.rejects(run(() => { throw new Error("Can't reach the server"); }), /Could not load the boat data:[^]*Can't reach the server/);
});

test('CSV export without data names the channels that failed', async () => {
  await assert.rejects(run(({ path }) => { if (path === 'navigation.speedOverGround') throw new Error('timeout'); return { bySource: {} }; }), /no boat data[^]*SOG: timeout/);
});
