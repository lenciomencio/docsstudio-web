// Turns a photo of a signature (e.g. on a driving licence with a pink security pattern) into black ink on a
// transparent background: the background brightness is estimated locally, ink is what is clearly darker than it,
// faint security print is dropped, edges stay smooth. Same method as the prepared potpis-dario PNGs.

export interface CleanResult { canvas: HTMLCanvasElement; inkPixels: number }

/** Separable max filter (greyscale dilation) with radius r. */
function maxFilter(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let m = -Infinity;
    for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++) m = Math.max(m, src[y * w + k]);
    tmp[y * w + x] = m;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let m = -Infinity;
    for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k++) m = Math.max(m, tmp[k * w + x]);
    out[y * w + x] = m;
  }
  return out;
}
function minFilter(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const inv = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) inv[i] = -src[i];
  const m = maxFilter(inv, w, h, r);
  for (let i = 0; i < m.length; i++) m[i] = -m[i];
  return m;
}
/** Median of a 3x3 window (cheap smoothing of the background estimate). */
function median3(src: Float32Array, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h), v = new Float32Array(9);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const yy = y + dy, xx = x + dx;
      if (yy >= 0 && yy < h && xx >= 0 && xx < w) v[n++] = src[yy * w + xx];
    }
    const s = Array.from(v.subarray(0, n)).sort((a, b) => a - b);
    out[y * w + x] = s[n >> 1];
  }
  return out;
}

export function cleanSignature(img: HTMLImageElement | HTMLCanvasElement, opts: { lo?: number; hi?: number } = {}): CleanResult {
  const sw = (img as HTMLImageElement).naturalWidth || img.width, sh = (img as HTMLImageElement).naturalHeight || img.height;
  // work at a good resolution: enlarge small photos (smooth edges), shrink huge ones
  const scale = Math.min(3, Math.max(1, 1600 / Math.max(sw, 1)), 4000 / Math.max(sw, sh, 1));
  const w = Math.max(1, Math.round(sw * scale)), h = Math.max(1, Math.round(sh * scale));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); // transparent PNG input -> white
  ctx.drawImage(img, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  const n = w * h;
  const mx = new Float32Array(n);
  let transparentIn = 0;
  for (let i = 0; i < n; i++) {
    const al = d[i * 4 + 3] / 255;
    if (al < 0.5) transparentIn++;
    // composite over white
    mx[i] = al * Math.max(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]) + (1 - al) * 255;
  }
  // an already transparent signature: alpha channel is the ink
  let alpha = new Float32Array(n);
  if (transparentIn > n * 0.3) {
    for (let i = 0; i < n; i++) alpha[i] = d[i * 4 + 3] / 255;
  } else {
    const r = Math.max(6, Math.round(15 * scale));
    const bg = median3(minFilter(maxFilter(mx, w, h, r), w, h, r), w, h);
    // thresholds relative to the typical background: security print is ~0.65-0.95 of it, ink < 0.45
    const lo = opts.lo ?? 0.50, hi = opts.hi ?? 0.66;
    for (let i = 0; i < n; i++) {
      const t = Math.min(1, Math.max(0, (hi - mx[i] / Math.max(bg[i], 1)) / (hi - lo)));
      alpha[i] = t * t * (3 - 2 * t);
    }
  }
  // connected components of the solid ink; drop specks and faint leftovers of the security print
  const label = new Int32Array(n).fill(-1);
  const stack: number[] = [];
  const comps: { area: number; solid: number; sum: number; keep: boolean }[] = [];
  for (let s = 0; s < n; s++) {
    if (label[s] !== -1 || alpha[s] <= 0.05) continue;
    const id = comps.length;
    let area = 0, solid = 0, sum = 0;
    label[s] = id; stack.push(s);
    while (stack.length) {
      const p = stack.pop()!;
      area++; sum += alpha[p]; if (alpha[p] > 0.5) solid++;
      const px = p % w, py = (p / w) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = px + dx, yy = py + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const q = yy * w + xx;
        if (label[q] === -1 && alpha[q] > 0.05) { label[q] = id; stack.push(q); }
      }
    }
    comps.push({ area, solid, sum, keep: false });
  }
  const minSolid = Math.max(12, 10 * scale * scale);
  for (const cp of comps) cp.keep = cp.solid >= minSolid && cp.sum / cp.area >= 0.6;
  // if everything was dropped (very thin pencil signature), keep the largest component
  if (!comps.some(cp => cp.keep) && comps.length) comps.reduce((a, b) => (b.area > a.area ? b : a)).keep = true;
  let ink = 0;
  for (let i = 0; i < n; i++) {
    if (label[i] === -1 || !comps[label[i]].keep) alpha[i] = 0;
    if (alpha[i] > 0.03) ink++;
  }
  // crop tightly with a small margin
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (alpha[y * w + x] > 0.03) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) { x0 = 0; y0 = 0; x1 = w - 1; y1 = h - 1; }
  const mg = Math.round(10 * scale);
  x0 = Math.max(0, x0 - mg); y0 = Math.max(0, y0 - mg); x1 = Math.min(w - 1, x1 + mg); y1 = Math.min(h - 1, y1 + mg);
  const out = document.createElement('canvas'); out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
  const octx = out.getContext('2d')!;
  const od = octx.createImageData(out.width, out.height);
  for (let y = 0; y < out.height; y++) for (let x = 0; x < out.width; x++) {
    const a = alpha[(y + y0) * w + x + x0];
    const j = (y * out.width + x) * 4;
    od.data[j] = 0; od.data[j + 1] = 0; od.data[j + 2] = 0; od.data[j + 3] = Math.round(a * 255);
  }
  octx.putImageData(od, 0, 0);
  return { canvas: out, inkPixels: ink };
}
