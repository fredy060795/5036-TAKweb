// Map content for smartwatches: the vector parts of KML/KMZ overlays (mission content, data packages) and TAK
// drawings (lines, areas, circles, routes) as small features a watch can draw. Images (GroundOverlay) are left out –
// far too big for a watch.
//
//   feature: { n: name, t: 'p' point | 'l' line | 'a' area, c: 0xRRGGBB or null, k: affiliation 'f'|'h'|'n'|'u' (points of
//              TAK objects), pts: [[lat, lon], ...] }

const attr = (s, n) => { const m = new RegExp(`\\b${n}="([^"]*)"`).exec(s || ''); return m ? m[1] : ''; };
const tag = (xml, n) => { const m = new RegExp(`<${n}\\b[^>]*>`).exec(xml || ''); return m ? m[0] : ''; };
const unesc = s => String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]*>/g, '').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
// content of the first <ns:name>…</ns:name>
const inner = (xml, n) => { const m = new RegExp(`<(?:\\w+:)?${n}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${n}>`).exec(xml || ''); return m ? m[1] : ''; };
const blocks = (xml, n) => [...String(xml || '').matchAll(new RegExp(`<(?:\\w+:)?${n}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${n}>`, 'g'))].map(m => m[1]);

const AFF = a => (a === 'f' || a === 'a' ? 'f' : a === 'h' || a === 's' || a === 'j' || a === 'k' ? 'h' : a === 'n' ? 'n' : 'u');

// KML colour aabbggrr -> 0xRRGGBB
function kmlColor(s) {
  const m = /^\s*#?([0-9a-f]{8}|[0-9a-f]{6})\s*$/i.exec(s || '');
  if (!m) return null;
  const h = m[1].length === 8 ? m[1].slice(2) : m[1];
  return parseInt(h.slice(4, 6) + h.slice(2, 4) + h.slice(0, 2), 16);
}
// TAK colour: signed 32-bit ARGB -> 0xRRGGBB
const argb = v => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : (Number(v) >>> 0) & 0xFFFFFF);

function coords(text) {
  return String(text || '').trim().split(/\s+/).map(t => t.split(',').map(Number))
    .filter(a => a.length >= 2 && Number.isFinite(a[0]) && Number.isFinite(a[1]) && Math.abs(a[1]) <= 90 && Math.abs(a[0]) <= 180)
    .map(a => [a[1], a[0]]);
}

function styleOf(xml) {
  return { line: kmlColor(inner(inner(xml, 'LineStyle'), 'color')), poly: kmlColor(inner(inner(xml, 'PolyStyle'), 'color')),
    icon: kmlColor(inner(inner(xml, 'IconStyle'), 'color')) };
}

