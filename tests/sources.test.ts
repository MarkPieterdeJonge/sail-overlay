import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const S = require('../electron/sources.cjs');
const G = require('../electron/gopromotion.cjs');
const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('InfluxDB 2.x CSV answer: several tables, each with its own header', () => {
  const csv = ',result,table,_time,_value,source\r\n,_result,0,2024-06-15T10:00:00Z,1.5,can0.2\r\n,_result,0,2024-06-15T10:00:01Z,1.6,can0.2\r\n\r\n,result,table,_time,_value,source\r\n,_result,1,2024-06-15T10:00:00Z,"auto, wind",n2k\r\n';
  const rows = S.parseFluxCsv(csv);
  assert.equal(rows.length, 3);
  assert.equal(rows[1]._value, '1.6');
  assert.equal(rows[2]._value, 'auto, wind');
  assert.equal(rows[2].source, 'n2k');
});

test('InfluxDB 2.x series: grouped by source, sorted, numbers and text', async () => {
  const body = ',result,table,_time,_value,source\n,_result,0,2024-06-15T10:00:02Z,2,a\n,_result,0,2024-06-15T10:00:01Z,1,a\n,_result,1,2024-06-15T10:00:01Z,standby,b\n';
  let sent = '';
  const src = S.makeSources({
    fetchTimeout: async (_u: URL, o: { body: string; headers: Record<string, string> }) => { sent = o.body + o.headers.Authorization; return new Response(body); },
    getSecret: async () => 'tok',
  }).influx2;
  const r = await src.series({ kind: 'influx2', url: 'http://x:8086', org: 'o', db: 'signalk', context: 'vessels.self' }, { path: 'navigation.speedOverGround', field: 'value', start: 0, end: 1e13 });
  assert.deepEqual(r.bySource.a.v, [1, 2]);
  assert.deepEqual(r.bySource.b.v, ['standby']);
  assert.ok(sent.includes('r.context == "vessels.self"') && sent.endsWith('Token tok'));
});

test('CSV files: time formats, separators, decimal commas and path:field columns', () => {
  const d = S.parseCsvData('time;navigation.speedOverGround;navigation.position:lat\n2024-06-15 10:00:01;3,5;54.1\n1718445600;3;\n');
  assert.deepEqual(d['navigation.speedOverGround|value'].t, [Date.parse('2024-06-15T10:00:00Z'), Date.parse('2024-06-15T10:00:01Z')]);
  assert.deepEqual(d['navigation.speedOverGround|value'].v, [3, 3.5]);
  assert.deepEqual(d['navigation.position|lat'].v, [54.1]);
  assert.throws(() => S.parseCsvData('a,b\n1,2\n'), /time column/);
});

test('GPX tracks give position, speed and course over ground', () => {
  const gpx = '<gpx><trk><trkseg><trkpt lat="54.0" lon="10.0"><time>2024-06-15T10:00:00Z</time></trkpt><trkpt lat="54.0009" lon="10.0"><time>2024-06-15T10:00:20Z</time></trkpt></trkseg></trk></gpx>';
  const d = S.parseGpxData(gpx);
  assert.deepEqual(d['navigation.position|lat'].v, [54, 54.0009]);
  close(d['navigation.speedOverGround|value'].v[0], 100.07 / 20, 0.01); // 0.0009° north ≈ 100 m in 20 s
  close(d['navigation.courseOverGroundTrue|value'].v[0], 0, 1e-6); // due north
});

test('demo data: plausible, repeatable, tacking', async () => {
  const a = S.demoAt(Date.parse('2024-06-15T10:05:00Z')), b = S.demoAt(Date.parse('2024-06-15T10:15:00Z'));
  assert.deepEqual(a, S.demoAt(Date.parse('2024-06-15T10:05:00Z')));
  assert.ok(a['environment.wind.speedTrue'] > 3 && a['environment.wind.speedTrue'] < 12);
  assert.ok(Math.sign(a['environment.wind.angleTrueWater']) !== Math.sign(b['environment.wind.angleTrueWater'])); // other tack
  const demo = S.makeSources({ fetchTimeout: null, getSecret: null }).demo;
  const t0 = Date.parse('2024-06-15T10:00:00Z');
  const roll = await demo.series({}, { path: 'navigation.attitude.roll', field: 'value', start: t0, end: t0 + 10e3 });
  assert.equal(roll.bySource.demo.t.length, 101); // 10 Hz
  const lat = await demo.series({}, { path: 'navigation.position', field: 'lat', start: t0, end: t0 + 60e3 });
  assert.equal(lat.bySource.demo.t.length, 61);
  assert.ok(Math.abs(lat.bySource.demo.v[0] - 54.5) < 0.5);
});

/** One GPMF record: key, type, struct size, repeat, data padded to 4 bytes. */
function rec(key: string, type: string, size: number, repeat: number, data: Buffer) {
  const h = Buffer.alloc(8);
  h.write(key, 0, 'latin1'); h.write(type, 4, 'latin1'); h[5] = size; h.writeUInt16BE(repeat, 6);
  const pad = Buffer.alloc((4 - (data.length % 4)) % 4);
  return Buffer.concat([h, data, pad]);
}
const int16s = (xs: number[]) => { const b = Buffer.alloc(xs.length * 2); xs.forEach((x, i) => b.writeInt16BE(x, i * 2)); return b; };

test('GoPro GPMF: gravity vectors from a DEVC / STRM packet', () => {
  const strm = Buffer.concat([rec('SCAL', 's', 2, 1, int16s([32767])), rec('GRAV', 's', 6, 2, int16s([0, 32767, 0, 5000, 32000, 0]))]);
  const strmRec = rec('STRM', '\0', 1, strm.length, strm);
  const buf = rec('DEVC', '\0', 1, strmRec.length, strmRec);
  const got = G.packetVectors(buf);
  assert.equal(got.key, 'GRAV');
  assert.equal(got.samples.length, 2);
  close(got.samples[0][1], 1);
  // Camera on its side (gravity along the second axis): tilt is measured around that axis.
  const [[r0], [r1]] = G.tiltAngles(got.samples);
  close(r0, 0);
  close(r1, (Math.atan2(5000, 32000) * 180) / Math.PI, 1e-9);
});
