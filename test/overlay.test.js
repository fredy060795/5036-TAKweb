// Map editor (lib/overlay.js): KML/KMZ, TAK data package with symbols as CoT, opening it again.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const overlay = require('../lib/overlay');
const tak = require('../lib/tak');
const watchmap = require('../lib/watchmap');

const MAP = { name: 'Op Habibi / Phase 1', features: [
  { id: 'p1', name: 'OBJ Alpha', kind: 'point', aff: 'h', pts: [[47.001, 11.002]], note: 'MG nest' },
  { id: 'p2', name: 'RV', kind: 'point', color: '#00ff00', pts: [[47.002, 11.003]] },
  { id: 'l1', name: 'PL Blue', kind: 'line', color: '#0000ff', pts: [[47, 11], [47.01, 11.01]] },
  { id: 'a1', name: 'Sector 1', kind: 'area', color: '#ff0000', pts: [[47, 11], [47, 11.01], [47.01, 11.01]] },
  { id: 'r1', name: 'Box', kind: 'rect', color: '#ffffff', pts: [[47, 11], [47.01, 11.01]] },
  { id: 'c1', name: 'Danger', kind: 'circle', color: '#ff8800', pts: [[47, 11]], radius: 250 },
  { kind: 'line', pts: [[47, 11]] }, // too few points: dropped
  { kind: 'bogus', pts: [[47, 11]] },
] };
const ctx = { unzip: tak.unzip, extractContent: tak.extractContent, watchmap };

test('overlay: clean drops what is broken', () => {
  const m = overlay.clean(MAP);
  assert.equal(m.features.length, 6);
  assert.equal(m.features[0].aff, 'h');
  assert.equal(m.features[5].radius, 250);
});

test('overlay: KML has all placemarks, closed areas, rect and circle as polygons, KML colours', () => {
  const k = overlay.kml(MAP);
  assert.equal((k.match(/<Placemark/g) || []).length, 6);
  assert.match(k, /<color>ffff0000<\/color>/); // #0000ff -> aabbggrr
  const f = watchmap.kmlFeatures(k);
  assert.equal(f.find(x => x.n === 'Box').pts.length, 5);
  assert.equal(f.find(x => x.n === 'Danger').pts.length, 49);
  assert.equal(f.find(x => x.n === 'Sector 1').t, 'a');
});

test('overlay: data package = KML + symbols as CoT + manifest; the editor opens it exactly again', () => {
  const p = overlay.dataPackage(MAP);
  assert.equal(p.filename, 'Op_Habibi_Phase_1.zip');
  assert.match(p.hash, /^[a-f0-9]{64}$/);
  const files = tak.unzip(p.data);
  assert.ok(files['MANIFEST/manifest.xml'].toString().includes('p1.cot'));
  const cot = files['Op_Habibi_Phase_1/p1.cot'].toString();
  assert.match(cot, /type="a-h-G"/);
  assert.match(cot, /callsign="OBJ Alpha"/);
  assert.ok(!files['Op_Habibi_Phase_1/Op_Habibi_Phase_1.kml'].toString().includes('OBJ Alpha')); // symbol only as CoT
  // what ATAK/watches read from it
  const c = tak.extractContent(p.filename, p.data);
  assert.equal(c.cot.length, 1);
  assert.equal(c.overlays.length, 1);
  // back into the editor
  assert.deepEqual(overlay.readMap(p.filename, p.data, ctx), overlay.clean(MAP));
  assert.deepEqual(overlay.readMap('x.kmz', overlay.kmz(MAP).data, ctx), overlay.clean(MAP));
});

test('overlay: a foreign KML opens in the editor, a KMZ is wrapped into a package', () => {
  const k = overlay.kml(MAP).replace(/<Placemark id="[^"]*">/g, '<Placemark>');
  const m = overlay.readMap('foreign.kml', Buffer.from(k), ctx);
  assert.equal(m.name, 'foreign');
  assert.equal(m.features.length, 6);
  assert.equal(m.features.find(f => f.name === 'PL Blue').color, '#0000ff');
  const w = overlay.wrapFile('Map 1.kmz', overlay.kmz(MAP).data);
  assert.equal(w.filename, 'Map_1.zip');
  assert.equal(tak.extractContent(w.filename, w.data).overlays.length, 1);
});
