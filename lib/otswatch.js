// OTS watchdog: OpenTAKServer is known to hang (the API stops answering, devices cannot connect). TAKweb checks it
// every minute and brings it back by restarting ONLY the OTS services – never the machine, never other web services.
// The restart goes through a small root helper (deploy/takweb-ots.sh → /usr/local/sbin/takweb-ots), allowed with one
// sudoers line (deploy/install-ots-watchdog.sh). Additionally a planned restart once a day at a set time.
//
//   API check:    HTTP(S) request to the OTS address (admin setting). Any answer below 500 = alive;
//                 refused, timeout, 502/503/504 (nginx up, OTS behind it dead) = down.
//   Device check: TLS handshake to the TAK streaming port (8089). Any TLS answer = alive (also the refusal without a
//                 client certificate); refused or no answer = the device connections hang.
//   After `failAfter` failed checks in a row: nginx stopped → start nginx; API down → restart all OTS services;
//   only devices down → restart eud_handler. Then a pause, at most `maxTries` attempts per hour, then an e-mail and
//   one attempt per hour.

const http = require('http');
const https = require('https');
const tls = require('tls');
const { execFile } = require('child_process');

const HELPER = process.env.OTS_HELPER || '/usr/local/sbin/takweb-ots';
const DEFAULTS = { on: true, daily: '04:00', dailyOn: true, failAfter: 3, checkEvery: 60, grace: 240, maxTries: 3 };
const LOG_MAX = 60;

class OtsWatch {
  // data(): persisted object, save(), target(): { url, host, port } of OTS, log(), alert(subject, text)
  constructor({ data, save, target, log = () => {}, alert = async () => {}, helper = HELPER, sudo = true, now = () => new Date() }) {
    Object.assign(this, { data, save, target, logFn: log, alert, helper, sudo, now });
    this.fails = { api: 0, eud: 0 };
    this.last = null; // last check { at, api, eud }
    this.busy = false;
    this.pauseUntil = 0;
    this.tries = []; // times of automatic restarts (last hour)
    this.gaveUp = false;
    this.helperOk = null; // null = unknown, true/false after the first status call
    this.services = {};
  }

  get cfg() {
    const d = this.data();
    d.cfg = { ...DEFAULTS, ...(d.cfg || {}) };
    return d.cfg;
  }

  setConfig(b) {
    const c = this.cfg;
    if ('on' in b) c.on = !!b.on;
    if ('dailyOn' in b) c.dailyOn = !!b.dailyOn;
    if ('daily' in b && /^([01]\d|2[0-3]):[0-5]\d$/.test(String(b.daily))) c.daily = String(b.daily);
    if ('failAfter' in b) c.failAfter = Math.min(10, Math.max(1, Number(b.failAfter) || DEFAULTS.failAfter));
    this.save();
  }

  event(kind, text) {
    const d = this.data();
    d.log = [{ at: this.now().toISOString(), kind, text }, ...(d.log || [])].slice(0, LOG_MAX);
    this.save();
    this.logFn('OTS watchdog:', text);
  }

  state() {
    const d = this.data();
    return {
      cfg: this.cfg, last: this.last, fails: this.fails, busy: this.busy, gaveUp: this.gaveUp,
      helper: this.helperOk, helperPath: this.helper, services: this.services,
      pausedFor: Math.max(0, Math.round((this.pauseUntil - Date.now()) / 1000)),
      lastRestart: d.lastRestart || null, lastDaily: d.lastDaily || null, log: d.log || [],
    };
  }

  // ---------- helper (root) ----------
  run(action) {
    const [cmd, args] = this.sudo ? ['sudo', ['-n', this.helper, action]] : [this.helper, [action]];
    return new Promise(resolve => {
      execFile(cmd, args, { timeout: 180000 }, (err, stdout, stderr) => {
        resolve({ ok: !err, out: String(stdout || ''), err: String(stderr || (err && err.message) || '').trim() });
      });
    });
  }

  async status() {
    const r = await this.run('status');
    this.helperOk = r.ok;
    if (r.ok) {
      this.services = {};
      for (const l of r.out.split('\n')) { const m = /^([\w@.-]+)=(\S+)/.exec(l.trim()); if (m) this.services[m[1]] = m[2]; }
    }
    return r;
  }

  // ---------- checks ----------
  probeApi() {
    const t = this.target();
    if (!t.url) return Promise.resolve({ ok: null, info: 'no OTS address' });
    let u;
    try { u = new URL(t.url); } catch (e) { return Promise.resolve({ ok: null, info: 'bad OTS address' }); }
    const lib = u.protocol === 'https:' ? https : http;
    return new Promise(resolve => {
      const req = lib.request(u, { method: 'GET', rejectUnauthorized: false, timeout: 15000 }, res => {
        res.resume();
        const bad = [502, 503, 504].includes(res.statusCode);
        resolve({ ok: !bad, info: 'HTTP ' + res.statusCode });
      });
      req.on('timeout', () => req.destroy(new Error('no answer within 15 s')));
      req.on('error', e => resolve({ ok: false, info: e.code || e.message, refused: e.code === 'ECONNREFUSED' }));
      req.end();
    });
  }

