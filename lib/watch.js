// Smartwatch view (/eud/watch): a very small EUD for watches. The watch never talks to the TAK server itself – it has no
// certificate, often no real browser and sometimes no GPS. TAKweb holds the TAK connection FOR the watch, with the TAK
// user's own certificate (enrolled once on the server with the user's login), so OTS delivers exactly what this user
// may see (teams, groups). The watch only polls JSON over https with its personal link (#w=<token>):
//
//   GET  /api/watch/state?w=   own position, friends/hostiles/others with distance and bearing (nearest first)
//   POST /api/watch/pos?w=     own position from the watch's GPS (lat, lon, acc, course, speed, status) -> PLI to OTS
//
// No GPS on the watch (Apple Watch web view): the position of the user's other device (phone with TAKweb/ATAK, same
// callsign) is used for the distances, and the watch sends nothing. A session ends 10 minutes after the last request.
//
//   GET  /api/watch/map?w=     map content around the watch (lib/watchmap.js): the vector parts of the KML/KMZ in the
//                              missions the user may see (by group), in data packages pushed to the user and in the device
//                              profile, plus the drawings that come over the TAK connection. The admin chooses the sources
//                              and switches single missions off (Admin → OpenTAKServer → Missions).

const crypto = require('crypto');
const watchmap = require('./watchmap');

const IDLE_MS = 10 * 60000;
const KEEP_MS = 30 * 60000; // contacts without news for longer leave the list
const MAX_CONTACTS = 400;
const STATUSES = ['', 'OK', 'Moving', 'Halt', 'Contact', 'Help'];
const MAP_EVERY_MS = 15 * 60000; // mission content again after this long (changes of a mission come at once)
const MAX_MISSIONS = 12, MAX_PUSHED = 20, PUSHED_DAYS = 14, MAX_LIVE = 300;

