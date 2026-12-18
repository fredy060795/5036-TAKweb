// Privacy policy of a TAKweb server (lib/privacy.js) and the watch connections that wait for it (lib/watch.js)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Privacy, TEMPLATE, PLACEHOLDER } = require('../lib/privacy');
const { WatchHub } = require('../lib/watch');

const memStore = () => ({ data: {}, saves: 0, save() { this.saves++; } });

test('versions: a new text is asked again, a minor correction not, the template only with its placeholders replaced', () => {
  const st = memStore();
  const p = new Privacy(st);
  assert.equal(p.active(), false);
  assert.equal(p.policy(), null);
  assert.equal(p.needs(undefined), false, 'off: nobody is asked');
  assert.ok(PLACEHOLDER.test(TEMPLATE));
  assert.throws(() => p.set({ enabled: true, text: TEMPLATE }), /PLACEHOLDERS/);
  assert.throws(() => p.set({ enabled: true, text: '  ' }), /Write/);
  p.set({ enabled: false, text: 'draft' });
  assert.equal(p.p.version, 1, 'a saved text gets a version');
  assert.equal(p.active(), false);
  p.set({ enabled: true, text: 'draft' });
  assert.equal(p.p.version, 1, 'switching on alone does not change the version');
  assert.equal(p.needs(null), true);
  assert.equal(p.needs({ version: 1 }), false);
  p.set({ enabled: true, text: 'final text' });
  assert.equal(p.p.version, 2);
  assert.equal(p.needs({ version: 1 }), true);
  p.set({ enabled: true, text: 'final text.', reask: false });
  assert.equal(p.p.version, 2, 'minor correction');
  assert.equal(p.policy().title, 'Privacy policy', 'default title');
  assert.throws(() => p.check(1), e => e.status === 409 && e.privacy.version === 2);
  assert.equal(p.check(2).version, 2);
});

test('acceptances: managed users on the user, other devices in a list', () => {
  const p = new Privacy(memStore());
  p.set({ enabled: true, title: 'P', text: 'text' });
  const u = { callsign: 'A' };
  assert.equal(p.acceptUser(u, 1, 'access page'), true);
  assert.equal(u.privacy.version, 1);
  assert.equal(u.privacy.via, 'access page');
  assert.equal(p.acceptUser(u, 1, 'TAKweb'), false, 'already accepted');
  assert.throws(() => p.acceptUser({}, 0, 'x'));
  assert.equal(p.acceptDevice({ uid: 'E1', callsign: 'X', via: 'TAKweb' }, 1), true);
  assert.equal(p.acceptDevice({ uid: 'E1', callsign: 'Y', via: 'TAKweb' }, 1), false);
  assert.equal(p.p.devices.length, 1);
  assert.equal(p.p.devices[0].callsign, 'Y');
  p.set({ enabled: true, title: 'P', text: 'text 2' });
  assert.equal(p.acceptDevice({ uid: 'E1', callsign: 'Y', via: 'TAKweb' }, 2), true);
  assert.equal(p.p.devices.length, 1, 'one entry per device, newest version');
  assert.equal(p.adminView().deviceCount, 1);
  // off: nothing to accept, nothing recorded
  p.set({ enabled: false, title: 'P', text: 'text 2' });
  assert.equal(p.check(0), null);
  assert.equal(p.acceptDevice({ uid: 'E2', via: 'TAKweb' }, 0), false);
});

test('watch: no TAK connection for a user who has not accepted the privacy policy', () => {
  const u = { username: 'w1', watchToken: 't', status: 'active' };
  let ok = false;
  const hub = new WatchHub({ tak: {}, users: { list: () => [u], save() {} }, local: () => null, data: () => ({}), save() {}, allowed: () => ok });
  clearInterval(hub.timer);
  const started = [];
  hub.session = x => { started.push(x.username); hub.sessions.set(x.username, { link: null, contacts: new Map(), started: Date.now() }); return Promise.resolve(); };
  hub.startAll();
  assert.deepEqual(started, []);
  ok = true;
  hub.startAll();
  assert.deepEqual(started, ['w1']);
  ok = false;
  hub.sweep();
  assert.equal(hub.sessions.size, 0, 'dropped when the policy changed and was not accepted again');
});
