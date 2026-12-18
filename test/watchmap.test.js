// Map content for smartwatches (lib/watchmap.js, WatchHub.map): KML/CoT -> features -> metres around the watch.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const wm = require('../lib/watchmap');
const { WatchHub } = require('../lib/watch');

const KML = `<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>
<Style id="red"><LineStyle><color>ff0000ff</color></LineStyle></Style>
<StyleMap id="m"><Pair><key>normal</key><styleUrl>#red</styleUrl></Pair><Pair><key>highlight</key><styleUrl>#x</styleUrl></Pair></StyleMap>
<Placemark><name><![CDATA[Phase line &amp; A]]></name><styleUrl>#m</styleUrl><LineString><coordinates>11,47,0 11.01,47,0 11.02,47.001,0</coordinates></LineString></Placemark>
<Placemark><name>Sector 1</name><Style><LineStyle><color>ff00ff00</color></LineStyle></Style><MultiGeometry>
<Polygon><outerBoundaryIs><LinearRing><coordinates>11,47 11.001,47 11.001,47.001 11,47</coordinates></LinearRing></outerBoundaryIs></Polygon>
<Point><coordinates>11.0005,47.0005</coordinates></Point></MultiGeometry></Placemark>
<Placemark><name>Far away</name><Point><coordinates>12,48</coordinates></Point></Placemark>
<GroundOverlay><name>scan</name><Icon><href>map.jpg</href></Icon></GroundOverlay>
</Document></kml>`;

const iso = t => new Date(t).toISOString();
const cot = (uid, type, inner, lat = 47, lon = 11) => `<event version="2.0" uid="${uid}" type="${type}" how="h-e" time="${iso(Date.now())}" start="${iso(Date.now())}" stale="${iso(Date.now() + 864e5)}">`
  + `<point lat="${lat}" lon="${lon}" hae="0" ce="9" le="9"/><detail>${inner}</detail></event>`;

test('watchmap: KML lines, areas, points with colours; images left out', () => {
  const f = wm.kmlFeatures(KML);
  assert.equal(f.length, 4);
  assert.deepEqual(f[0], { n: 'Phase line & A', t: 'l', c: 0xFF0000, pts: [[47, 11], [47, 11.01], [47.001, 11.02]] });
  assert.equal(f[1].t, 'p');
  assert.equal(f[2].t, 'a');
  assert.equal(f[2].c, 0x00FF00);
  assert.equal(wm.kmlColor('7f00ffff'), 0xFFFF00);
});

test('watchmap: TAK drawings, routes, circles and objects', () => {
  const line = wm.cotFeature(cot('d1', 'u-d-f', '<link point="47,11"/><link point="47.01,11.01"/><strokeColor value="-65536"/><contact callsign="Route"/>'));
  assert.deepEqual(line, { n: 'Route', t: 'l', c: 0xFF0000, pts: [[47, 11], [47.01, 11.01]], u: 'd1' });
  assert.equal(wm.cotFeature(cot('r', 'u-d-r', '<link point="47,11"/><link point="47,11.1"/><link point="47.1,11.1"/><link point="47.1,11"/>')).t, 'a');
  const circle = wm.cotFeature(cot('c', 'u-d-c-c', '<shape><ellipse major="100" minor="100" angle="0"/></shape>'));
  assert.equal(circle.t, 'a');
  assert.equal(circle.pts.length, 25);
  assert.deepEqual(wm.cotFeature(cot('h', 'a-h-G', '<contact callsign="Enemy"/>')).k, 'h');
  assert.equal(wm.cotFeature(cot('p', 't-x-c-t', '')), null);
});

test('watchmap: metres around the watch, nearest first, within the radius and the vertex budget', () => {
  const feats = wm.kmlFeatures(KML);
  const m = wm.forWatch(feats, { lat: 47, lon: 11 }, { radius: 5000, max: 400 });
  assert.deepEqual(m.ref, [47, 11]);
  assert.equal(m.f.length, 3); // "Far away" is out
  const line = m.f.find(x => x.t === 'l');
  assert.equal(line.c, 0xFF0000);
  assert.deepEqual(line.p.slice(0, 4), [0, 0, 759, 0]);
  // a long wiggly line is simplified to fit
  const pts = [];
  for (let i = 0; i < 2000; i++) pts.push([47 + (i % 2) * 0.00001, 11 + i * 0.00001]);
  const s = wm.forWatch([{ n: 'w', t: 'l', pts }], { lat: 47, lon: 11 }, { max: 50 });
  assert.ok(s.f[0].p.length / 2 <= 50);
  assert.ok(s.f[0].p.length >= 4);
  // an area around me without a vertex nearby counts too
  const big = wm.forWatch([{ n: 'b', t: 'a', pts: [[46, 10], [46, 12], [48, 12], [48, 10], [46, 10]] }], { lat: 47, lon: 11 }, { radius: 1000 });
  assert.equal(big.f.length, 1);
  assert.deepEqual(wm.forWatch(feats, null), { ref: null, f: [] });
});

