const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('child_process');
const watchimage = require('../lib/watchimage');
const tak = require('../lib/tak');
const { zip } = require('../lib/datapackage');
const { WatchHub } = require('../lib/watch');

const solid = (w, h, [r, g, b, a = 255]) => { const d = new Uint8Array(w * h * 4); for (let i = 0; i < d.length; i += 4) { d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = a; } return d; };
const pixel = (img, x, y) => Array.from(img.data.slice((y * img.w + x) * 4, (y * img.w + x) * 4 + 3));
const near = (a, b, tol = 6) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
let ffmpeg = true;
try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch (e) { ffmpeg = false; }

test('watchimage: PNG written and read again (RGB, RGBA, palette, grey)', async () => {
  const img = solid(7, 5, [10, 200, 30]);
  img[4 * 8] = 250; // one pixel different
  const back = watchimage.decodePng(watchimage.encodePng(7, 5, img));
  assert.equal(back.w, 7); assert.equal(back.h, 5);
  assert.deepEqual(pixel(back, 0, 0), [10, 200, 30]);
  assert.deepEqual(pixel(back, 1, 1), [250, 200, 30]);
  if (!ffmpeg) return;
  // palette and grey PNGs as tile servers send them, made by ffmpeg
  for (const fmt of ['pal8', 'gray', 'rgba', 'ya8']) {
    const png = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x336699:s=16x16', '-frames:v', '1', '-pix_fmt', fmt, '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1']);
    const d = watchimage.decodePng(png);
    assert.ok(d, fmt);
    // the same pixels as ffmpeg reads them (pal8 is dithered)
    const raw = execFileSync('ffmpeg', ['-v', 'error', '-f', 'image2pipe', '-vcodec', 'png', '-i', 'pipe:0', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { input: png });
    for (let i = 0; i < 256; i += 37) assert.deepEqual(pixel(d, i % 16, i >> 4), Array.from(raw.slice(i * 3, i * 3 + 3)), fmt + ' ' + i);
  }
});

test('watchimage: JPEG and large images through ffmpeg, made smaller', { skip: !ffmpeg }, async () => {
  const jpg = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=0xCC2222:s=3000x1000', '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1']);
  const d = await watchimage.decodeImage(jpg, { maxSide: 600 });
  assert.equal(d.w, 600); assert.equal(d.h, 200);
  assert.ok(near(pixel(d, 300, 100), [0xCC, 0x22, 0x22], 20));
});

// KMZ with a map image (GroundOverlay) over 47.00–47.01 N, 11.00–11.02 E, inside a data package with manifest
function mapPackage() {
  const png = watchimage.encodePng(40, 20, solid(40, 20, [255, 0, 0]));
  const kml = '<kml><Document><GroundOverlay><name>Scan</name><Icon><href>files/scan.png</href></Icon>'
    + '<LatLonBox><north>47.01</north><south>47.00</south><east>11.02</east><west>11.00</west></LatLonBox></GroundOverlay>'
    + '<Placemark><name>Road</name><Style><LineStyle><color>ff00ff00</color></LineStyle></Style><LineString><coordinates>10.99,47.005 11.03,47.005</coordinates></LineString></Placemark>'
    + '</Document></kml>';
  const kmz = zip({ 'doc.kml': kml, 'files/scan.png': png });
  return zip({ 'MANIFEST/manifest.xml': '<MissionPackageManifest/>', 'maps/area.kmz': kmz });
}

test('watchimage: map images out of KMZ (also a KML next to its images in a data package)', () => {
  const c = tak.extractContent('pkg.zip', mapPackage());
  const r = watchimage.groundOverlays(c);
  assert.equal(r.length, 1);
  assert.equal(r[0].name, 'Scan');
  assert.deepEqual([r[0].n, r[0].s, r[0].e, r[0].w, r[0].iw, r[0].ih], [47.01, 47, 11.02, 11, 40, 20]);
  // loose KML + image in a package (no KMZ)
  const png = watchimage.encodePng(4, 4, solid(4, 4, [0, 0, 255]));
  const loose = zip({ 'MANIFEST/manifest.xml': '<x/>', 'a/map.kml': '<kml><GroundOverlay><Icon><href>img/m.png</href></Icon><LatLonBox><north>1</north><south>0</south><east>1</east><west>0</west></LatLonBox></GroundOverlay></kml>', 'a/img/m.png': png });
  assert.equal(watchimage.groundOverlays(tak.extractContent('loose.zip', loose)).length, 1);
});

test('watchimage: picture = base map, map image, lines; north up, centred, darker', async () => {
  const c = tak.extractContent('pkg.zip', mapPackage());
  const tilesAsked = [];
  const base = { src: 't', maxZoom: 17, get: async (z, x, y) => { tilesAsked.push([z, x, y]); return watchimage.encodePng(256, 256, solid(256, 256, [100, 100, 100])); } };
  // centre at the west edge of the map image: left half base map, right half the red image; 10 m per pixel
  const r = await watchimage.render({ lat: 47.005, lon: 11.0, size: 100, mpp: 10, base, rasters: watchimage.groundOverlays(c),
    features: [{ t: 'l', c: 0x00ff00, pts: [[47.005, 10.99], [47.005, 11.03]] }], dim: 0.5 });
  assert.equal(r.problems.length, 0);
  const img = watchimage.decodePng(r.png);
  assert.equal(img.w, 100);
  assert.ok(tilesAsked.length >= 1 && tilesAsked.every(([z]) => z === 14)); // ~9.5 m per pixel at 47° N
  assert.ok(near(pixel(img, 20, 10), [50, 50, 50]), 'base map, darker: ' + pixel(img, 20, 10));
  assert.ok(near(pixel(img, 80, 10), [128, 0, 0]), 'map image, darker: ' + pixel(img, 80, 10));
  assert.ok(near(pixel(img, 30, 80), [50, 50, 50]), 'south of the image: ' + pixel(img, 30, 80));
  // the road at the centre's latitude: through the middle, bright (not darker)
  const y = 50;
  assert.ok([y - 1, y, y + 1].some(yy => near(pixel(img, 50, yy), [0, 255, 0])), 'line');
  // no base map: grey background, still the image
  const r2 = await watchimage.render({ lat: 47.005, lon: 11.01, size: 50, mpp: 20, rasters: watchimage.groundOverlays(c), dim: 1 });
  assert.ok(near(pixel(watchimage.decodePng(r2.png), 25, 25), [255, 0, 0]));
});

test('watch: map picture for the Garmin from the user\'s layers; no position -> 409', async () => {
  const links = [];
  const fakeTak = { ...tak,
    async enroll() { return { certPem: 'C', keyPem: 'K', caPems: [] }; },
    async marti(conn, action) { if (action === 'missions') return { missions: [] }; throw new Error('x'); },
    TakLink: class { constructor(o) { Object.assign(this, o); links.push(this); } start() { this.onStatus('connected', ''); } send() {} stop() {} },
  };
  const u = { username: 'alpha1', password: 'pw', callsign: 'ALPHA 1', status: 'active', watchToken: 'x'.repeat(24) };
  const data = {};
  const pkg = mapPackage();
  const hub = new WatchHub({ tak: fakeTak, users: { list: () => [u], save() {}, team: () => ({}) }, local: () => ({ host: 'tak.test', port: 8089 }), data: () => data, save() {},
    serverPackages: async () => [{ hash: 'a'.repeat(64), name: 'Area.zip' }], packageData: async () => pkg,
    tiles: { get: async () => ({ data: watchimage.encodePng(256, 256, solid(256, 256, [0, 0, 200])) }) }, tileSources: { topo: { maxZoom: 17 } } });
  clearInterval(hub.timer);
  await assert.rejects(hub.mapImage(u, { size: 60, mpp: 10 }), e => e.status === 409);
  await hub.sessions.get('alpha1').mapsLoading;
  const st = await hub.mapStatus(u);
  assert.deepEqual(st.layers.map(l => [l.name, l.images]), [['Area.zip', 1]]);
  const r = await hub.mapImage(u, { size: 60, mpp: 10, lat: 47.005, lon: 11.0 });
  const img = watchimage.decodePng(r.png);
  assert.ok(near(pixel(img, 5, 5), [0, 0, 120]), 'base map ' + pixel(img, 5, 5)); // 60 %
  assert.ok(near(pixel(img, 50, 5), [153, 0, 0]), 'map image ' + pixel(img, 50, 5));
  assert.equal((await hub.mapStatus(u)).picture.images, 1);
  // only the points for the watch (the picture has the lines)
  await hub.position(u, { lat: 47.005, lon: 11.0 });
  assert.equal((await hub.map(u, { lite: true, points: true })).f.length, 0);
  assert.equal((await hub.map(u, { lite: true })).f.length, 1);
  // admin: base map off, brighter
  assert.deepEqual([hub.setMapsConfig({ base: 'none', dim: 1 }).base, hub.mapsConfig().dim], ['none', 1]);
  assert.equal(hub.setMapsConfig({ base: 'nonsense' }).base, 'none');
  const r2 = await hub.mapImage(u, { size: 60, mpp: 10, lat: 47.005, lon: 11.0 });
  assert.ok(near(pixel(watchimage.decodePng(r2.png), 5, 5), [200, 200, 200]));
});
