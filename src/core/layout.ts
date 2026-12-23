// Layout helpers for the editor: smart snapping while moving / resizing widgets, and align / distribute tools.
// All coordinates are fractions of the frame (0..1), like Widget x / y / w / h.

export interface Box { x: number; y: number; w: number; h: number }
/** A guide line to draw while snapping: vertical (x = pos) or horizontal (y = pos), from a to b along it. */
export interface Guide { axis: 'x' | 'y'; pos: number; a: number; b: number }
/** Which edges a resize handle moves: -1 = left / top edge, 1 = right / bottom edge, 0 = neither. */
export interface Handle { hx: -1 | 0 | 1; hy: -1 | 0 | 1 }

export const HANDLES: (Handle & { id: string; cursor: string })[] = [
  { id: 'nw', hx: -1, hy: -1, cursor: 'nwse-resize' }, { id: 'n', hx: 0, hy: -1, cursor: 'ns-resize' },
  { id: 'ne', hx: 1, hy: -1, cursor: 'nesw-resize' }, { id: 'e', hx: 1, hy: 0, cursor: 'ew-resize' },
  { id: 'se', hx: 1, hy: 1, cursor: 'nwse-resize' }, { id: 's', hx: 0, hy: 1, cursor: 'ns-resize' },
  { id: 'sw', hx: -1, hy: 1, cursor: 'nesw-resize' }, { id: 'w', hx: -1, hy: 0, cursor: 'ew-resize' },
];

/** Position of a handle on a box. */
export const handlePos = (b: Box, h: Handle) => ({ x: b.x + ((h.hx + 1) / 2) * b.w, y: b.y + ((h.hy + 1) / 2) * b.h });

