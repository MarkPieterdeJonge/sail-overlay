import assert from 'node:assert/strict';
import { test } from 'node:test';
import { align, distribute, HANDLES, matchSize, snapMove, snapResize, tidyGrid, type Box } from '../src/core/layout.ts';

const close = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
const H = (id: string) => HANDLES.find((h) => h.id === id)!;
const other: Box = { x: 0.5, y: 0.5, w: 0.2, h: 0.1 };

test('moving snaps an edge to a nearby widget edge and shows a guide', () => {
  const box = { x: 0.1, y: 0.2, w: 0.1, h: 0.1 };
  // Right edge lands 0.003 short of the other widget's left edge (0.5): it snaps.
  const s = snapMove(box, 0.297, 0, [other], 0.005, 0.005);
  close(s.x + box.w, 0.5);
  assert.ok(s.guides.some((g) => g.axis === 'x' && Math.abs(g.pos - 0.5) < 1e-9));
  // Far from anything: no snap.
  const f = snapMove(box, 0.15, 0.07, [other], 0.005, 0.005);
  close(f.x, 0.25); close(f.y, 0.27);
  assert.equal(f.guides.length, 0);
});

test('moving snaps the centre to the middle of the frame', () => {
  const s = snapMove({ x: 0.1, y: 0.1, w: 0.2, h: 0.1 }, 0.302, 0, [], 0.005, 0.005);
  close(s.x + 0.1, 0.5);
});

test('resizing from the left edge keeps the right edge', () => {
  const box = { x: 0.2, y: 0.2, w: 0.2, h: 0.1 };
  const r = snapResize(box, H('w'), -0.05, 0.3, [], 0.001, 0.001, { snap: false });
  close(r.box.x, 0.15); close(r.box.w, 0.25); close(r.box.x + r.box.w, 0.4);
  close(r.box.y, 0.2); close(r.box.h, 0.1); // vertical drag ignored on a side handle
});

test('resizing from the top-left corner keeps the bottom-right corner', () => {
  const box = { x: 0.2, y: 0.2, w: 0.2, h: 0.1 };
  const r = snapResize(box, H('nw'), 0.05, -0.02, [], 0.001, 0.001, { snap: false });
  close(r.box.x + r.box.w, 0.4); close(r.box.y + r.box.h, 0.3);
  close(r.box.w, 0.15); close(r.box.h, 0.12);
});

test('Shift keeps the proportions, Ctrl resizes around the centre', () => {
  const box = { x: 0.2, y: 0.2, w: 0.2, h: 0.1 };
  const k = snapResize(box, H('se'), 0.1, 0.0, [], 0.001, 0.001, { keepRatio: true });
  close(k.box.w / k.box.h, 2); close(k.box.w, 0.3); close(k.box.x, 0.2); close(k.box.y, 0.2);
  const c = snapResize(box, H('e'), 0.05, 0, [], 0.001, 0.001, { fromCenter: true, snap: false });
  close(c.box.w, 0.3); close(c.box.x + c.box.w / 2, 0.3);
});

test('an edge can not be dragged past the opposite one', () => {
  const r = snapResize({ x: 0.2, y: 0.2, w: 0.2, h: 0.1 }, H('e'), -0.5, 0, [], 0.001, 0.001, { snap: false, min: 0.01 });
  close(r.box.w, 0.01); close(r.box.x, 0.2);
});

test('resizing snaps the dragged edge to another widget', () => {
  const r = snapResize({ x: 0.2, y: 0.5, w: 0.2, h: 0.1 }, H('e'), 0.098, 0, [other], 0.005, 0.005);
  close(r.box.x + r.box.w, 0.5);
});

test('align, distribute, match size, tidy grid', () => {
  const bs: Box[] = [{ x: 0.1, y: 0.1, w: 0.1, h: 0.1 }, { x: 0.3, y: 0.15, w: 0.2, h: 0.05 }, { x: 0.7, y: 0.12, w: 0.1, h: 0.1 }];
  for (const b of align(bs, 'top')) close(b.y, 0.1);
  for (const b of align(bs, 'right')) close(b.x + b.w, 0.8);
  const d = distribute(bs, 'x');
  close(d[1].x - (d[0].x + d[0].w), d[2].x - (d[1].x + d[1].w)); // equal gaps
  close(d[0].x, 0.1); close(d[2].x, 0.7); // outer ones stay
  for (const b of matchSize(bs, 'both')) { close(b.w, 0.1); close(b.h, 0.1); }
  const one = align([{ x: 0.3, y: 0.3, w: 0.2, h: 0.1 }], 'hcenter');
  close(one[0].x + 0.1, 0.5); // a single widget aligns to the frame
  const g = tidyGrid(bs, 3);
  close(g[0].y, g[1].y); close(g[1].y, g[2].y);
});
