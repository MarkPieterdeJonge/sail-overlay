import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCsv, type CsvClip } from '../src/core/csv.ts';
import { makeSeries, makeTextSeries } from '../src/core/series.ts';
import type { Channel } from '../src/core/types.ts';

const ch = (id: string, o: Partial<Channel> = {}): Channel => ({ id, label: id.toUpperCase(), path: 'p.' + id, field: 'value', source: null, unit: 'kn', kind: 'linear', ...o });
const T0 = Date.parse('2024-06-15T10:00:00Z');
const t = [0, 1, 2, 3, 4].map((s) => T0 + s * 1000);
const sog = makeSeries(t, [0, 1, 2, 3, 4], 'kn', 'linear');
const ap = makeTextSeries(t, ['auto', 'auto', 'wind, "true"', 'wind', 'wind']);
const clip = (o: Partial<CsvClip> = {}): CsvClip => ({
  file: 'C:\\v\\a.mp4', fps: 50, start: 0, end: 2, time0: T0,
  series: (c) => (c.label === 'SOG' ? sog : undefined), text: () => ap, ...o,
});
const channels = [ch('sog'), ch('tws'), ch('ap', { kind: 'text', unit: 'none' })];

test('CSV rows follow the video time, with units, quoting and no empty columns', () => {
  const r = buildCsv([clip()], channels, 1)!;
  assert.deepEqual(r.csv.trimEnd().split('\r\n'), [
    'file,video_time_s,frame,utc,SOG (kn),AP',
    'C:\\v\\a.mp4,0,0,2024-06-15T10:00:00.000Z,0,auto',
    'C:\\v\\a.mp4,1,50,2024-06-15T10:00:01.000Z,1.94,auto',
    'C:\\v\\a.mp4,2,100,2024-06-15T10:00:02.000Z,3.89,"wind, ""true"""',
  ]);
  assert.equal(r.rows, 3);
  assert.equal(r.columns, 2);
});

test('a CSV range keeps the times of the original clip; several clips go below each other', () => {
  const r = buildCsv([clip({ start: 1, end: 1.3 }), clip({ file: 'b.mp4', end: 0, time0: T0 + 1000 })], channels, 0.1)!;
  const rows = r.csv.trimEnd().split('\r\n').slice(1).map((l) => l.split(','));
  assert.deepEqual(rows.map((x) => x[1]), ['1', '1.1', '1.2', '1.3', '0']);
  assert.equal(rows[3][2], '65');
  assert.equal(rows[4][0], 'b.mp4');
  assert.equal(rows[4][4], '1.94');
});

test('CSV columns with the same name get their path; no data at all gives null', () => {
  const two = [ch('sog'), ch('sog2', { label: 'SOG' })];
  assert.match(buildCsv([clip()], two, 1)!.csv, /utc,SOG \(kn\) p\.sog:value,SOG \(kn\) p\.sog2:value/);
  assert.equal(buildCsv([clip({ time0: 0 })], channels, 1), null);
});
