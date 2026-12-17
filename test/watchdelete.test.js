const test = require('node:test');
const assert = require('node:assert');
const { WatchHub } = require('../lib/watch');

const iso = t => new Date(t).toISOString();
const cot = (uid, type, inner = '', t = Date.now(), lat = 47.001, lon = 11) => `<event version="2.0" uid="${uid}" type="${type}" how="h-e" time="${iso(t)}" start="${iso(t)}" stale="${iso(t + 864e5)}">`
  + `<point lat="${lat}" lon="${lon}" hae="0" ce="9" le="9"/><detail>${inner}</detail></event>`;
const del = (uid, force = true, t = Date.now()) => cot('del-' + uid + t, 't-x-d-d', `<link uid="${uid}" relation="none" type="a-h-G"/>${force ? '<__forcedelete/>' : ''}`, t);
const tick = () => new Promise(r => setImmediate(r));

function setup({ data = {}, mission = null, packages = null } = {}) {
  const links = {};
  const tak = {
    async enroll(r) { return { certPem: 'C-' + r.username, keyPem: 'K', caPems: [] }; },
    TakLink: class { constructor(o) { Object.assign(this, o); links[o.uid] = this; } start() { this.onStatus('connected', ''); } send() {} stop() {} },
    async marti(conn, action, args) {
      if (action === 'missions') return { missions: mission ? [{ name: 'Op' }] : [] };
      if (action === 'mission') return { cot: mission(), overlays: [] };
      throw new Error('x');
    },
    extractContent: () => ({ cot: packages || [], overlays: [] }),
  };
  const users = ['alpha', 'bravo'].map(n => ({ username: n, password: 'pw', callsign: n.toUpperCase(), status: 'active', watchToken: n.repeat(8) }));
  const hub = new WatchHub({ tak, users: { list: () => users, save() {}, team: () => ({}) }, local: () => ({ host: 'tak.test', port: 8089 }), data: () => data, save() {},
    serverPackages: packages ? async () => [{ hash: 'f'.repeat(64), name: 'All.zip' }] : null, packageData: async () => Buffer.from('x') });
  clearInterval(hub.timer);
  return { hub, users, links, data };
}

test('watch delete: a deletion seen by one TAK connection removes the marker on every watch, also after a restart', async () => {
  const { hub, users: [a, b], links, data } = setup();
  for (const u of [a, b]) { await hub.position(u, { lat: 47, lon: 11 }); }
  for (const l of Object.values(links)) l.onCot(cot('M1', 'a-h-G', '<contact callsign="Enemy"/>'));
  assert.equal((await hub.state(b)).contacts.length, 1);
  const st0 = hub.lite(await hub.state(a));
  links['WATCH-alpha'].onCot(del('M1')); // only alpha's connection gets the deletion
  assert.equal((await hub.state(a)).contacts.length, 0);
  assert.equal((await hub.state(b)).contacts.length, 0);
  assert.ok(hub.lite(await hub.state(a)).mv >= st0.mv); // the watch sees that something changed
  // an old copy (repeat after a reconnect) does not bring it back, a newer one does (set again)
  links['WATCH-bravo'].onCot(cot('M1', 'a-h-G', '<contact callsign="Enemy"/>', Date.now() - 60000));
  assert.equal((await hub.state(b)).contacts.length, 0);
  // restart: the cache of bravo had M1 from before the deletion – it stays deleted
  data.cache = { bravo: { contacts: [{ uid: 'M1', kind: 'hostile', name: 'Enemy', lat: 47.001, lon: 11, t: Date.now() - 5000, stale: Date.now() + 864e5 }], live: [] } };
  await new Promise(r => setTimeout(r, 5100)); // the deleted list is saved after 5 s
  const again = setup({ data });
  await again.hub.position(b, { lat: 47, lon: 11 });
  assert.equal((await again.hub.state(b)).contacts.length, 0);
  again.links['WATCH-bravo'].onCot(cot('M1', 'a-h-G', '<contact callsign="Enemy"/>', Date.now() + 1000));
  assert.equal((await again.hub.state(b)).contacts.length, 1);
});

