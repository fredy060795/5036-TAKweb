// Smartwatch (lib/watch.js): TAK connection per user, contacts with distance/bearing, own position as PLI.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { WatchHub, parse, distance, bearing } = require('../lib/watch');

const iso = t => new Date(t).toISOString();
const ev = (uid, type, lat, lon, cs, extra = '') => `<event version="2.0" uid="${uid}" type="${type}" how="m-g" time="${iso(Date.now())}" start="${iso(Date.now())}" stale="${iso(Date.now() + 120000)}">`
  + `<point lat="${lat}" lon="${lon}" hae="0" ce="9" le="9"/><detail><contact callsign="${cs}"/>${extra}</detail></event>`;

function make() {
  const links = [];
  const tak = {
    enrolls: 0,
    async enroll() { this.enrolls++; return { certPem: 'C', keyPem: 'K', caPems: [] }; },
    TakLink: class { constructor(o) { Object.assign(this, o); this.sent = []; links.push(this); } start() { this.onStatus('connected', ''); } send(x) { this.sent.push(x); } stop() { this.stopped = true; } },
  };
  const u = { id: 'u1', username: 'alpha1', password: 'pw', callsign: 'ALPHA 1', status: 'active', team: 't1', role: 'Team Lead' };
  const users = { list: () => [u], save() {}, team: () => ({ name: 'Alpha squad', color: 'Yellow' }) };
  const data = {};
  const hub = new WatchHub({ tak, users, local: () => ({ host: 'tak.test', port: 8089, enrollPort: 8446 }), data: () => data, save() {} });
  clearInterval(hub.timer);
  return { hub, u, links, tak, data };
}

test('watch: parse, distance and bearing', () => {
  const p = parse(ev('H1', 'a-h-G', 47.01, 11, 'Enemy'));
  assert.equal(p.kind, 'hostile');
  assert.equal(parse(ev('F1', 'a-f-G-U-C', 47, 11, 'B', '<__group name="Cyan" role="Team Member"/>')).device, true);
  assert.equal(parse('<event uid="x" type="t-x-c-t"><point lat="1" lon="1"/></event>'), null);
  assert.equal(parse(ev('D', 'u-d-f', 47, 11, 'drawing')), null);
  assert.ok(Math.abs(distance({ lat: 47, lon: 11 }, { lat: 47.01, lon: 11 }) - 1112) < 3);
  assert.equal(Math.round(bearing({ lat: 47, lon: 11 }, { lat: 47.01, lon: 11 })), 0);
  assert.equal(Math.round(bearing({ lat: 47, lon: 11 }, { lat: 47, lon: 11.01 })), 90);
});

test('watch: link, one TAK connection per user, contacts nearest first, phone position without watch GPS', async () => {
  const { hub, u, links, tak, data } = make();
  const t = hub.token(u);
  assert.equal(hub.userOf(t), u);
  assert.equal(hub.userOf('wrong-token-wrong-token'), null);
  let st = await hub.state(u);
  assert.equal(links.length, 1);
  assert.equal(links[0].hello, 'ALPHA 1');
  assert.ok(data.certs.alpha1.certPem);
  await hub.state(u);
  assert.equal(links.length, 1); // reused
  assert.equal(tak.enrolls, 1);
  links[0].onCot(ev('H1', 'a-h-G', 47.02, 11, 'Enemy group'));
  links[0].onCot(ev('F1', 'a-f-G-U-C', 47.005, 11, 'BRAVO 2', '<__group name="Cyan" role="Team Member"/>'));
  st = await hub.state(u);
  assert.equal(st.me, null);
  assert.equal(st.contacts.length, 2);
  assert.equal(st.contacts[0].dist, undefined);
  // the user's phone (same callsign) gives the position
  links[0].onCot(ev('PHONE-1', 'a-f-G-U-C', 47, 11, 'ALPHA 1', '<takv platform="ATAK-CIV"/>'));
  st = await hub.state(u);
  assert.equal(st.me.src, 'phone');
  assert.equal(st.contacts[0].name, 'BRAVO 2');
  assert.ok(Math.abs(st.contacts[0].dist - 556) < 3);
  assert.equal(st.contacts[1].kind, 'hostile');
  assert.equal(st.contacts[1].brg, 0);
  // deletion
  links[0].onCot(`<event uid="del" type="t-x-d-d"><point lat="0" lon="0"/><detail><link uid="H1"/></detail></event>`);
  assert.equal((await hub.state(u)).contacts.length, 1);
});

test('watch: own GPS -> PLI as the user with team, role and status', async () => {
  const { hub, u, links } = make();
  await hub.position(u, { lat: 47.1, lon: 11.2, acc: 8, status: 'Help' });
  const xml = links[0].sent[0];
  assert.match(xml, /uid="WATCH-alpha1"/);
  assert.match(xml, /type="a-f-G-U-C"/);
  assert.match(xml, /callsign="ALPHA 1"/);
  assert.match(xml, /<__group name="Yellow" role="Team Lead"\/>/);
  assert.match(xml, /<remarks>Help<\/remarks>/);
  const st = await hub.state(u);
  assert.equal(st.me.src, 'watch');
  assert.equal(st.status, 'Help');
  await assert.rejects(hub.position(u, { lat: 'x', lon: 1 }), /valid position/);
});

test('watch: new link or removal ends the old link and the connection', async () => {
  const { hub, u, links } = make();
  const t1 = hub.token(u);
  await hub.state(u);
  const t2 = hub.token(u, true);
  assert.notEqual(t1, t2);
  assert.equal(hub.userOf(t1), null);
  assert.equal(links[0].stopped, true);
  hub.revoke(u);
  assert.equal(hub.userOf(t2), null);
  u.watchToken = 'x'.repeat(24); u.status = 'blocked';
  assert.equal(hub.userOf('x'.repeat(24)), null); // blocked users have no watch
});

test('watch: compact answer for Garmin (lite)', async () => {
  const { hub, u, links } = make();
  await hub.position(u, { lat: 47, lon: 11 });
  for (let i = 0; i < 30; i++) links[0].onCot(ev('F' + i, 'a-f-G-U-C', 47 + i / 1000, 11, 'FRIEND NUMBER ' + i + ' LONG NAME'));
  links[0].onCot(ev('H1', 'a-h-G', 47.0005, 11, 'Enemy'));
  const l = hub.lite(await hub.state(u), 10);
  assert.equal(l.cs, 'ALPHA 1');
  assert.equal(l.me, 'w');
  assert.equal(l.c.length, 10);
  assert.deepEqual(Object.keys(l.c[0]).sort(), ['b', 'd', 'k', 'n']);
  assert.equal(l.c[0].n, 'FRIEND NUMBER 0 ');
  assert.equal(l.c[1].k, 'h');
  assert.ok(JSON.stringify(l).length < 1200);
});
