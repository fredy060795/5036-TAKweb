// Map editor (admin): own overlays as KML/KMZ and as TAK data packages.
//
//   map: { name, features: [{ id, name, kind: 'point'|'line'|'area'|'rect'|'circle', color: '#rrggbb',
//          aff: 'f'|'h'|'n'|'u'|'' (points: affiliation → military symbol in ATAK/TAKweb), pts: [[lat, lon], …],
//          radius: m (circle, around pts[0]), note }] }
//
// KML/KMZ: everything as placemarks (Google Earth, other tools). Data package: lines and areas as KML, points with an
// affiliation as CoT (ATAK and TAKweb show the right MIL-STD-2525 symbol), plus takweb-map.json so the editor can open
// the package again exactly as it was.

const crypto = require('crypto');
const { zip } = require('./datapackage');

const KINDS = ['point', 'line', 'area', 'rect', 'circle'];
const AFFS = ['f', 'h', 'n', 'u'];
const x = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);

function clean(map) {
  const name = String((map && map.name) || 'Map').trim().slice(0, 80) || 'Map';
  const features = [];
  for (const f of ((map && map.features) || []).slice(0, 5000)) {
    const kind = KINDS.includes(f.kind) ? f.kind : null;
    const pts = (Array.isArray(f.pts) ? f.pts : []).slice(0, 5000).map(p => [Number(p[0]), Number(p[1])])
      .filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= 90 && Math.abs(p[1]) <= 180);
    const need = { point: 1, circle: 1, line: 2, rect: 2, area: 3 }[kind];
    if (!kind || pts.length < need) continue;
    features.push({
      id: /^[\w-]{1,64}$/.test(f.id || '') ? f.id : crypto.randomUUID(), name: String(f.name || '').slice(0, 80), kind,
      color: /^#[0-9a-f]{6}$/i.test(f.color || '') ? f.color.toLowerCase() : '#ffcc00', aff: AFFS.includes(f.aff) ? f.aff : '',
      pts: kind === 'point' || kind === 'circle' ? [pts[0]] : kind === 'rect' ? [pts[0], pts[pts.length > 2 ? 2 : 1]] : pts,
      radius: kind === 'circle' ? Math.min(500000, Math.max(1, Number(f.radius) || 100)) : undefined,
      note: String(f.note || '').slice(0, 500),
    });
  }
  return { name, features };
}

// the outline of a feature as [lat, lon] (rectangles and circles as polygons)
function outline(f) {
  if (f.kind === 'rect') {
    const [[a, b], [c, d]] = f.pts;
    return [[a, b], [a, d], [c, d], [c, b], [a, b]];
  }
  if (f.kind === 'circle') {
    const [lat, lon] = f.pts[0];
    const out = [];
    for (let i = 0; i <= 48; i++) {
      const t = i / 48 * 2 * Math.PI;
      out.push([lat + f.radius * Math.cos(t) / 110540, lon + f.radius * Math.sin(t) / (111320 * Math.cos(lat * Math.PI / 180))]);
    }
    return out;
  }
  if (f.kind === 'area') {
    const p = f.pts;
    return p[0][0] === p[p.length - 1][0] && p[0][1] === p[p.length - 1][1] ? p : [...p, p[0]];
  }
  return f.pts;
}

// #rrggbb + alpha -> KML aabbggrr
const kmlColor = (hex, a = 'ff') => a + hex.slice(5, 7) + hex.slice(3, 5) + hex.slice(1, 3);
const coords = pts => pts.map(([lat, lon]) => `${lon},${lat},0`).join(' ');
const AFF_COLOR = { f: '#80e0ff', h: '#ff8080', n: '#aaffaa', u: '#ffff80' };