test('watch delete: TAKweb\'s own HQ connection, devices that only went offline, drawings', async () => {
  const { hub, users: [a], links } = setup();
  await hub.position(a, { lat: 47, lon: 11 });
  const l = links['WATCH-alpha'];
  l.onCot(cot('M2', 'a-u-G', '<contact callsign="Thing"/>'));
  l.onCot(cot('D1', 'a-f-G-U-C', '<contact callsign="BRAVO"/><__group name="Cyan" role="Team Member"/><takv platform="ATAK"/>'));
  l.onCot(cot('L1', 'u-d-f', '<link point="47,11"/><link point="47,11.001"/><contact callsign="Route"/>'));
  hub.serverCot(del('M2')); // seen only by the HQ connection (the watch's connection was down)
  hub.serverCot(del('L1'));
  hub.serverCot(del('D1', false)); // a device lost its connection: off the list, not "deleted"
  assert.deepEqual((await hub.state(a)).contacts.map(c => c.uid), []);
  assert.ok(!(await hub.map(a, { lite: true })).f.some(f => f.n === 'Route'));
  assert.ok(hub.gone.has('M2') && hub.gone.has('L1') && !hub.gone.has('D1'));
  l.onCot(cot('D1', 'a-f-G-U-C', '<contact callsign="BRAVO"/><__group name="Cyan" role="Team Member"/><takv platform="ATAK"/>'));
  assert.equal((await hub.state(a)).contacts.length, 1); // back online
});

test('watch delete: out of a mission, out of a data package, admin clear map, the user\'s own clear', async () => {
  let items = [cot('P1', 'a-h-G', '<contact callsign="Mission enemy"/>'), cot('P2', 'a-n-G', '<contact callsign="Mission neutral"/>')];
  const { hub, users: [a, b], links } = setup({ mission: () => items, packages: [cot('K1', 'a-u-G', '<contact callsign="Package thing"/>')] });
  await hub.position(a, { lat: 47, lon: 11 });
  const s = hub.sessions.get('alpha');
  await s.mapsLoading;
  for (const x of items) links['WATCH-alpha'].onCot(x); // mission items also come live
  assert.equal((await hub.state(a)).contacts.length, 2);
  // P2 taken out of the mission (no deletion is sent for that)
  items = items.slice(0, 1);
  await hub.loadMission(s, 'Op');
  assert.deepEqual((await hub.state(a)).contacts.map(c => c.uid), ['P1']);
  // a marker of a data package deleted in ATAK: off the watch map although the package still has it
  assert.ok((await hub.map(a, { lite: true })).f.some(f => f.n === 'Package thing'));
  links['WATCH-alpha'].onCot(del('K1'));
  assert.ok(!(await hub.map(a, { lite: true })).f.some(f => f.n === 'Package thing'));
  // admin: clear hostile markers on all devices – the watches do it at once, also watches that connect later
  links['WATCH-alpha'].onCot(cot('F1', 'a-f-G', '<contact callsign="Own post"/>'));
  hub.mapClear({ id: 'c1', time: iso(Date.now() + 10), cats: ['h'] });
  assert.deepEqual((await hub.state(a)).contacts.map(c => c.uid), ['F1']);
  hub.data().cache = { bravo: { contacts: [{ uid: 'H9', kind: 'hostile', name: 'Old', lat: 47, lon: 11, t: Date.now() - 1000, stale: Date.now() + 864e5 }], live: [] } };
  await hub.position(b, { lat: 47, lon: 11 });
  assert.equal((await hub.state(b)).contacts.length, 0);
  assert.equal(hub.data().mapClearDone.bravo, 'c1');
  // the watch user clears his markers (menu)
  links['WATCH-alpha'].onCot(cot('U1', 'u-d-f', '<link point="47,11"/><link point="47,11.001"/>'));
  assert.equal(hub.clearMine(a).removed, 2); // F1 and the drawing
  assert.equal((await hub.state(a)).contacts.length, 0);
  await tick();
});
