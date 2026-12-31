// Finds a card's corners in a segmentation mask of the whole photo.
import { quadArea } from './geometry';
import type { Point, Quad } from './types';

const CARD_LEVEL = 0.5;
const MIN_COVERAGE = 0.15;
// How well four straight sides must match the mask. Below it the model outlined
// something else, such as the drawing on the card.
const MIN_FIT = 0.9;
// How much of each side must be a visible edge in the photo, and how far apart (of 255)
// the colours on its two sides must be there. The model can miss part of a card and
// still answer four straight sides; one of them then runs across the paper, and
// cropping to it would cut the card.
const MIN_SIDE_SEEN = 0.85;
const MIN_EDGE_STEP = 12;
// A second object this large, against the first, may be the card instead.
const MAX_RIVAL = 0.25;

/** The largest object, with every other object cleared, or null when two compete. */
function isolateCard(mask: Float32Array, size: number): Float32Array | null {
  const labels = new Int32Array(mask.length);
  const areas = [0];
  const stack: number[] = [];
  for (let start = 0; start < mask.length; start += 1) {
    if (labels[start] || mask[start] < CARD_LEVEL) continue;
    const label = areas.length;
    let area = 0;
    labels[start] = label;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop()!;
      area += 1;
      const x = i % size;
      const near = [x > 0 ? i - 1 : -1, x < size - 1 ? i + 1 : -1, i - size, i + size];
      for (const j of near) {
        if (j < 0 || j >= mask.length || labels[j] || mask[j] < CARD_LEVEL) continue;
        labels[j] = label;
        stack.push(j);
      }
    }
    areas.push(area);
  }
  const card = areas.indexOf(Math.max(...areas));
  if (areas[card] < MIN_COVERAGE * mask.length) return null;
  if (areas.some((a, label) => label !== card && a > MAX_RIVAL * areas[card])) return null;
  // Pixels under CARD_LEVEL keep their value: the soft edge places the sides more
  // finely than whole mask pixels, each several photo pixels wide.
  return mask.map((v, i) => (labels[i] && labels[i] !== card ? 0 : v));
}

/** Smallest rectangle, at any angle, around the object. */
function boundingRect(card: Float32Array, size: number): Quad {
  const edge: Point[] = [];
  for (let y = 0; y < size; y += 1) {
    let first = -1;
    let last = -1;
    for (let x = 0; x < size; x += 1) {
      if (card[y * size + x] < CARD_LEVEL) continue;
      if (first < 0) first = x;
      last = x;
    }
    if (first >= 0) edge.push({ x: first, y }, { x: last + 1, y }, { x: first, y: y + 1 }, { x: last + 1, y: y + 1 });
  }
  let best: Quad | null = null;
  for (let deg = 0; deg < 90; deg += 3) {
    const c = Math.cos((deg * Math.PI) / 180);
    const s = Math.sin((deg * Math.PI) / 180);
    let [u0, u1, v0, v1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const p of edge) {
      const u = p.x * c + p.y * s;
      const v = p.y * c - p.x * s;
      u0 = Math.min(u0, u);
      u1 = Math.max(u1, u);
      v0 = Math.min(v0, v);
      v1 = Math.max(v1, v);
    }
    const at = (u: number, v: number): Point => ({ x: u * c - v * s, y: u * s + v * c });
    const rect: Quad = [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)];
    if (!best || quadArea(rect) < quadArea(best)) best = rect;
  }
  return best!;
}

/** Intersection over union of a quad and the mask, 0 to 1. */
function makeFit(card: Float32Array, size: number): (q: Quad) => number {
  // sums[row][x] is the mask to the left of x, so a row costs two lookups.
  const sums = new Float64Array(size * (size + 1));
  let total = 0;
  for (let y = 0; y < size; y += 1) {
    const row = y * (size + 1);
    for (let x = 0; x < size; x += 1) sums[row + x + 1] = sums[row + x] + card[y * size + x];
    total += sums[row + size];
  }
  const upTo = (y: number, x: number) => {
    const row = y * (size + 1);
    const i = Math.min(size - 1, Math.floor(x));
    return sums[row + i] + (sums[row + i + 1] - sums[row + i]) * (x - i);
  };
  return (q) => {
    let shared = 0;
    let area = 0;
    for (let y = 0; y < size; y += 1) {
      const mid = y + 0.5;
      let left = Infinity;
      let right = -Infinity;
      for (let k = 0; k < 4; k += 1) {
        const a = q[k];
        const b = q[(k + 1) % 4];
        if (a.y > mid === b.y > mid) continue;
        const x = a.x + ((mid - a.y) / (b.y - a.y)) * (b.x - a.x);
        left = Math.min(left, x);
        right = Math.max(right, x);
      }
      if (right <= left) continue;
      area += right - left;
      shared += upTo(y, right) - upTo(y, left);
    }
    return shared / (area + total - shared);
  };
}