test('watch: map of missions, pushed packages and live drawings; admin switches a mission off', async () => {
  const links = [];
  const calls = [];
  const tak = {
    async enroll() { return { certPem: 'C', keyPem: 'K', caPems: [] }; },
    TakLink: class { constructor(o) { Object.assign(this, o); links.push(this); } start() { this.onStatus('connected', ''); } send() {} stop() {} },
    async marti(conn, action, args) {
      calls.push(action + (args && args.name ? ':' + args.name : ''));
      assert.equal(conn.certPem, 'C');
      if (action === 'missions') return { missions: [{ name: 'Op A' }, { name: 'Secret', password: true }, { name: 'Op B' }] };
      if (action === 'mission') return { overlays: [{ kml: KML, extra: {} }], cot: [cot('m1', 'u-d-f', '<link point="47,11"/><link point="47,11.001"/>')] };
      if (action === 'package') return { overlays: [{ kml: KML.replace('Phase line', 'Pushed line'), extra: {} }], cot: [] };
      throw new Error('unknown ' + action);
    },
  };
  const u = { username: 'alpha1', password: 'pw', callsign: 'ALPHA 1', status: 'active' };
  const data = {};
  tak.extractContent = require('../lib/tak').extractContent;
  const overlay = require('../lib/overlay');
  const shared = overlay.dataPackage({ name: 'For all', features: [{ name: 'Shared line', kind: 'line', color: '#00ff00', pts: [[47, 11], [47, 11.003]] }] });
  const hub = new WatchHub({ tak, users: { list: () => [u], save() {}, team: () => ({ name: 'Cyan' }) }, local: () => ({ host: 'tak.test', port: 8089, apiPort: 8443, enrollPort: 8446 }), data: () => data, save() {},
    serverPackages: async () => [{ hash: shared.hash, name: shared.filename }], packageData: async () => shared.data });
  clearInterval(hub.timer);
  await hub.position(u, { lat: 47, lon: 11 });
  const s = hub.sessions.get('alpha1');
  await s.mapsLoading;
  assert.deepEqual(calls, ['missions', 'mission:Op A', 'mission:Op B']);
  let m = await hub.map(u, { lite: true });
  assert.ok(m.f.some(f => f.n === 'Shared line')); // data package for all devices (admin)
  assert.ok((await hub.mapStatus(u)).layers.some(l => l.name === 'For_all.zip'));
  assert.equal(m.f.filter(f => f.n.startsWith('Phase line')).length, 2); // two missions
  // a pushed package and a live drawing
  links[0].onCot(cot('push', 'b-f-t-r', `<fileshare filename="plan.zip" senderUrl="https://x/Marti/sync/content?hash=${'ab'.repeat(32)}" sha256="${'ab'.repeat(32)}" name="Plan"/>`));
  links[0].onCot(cot('live1', 'u-d-r', '<link point="47,11"/><link point="47,11.002"/><link point="47.002,11.002"/><link point="47.002,11"/><contact callsign="Box"/>'));
  for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); // the package is read between requests
  assert.equal(data.pushed.alpha1[0].name, 'plan.zip');
  m = await hub.map(u, { lite: true });
  assert.ok(m.f.some(f => f.n.startsWith('Pushed line')));
  assert.ok(m.f.some(f => f.n === 'Box' && f.t === 'a'));
  links[0].onCot(cot('del', 't-x-d-d', '<link uid="live1"/>'));
  assert.ok(!(await hub.map(u, { lite: true })).f.some(f => f.n === 'Box'));
  // admin: "Op B" not on watches
  calls.length = 0;
  hub.setMapsConfig({ mission: { name: 'Op B', on: false } });
  await s.mapsLoading;
  assert.ok(!calls.includes('mission:Op B'));
  assert.equal([...s.layers.keys()].filter(k => k.startsWith('mission:')).join(), 'mission:Op A');
  const full = await hub.map(u);
  assert.ok(full.layers.some(l => l.name === 'Op A'));
  assert.equal(full.features[0].pts[0].length, 2);
});

