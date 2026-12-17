// The map picture for the watches (Garmin: makeImageRequest): TAKweb draws the map around the watch on the server –
// base map from the tile cache (lib/tiles.js), map images of KML/KMZ (GroundOverlay: scanned maps, tile pyramids)
// from missions and data packages, lines and areas – and sends one small PNG. The watch draws its contacts on top.
//
// North up, equirectangular around the centre (the same metres as lib/watchmap.js and the watch: 111320·cos(lat) m per
// degree of longitude, 110540 m per degree of latitude), size × size pixels, mpp metres per pixel.
//
// No extra npm packages: PNG is read and written here (zlib), JPEG and very large images go through ffmpeg (as in
// lib/raster.js). Without ffmpeg JPEG images are left out and a JPEG base map falls back to OpenTopoMap.

const zlib = require('zlib');
const { spawn } = require('child_process');
const { crc32 } = require('./datapackage');
const { imageInfo } = require('./raster');

const KY = 110540;
const kxAt = lat => 111320 * Math.cos(lat * Math.PI / 180);
const MAX_SIDE = 2048; // map images are decoded at most this large (pixels per side)
const DECODED_BUDGET = 160 * 1024 * 1024; // decoded map images kept in memory (bytes)
const MAX_TILES = 96;

// ---------- PNG ----------
function paeth(a, b, c) {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

// PNG -> { w, h, data: RGBA } ; null for what this small reader does not handle (interlaced) – then ffmpeg
function decodePng(buf) {
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) return null;
  let pos = 8, w = 0, h = 0, depth = 0, type = 0, interlace = 0, palette = null, trns = null;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos), name = buf.toString('latin1', pos + 4, pos + 8), d = buf.subarray(pos + 8, pos + 8 + len);
    if (name === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); depth = d[8]; type = d[9]; interlace = d[12]; }
    else if (name === 'PLTE') palette = d;
    else if (name === 'tRNS') trns = d;
    else if (name === 'IDAT') idat.push(d);
    else if (name === 'IEND') break;
    pos += 12 + len;
  }
  if (!w || !h || interlace || w * h > 16e6) return null;
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  if (!ch || ![1, 2, 4, 8, 16].includes(depth)) return null;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = Math.max(1, (ch * depth) >> 3), stride = (w * ch * depth + 7) >> 3;
  if (raw.length < h * (stride + 1)) return null;
  const rows = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, o = y * stride, up = o - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? rows[o + x - bpp] : 0, b = y ? rows[up + x] : 0, c = y && x >= bpp ? rows[up + x - bpp] : 0;
      let v = raw[src + x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1; else if (f === 4) v += paeth(a, b, c);
      rows[o + x] = v;
    }
  }
  const out = new Uint8Array(w * h * 4);
  const sample = (row, i) => { // i-th sample of the row, scaled to 0..255 (palette: the index)
    if (depth === 8) return rows[row + i];
    if (depth === 16) return rows[row + 2 * i];
    const per = 8 / depth, byte = rows[row + Math.floor(i / per)], shift = 8 - depth * (i % per + 1);
    const v = (byte >> shift) & ((1 << depth) - 1);
    return type === 3 ? v : Math.round(v * 255 / ((1 << depth) - 1));
  };
  const tGray = trns && type === 0 ? trns.readUInt16BE(0) : -1;
  const tRgb = trns && type === 2 ? [trns.readUInt16BE(0), trns.readUInt16BE(2), trns.readUInt16BE(4)] : null;
  for (let y = 0; y < h; y++) {
    const row = y * stride;
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      if (type === 3) {
        const i = sample(row, x);
        out[o] = palette ? palette[i * 3] : 0; out[o + 1] = palette ? palette[i * 3 + 1] : 0; out[o + 2] = palette ? palette[i * 3 + 2] : 0;
        out[o + 3] = trns && i < trns.length ? trns[i] : 255;
      } else if (type === 0 || type === 4) {
        const g = sample(row, x * ch);
        out[o] = out[o + 1] = out[o + 2] = g;
        out[o + 3] = type === 4 ? sample(row, x * ch + 1) : (depth === 8 && g === tGray ? 0 : 255);
      } else {
        out[o] = sample(row, x * ch); out[o + 1] = sample(row, x * ch + 1); out[o + 2] = sample(row, x * ch + 2);
        out[o + 3] = type === 6 ? sample(row, x * ch + 3) : (tRgb && depth === 8 && out[o] === tRgb[0] && out[o + 1] === tRgb[1] && out[o + 2] === tRgb[2] ? 0 : 255);
      }
    }
  }
  return { w, h, data: out };
}