/** Moves one corner at a time, in shrinking steps, while the fit improves. */
function refine(start: Quad, size: number, fit: (q: Quad) => number): { quad: Quad; score: number } {
  const clamp = (v: number) => Math.min(size, Math.max(0, v));
  let quad = start.map((p) => ({ x: clamp(p.x), y: clamp(p.y) })) as Quad;
  let score = fit(quad);
  for (let step = size / 16; step >= 0.1; step /= 2) {
    for (let improved = true; improved; ) {
      improved = false;
      for (let k = 0; k < 4; k += 1) {
        for (const [dx, dy] of [[step, 0], [-step, 0], [0, step], [0, -step]]) {
          const next = [...quad] as Quad;
          next[k] = { x: clamp(quad[k].x + dx), y: clamp(quad[k].y + dy) };
          const s = fit(next);
          if (s <= score + 1e-6) continue;
          quad = next;
          score = s;
          improved = true;
        }
      }
    }
  }
  return { quad, score };
}

/** Whether every side of a clockwise quad runs along an edge that shows in the photo. */
function sidesShow(q: Quad, rgba: Uint8ClampedArray, size: number): boolean {
  const SAMPLES = 40;
  // Mask pixels away from the side: past the blur of the edge and the error of the fit.
  const DEPTHS = [3, 4, 5, 6];
  return q.every((a, k) => {
    const b = q[(k + 1) % 4];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (!length) return false;
    const out = { x: (b.y - a.y) / length, y: (a.x - b.x) / length };
    let judged = 0;
    let seen = 0;
    for (let n = 0; n < SAMPLES; n += 1) {
      const t = 0.05 + (0.9 * (n + 0.5)) / SAMPLES;
      const x = a.x + (b.x - a.x) * t;
      const y = a.y + (b.y - a.y) * t;
      const step = [0, 0, 0];
      const inFrame = DEPTHS.every((d) => {
        const ox = Math.floor(x + out.x * d);
        const oy = Math.floor(y + out.y * d);
        const ix = Math.floor(x - out.x * d);
        const iy = Math.floor(y - out.y * d);
        if ([ox, oy, ix, iy].some((v) => v < 0 || v >= size)) return false;
        for (let c = 0; c < 3; c += 1) {
          step[c] += (rgba[(oy * size + ox) * 4 + c] - rgba[(iy * size + ix) * 4 + c]) / DEPTHS.length;
        }
        return true;
      });
      if (!inFrame) continue;
      judged += 1;
      if (Math.max(...step.map(Math.abs)) >= MIN_EDGE_STEP) seen += 1;
    }
    // Along the photo's own border there is nothing beyond the card to compare with.
    return judged < SAMPLES / 2 || seen >= MIN_SIDE_SEEN * judged;
  });
}

/**
 * `mask` (0 to 1 per pixel) and `rgba` are the whole photo squeezed to size × size.
 * Answers the card's corners in photo pixels, or null unless they show one four-sided
 * object.
 */
export function quadFromMask(
  mask: Float32Array,
  rgba: Uint8ClampedArray,
  size: number,
  photo: { width: number; height: number },
): Quad | null {
  const card = isolateCard(mask, size);
  if (!card) return null;
  const { quad, score } = refine(boundingRect(card, size), size, makeFit(card, size));
  if (score < MIN_FIT || !sidesShow(quad, rgba, size)) return null;
  const corners = quad.map((p) => ({
    x: (p.x / size) * photo.width,
    y: (p.y / size) * photo.height,
  }));
  // The corners already run clockwise; only which one is top left is open.
  const sums = corners.map((p) => p.x + p.y);
  const first = sums.indexOf(Math.min(...sums));
  return [0, 1, 2, 3].map((k) => corners[(first + k) % 4]) as Quad;
}