  probeEud() {
    const t = this.target();
    if (!t.host || !t.port) return Promise.resolve({ ok: null, info: 'no TAK address' });
    return new Promise(resolve => {
      let done = false;
      const end = r => { if (done) return; done = true; try { s.destroy(); } catch (e) { /* closed */ } resolve(r); };
      const s = tls.connect({ host: t.host, port: t.port, rejectUnauthorized: false, servername: /^[\d.]+$/.test(t.host) ? undefined : t.host });
      s.setTimeout(15000, () => end({ ok: false, info: 'no answer within 15 s' }));
      s.on('secureConnect', () => end({ ok: true, info: 'TLS ok' }));
      s.on('error', e => {
        // a TLS alert (client certificate required) still means: the device port answers
        if (/alert|certificate|handshake|SSL/i.test(e.message) && e.code !== 'ECONNREFUSED') return end({ ok: true, info: 'TLS answers' });
        end({ ok: false, info: e.code || e.message, refused: e.code === 'ECONNREFUSED' });
      });
    });
  }

  // ---------- restart ----------
  async restart(action, why, auto = true) {
    if (this.busy) return { ok: false, err: 'a restart is already running' };
    this.busy = true;
    const label = { restart: 'all OTS services', eud: 'the OTS device connections (eud_handler)', nginx: 'nginx (was stopped)' }[action] || action;
    this.event(auto ? 'auto' : 'manual', `restarting ${label} – ${why}`);
    const r = await this.run(action);
    this.busy = false;
    const d = this.data();
    d.lastRestart = { at: this.now().toISOString(), action, why, ok: r.ok };
    this.save();
    if (!r.ok) {
      this.helperOk = /password|sudo|not allowed|no such file|ENOENT|not found/i.test(r.err) ? false : this.helperOk;
      this.event('error', `restart failed: ${r.err || 'unknown error'}`);
    } else {
      this.event('ok', `${label} restarted`);
    }
    this.fails = { api: 0, eud: 0 };
    this.pauseUntil = Date.now() + this.cfg.grace * 1000;
    return r;
  }

  // ---------- one check (every minute) ----------
  async tick() {
    const c = this.cfg;
    if (this.busy) return;
    const t = this.target();
    if (!t.url) return;
    await this.daily();
    const [api, eud] = await Promise.all([this.probeApi(), this.probeEud()]);
    this.last = { at: this.now().toISOString(), api, eud };
    const wasDown = this.fails.api >= c.failAfter || this.fails.eud >= c.failAfter;
    this.fails.api = api.ok === false ? this.fails.api + 1 : 0;
    this.fails.eud = eud.ok === false ? this.fails.eud + 1 : 0;
    if (!this.fails.api && !this.fails.eud) {
      if (this.gaveUp || wasDown || this.tries.length) {
        if (this.gaveUp || this.tries.length) this.event('ok', 'OTS answers again');
        this.gaveUp = false;
        this.tries = [];
      }
      return;
    }
    if (!c.on || Date.now() < this.pauseUntil) return;
    if (this.fails.api < c.failAfter && this.fails.eud < c.failAfter) return;
    const hour = Date.now() - 3600000;
    this.tries = this.tries.filter(x => x > hour);
    if (this.tries.length >= c.maxTries) {
      if (!this.gaveUp) {
        this.gaveUp = true;
        const text = `OTS still does not answer after ${this.tries.length} restarts in one hour (API: ${api.info}, devices: ${eud.info}). `
          + 'TAKweb keeps trying once an hour; the machine is NOT rebooted. Please check the server.';
        this.event('alarm', text);
        this.alert('TAKweb: OpenTAKServer does not come back', text).catch(() => {});
      }
      return;
    }
    await this.status();
    let action = 'restart', why = `API: ${api.info}`;
    if (this.fails.api >= c.failAfter && api.refused && this.services.nginx && this.services.nginx !== 'active') {
      action = 'nginx'; why = `API refused, nginx ${this.services.nginx}`;
    } else if (this.fails.api < c.failAfter) {
      action = 'eud'; why = `device port: ${eud.info}`;
    }
    why += ` (${Math.max(this.fails.api, this.fails.eud)} checks in a row)`;
    this.tries.push(Date.now());
    await this.restart(action, why);
  }

  // planned restart once a day (only when no restart happened in the last hour)
  async daily() {
    const c = this.cfg;
    if (!c.on || !c.dailyOn) return;
    const now = this.now();
    const [h, m] = c.daily.split(':').map(Number);
    const today = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
    const d = this.data();
    if (d.lastDaily === today) return;
    const due = new Date(now); due.setHours(h, m, 0, 0);
    // only within 30 minutes after the set time (TAKweb restarted later in the day does not restart OTS)
    if (now < due || now - due > 30 * 60000) return;
    d.lastDaily = today;
    this.save();
    const lr = d.lastRestart && Date.parse(d.lastRestart.at);
    if (lr && now - lr < 3600000) return this.event('info', 'daily restart skipped – OTS was restarted less than an hour ago');
    await this.restart('restart', 'planned daily restart ' + c.daily);
  }

  start() {
    this.status().catch(() => {});
    const loop = () => this.tick().catch(e => this.logFn('OTS watchdog error:', e.message)).finally(() => {
      this.timer = setTimeout(loop, this.cfg.checkEvery * 1000);
      if (this.timer.unref) this.timer.unref();
    });
    this.timer = setTimeout(loop, 20000);
    if (this.timer.unref) this.timer.unref();
  }
}

module.exports = { OtsWatch, DEFAULTS };