function kml(map, { skip = () => false } = {}) {
  const m = clean(map);
  const colors = [...new Set(m.features.map(f => (f.kind === 'point' && f.aff ? AFF_COLOR[f.aff] : f.color)))];
  const sid = c => 's' + c.slice(1);
  const styles = colors.map(c => `<Style id="${sid(c)}"><IconStyle><color>${kmlColor(c)}</color></IconStyle>`
    + `<LineStyle><color>${kmlColor(c)}</color><width>3</width></LineStyle><PolyStyle><color>${kmlColor(c, '40')}</color></PolyStyle></Style>`).join('\n');
  const marks = m.features.filter(f => !skip(f)).map(f => {
    const color = f.kind === 'point' && f.aff ? AFF_COLOR[f.aff] : f.color;
    const geo = f.kind === 'point' ? `<Point><coordinates>${coords(f.pts)}</coordinates></Point>`
      : f.kind === 'line' ? `<LineString><tessellate>1</tessellate><coordinates>${coords(f.pts)}</coordinates></LineString>`
        : `<Polygon><outerBoundaryIs><LinearRing><coordinates>${coords(outline(f))}</coordinates></LinearRing></outerBoundaryIs></Polygon>`;
    return `<Placemark id="${x(f.id)}"><name>${x(f.name)}</name>${f.note ? `<description>${x(f.note)}</description>` : ''}<styleUrl>#${sid(color)}</styleUrl>${geo}</Placemark>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${x(m.name)}</name>\n${styles}\n${marks}\n</Document></kml>\n`;
}

const fileName = name => String(name || 'Map').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'Map';

function kmz(map) {
  const m = clean(map);
  return { filename: fileName(m.name) + '.kmz', data: zip({ 'doc.kml': kml(m), 'takweb-map.json': JSON.stringify(m) }) };
}

// a point with an affiliation as CoT: ATAK/TAKweb draw the MIL-STD-2525 symbol
function pointCot(f, now = new Date()) {
  const t = now.toISOString();
  const stale = new Date(now.getTime() + 365 * 864e5).toISOString();
  const [lat, lon] = f.pts[0];
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<event version="2.0" uid="${x(f.id)}" type="a-${f.aff}-G" how="h-g-i-g-o" time="${t}" start="${t}" stale="${stale}">`
    + `<point lat="${lat}" lon="${lon}" hae="9999999.0" ce="9999999.0" le="9999999.0"/><detail><contact callsign="${x(f.name || 'Marker')}"/>`
    + `<archive/>${f.note ? `<remarks>${x(f.note)}</remarks>` : ''}</detail></event>\n`;
}

// TAK data package (.zip with MANIFEST): lines/areas/plain points as KML, symbols as CoT
function dataPackage(map) {
  const m = clean(map);
  const base = fileName(m.name);
  const files = {};
  const contents = [];
  const sym = f => f.kind === 'point' && !!f.aff;
  if (m.features.some(f => !sym(f))) {
    files[`${base}/${base}.kml`] = kml(m, { skip: sym });
    contents.push(`    <Content ignore="false" zipEntry="${x(base)}/${x(base)}.kml"/>`);
  }
  for (const f of m.features.filter(sym)) {
    const n = `${base}/${f.id}.cot`;
    files[n] = pointCot(f);
    contents.push(`    <Content ignore="false" zipEntry="${x(n)}"><Parameter name="uid" value="${x(f.id)}"/></Content>`);
  }
  files[`${base}/takweb-map.json`] = JSON.stringify(m);
  contents.push(`    <Content ignore="true" zipEntry="${x(base)}/takweb-map.json"/>`);
  files['MANIFEST/manifest.xml'] = `<MissionPackageManifest version="2">\n  <Configuration>\n`
    + `    <Parameter name="uid" value="${crypto.randomUUID()}"/>\n    <Parameter name="name" value="${x(base)}.zip"/>\n  </Configuration>\n`
    + `  <Contents>\n${contents.join('\n')}\n  </Contents>\n</MissionPackageManifest>\n`;
  const data = zip(files);
  return { filename: base + '.zip', data, hash: crypto.createHash('sha256').update(data).digest('hex') };
}

// a KML/KMZ file on its own -> a data package, so ATAK and OTS take it like any other package
function wrapFile(name, buf) {
  const base = fileName(String(name).replace(/\.(kml|kmz)$/i, ''));
  const entry = `${base}/${fileName(name)}`;
  const data = zip({
    [entry]: buf,
    'MANIFEST/manifest.xml': `<MissionPackageManifest version="2">\n  <Configuration>\n    <Parameter name="uid" value="${crypto.randomUUID()}"/>\n`
      + `    <Parameter name="name" value="${x(base)}.zip"/>\n  </Configuration>\n  <Contents>\n    <Content ignore="false" zipEntry="${x(entry)}"/>\n  </Contents>\n</MissionPackageManifest>\n`,
  });
  return { filename: base + '.zip', data, hash: crypto.createHash('sha256').update(data).digest('hex') };
}

// a package / KMZ / KML -> map for the editor: takweb-map.json if it is ours, else from its KML and CoT
function readMap(name, buf, { unzip, extractContent, watchmap }) {
  if (buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b) {
    const files = unzip(buf, 3000);
    const own = Object.keys(files).find(n => /(^|\/)takweb-map\.json$/.test(n));
    if (own) { try { return clean(JSON.parse(files[own].toString('utf8'))); } catch (e) { /* damaged: read the KML */ } }
  }
  const feats = watchmap.contentFeatures(extractContent(name, buf));
  const hex = c => (c == null ? '#ffcc00' : '#' + Number(c).toString(16).padStart(6, '0'));
  return clean({
    name: String(name).replace(/\.(zip|kmz|kml)$/i, ''),
    features: feats.map(f => ({ name: f.n, kind: f.t === 'p' ? 'point' : f.t === 'l' ? 'line' : 'area', color: hex(f.c), aff: f.k || '', pts: f.pts })),
  });
}

module.exports = { clean, kml, kmz, dataPackage, wrapFile, readMap, outline, fileName };