function chunk(name, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(name, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
}

// RGBA (alpha ignored) -> PNG, RGB 8 bit, "Sub" filter
function encodePng(w, h, rgba) {
  const stride = w * 3, raw = Buffer.alloc(h * (stride + 1));
  for (let y = 0; y < h; y++) {
    const o = y * (stride + 1);
    raw[o] = 1;
    for (let x = 0; x < w; x++) {
      const s = (y * w + x) * 4, d = o + 1 + x * 3;
      for (let k = 0; k < 3; k++) raw[d + k] = (rgba[s + k] - (x ? rgba[s - 4 + k] : 0)) & 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// any image -> RGBA, at most maxSide pixels per side: small PNG here, everything else with ffmpeg
async function decodeImage(buf, { ffmpeg = 'ffmpeg', maxSide = MAX_SIDE } = {}) {
  const info = imageInfo(buf);
  if (info && info.w <= maxSide && info.h <= maxSide) {
    const p = decodePng(buf);
    if (p) return p;
  }
  if (!info || !ffmpeg) throw new Error('image format not readable without ffmpeg');
  const k = Math.min(1, maxSide / Math.max(info.w, info.h));
  const w = Math.max(1, Math.round(info.w * k)), h = Math.max(1, Math.round(info.h * k));
  const data = await new Promise((resolve, reject) => {
    const proc = spawn(ffmpeg, ['-v', 'error', '-i', 'pipe:0', '-vf', `scale=${w}:${h}`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'],
      { stdio: ['pipe', 'pipe', 'pipe'] });
    const parts = []; let err = '';
    proc.stdout.on('data', d => parts.push(d));
    proc.stderr.on('data', d => { err += d; });
    proc.on('error', e => reject(new Error(e.code === 'ENOENT' ? 'ffmpeg missing (needed for JPEG and large map images)' : e.message)));
    proc.on('close', code => (code === 0 ? resolve(Buffer.concat(parts)) : reject(new Error(err.trim().split('\n').pop() || 'ffmpeg failed'))));
    proc.stdin.on('error', () => { /* ffmpeg ended early */ });
    proc.stdin.end(buf);
  });
  if (data.length < w * h * 4) throw new Error('image could not be decoded');
  return { w, h, data: new Uint8Array(data.buffer, data.byteOffset, w * h * 4) };
}

// ---------- GroundOverlay (map images) out of KML/KMZ content (tak.extractContent) ----------
const inner = (xml, n) => { const m = new RegExp(`<(?:\\w+:)?${n}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${n}>`).exec(xml || ''); return m ? m[1].trim() : ''; };
const unesc = s => String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();

function resolvePath(base, href) {
  const parts = (base.includes('/') ? base.replace(/\/[^/]*$/, '') + '/' + href : href).split('/');
  const out = [];
  for (const p of parts) { if (p === '..') out.pop(); else if (p && p !== '.') out.push(p); }
  return out.join('/');
}

function imageBytes(images, kmlPath, href) {
  if (!href || /^https?:/i.test(href)) return null;
  const want = resolvePath(kmlPath || '', decodeURIComponent(href.replace(/\\/g, '/')));
  let v = images[want];
  if (v == null) {
    const base = want.split('/').pop().toLowerCase();
    const k = Object.keys(images).find(n => n.toLowerCase() === want.toLowerCase()) || Object.keys(images).find(n => n.split('/').pop().toLowerCase() === base);
    v = k ? images[k] : null;
  }
  if (v == null) return null;
  if (Buffer.isBuffer(v)) return v;
  if (v.raw) return v.raw;
  const m = /^data:[^;]+;base64,(.*)$/.exec(String(v));
  return m ? Buffer.from(m[1], 'base64') : null;
}

// content -> [{ name, n, s, e, w, rot, alpha, img: Buffer, iw, ih }]
function groundOverlays(c) {
  const out = [];
  for (const o of (c && c.overlays) || []) {
    const docs = [[o.path || '', o.kml], ...Object.entries(o.extra || {})];
    for (const [path, kml] of docs) {
      for (const m of String(kml || '').matchAll(/<(?:\w+:)?GroundOverlay\b[^>]*>([\s\S]*?)<\/(?:\w+:)?GroundOverlay>/g)) {
        const g = m[1];
        const img = imageBytes(o.images || {}, path, unesc(inner(inner(g, 'Icon'), 'href')));
        if (!img) continue;
        const info = imageInfo(img);
        if (!info) continue;
        let n, s, e, w, rot = 0;
        const box = inner(g, 'LatLonBox');
        if (box) {
          [n, s, e, w] = ['north', 'south', 'east', 'west'].map(k => Number(unesc(inner(box, k))));
          rot = Number(unesc(inner(box, 'rotation'))) || 0;
        } else {
          const q = unesc(inner(inner(g, 'LatLonQuad'), 'coordinates')).split(/\s+/).map(t => t.split(',').map(Number)).filter(a => a.length >= 2);
          if (q.length < 4) continue;
          n = Math.max(...q.map(a => a[1])); s = Math.min(...q.map(a => a[1])); e = Math.max(...q.map(a => a[0])); w = Math.min(...q.map(a => a[0]));
        }
        if (![n, s, e, w].every(Number.isFinite) || n <= s || e === w) continue;
        if (e < w) e += 360; // over the date line
        const col = unesc(inner(g, 'color'));
        const alpha = /^[0-9a-f]{8}$/i.test(col) ? parseInt(col.slice(0, 2), 16) / 255 : 1;
        out.push({ name: unesc(inner(g, 'name')).slice(0, 60), n, s, e, w, rot, alpha, img, iw: info.w, ih: info.h });
      }
    }
  }
  return out;
}

// ---------- caches ----------
const decoded = new Map(); // map image -> { w, h, data } (LRU by bytes)
let decodedBytes = 0;
async function decodedOf(r, ffmpeg) {
  let d = decoded.get(r.img);
  if (d) { decoded.delete(r.img); decoded.set(r.img, d); return d; }
  d = await decodeImage(r.img, { ffmpeg });
  decoded.set(r.img, d);
  decodedBytes += d.data.length;
  while (decodedBytes > DECODED_BUDGET && decoded.size > 1) {
    const [k, v] = decoded.entries().next().value;
    decoded.delete(k); decodedBytes -= v.data.length;
  }
  return d;
}
const tileCache = new Map();

// ---------- drawing ----------
function blend(out, o, r, g, b, a) {
  out[o] = out[o] + (r - out[o]) * a; out[o + 1] = out[o + 1] + (g - out[o + 1]) * a; out[o + 2] = out[o + 2] + (b - out[o + 2]) * a;
}

function sampleBilinear(img, u, v) { // u, v in pixels of the image -> [r, g, b, a]
  const x = Math.min(img.w - 1, Math.max(0, u - 0.5)), y = Math.min(img.h - 1, Math.max(0, v - 0.5));
  const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(img.w - 1, x0 + 1), y1 = Math.min(img.h - 1, y0 + 1);
  const fx = x - x0, fy = y - y0, d = img.data;
  const p = (xx, yy, k) => d[(yy * img.w + xx) * 4 + k];
  const res = [0, 0, 0, 0];
  for (let k = 0; k < 4; k++) res[k] = (p(x0, y0, k) * (1 - fx) + p(x1, y0, k) * fx) * (1 - fy) + (p(x0, y1, k) * (1 - fx) + p(x1, y1, k) * fx) * fy;
  return res;
}

// segment in pixels, clipped to the picture, pen width 2
function line(out, size, x0, y0, x1, y1, col) {
  // Liang–Barsky clip to [-2, size + 2]
  let t0 = 0, t1 = 1;
  const dx = x1 - x0, dy = y1 - y0, lo = -2, hi = size + 2;
  for (const [p, q] of [[-dx, x0 - lo], [dx, hi - x0], [-dy, y0 - lo], [dy, hi - y0]]) {
    if (p === 0) { if (q < 0) return; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return; if (t > t0) t0 = t; } else { if (t < t0) return; if (t < t1) t1 = t; }
  }
  const ax = x0 + dx * t0, ay = y0 + dy * t0, bx = x0 + dx * t1, by = y0 + dy * t1;
  const n = Math.max(1, Math.ceil(Math.max(Math.abs(bx - ax), Math.abs(by - ay))));
  const r = (col >> 16) & 255, g = (col >> 8) & 255, b = col & 255;
  const sx = (bx - ax) / n, sy = (by - ay) / n;
  for (let i = 0; i <= n; i++) { // 2 × 2 pixels per step
    const x = Math.round(ax + sx * i) - 1, y = Math.round(ay + sy * i) - 1;
    for (let py = y; py <= y + 1; py++) {
      if (py < 0 || py >= size) continue;
      for (let px = x; px <= x + 1; px++) {
        if (px < 0 || px >= size) continue;
        const o = (py * size + px) * 4; out[o] = r; out[o + 1] = g; out[o + 2] = b;
      }
    }
  }
}

function fillPolygon(out, size, pts, col, a) {
  const r = (col >> 16) & 255, g = (col >> 8) & 255, b = col & 255;
  let miny = Infinity, maxy = -Infinity;
  for (const [, y] of pts) { miny = Math.min(miny, y); maxy = Math.max(maxy, y); }
  for (let y = Math.max(0, Math.ceil(miny - 0.5)); y <= Math.min(size - 1, Math.floor(maxy - 0.5)); y++) {
    const yc = y + 0.5, xs = [];
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i], [xj, yj] = pts[j];
      if ((yi > yc) !== (yj > yc)) xs.push(xi + (yc - yi) * (xj - xi) / (yj - yi));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      for (let x = Math.max(0, Math.ceil(xs[k] - 0.5)); x <= Math.min(size - 1, Math.floor(xs[k + 1] - 0.5)); x++) blend(out, (y * size + x) * 4, r, g, b, a);
    }
  }
}

// ---------- the picture ----------
// base: { src, type: 'image/png'|'image/jpeg', maxZoom, get: (z, x, y) => Promise<Buffer> } or null
// rasters: groundOverlays(...) of all layers; features: [{ t: 'l'|'a'|'p', c, pts: [[lat, lon]] }]
async function render({ lat, lon, size = 240, mpp = 5, base = null, rasters = [], features = [], dim = 0.6, ffmpeg = 'ffmpeg' }) {
  size = Math.round(Math.min(600, Math.max(32, size)));
  const kx = kxAt(lat), half = size / 2;
  const lats = new Float64Array(size), lons = new Float64Array(size);
  for (let i = 0; i < size; i++) {
    lons[i] = lon + (i + 0.5 - half) * mpp / kx;
    lats[i] = lat + (half - i - 0.5) * mpp / KY;
  }
  const out = new Float32Array(size * size * 4);
  for (let o = 0; o < out.length; o += 4) { out[o] = out[o + 1] = out[o + 2] = 200; }
  const problems = [];

  // base map: web mercator tiles at the zoom with (a little) more detail than mpp – sharper when made smaller
  if (base) {
    const z = Math.max(0, Math.min(base.maxZoom || 17, Math.ceil(Math.log2(156543.034 * Math.cos(lat * Math.PI / 180) / mpp) - 0.2)));
    const n = 2 ** z, world = 256 * n;
    const gx = Array.from(lons, l => ((l + 180) / 360) * world);
    const gy = Array.from(lats, l => { const r = l * Math.PI / 180; return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * world; });
    const tx0 = Math.floor((gx[0] - 2) / 256), tx1 = Math.floor((gx[size - 1] + 2) / 256), ty0 = Math.max(0, Math.floor((gy[0] - 2) / 256)), ty1 = Math.min(n - 1, Math.floor((gy[size - 1] + 2) / 256));
    const tiles = new Map();
    const jobs = [];
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const key = `${base.src}/${z}/${((tx % n) + n) % n}/${ty}`;
        jobs.push((async () => {
          let t = tileCache.get(key);
          if (!t) {
            t = await decodeImage(await base.get(z, ((tx % n) + n) % n, ty), { ffmpeg });
            tileCache.set(key, t);
            if (tileCache.size > MAX_TILES) tileCache.delete(tileCache.keys().next().value);
          }
          tiles.set(tx + ',' + ty, t);
        })().catch(e => problems.push('base map: ' + e.message)));
      }
    }
    await Promise.all(jobs);
    // 2 × 2 samples per pixel: thin paths and contour lines of the tiles do not get lost when made smaller
    const qx = size > 1 ? (gx[size - 1] - gx[0]) / (size - 1) / 4 : 0, qy = size > 1 ? (gy[size - 1] - gy[0]) / (size - 1) / 4 : 0;
    for (let j = 0; j < size; j++) {
      for (let i = 0; i < size; i++) {
        let r = 0, g = 0, b = 0, a = 0, n = 0;
        for (const [ox, oy] of [[-qx, -qy], [qx, -qy], [-qx, qy], [qx, qy]]) {
          const x = gx[i] + ox, y = gy[j] + oy, tx = Math.floor(x / 256), ty = Math.floor(y / 256), t = tiles.get(tx + ',' + ty);
          if (!t) continue;
          const p = sampleBilinear(t, x - tx * 256, y - ty * 256);
          r += p[0]; g += p[1]; b += p[2]; a += p[3]; n++;
        }
        if (n) blend(out, (j * size + i) * 4, r / n, g / n, b / n, a / n / 255);
      }
    }
  }

  // map images: coarse first, finer ones on top; a finer one is left out where a fine enough one already covers it
  const w0 = lons[0], e0 = lons[size - 1], s0 = lats[size - 1], n0 = lats[0];
  const cand = rasters.filter(r => r.e >= w0 && r.w <= e0 && r.n >= s0 && r.s <= n0)
    .map(r => ({ r, mpp: (r.e - r.w) * kxAt((r.n + r.s) / 2) / r.iw })).sort((a, b) => b.mpp - a.mpp);
  const chosen = [];
  for (const c of cand) {
    const covered = chosen.some(x => x.mpp <= mpp * 1.5 && !x.r.rot && x.r.n >= c.r.n && x.r.s <= c.r.s && x.r.e >= c.r.e && x.r.w <= c.r.w);
    if (!covered) chosen.push(c);
    if (chosen.length >= 40) break;
  }
  for (const { r } of chosen) {
    let img;
    try { img = await decodedOf(r, ffmpeg); } catch (e) { problems.push((r.name || 'map image') + ': ' + e.message); continue; }
    const clat = (r.n + r.s) / 2, clon = (r.e + r.w) / 2, rk = kxAt(clat);
    const th = -r.rot * Math.PI / 180, cs = Math.cos(th), sn = Math.sin(th);
    // only the pixels the image can cover (rotated: its whole circle)
    const pad = r.rot ? Math.hypot((r.e - r.w) * rk, (r.n - r.s) * KY) / 2 / mpp + 2 : 1;
    const ci = r.rot ? half + (clon - lon) * kx / mpp : 0, cj = r.rot ? half - (clat - lat) * KY / mpp : 0;
    const i0 = Math.max(0, Math.floor(r.rot ? ci - pad : half + (r.w - lon) * kx / mpp - 1)), i1 = Math.min(size - 1, Math.ceil(r.rot ? ci + pad : half + (r.e - lon) * kx / mpp + 1));
    const j0 = Math.max(0, Math.floor(r.rot ? cj - pad : half - (r.n - lat) * KY / mpp - 1)), j1 = Math.min(size - 1, Math.ceil(r.rot ? cj + pad : half - (r.s - lat) * KY / mpp + 1));
    await new Promise(res => setImmediate(res)); // other requests in between
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        let la = lats[j], lo = lons[i];
        if (lo < r.w - 180) lo += 360;
        if (r.rot) { // into the unrotated box: turn around its centre (in metres)
          const x = (lo - clon) * rk, y = (la - clat) * KY;
          lo = clon + (x * cs - y * sn) / rk; la = clat + (x * sn + y * cs) / KY;
        }
        if (lo < r.w || lo > r.e || la < r.s || la > r.n) continue;
        const [cr, cg, cb, ca] = sampleBilinear(img, (lo - r.w) / (r.e - r.w) * img.w, (r.n - la) / (r.n - r.s) * img.h);
        if (ca > 0) blend(out, (j * size + i) * 4, cr, cg, cb, ca / 255 * r.alpha);
      }
    }
  }

  // darker, so the watch's white text and coloured symbols stay readable
  const k = Math.min(1, Math.max(0.15, dim));
  for (let o = 0; o < out.length; o += 4) { out[o] *= k; out[o + 1] *= k; out[o + 2] *= k; }

  // lines and areas (points: the watch draws them with their names)
  const px = ([la, lo]) => [half + (lo - lon) * kx / mpp, half - (la - lat) * KY / mpp];
  for (const f of features) {
    if (f.t === 'p' || !f.pts || f.pts.length < 2) continue;
    const xy = f.pts.map(px);
    let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
    for (const [x, y] of xy) { minx = Math.min(minx, x); maxx = Math.max(maxx, x); miny = Math.min(miny, y); maxy = Math.max(maxy, y); }
    if (maxx < 0 || maxy < 0 || minx > size || miny > size) continue;
    const col = f.c == null || f.c === 0 ? 0xE0E0E0 : f.c; // black would vanish on the dark map
    if (f.t === 'a' && xy.length >= 3) fillPolygon(out, size, xy, col, 0.22);
    for (let i = 1; i < xy.length; i++) line(out, size, xy[i - 1][0], xy[i - 1][1], xy[i][0], xy[i][1], col);
    if (f.t === 'a' && xy.length >= 3) line(out, size, xy[xy.length - 1][0], xy[xy.length - 1][1], xy[0][0], xy[0][1], col);
  }

  const rgba = new Uint8Array(out.length);
  for (let o = 0; o < out.length; o++) rgba[o] = Math.max(0, Math.min(255, Math.round(out[o])));
  return { png: encodePng(size, size, rgba), problems, rasters: chosen.length };
}

module.exports = { render, groundOverlays, decodePng, encodePng, decodeImage };
