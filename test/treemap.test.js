// Squarified treemap layout used by the disk map.
const test = require('node:test');
const assert = require('node:assert');
const { squarify } = require('../lib/treemap.js');

const rect = { x: 0, y: 0, w: 6, h: 4 };
const overlap = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

test('areas are proportional', () => {
  const sizes = [6, 6, 4, 3, 2, 2, 1];
  const r = squarify(sizes, rect);
  assert.equal(r.length, sizes.length);
  r.forEach((q, i) => assert.ok(Math.abs(q.w * q.h - sizes[i]) < 1e-9, `rect ${i}: ${q.w * q.h} vs ${sizes[i]}`));
});

test('rects tile the area without overlap', () => {
  const r = squarify([6, 6, 4, 3, 2, 2, 1], rect);
  for (const q of r) assert.ok(q.x >= -1e-9 && q.y >= -1e-9 && q.x + q.w <= 6 + 1e-9 && q.y + q.h <= 4 + 1e-9);
  for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) assert.ok(overlap(r[i], r[j]) < 1e-9, `${i} overlaps ${j}`);
});

test('aspect ratios are reasonable', () => {
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const sizes = Array.from({ length: 20 }, () => 1 + Math.floor(rnd() * 100)).sort((a, b) => b - a);
  const r = squarify(sizes, { x: 0, y: 0, w: 160, h: 90 });
  const worst = Math.max(...r.map((q) => Math.max(q.w / q.h, q.h / q.w)));
  assert.ok(worst < 6, `worst ratio ${worst}`);
});

test('degenerate inputs', () => {
  assert.deepEqual(squarify([], rect), []);
  assert.deepEqual(squarify([5], rect), [{ x: 0, y: 0, w: 6, h: 4 }]);
  const z = squarify([4, 0, 2], rect);
  assert.equal(z.length, 3); assert.equal(z[1].w * z[1].h, 0);
});