const R = 6371000;
const rad = d => d * Math.PI / 180;
function distance(a, b) {
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
function bearing(a, b) {
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

const attr = (s, n) => { const m = new RegExp(`\\b${n}="([^"]*)"`).exec(s || ''); return m ? m[1] : ''; };
const tag = (xml, n) => { const m = new RegExp(`<${n}\\b[^>]*>`).exec(xml); return m ? m[0] : ''; };
const unesc = s => String(s || '').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const cotTime = d => d.toISOString().replace(/\.\d+Z$/, '.000Z');

// CoT -> { uid, kind, type, name, lat, lon, stale, device, team } (null for pings, deletions are { del })
function parse(xml) {
  const ev = tag(xml, 'event');
  const type = attr(ev, 'type'), uid = unesc(attr(ev, 'uid'));
  if (!type || !uid || type.startsWith('t-x-c-t')) return null;
  if (type === 't-x-d-d') { const l = tag(xml, 'link'); return { del: unesc(attr(l, 'uid')) }; }
  if (!type.startsWith('a-')) return null; // drawings, routes, chat … are not for the watch
  const pt = tag(xml, 'point');
  const lat = Number(attr(pt, 'lat')), lon = Number(attr(pt, 'lon'));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) return null;
  const aff = type.split('-')[1] || 'u';
  const kind = aff === 'f' || aff === 'a' ? 'friend' : aff === 'h' || aff === 's' || aff === 'j' || aff === 'k' ? 'hostile' : aff === 'n' ? 'neutral' : 'unknown';
  const contact = tag(xml, 'contact');
  return {
    uid, type, kind, lat, lon,
    name: unesc(attr(contact, 'callsign')) || unesc(attr(tag(xml, 'remarks'), 'callsign')) || uid,
    device: !!contact && /<takv\b|<__group\b/.test(xml), // a device (PLI) – markers have no takv/group
    team: unesc(attr(tag(xml, '__group'), 'name')),
    stale: Date.parse(attr(ev, 'stale')) || 0,
  };
}

class WatchHub {
  // users: TakUsers; local(): { host, altHost, port, enrollPort }; data(): persisted { certs: { username: {...} } }
  constructor({ tak, users, local, data, save, log = () => {} }) {
    Object.assign(this, { tak, users, local, data, save, log });
    this.sessions = new Map(); // username -> session
    this.cache = new Map(); // data package hash -> features (the same package for several users)
    this.timer = setInterval(() => this.sweep(), 60000);
    if (this.timer.unref) this.timer.unref();
  }

  // ---------- the personal watch link ----------
  token(u, renew = false) {
    if (!u.watchToken || renew) { u.watchToken = crypto.randomBytes(18).toString('base64url'); this.users.save(); this.drop(u.username); }
    return u.watchToken;
  }
  revoke(u) { delete u.watchToken; this.users.save(); this.drop(u.username); }
  userOf(token) {
    if (!token || String(token).length < 20) return null;
    const u = this.users.list().find(x => x.watchToken && x.watchToken === token);
    return u && u.status === 'active' && u.username ? u : null;
  }

  // ---------- TAK connection per watch user ----------
  async cert(u) {
    const d = this.data();
    d.certs = d.certs || {};
    const c = d.certs[u.username];
    if (c && c.certPem) return c;
    const l = this.local();
    if (!l.host) throw new Error('OpenTAKServer is not set up.');
    const req = { host: l.altHost || l.host, port: l.enrollPort, username: u.username, password: u.password, uid: 'WATCH-' + u.username };
    let r;
    try { r = await this.tak.enroll(req); } catch (e) {
      if (e.code !== 'UNTRUSTED') throw e;
      r = await this.tak.enroll({ ...req, fingerprint: e.fingerprint }); // our own TAK server, as for the recorder
      r.fingerprint = e.fingerprint;
    }
    d.certs[u.username] = { certPem: r.certPem, keyPem: r.keyPem, caPems: r.caPems || [], fingerprint: r.fingerprint || '' };
    this.save();
    return d.certs[u.username];
  }

  async session(u) {
    let s = this.sessions.get(u.username);
    if (s) { s.used = Date.now(); return s; }
    s = { user: u, uid: 'WATCH-' + u.username, used: Date.now(), state: 'connecting', message: '', contacts: new Map(), me: null, sent: 0,
      layers: new Map(), live: new Map(), mapsAt: 0 };
    this.sessions.set(u.username, s);
    try {
      const c = await this.cert(u);
      const l = this.local();
      s.link = new this.tak.TakLink({
        host: l.host, altHost: l.altHost, port: l.port, proto: 'ssl', certPem: c.certPem, keyPem: c.keyPem, caPems: c.caPems, fingerprint: c.fingerprint,
        uid: s.uid, hello: u.callsign || u.username,
        onStatus: (state, message) => {
          s.state = state; s.message = message || '';
          if (/rejected the client certificate/.test(message || '')) { delete this.data().certs[u.username]; this.save(); }
        },
        onCot: xml => this.cot(s, xml),
      });
      s.link.start();
      this.log('Watch connected for', u.callsign || u.username);
      this.loadMaps(s);
    } catch (e) {
      s.state = 'error'; s.message = e.message;
    }
    return s;
  }

  cot(s, xml) {
    const type = attr(tag(xml, 'event'), 'type');
    if (type === 'b-f-t-r') return this.pushed(s, xml);
    if (type.startsWith('t-x-m-c')) { // a mission the watch is subscribed to changed
      const name = unesc(attr(tag(xml, 'mission'), 'name'));
      if (name) this.reloadMission(s, name);
      return;
    }
    if (!type.startsWith('a-') && type !== 't-x-d-d') { // drawings and routes for the map
      const f = watchmap.cotFeature(xml);
      if (f) {
        s.live.set(unesc(attr(tag(xml, 'event'), 'uid')), f);
        if (s.live.size > MAX_LIVE) s.live.delete(s.live.keys().next().value);
        s.mapVer = (s.mapVer || 0) + 1;
      }
      return;
    }
    const p = parse(xml);
    if (!p) return;
    if (p.del) { s.contacts.delete(p.del); if (s.live.delete(p.del)) s.mapVer = (s.mapVer || 0) + 1; return; }
    if (p.uid === s.uid || p.uid.startsWith('TAKWEB-')) return;
    // the user's own other device (phone, same callsign): its position is the watch's position when the watch has no GPS
    const mine = p.device && p.kind === 'friend' && p.name && p.name.toLowerCase() === String(s.user.callsign || '').toLowerCase();
    if (mine) { s.other = { lat: p.lat, lon: p.lon, t: Date.now() }; return; }
    s.contacts.set(p.uid, { ...p, t: Date.now() });
    if (s.contacts.size > MAX_CONTACTS) s.contacts.delete(s.contacts.keys().next().value);
  }

  drop(username) {
    const s = this.sessions.get(username);
    if (!s) return;
    try { s.link && s.link.stop(); } catch (e) { /* closed */ }
    for (const t of Object.values(s.missionTimers || {})) clearTimeout(t);
    this.sessions.delete(username);
  }

  sweep(now = Date.now()) {
    for (const [name, s] of this.sessions) {
      if (now - s.used > IDLE_MS) { this.drop(name); continue; }
      if (s.link && now - s.mapsAt > MAP_EVERY_MS) this.loadMaps(s);
      for (const [uid, c] of s.contacts) if (now - c.t > KEEP_MS || (c.stale && now > c.stale + KEEP_MS)) s.contacts.delete(uid);
    }
  }

  // ---------- map content (lib/watchmap.js) ----------
  mapsConfig() {
    const d = this.data();
    const m = d.maps || {};
    return { missions: m.missions !== false, pushed: m.pushed !== false, profile: m.profile !== false, off: m.off || {} };
  }
  setMapsConfig(b) {
    const c = this.mapsConfig();
    for (const k of ['missions', 'pushed', 'profile']) if (k in b) c[k] = !!b[k];
    if (b.mission && typeof b.mission.name === 'string') {
      if (b.mission.on) delete c.off[b.mission.name]; else c.off[b.mission.name] = true;
    }
    this.data().maps = c;
    this.save();
    for (const s of this.sessions.values()) { s.mapsAt = 0; if (s.link) this.loadMaps(s); }
    return c;
  }

  conn(s) {
    const c = this.data().certs && this.data().certs[s.user.username];
    const l = this.local();
    return c && { host: l.host, altHost: l.altHost, apiPort: l.apiPort, certPem: c.certPem, keyPem: c.keyPem, caPems: c.caPems, fingerprint: c.fingerprint };
  }

  setLayer(s, key, name, feats) {
    if (feats && feats.length) s.layers.set(key, { name, feats }); else s.layers.delete(key);
    s.mapVer = (s.mapVer || 0) + 1;
  }

  async loadPackage(s, hash, name, key) {
    let feats = this.cache.get(hash);
    if (!feats) {
      feats = watchmap.contentFeatures(await this.tak.marti(this.conn(s), 'package', { hash, name }));
      this.cache.set(hash, feats);
      if (this.cache.size > 60) this.cache.delete(this.cache.keys().next().value);
    }
    this.setLayer(s, key, name, feats);
  }

  async loadMission(s, name) {
    const c = await this.tak.marti(this.conn(s), 'mission', { name, uid: s.uid });
    this.setLayer(s, 'mission:' + name, name, watchmap.contentFeatures(c));
  }

  reloadMission(s, name) {
    if (!this.mapsConfig().missions || this.mapsConfig().off[name] || !s.layers.has('mission:' + name)) return;
    clearTimeout((s.missionTimers = s.missionTimers || {})[name]);
    s.missionTimers[name] = setTimeout(() => this.loadMission(s, name).catch(e => this.log('Watch map', name, e.message)), 10000);
    if (s.missionTimers[name].unref) s.missionTimers[name].unref();
  }

  // a data package sent to this user (ATAK "send", OTS push): kept for PUSHED_DAYS, also for the next sessions
  pushed(s, xml) {
    if (!this.mapsConfig().pushed) return;
    const fs = tag(xml, 'fileshare');
    const hash = attr(fs, 'sha256').toLowerCase() || (/[?&]hash=([a-f0-9]{16,128})/i.exec(unesc(attr(fs, 'senderUrl'))) || [])[1];
    if (!/^[a-f0-9]{16,128}$/i.test(hash || '')) return;
    const name = (unesc(attr(fs, 'filename')) || unesc(attr(fs, 'name')) || 'package.zip').slice(0, 80);
    const d = this.data();
    const list = ((d.pushed = d.pushed || {})[s.user.username] || []).filter(x => x.hash !== hash);
    list.unshift({ hash, name, t: Date.now() });
    d.pushed[s.user.username] = list.slice(0, MAX_PUSHED);
    this.save();
    this.loadPackage(s, hash, name, 'push:' + hash).catch(e => this.log('Watch map', name, e.message));
  }

  // all sources of the map at once (session start, every MAP_EVERY_MS, admin change)
  loadMaps(s) {
    if (s.mapsLoading || !this.tak.marti || !this.conn(s)) return s.mapsLoading;
    s.mapsAt = Date.now();
    s.mapsLoading = (async () => {
      const cfg = this.mapsConfig();
      const keep = new Set();
      if (cfg.missions) {
        try {
          const r = await this.tak.marti(this.conn(s), 'missions');
          for (const m of (r.missions || []).filter(x => !x.password && !cfg.off[x.name]).slice(0, MAX_MISSIONS)) {
            keep.add('mission:' + m.name);
            await this.loadMission(s, m.name).catch(e => this.log('Watch map', m.name, e.message));
          }
        } catch (e) { this.log('Watch map: missions –', e.message); }
      }
      if (cfg.pushed) {
        const list = ((this.data().pushed || {})[s.user.username] || []).filter(x => Date.now() - x.t < PUSHED_DAYS * 864e5);
        for (const x of list) {
          keep.add('push:' + x.hash);
          if (!s.layers.has('push:' + x.hash)) await this.loadPackage(s, x.hash, x.name, 'push:' + x.hash).catch(e => this.log('Watch map', x.name, e.message));
        }
      }
      if (cfg.profile) {
        try {
          const r = await this.tak.marti(this.conn(s), 'profile', { kind: 'connection', uid: s.uid, secago: -1 });
          if (r && !r.empty) { keep.add('profile'); this.setLayer(s, 'profile', 'Device profile', watchmap.contentFeatures(r)); } else if (s.layers.has('profile')) keep.add('profile');
        } catch (e) { this.log('Watch map: device profile –', e.message); }
      }
      for (const k of [...s.layers.keys()]) if (!keep.has(k)) this.setLayer(s, k, '', null);
    })().finally(() => { s.mapsLoading = null; });
    return s.mapsLoading;
  }

  // the map around the watch: lite = integer metres for Garmin, else lat/lon for the browser
  async map(u, { lite = false, radius = 15000, max = 400 } = {}) {
    const s = await this.session(u);
    const own = this.own(s);
    const feats = [];
    for (const l of s.layers.values()) feats.push(...l.feats);
    feats.push(...s.live.values());
    const layers = [...s.layers.values()].map(l => ({ name: l.name, n: l.feats.length }));
    if (lite) return { v: s.mapVer || 0, ...watchmap.forWatch(feats, own, { radius: Math.min(100000, Math.max(500, radius)), max: Math.min(1500, Math.max(20, max)) }) };
    return { v: s.mapVer || 0, loading: !!s.mapsLoading, layers, features: feats.slice(0, 3000).map(f => ({ n: f.n, t: f.t, c: f.c, k: f.k, pts: f.pts })) };
  }

  own(s, now = Date.now()) {
    return s.me && now - s.me.t < 5 * 60000 ? { ...s.me, src: 'watch' } : s.other && now - s.other.t < 15 * 60000 ? { ...s.other, src: 'phone' } : null;
  }

  // ---------- what the watch shows ----------
  async state(u) {
    const s = await this.session(u);
    const now = Date.now();
    const own = this.own(s, now);
    const list = [...s.contacts.values()].map(c => {
      const x = { uid: c.uid, name: c.name, kind: c.kind, type: c.type, lat: c.lat, lon: c.lon, team: c.team, device: c.device, age: Math.round((now - c.t) / 1000), stale: !!(c.stale && now > c.stale) };
      if (own) { x.dist = Math.round(distance(own, c)); x.brg = Math.round(bearing(own, c)); }
      return x;
    });
    list.sort((a, b) => (a.dist == null ? 1e12 : a.dist) - (b.dist == null ? 1e12 : b.dist));
    return {
      callsign: u.callsign || u.username, team: u.team ? this.users.team(u.team).name : '', teamColor: (this.users.team(u.team) || {}).color || 'Cyan', link: { state: s.state, message: s.message },
      me: own ? { lat: own.lat, lon: own.lon, acc: own.acc || null, src: own.src, age: Math.round((now - own.t) / 1000) } : null,
      status: s.status || '', statuses: STATUSES.filter(Boolean), sent: s.sent,
      contacts: list.slice(0, 150),
    };
  }

  // compact answer for watches with little memory (Garmin): short keys, only what radar and list need
  //   { cs, ln: link state, lm: link message unless connected, me: 'w'|'p'|'', st: status, sts: [...], c: [{ n: name, k: 'f'|'h'|'n'|'u', d: m, b: deg }] }
  lite(st, max = 20) {
    const k = { friend: 'f', hostile: 'h', neutral: 'n', unknown: 'u' };
    return {
      cs: st.callsign, ln: st.link.state, lm: st.link.state === 'connected' ? '' : String(st.link.message || '').slice(0, 60), me: st.me ? (st.me.src === 'watch' ? 'w' : 'p') : '', st: st.status, sts: st.statuses,
      c: st.contacts.filter(c => !c.stale && c.dist != null).slice(0, Math.min(50, Math.max(1, max)))
        .map(c => ({ n: String(c.name).slice(0, 16), k: k[c.kind] || 'u', d: c.dist, b: c.brg })),
    };
  }

  // the watch's own position -> PLI (like a TAK device), status in the remarks
  async position(u, b) {
    const s = await this.session(u);
    const lat = Number(b.lat), lon = Number(b.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new Error('No valid position.');
    if ('status' in b) s.status = STATUSES.includes(String(b.status)) ? String(b.status) : '';
    s.me = { lat, lon, acc: Number(b.acc) || null, t: Date.now() };
    if (!s.link) return { ok: false, error: s.message || 'not connected' };
    const now = new Date();
    // __group name is the team COLOUR in TAK (ATAK/TAKweb colour the marker by it), not the team's name in TAKweb
    const team = (this.users.team(u.team) || {}).color || 'Cyan';
    const role = u.role || 'Team Member';
    const course = Number.isFinite(Number(b.course)) ? Number(b.course) : 0, speed = Number.isFinite(Number(b.speed)) ? Number(b.speed) : 0;
    const xml = `<event version="2.0" uid="${esc(s.uid)}" type="a-f-G-U-C" how="m-g" time="${cotTime(now)}" start="${cotTime(now)}" stale="${cotTime(new Date(now.getTime() + 5 * 60000))}">`
      + `<point lat="${lat.toFixed(7)}" lon="${lon.toFixed(7)}" hae="9999999.0" ce="${Math.round(Number(b.acc) || 9999999)}" le="9999999.0"/>`
      + `<detail><contact callsign="${esc(u.callsign || u.username)}"/><__group name="${esc(team)}" role="${esc(role)}"/>`
      + `<takv platform="TAKweb Watch" device="Smartwatch" os="" version="1.0"/><track course="${course}" speed="${speed}"/>`
      + (s.status ? `<remarks>${esc(s.status)}</remarks>` : '') + '</detail></event>';
    s.link.send(xml);
    s.sent++;
    return { ok: true };
  }
}

module.exports = { WatchHub, parse, distance, bearing, STATUSES };