// one KML document -> features
function kmlFeatures(kml) {
  const text = String(kml || '');
  const styles = {};
  for (const m of text.matchAll(/<(?:\w+:)?Style\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/(?:\w+:)?Style>/g)) styles[m[1]] = styleOf(m[2]);
  for (const m of text.matchAll(/<(?:\w+:)?StyleMap\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/(?:\w+:)?StyleMap>/g)) {
    const normal = blocks(m[2], 'Pair').find(p => /normal/.test(inner(p, 'key')));
    const id = normal ? unesc(inner(normal, 'styleUrl')).replace(/^.*#/, '') : '';
    if (styles[id]) styles[m[1]] = styles[id];
  }
  const out = [];
  for (const body of blocks(text, 'Placemark')) {
    const name = unesc(inner(body, 'name')).slice(0, 40);
    const own = inner(body, 'Style');
    const st = own ? styleOf(own) : styles[unesc(inner(body, 'styleUrl')).replace(/^.*#/, '')] || {};
    for (const p of blocks(body, 'Point')) {
      const c = coords(inner(p, 'coordinates'));
      if (c.length) out.push({ n: name, t: 'p', c: st.icon == null ? null : st.icon, pts: [c[0]] });
    }
    for (const l of blocks(body, 'LineString')) {
      const c = coords(inner(l, 'coordinates'));
      if (c.length >= 2) out.push({ n: name, t: 'l', c: st.line == null ? null : st.line, pts: c });
    }
    for (const a of blocks(body, 'Polygon')) {
      const c = coords(inner(inner(a, 'outerBoundaryIs'), 'coordinates'));
      if (c.length >= 3) out.push({ n: name, t: 'a', c: st.line != null ? st.line : st.poly, pts: c });
    }
  }
  return out;
}

// one CoT event -> feature (drawings, routes, circles, objects), null for everything else
// with u = the event's uid: a deleted item leaves the watch map also where it came from a mission or data package
function cotFeature(xml) {
  const f = cotShape(xml);
  if (f) { const u = unesc(attr(tag(xml, 'event'), 'uid')); if (u) f.u = u; }
  return f;
}

function cotShape(xml) {
  const ev = tag(xml, 'event');
  const type = attr(ev, 'type');
  if (!type || /^(t-|b-f-t-r|b-t-f|y-)/.test(type)) return null;
  const pt = tag(xml, 'point');
  const lat = Number(attr(pt, 'lat')), lon = Number(attr(pt, 'lon'));
  const name = unesc(attr(tag(xml, 'contact'), 'callsign')).slice(0, 40);
  const color = argb(attr(tag(xml, 'strokeColor'), 'value'));
  const links = [...String(xml).matchAll(/<link\b[^>]*\bpoint="([^"]+)"/g)].map(m => m[1].split(',').map(Number))
    .filter(a => Number.isFinite(a[0]) && Number.isFinite(a[1])).map(a => [a[0], a[1]]);
  if (/^(u-d-c-[ce]|u-r-b-c-c)/.test(type) && tag(xml, 'ellipse')) { // circle / ellipse (also ATAK range & bearing circle)
    const e = tag(xml, 'ellipse');
    const a = Number(attr(e, 'major')) || Number(attr(e, 'minor')), b = Number(attr(e, 'minor')) || a;
    if (!(a > 0) || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const rot = (Number(attr(e, 'angle')) || 0) * Math.PI / 180;
    const pts = [];
    for (let i = 0; i <= 24; i++) {
      const t = i / 24 * 2 * Math.PI, x = a * Math.cos(t), y = b * Math.sin(t);
      const ex = x * Math.cos(rot) - y * Math.sin(rot), ny = x * Math.sin(rot) + y * Math.cos(rot);
      pts.push([lat + ny / 110540, lon + ex / (111320 * Math.cos(lat * Math.PI / 180))]);
    }
    return { n: name, t: 'a', c: color, pts };
  }
  if (links.length >= 2 && (/^u-d-/.test(type) || /^b-m-r/.test(type))) {
    const closed = /^u-d-r/.test(type) || (links.length > 2 && links[0][0] === links[links.length - 1][0] && links[0][1] === links[links.length - 1][1]);
    return { n: name, t: closed ? 'a' : 'l', c: color, pts: links };
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) return null;
  if (type.startsWith('a-')) return { n: name, t: 'p', c: null, k: AFF(type.split('-')[1] || 'u'), pts: [[lat, lon]] };
  if (/^(b-m-p|u-d-p)/.test(type)) return { n: name, t: 'p', c: color, pts: [[lat, lon]] };
  return null;
}

// everything of extractContent() (overlays with KML, CoT) -> features
function contentFeatures(c) {
  const out = [];
  for (const o of (c && c.overlays) || []) {
    for (const kml of [o.kml, ...Object.values(o.extra || {}).slice(0, 200)]) for (const f of kmlFeatures(kml)) out.push(f); // no spread: large KML
  }
  for (const x of (c && c.cot) || []) { const f = cotFeature(x); if (f) out.push(f); }
  return out;
}

// ---------- for the watch: local metres around the own position, simplified to a vertex budget ----------
function projector(ref) {
  const kx = 111320 * Math.cos(ref.lat * Math.PI / 180), ky = 110540;
  return ([lat, lon]) => [(lon - ref.lon) * kx, (lat - ref.lat) * ky];
}

function simplify(pts, tol) { // Douglas–Peucker on [x, y]
  if (pts.length <= 2 || tol <= 0) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
    let best = -1, bi = -1;
    for (let i = a + 1; i < b; i++) {
      // closed ring (circle, polygon: last point = first): distance to that point, not to a "line" of length 0 –
      // otherwise every circle and closed area shrank to two points
      const d = len < 1e-9 ? Math.hypot(pts[i][0] - ax, pts[i][1] - ay) : Math.abs(dy * pts[i][0] - dx * pts[i][1] + bx * ay - by * ax) / len;
      if (d > best) { best = d; bi = i; }
    }
    if (best > tol) { keep[bi] = 1; stack.push([a, bi], [bi, b]); }
  }
  return pts.filter((p, i) => keep[i]);
}

// features -> { ref: [lat, lon], f: [{ n, t, c, k, p: [x1, y1, x2, y2 …] }] } with integer metres (x east, y north),
// only what lies within `radius` m, nearest first, at most `max` vertices in total
function forWatch(features, ref, { radius = 15000, max = 400 } = {}) {
  if (!ref) return { ref: null, f: [] };
  const proj = projector(ref);
  let list = [];
  for (const f of features) {
    const xy = f.pts.map(proj);
    let near = Infinity;
    let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
    for (const [x, y] of xy) {
      near = Math.min(near, Math.hypot(x, y));
      minx = Math.min(minx, x); maxx = Math.max(maxx, x); miny = Math.min(miny, y); maxy = Math.max(maxy, y);
    }
    // a big area around me has no vertex nearby but still counts
    if (near > radius && !(minx <= radius && maxx >= -radius && miny <= radius && maxy >= -radius)) continue;
    list.push({ f, xy, near: Math.min(near, minx <= 0 && maxx >= 0 && miny <= 0 && maxy >= 0 ? 0 : near) });
  }
  list.sort((a, b) => a.near - b.near);
  let tol = 3, out;
  for (;;) {
    let used = 0;
    out = [];
    for (const it of list) {
      const s = it.f.t === 'p' ? it.xy : simplify(it.xy, tol);
      if (used + s.length > max) break;
      used += s.length;
      out.push({ it, s });
    }
    if (out.length === list.length || tol > 2000) break;
    tol *= 2;
  }
  return {
    ref: [Math.round(ref.lat * 1e6) / 1e6, Math.round(ref.lon * 1e6) / 1e6],
    f: out.map(({ it, s }) => {
      const g = { n: String(it.f.n || '').slice(0, 16), t: it.f.t, p: s.flatMap(([x, y]) => [Math.round(x), Math.round(y)]) };
      if (it.f.c != null) g.c = it.f.c;
      if (it.f.k) g.k = it.f.k;
      return g;
    }),
  };
}

module.exports = { kmlFeatures, cotFeature, contentFeatures, forWatch, simplify, kmlColor };
