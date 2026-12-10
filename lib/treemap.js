// Squarified treemap (Bruls, Huizing & van Wijk): one rectangle per size, in input order, with areas
// proportional to the sizes and shapes kept close to square. Pass sizes sorted largest first.
// Used by the page (served at /treemap.js) and by the tests.
(function (root) {
  function worst(areas, side) {
    let sum = 0, max = 0, min = Infinity;
    for (const a of areas) if (a > 0) { sum += a; if (a > max) max = a; if (a < min) min = a; }
    if (!sum) return Infinity;
    const s2 = side * side, sum2 = sum * sum;
    return Math.max((s2 * max) / sum2, sum2 / (s2 * min));
  }

  function squarify(sizes, rect) {
    const n = sizes.length, out = new Array(n);
    if (!n) return [];
    const total = sizes.reduce((a, s) => a + Math.max(0, s), 0);
    if (total <= 0) return sizes.map(() => ({ x: rect.x, y: rect.y, w: 0, h: 0 }));
    const scale = (rect.w * rect.h) / total, areas = sizes.map((s) => Math.max(0, s) * scale);
    let { x, y, w, h } = rect, i = 0;
    while (i < n) {
      const side = Math.min(w, h);
      let j = i + 1;
      while (j < n && worst(areas.slice(i, j + 1), side) <= worst(areas.slice(i, j), side)) j++;
      const row = areas.slice(i, j), rowArea = row.reduce((a, b) => a + b, 0);
      if (w >= h) { // a column along the left edge
        const cw = h ? rowArea / h : 0; let yy = y;
        row.forEach((a, k) => { const ch = cw ? a / cw : 0; out[i + k] = { x, y: yy, w: cw, h: ch }; yy += ch; });
        x += cw; w -= cw;
      } else { // a row along the top edge
        const rh = w ? rowArea / w : 0; let xx = x;
        row.forEach((a, k) => { const rw = rh ? a / rh : 0; out[i + k] = { x: xx, y, w: rw, h: rh }; xx += rw; });
        y += rh; h -= rh;
      }
      i = j;
    }
    return out;
  }

  const api = { squarify };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Treemap = api;
})(typeof window !== 'undefined' ? window : globalThis);
