import assert from 'node:assert/strict';
import { test } from 'node:test';
import { steadyRange } from '../src/core/render.ts';
import { makeSeries, sampleRange } from '../src/core/series.ts';

// 1 Hz data, calm around 10 with one short gust to 20 at t = 100 s.
const t: number[] = [], v: number[] = [];
for (let i = 0; i <= 400; i++) { t.push(i * 1000); v.push(i === 100 ? 20 : 10 + Math.sin(i / 3)); }
const s = makeSeries(t, v, 'none', 'linear');

test('auto sparkline range glides instead of jumping when a peak leaves the window', () => {
  const plain = (a: number, b: number) => { const x = sampleRange(s, a, b, 300); return [Math.min(...x), Math.max(...x)]; };
  // Largest change of the top of the range within one second of video.
  let maxOld = 0, maxNew = 0;
  for (let now = 130e3; now < 220e3; now += 250) {
    const o0 = plain(now - 60e3, now), o1 = plain(now - 59e3, now + 1000);
    const n0 = steadyRange(s, now - 60e3, now, 300), n1 = steadyRange(s, now - 59e3, now + 1000, 300);
    maxOld = Math.max(maxOld, Math.abs(o1[1] - o0[1]));
    maxNew = Math.max(maxNew, Math.abs(n1.hi - n0.hi));
  }
  assert.ok(maxOld > 5, `plain min/max should jump (${maxOld})`); // the gust leaving: 20 -> ~11 within a second
  assert.ok(maxNew < 0.5, `steady range moved ${maxNew} in one second`);
});

test('steady range of an angle stays on the same turn as the line', () => {
  const tt: number[] = [], hh: number[] = [];
  for (let i = 0; i <= 300; i++) { tt.push(i * 1000); hh.push(((355 + 10 * Math.sin(i / 5)) * Math.PI) / 180); } // heading around north
  const h = makeSeries(tt, hh, 'deg', 'bearing');
  const r = steadyRange(h, 100e3, 160e3, 200);
  const shown = [...r.vals].filter(Number.isFinite);
  assert.ok(Math.abs((r.lo + r.hi) / 2 - (Math.min(...shown) + Math.max(...shown)) / 2) < 5);
  assert.ok(r.hi - r.lo < 25);
});