export function bounds(boxes: Box[]): Box {
  const x0 = Math.min(...boxes.map((b) => b.x)), y0 = Math.min(...boxes.map((b) => b.y));
  const x1 = Math.max(...boxes.map((b) => b.x + b.w)), y1 = Math.max(...boxes.map((b) => b.y + b.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Lines things snap to: the frame's edges and centre, a safe margin, and every other widget's edges and centre. */
export function snapTargets(others: Box[], margin = 0.012) {
  const xs = [0, 0.5, 1, margin, 1 - margin], ys = [0, 0.5, 1, margin * (16 / 9), 1 - margin * (16 / 9)];
  for (const o of others) { xs.push(o.x, o.x + o.w / 2, o.x + o.w); ys.push(o.y, o.y + o.h / 2, o.y + o.h); }
  return { xs, ys };
}

/** Nearest target to any of the candidate positions, within tol. Returns the shift to apply and the line. */
function nearest(cands: number[], targets: number[], tol: number): { d: number; pos: number } | null {
  let best: { d: number; pos: number } | null = null;
  for (const c of cands) for (const t of targets) {
    const d = t - c;
    if (Math.abs(d) <= tol && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, pos: t };
  }
  return best;
}

function guidesFor(box: Box, others: Box[], gx: number | null, gy: number | null): Guide[] {
  const g: Guide[] = [];
  const touch = (axis: 'x' | 'y', pos: number) => {
    // Span the guide over the moved box and every other box that lines up with it.
    const eps = 1e-4;
    const hit = others.filter((o) => axis === 'x'
      ? [o.x, o.x + o.w / 2, o.x + o.w].some((v) => Math.abs(v - pos) < eps)
      : [o.y, o.y + o.h / 2, o.y + o.h].some((v) => Math.abs(v - pos) < eps));
    const all = [box, ...hit];
    if (axis === 'x') g.push({ axis, pos, a: Math.min(...all.map((b) => b.y)), b: Math.max(...all.map((b) => b.y + b.h)) });
    else g.push({ axis, pos, a: Math.min(...all.map((b) => b.x)), b: Math.max(...all.map((b) => b.x + b.w)) });
  };
  if (gx !== null) touch('x', gx);
  if (gy !== null) touch('y', gy);
  return g;
}

/** Moves `box` by (dx, dy), then snaps its left / centre / right and top / middle / bottom to the nearest target. */
export function snapMove(box: Box, dx: number, dy: number, others: Box[], tolX: number, tolY: number): { x: number; y: number; guides: Guide[] } {
  let x = box.x + dx, y = box.y + dy;
  const { xs, ys } = snapTargets(others);
  const sx = nearest([x, x + box.w / 2, x + box.w], xs, tolX);
  const sy = nearest([y, y + box.h / 2, y + box.h], ys, tolY);
  if (sx) x += sx.d;
  if (sy) y += sy.d;
  return { x, y, guides: guidesFor({ ...box, x, y }, others, sx?.pos ?? null, sy?.pos ?? null) };
}

/**
 * Resizes `box` by dragging handle `h` by (dx, dy). keepRatio keeps the width / height proportion (Shift);
 * fromCenter grows both sides at once (Ctrl). The dragged edges snap to targets unless snapping is off.
 */
export function snapResize(box: Box, h: Handle, dx: number, dy: number, others: Box[], tolX: number, tolY: number,
  opts: { keepRatio?: boolean; fromCenter?: boolean; snap?: boolean; min?: number } = {}): { box: Box; guides: Guide[] } {
  const min = opts.min ?? 0.01;
  const k = opts.fromCenter ? 2 : 1;
  let x0 = box.x, y0 = box.y, x1 = box.x + box.w, y1 = box.y + box.h;
  const { xs, ys } = snapTargets(others);
  let gx: number | null = null, gy: number | null = null;
  // Move the dragged edges, snap them.
  if (h.hx) {
    let e = (h.hx > 0 ? x1 : x0) + dx;
    if (opts.snap !== false && !opts.keepRatio) { const s = nearest([e], xs, tolX); if (s) { e += s.d; gx = s.pos; } }
    if (h.hx > 0) x1 = e; else x0 = e;
  }
  if (h.hy) {
    let e = (h.hy > 0 ? y1 : y0) + dy;
    if (opts.snap !== false && !opts.keepRatio) { const s = nearest([e], ys, tolY); if (s) { e += s.d; gy = s.pos; } }
    if (h.hy > 0) y1 = e; else y0 = e;
  }
  // New size from the dragged edges (an edge can't be pulled past the opposite one).
  let w = !h.hx ? box.w : opts.fromCenter ? box.w + k * h.hx * dx : h.hx > 0 ? x1 - box.x : box.x + box.w - x0;
  let hh = !h.hy ? box.h : opts.fromCenter ? box.h + k * h.hy * dy : h.hy > 0 ? y1 - box.y : box.y + box.h - y0;
  w = Math.max(min, w); hh = Math.max(min, hh);
  if (opts.keepRatio) {
    // Follow whichever direction was dragged further (relative to the size); an edge handle drives both sides.
    const sw = w / box.w, sh = hh / box.h;
    const s = !h.hy ? sw : !h.hx ? sh : Math.abs(sw - 1) > Math.abs(sh - 1) ? sw : sh;
    w = Math.max(min, box.w * s); hh = Math.max(min, box.h * s);
  }
  // What stays put: the opposite edge, or the centre (Ctrl, or the free side of an edge handle with Shift).
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  const place = (hd: number, p: number, size: number, newSize: number, c: number) =>
    opts.fromCenter || (!hd && opts.keepRatio) ? c - newSize / 2 : hd > 0 ? p : hd < 0 ? p + size - newSize : p;
  const out = { x: place(h.hx, box.x, box.w, w, cx), y: place(h.hy, box.y, box.h, hh, cy), w, h: hh };  return { box: out, guides: guidesFor(out, others, gx, gy) };
}

export type AlignHow = 'left' | 'hcenter' | 'right' | 'top' | 'vmiddle' | 'bottom';

/**
 * Aligns boxes to each other (2 or more: to the edge of their combined bounds) or, for a single box, to the frame
 * (inside the safe margin). Returns new positions in the same order.
 */
export function align(boxes: Box[], how: AlignHow, margin = 0.012): Box[] {
  const ref = boxes.length > 1 ? bounds(boxes) : { x: margin, y: margin * (16 / 9), w: 1 - 2 * margin, h: 1 - 2 * margin * (16 / 9) };
  return boxes.map((b) => {
    switch (how) {
      case 'left': return { ...b, x: ref.x };
      case 'hcenter': return { ...b, x: ref.x + (ref.w - b.w) / 2 };
      case 'right': return { ...b, x: ref.x + ref.w - b.w };
      case 'top': return { ...b, y: ref.y };
      case 'vmiddle': return { ...b, y: ref.y + (ref.h - b.h) / 2 };
      case 'bottom': return { ...b, y: ref.y + ref.h - b.h };
    }
  });
}

/** Equal gaps between boxes along an axis; the outermost two stay put. Returns new positions in the same order. */
export function distribute(boxes: Box[], axis: 'x' | 'y'): Box[] {
  if (boxes.length < 3) return boxes;
  const pos = (b: Box) => (axis === 'x' ? b.x : b.y), size = (b: Box) => (axis === 'x' ? b.w : b.h);
  const order = boxes.map((b, i) => i).sort((i, j) => pos(boxes[i]) - pos(boxes[j]));
  const first = boxes[order[0]], last = boxes[order[order.length - 1]];
  const total = pos(last) + size(last) - pos(first);
  const gap = (total - boxes.reduce((s, b) => s + size(b), 0)) / (boxes.length - 1);
  const out = boxes.map((b) => ({ ...b }));
  let p = pos(first);
  for (const i of order) {
    if (axis === 'x') out[i].x = p; else out[i].y = p;
    p += size(boxes[i]) + gap;
  }
  return out;
}

/** Gives every box the width and / or height of the first one. */
export function matchSize(boxes: Box[], dim: 'w' | 'h' | 'both'): Box[] {
  const [r] = boxes;
  return boxes.map((b) => ({ ...b, w: dim !== 'h' ? r.w : b.w, h: dim !== 'w' ? r.h : b.h }));
}

/** Arranges boxes in a grid of `cols` columns inside their current bounds, with equal gaps, in reading order. */
export function tidyGrid(boxes: Box[], cols: number): Box[] {
  if (boxes.length < 2) return boxes;
  const order = boxes.map((b, i) => i).sort((i, j) => {
    const a = boxes[i], b = boxes[j];
    return Math.abs(a.y - b.y) > Math.min(a.h, b.h) / 2 ? a.y - b.y : a.x - b.x;
  });
  const bb = bounds(boxes);
  const rows = Math.ceil(boxes.length / cols);
  const cw = Math.max(...boxes.map((b) => b.w)), ch = Math.max(...boxes.map((b) => b.h));
  const gx = cols > 1 ? Math.max(0, (bb.w - cols * cw) / (cols - 1)) : 0;
  const gy = rows > 1 ? Math.max(0, (bb.h - rows * ch) / (rows - 1)) : 0;
  const out = boxes.map((b) => ({ ...b }));
  order.forEach((i, k) => { out[i].x = bb.x + (k % cols) * (cw + gx); out[i].y = bb.y + Math.floor(k / cols) * (ch + gy); });
  return out;
}