test('watch: markers stay until their stale time and come back after a restart; devices leave after 30 min', async () => {
  const links = [];
  const tak = {
    async enroll() { return { certPem: 'C', keyPem: 'K', caPems: [] }; },
    TakLink: class { constructor(o) { Object.assign(this, o); links.push(this); } start() { this.onStatus('connected', ''); } send() {} stop() {} },
  };
  const u = { username: 'alpha1', password: 'pw', callsign: 'ALPHA 1', status: 'active', watchToken: 'x'.repeat(24) };
  const data = {};
  const mk = () => { const h = new WatchHub({ tak, users: { list: () => [u], save() {}, team: () => ({ color: 'Cyan' }) }, local: () => ({ host: 'tak.test', port: 8089 }), data: () => data, save() {} }); clearInterval(h.timer); return h; };
  const hub = mk();
  await hub.position(u, { lat: 47, lon: 11 });
  links[0].onCot(cot('M1', 'a-h-G', '<contact callsign="Old enemy"/>', 47.001, 11));
  links[0].onCot(cot('D1', 'a-f-G-U-C', '<contact callsign="BRAVO"/><__group name="Cyan" role="Team Member"/>', 47.002, 11));
  links[0].onCot(cot('L1', 'u-d-f', '<link point="47,11"/><link point="47,11.001"/><contact callsign="Track"/>'));
  const s = hub.sessions.get('alpha1');
  s.contacts.get('M1').t = s.contacts.get('D1').t = Date.now() - 2 * 3600e3; // two hours without news
  hub.sweep();
  assert.ok(s.contacts.has('M1')); // marker: stale only in a day
  assert.ok(!s.contacts.has('D1')); // device: gone
  hub.drop('alpha1'); // e.g. server restart: what the watch knew is in the store
  const hub2 = mk();
  const st = await hub2.state(u);
  assert.equal(st.contacts.map(c => c.name).join(), 'Old enemy');
  await hub2.position(u, { lat: 47, lon: 11 });
  assert.ok((await hub2.map(u, { lite: true })).f.some(f => f.n === 'Track'));
  // a user without a watch link is disconnected by the sweep, the others stay
  hub2.sweep(Date.now() + 3600e3);
  assert.ok(hub2.sessions.has('alpha1'));
  delete u.watchToken;
  hub2.sweep();
  assert.ok(!hub2.sessions.has('alpha1'));
});

test('watch: a TAK connection that failed (OTS not ready, certificate refused, not trusted) is built again', async () => {
  const links = [];
  let otsUp = false, enrolled = 0;
  const tak = {
    async enroll() { if (!otsUp) throw new Error('connect ECONNREFUSED'); enrolled++; return { certPem: 'C' + enrolled, keyPem: 'K', caPems: [] }; },
    TakLink: class { constructor(o) { Object.assign(this, o); links.push(this); } start() { this.onStatus('connected', ''); } send() {} stop() { this.stopped = true; } },
  };
  const u = { username: 'alpha1', password: 'pw', callsign: 'ALPHA 1', status: 'active', watchToken: 'x'.repeat(24) };
  const data = {};
  const hub = new WatchHub({ tak, users: { list: () => [u], save() {}, team: () => ({}) }, local: () => ({ host: 'tak.test', port: 8089 }), data: () => data, save() {} });
  clearInterval(hub.timer);
  hub.startAll(); // server start: OTS not up yet
  await new Promise(r => setImmediate(r));
  let s = hub.sessions.get('alpha1');
  assert.equal(s.state, 'error');
  assert.equal((await hub.state(u)).link.state, 'error'); // within 30 s: no new attempt
  otsUp = true;
  s.started -= 31000;
  hub.sweep(); // the sweep tries again
  await new Promise(r => setImmediate(r));
  s = hub.sessions.get('alpha1');
  assert.equal(s.state, 'connected');
  assert.equal(links.length, 1);
  // OTS refuses the certificate: a new one with the next session
  links[0].onStatus('error', 'Server rejected the client certificate (bad certificate).');
  assert.equal(data.certs.alpha1, undefined);
  s.started -= 31000;
  assert.equal((await hub.state(u)).link.state, 'connected'); // the watch's next request builds it again
  assert.ok(links[0].stopped);
  assert.equal(links.length, 2);
  assert.equal(data.certs.alpha1.certPem, 'C2');
  // server certificate not trusted: the link gives up, the session does not
  links[1].closed = true;
  hub.sessions.get('alpha1').started -= 31000;
  await hub.state(u);
  assert.equal(links.length, 3);
});

test('watchmap: circles, rectangles and closed areas keep their shape for the watch (no collapse to two points)', () => {
  const circle = wm.cotFeature(cot('c', 'u-d-c-c', '<shape><ellipse major="150" minor="150" angle="360"/></shape>', 47.001, 11));
  const poly = wm.cotFeature(cot('f', 'u-d-f', '<link point="46.998,10.997"/><link point="46.997,10.999"/><link point="46.998,11.001"/><link point="46.998,10.997"/>'));
  const rect = wm.cotFeature(cot('r', 'u-d-r', '<link point="47.002,10.998,0"/><link point="47.002,11.002,0"/><link point="47,11.002,0"/><link point="47,10.998,0"/>'));
  const rb = wm.cotFeature(cot('rb', 'u-r-b-c-c', '<shape><ellipse major="300" minor="300" angle="0"/></shape>'));
  assert.ok(rb && rb.t === 'a');
  const out = wm.forWatch([circle, poly, rect], { lat: 47, lon: 11 }, { max: 400 }).f;
  assert.ok(out.length === 3 && out.every(f => f.t === 'a'));
  for (const f of out) assert.ok(f.p.length / 2 >= 4, 'at least 4 points: ' + f.p.length / 2);
  assert.equal(out.find(f => f.p.length / 2 > 10).p.length / 2, 25); // the circle
  assert.deepEqual(wm.simplify([[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], 1).length, 5);
});
