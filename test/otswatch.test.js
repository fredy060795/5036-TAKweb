const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { OtsWatch } = require('../lib/otswatch');

// fake root helper: writes the action into a file, "status" prints the services from another file
function helper(dir) {
  const f = path.join(dir, 'helper.sh');
  fs.writeFileSync(f, `#!/bin/sh\nif [ "$1" = status ]; then cat "${dir}/status"; else echo "$1" >> "${dir}/actions"; fi\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'status'), 'opentakserver=active\nnginx=active\n');
  return f;
}
const actions = dir => { try { return fs.readFileSync(path.join(dir, 'actions'), 'utf8').trim().split('\n').filter(Boolean); } catch (e) { return []; } };
const freePort = () => new Promise(r => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

function make(dir, target, extra = {}) {
  const data = {};
  const alerts = [];
  const w = new OtsWatch({ data: () => data, save: () => {}, target: () => target, helper: helper(dir), sudo: false, alert: async (s, t) => alerts.push(s), ...extra });
  w.cfg.grace = 0;
  return { w, data, alerts };
}

test('OTS answers: no restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-'));
  const srv = http.createServer((q, r) => { r.writeHead(401); r.end(); }).listen(0, '127.0.0.1');
  await new Promise(r => srv.once('listening', r));
  const { w } = make(dir, { url: `http://127.0.0.1:${srv.address().port}` });
  for (let i = 0; i < 4; i++) await w.tick();
  assert.deepStrictEqual(actions(dir), []);
  assert.strictEqual(w.last.api.ok, true);
  srv.close();
});

test('OTS refused 3 times: all OTS services restarted, nginx stopped: nginx started', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-'));
  const port = await freePort();
  const { w } = make(dir, { url: `http://127.0.0.1:${port}` });
  await w.tick(); await w.tick();
  assert.deepStrictEqual(actions(dir), []); // not yet after 2
  await w.tick();
  assert.deepStrictEqual(actions(dir), ['restart']);
  fs.writeFileSync(path.join(dir, 'status'), 'opentakserver=active\nnginx=inactive\n');
  for (let i = 0; i < 3; i++) await w.tick();
  assert.deepStrictEqual(actions(dir), ['restart', 'nginx']);
});

test('502 from nginx counts as down; after 3 attempts per hour: alarm, no more restarts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-'));
  const srv = http.createServer((q, r) => { r.writeHead(502); r.end(); }).listen(0, '127.0.0.1');
  await new Promise(r => srv.once('listening', r));
  const { w, alerts, data } = make(dir, { url: `http://127.0.0.1:${srv.address().port}` });
  for (let i = 0; i < 15; i++) await w.tick();
  assert.deepStrictEqual(actions(dir), ['restart', 'restart', 'restart']);
  assert.strictEqual(w.gaveUp, true);
  assert.strictEqual(alerts.length, 1);
  assert.ok(data.log.some(e => e.kind === 'alarm'));
  srv.close();
});

test('only the device port hangs: only eud_handler restarted', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-'));
  const srv = http.createServer((q, r) => { r.writeHead(200); r.end(); }).listen(0, '127.0.0.1');
  await new Promise(r => srv.once('listening', r));
  const dead = await freePort();
  const { w } = make(dir, { url: `http://127.0.0.1:${srv.address().port}`, host: '127.0.0.1', port: dead });
  for (let i = 0; i < 3; i++) await w.tick();
  assert.deepStrictEqual(actions(dir), ['eud']);
  srv.close();
});

test('watchdog off: reports, does not restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-'));
  const { w } = make(dir, { url: `http://127.0.0.1:${await freePort()}` });
  w.setConfig({ on: false });
  for (let i = 0; i < 4; i++) await w.tick();
  assert.deepStrictEqual(actions(dir), []);
  assert.strictEqual(w.last.api.ok, false);
});

test('planned daily restart once at the set time', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-'));
  const srv = http.createServer((q, r) => { r.writeHead(200); r.end(); }).listen(0, '127.0.0.1');
  await new Promise(r => srv.once('listening', r));
  let now = new Date(2026, 11, 9, 3, 50);
  const { w } = make(dir, { url: `http://127.0.0.1:${srv.address().port}` }, { now: () => now });
  await w.tick();
  assert.deepStrictEqual(actions(dir), []);
  now = new Date(2026, 11, 9, 4, 1);
  await w.tick(); await w.tick();
  assert.deepStrictEqual(actions(dir), ['restart']);
  now = new Date(2026, 11, 9, 14, 0); // later the same day: nothing
  await w.tick();
  now = new Date(2026, 11, 10, 4, 5); // next day
  await w.tick();
  assert.deepStrictEqual(actions(dir), ['restart', 'restart']);
  srv.close();
});

test('status reports the old restart crons', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-'));
  const { w } = make(dir, {});
  fs.writeFileSync(path.join(dir, 'status'), 'opentakserver=active\nnginx=active\nrestart-cron=present\n');
  await w.status();
  assert.strictEqual(w.services['restart-cron'], 'present');
  assert.strictEqual(w.helperOk, true);
});
