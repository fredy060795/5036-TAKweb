// Smartwatch view (/eud/watch): a very small EUD for watches. The watch never talks to the TAK server itself – it has no
// certificate, often no real browser and sometimes no GPS. TAKweb holds the TAK connection FOR the watch, with the TAK
// user's own certificate (enrolled once on the server with the user's login), so OTS delivers exactly what this user
// may see (teams, groups). The watch only polls JSON over https with its personal link (#w=<token>):
//
//   GET  /api/watch/state?w=   own position, friends/hostiles/others with distance and bearing (nearest first)
//   POST /api/watch/pos?w=     own position from the watch's GPS (lat, lon, acc, course, speed, status) -> PLI to OTS
//
// No GPS on the watch (Apple Watch web view): the position of the user's other device (phone with TAKweb/ATAK, same
// callsign) is used for the distances, and the watch sends nothing. Every user with a watch link stays connected; a
// connection that failed (OTS not ready, certificate refused) is built again after 30 s.
//
//   GET  /api/watch/map?w=     map content around the watch (lib/watchmap.js): the vector parts of the KML/KMZ in the
//                              missions the user may see (by group), in data packages pushed to the user and in the device
//                              profile, plus the drawings that come over the TAK connection. The admin chooses the sources
//                              and switches single missions off (Admin → OpenTAKServer → Missions).

const crypto = require('crypto');
const watchmap = require('./watchmap');
const watchimage = require('./watchimage');

const RETRY_MS = 30000; // a watch without a working TAK connection (OTS not ready, certificate refused) tries again after this
const MAX_PACKAGE_BYTES = 200 * 1024 * 1024; // larger data packages are not read for the watch map
const MAX_LAYER_FEATURES = 20000;
const GONE_MS = 30 * 864e5, MAX_GONE = 5000; // deleted markers: remembered this long, so no old copy brings them back
const CLEAR_CATS = { f: 'friend', h: 'hostile', n: 'neutral', u: 'unknown' };
const KEEP_MS = 30 * 60000; // devices without news for longer leave the list (markers stay until their stale time)
const MARKER_MAX_MS = 30 * 864e5; // markers at most this long, whatever their stale time
const SAVE_MS = 30000; // contacts and drawings of each watch user are kept in the store (also over restarts)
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
  // serverPackages(): data packages for all devices ([{ hash, name }], install on enrollment/connection), packageData(hash) -> Buffer
  // tiles: TileCache and its sources (base map of the map picture), ffmpeg: path (JPEG and large map images)
  constructor({ tak, users, local, data, save, log = () => {}, serverPackages = null, packageData = null, tiles = null, tileSources = {}, ffmpeg = 'ffmpeg', allowed = () => true }) {
    // allowed(u): false while the user has not accepted the privacy policy of the server (lib/privacy.js) – no TAK connection
    Object.assign(this, { tak, users, local, data, save, log, serverPackages, packageData, tiles, tileSources, ffmpeg, allowed });
    this.sessions = new Map(); // username -> session
    this.cache = new Map(); // data package hash -> features (the same package for several users)
    // deleted markers and drawings for ALL watches: uid -> time of the deletion. A deletion that one TAK connection saw
    // (a watch, TAKweb's own HQ connection) counts for every watch – also when a watch was offline at that moment – and
    // no older copy (cache, data package, mission, a repeat after a reconnect) brings the item back. Only a newer
    // event of the same uid does (the marker set again, a device back online).
    this.gone = new Map(Object.entries((this.data().gone) || {}));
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
    if (s && this.broken(s) && Date.now() - s.started > RETRY_MS) { this.log('Watch', u.username, 'reconnecting:', s.message); this.drop(u.username); s = null; }
    if (s) { s.used = Date.now(); return s; }
    s = { user: u, uid: 'WATCH-' + u.username, used: Date.now(), started: Date.now(), state: 'connecting', message: '', contacts: new Map(), me: null, sent: 0,
      layers: new Map(), live: new Map(), mapsAt: 0, mapErrors: [] };
    this.restore(s);
    this.applyClear(s);
    this.sessions.set(u.username, s);
    try {
      const c = await this.cert(u);
      const l = this.local();
      s.link = new this.tak.TakLink({
        host: l.host, altHost: l.altHost, port: l.port, proto: 'ssl', certPem: c.certPem, keyPem: c.keyPem, caPems: c.caPems, fingerprint: c.fingerprint,
        uid: s.uid, hello: u.callsign || u.username,
        onStatus: (state, message) => {
          s.state = state; s.message = message || '';
          // a new certificate with the next attempt (session again after RETRY_MS)
          if (/rejected the client certificate/.test(message || '')) { delete this.data().certs[u.username]; this.save(); s.certRejected = true; }
        },
        onCot: xml => this.cot(s, xml),
      });
      s.link.start();
      this.log('Watch connected for', u.callsign || u.username);
      this.loadMaps(s);
    } catch (e) {
      s.state = 'error'; s.message = e.message;
      this.log('Watch', u.username, 'no TAK connection:', e.message);
    }
    return s;
  }

  // no TAK connection that could still come back by itself: no link (enrolment failed), link given up (server
  // certificate not trusted) or the client certificate was refused (the link would try the old one for ever)
  broken(s) {
    return !s.link || !!s.link.closed || !!s.certRejected;
  }

  cot(s, xml) {
    const type = attr(tag(xml, 'event'), 'type');
    if (type === 'b-f-t-r') return this.pushed(s, xml);
    if (type.startsWith('t-x-m-c')) { // a mission the watch is subscribed to changed
      const name = unesc(attr(tag(xml, 'mission'), 'name'));
      if (name) this.reloadMission(s, name);
      return;
    }
    if (type === 't-x-d-d') return this.deletion(xml, s);
    const evUid = unesc(attr(tag(xml, 'event'), 'uid'));
    if (this.gone.has(evUid)) { // deleted: only a newer event brings it back (no repeat of the old one)
      const t = Date.parse(attr(tag(xml, 'event'), 'time')) || 0;
      if (t && t <= this.gone.get(evUid)) return;
      this.gone.delete(evUid);
      this.saveGone();
    }
    if (!type.startsWith('a-')) { // drawings and routes for the map
      const f = watchmap.cotFeature(xml);
      if (f) {
        s.live.set(evUid, { ...f, at: Date.now() });
        if (s.live.size > MAX_LIVE) s.live.delete(s.live.keys().next().value);
        s.mapVer = (s.mapVer || 0) + 1;
        this.keep(s);
      }
      return;
    }
    const p = parse(xml);
    if (!p || p.del) return;
    if (p.uid === s.uid || p.uid.startsWith('TAKWEB-')) return;
    // the user's own other device (phone, same callsign): its position is the watch's position when the watch has no GPS
    const mine = p.device && p.kind === 'friend' && p.name && p.name.toLowerCase() === String(s.user.callsign || '').toLowerCase();
    if (mine) { s.other = { lat: p.lat, lon: p.lon, t: Date.now() }; return; }
    s.contacts.delete(p.uid); // newest at the end: the oldest go first when the list is full
    s.contacts.set(p.uid, { ...p, t: Date.now() });
    if (s.contacts.size > MAX_CONTACTS) s.contacts.delete(s.contacts.keys().next().value);
    if (!p.device) this.keep(s); // markers: kept over sessions and restarts (devices send again anyway)
  }

  // contacts that are still valid: devices KEEP_MS after their last report, markers until their stale time
  valid(c, now = Date.now()) {
    if (c.device) return now - c.t <= KEEP_MS && !(c.stale && now > c.stale + KEEP_MS);
    return now - c.t <= MARKER_MAX_MS && (!c.stale || now <= c.stale);
  }

  // ---------- what the watch already knew (markers, drawings) over sessions and restarts ----------
  keep(s) {
    if (s.saveTimer) return;
    s.saveTimer = setTimeout(() => { s.saveTimer = null; this.persist(s); }, SAVE_MS);
    if (s.saveTimer.unref) s.saveTimer.unref();
  }
  persist(s) {
    const d = this.data();
    const now = Date.now();
    (d.cache = d.cache || {})[s.user.username] = {
      contacts: [...s.contacts.values()].filter(c => !c.device && this.valid(c, now)),
      live: [...s.live.entries()].filter(([, f]) => now - (f.at || 0) < MARKER_MAX_MS).slice(-MAX_LIVE),
    };
    this.save();
  }
  restore(s) {
    const c = (this.data().cache || {})[s.user.username];
    if (!c) return;
    const now = Date.now();
    for (const x of c.contacts || []) if (x && x.uid && this.valid(x, now) && !this.gone.has(x.uid)) s.contacts.set(x.uid, x);
    for (const [k, f] of c.live || []) if (f && now - (f.at || 0) < MARKER_MAX_MS && !this.gone.has(k)) s.live.set(k, f);
  }

  // ---------- deletions ----------
  // t-x-d-d: from a watch's own TAK connection (s) or from TAKweb's HQ connection (no s). Every <link uid> is deleted.
  // A device that only lost its connection (no <__forcedelete/>) leaves the lists but is not remembered as deleted.
  deletion(xml, s = null) {
    const force = /<__forcedelete\b/.test(xml);
    const uids = [...String(xml).matchAll(/<link\b[^>]*\buid="([^"]+)"/g)].map(m => unesc(m[1]));
    const t = Date.parse(attr(tag(xml, 'event'), 'time')) || Date.now();
    for (const uid of uids) {
      const device = [...this.sessions.values()].some(x => (x.contacts.get(uid) || {}).device);
      this.remove(uid, { forget: force || !device, t });
    }
  }

  // uid out of every watch; forget: remembered as deleted (markers, drawings)
  remove(uid, { forget = true, t = Date.now(), only = null } = {}) {
    if (!uid) return;
    if (forget) {
      this.gone.delete(uid);
      this.gone.set(uid, Math.max(t, this.gone.get(uid) || 0));
      while (this.gone.size > MAX_GONE) this.gone.delete(this.gone.keys().next().value);
      this.saveGone();
    }
    for (const x of only ? [only] : this.sessions.values()) {
      const a = x.contacts.delete(uid), b = x.live.delete(uid);
      if (b) x.mapVer = (x.mapVer || 0) + 1;
      if (a || b) this.keep(x);
    }
  }

  saveGone() {
    if (this.goneTimer) return;
    this.goneTimer = setTimeout(() => {
      this.goneTimer = null;
      const now = Date.now();
      for (const [k, t] of this.gone) if (now - t > GONE_MS) this.gone.delete(k);
      this.data().gone = Object.fromEntries(this.gone);
      this.save();
    }, 5000);
    if (this.goneTimer.unref) this.goneTimer.unref();
  }

  // TAKweb's own HQ/recorder connection: it sees deletions too (also while a watch's connection was down)
  serverCot(xml) {
    if (attr(tag(xml, 'event'), 'type') === 't-x-d-d') this.deletion(xml);
  }

  // Admin → Clear map (all devices): the watches clear at once (they cannot ask their user) – what is older than the
  // request: users/devices, markers by affiliation, other points, drawings & routes, pushed data packages
  mapClear(req) {
    this.data().mapClear = req || null;
    for (const s of this.sessions.values()) this.applyClear(s);
    this.save();
  }
  applyClear(s) {
    const r = this.data().mapClear;
    const done = (this.data().mapClearDone = this.data().mapClearDone || {});
    if (!r || !r.id || done[s.user.username] === r.id) return;
    const before = Date.parse(r.time) || Date.now();
    const cats = new Set(r.cats || []);
    for (const [uid, c] of s.contacts) {
      if ((c.t || 0) > before) continue;
      if (c.device ? cats.has('contacts') : [...cats].some(k => CLEAR_CATS[k] === c.kind)) {
        s.contacts.delete(uid);
        if (!c.device) this.remove(uid, { t: before, only: s });
      }
    }
    for (const [uid, f] of s.live) {
      if ((f.at || 0) > before) continue;
      if (f.t === 'p' ? cats.has('points') || (f.k && cats.has(f.k)) : cats.has('shapes')) this.remove(uid, { t: before, only: s });
    }
    if (cats.has('overlays')) {
      const d = this.data();
      if (d.pushed) d.pushed[s.user.username] = (d.pushed[s.user.username] || []).filter(x => x.t > before);
      for (const k of [...s.layers.keys()]) if (k.startsWith('push:')) this.setLayer(s, k, '', null);
    }
    done[s.user.username] = r.id;
    s.mapVer = (s.mapVer || 0) + 1;
    this.keep(s);
    this.save();
  }

  // the watch user clears his markers and drawings (menu → Clear markers) – only on his watch, like in ATAK
  clearMine(u) {
    const s = this.sessions.get(u.username);
    if (!s) return { removed: 0 };
    let n = 0;
    for (const [uid, c] of s.contacts) if (!c.device) { s.contacts.delete(uid); n++; }
    n += s.live.size;
    s.live.clear();
    s.mapVer = (s.mapVer || 0) + 1;
    if (s.saveTimer) { clearTimeout(s.saveTimer); s.saveTimer = null; }
    this.persist(s);
    return { removed: n };
  }

  // every user with a watch link stays connected to the TAK server (like a device that is always on), so the watch knows
  // the markers set while it was off
  startAll() {
    for (const u of this.users.list()) {
      if (u.watchToken && u.status === 'active' && u.username && this.allowed(u)) this.session(u).catch(e => this.log('Watch', u.username, e.message));
    }
  }

  drop(username) {
    const s = this.sessions.get(username);
    if (!s) return;
    try { s.link && s.link.stop(); } catch (e) { /* closed */ }
    for (const t of Object.values(s.missionTimers || {})) clearTimeout(t);
    if (s.saveTimer) { clearTimeout(s.saveTimer); s.saveTimer = null; this.persist(s); }
    this.sessions.delete(username);
  }

  sweep(now = Date.now()) {
    for (const [name, s] of this.sessions) {
      // a user whose watch link was removed (or who was blocked) is disconnected; the others stay connected
      const u = this.users.list().find(x => x.username === name);
      if (!u || !u.watchToken || u.status !== 'active' || !this.allowed(u)) { this.drop(name); continue; }
      if (this.broken(s) && now - s.started > RETRY_MS) { this.session(u).catch(e => this.log('Watch', name, e.message)); continue; }
      if (s.link && now - s.mapsAt > MAP_EVERY_MS) this.loadMaps(s);
      for (const [uid, c] of s.contacts) if (!this.valid(c, now)) s.contacts.delete(uid);
    }
  }

  // ---------- map content (lib/watchmap.js) ----------
  mapsConfig() {
    const d = this.data();
    const m = d.maps || {};
    // base: base map of the map picture (lib/tiles.js source or 'none'), dim: its brightness (0.2–1)
    return { missions: m.missions !== false, pushed: m.pushed !== false, profile: m.profile !== false, off: m.off || {},
      base: m.base === 'none' || this.tileSources[m.base] ? m.base : 'topo', dim: Number.isFinite(m.dim) ? m.dim : 0.6 };
  }
  setMapsConfig(b) {
    const c = this.mapsConfig();
    for (const k of ['missions', 'pushed', 'profile']) if (k in b) c[k] = !!b[k];
    if (typeof b.base === 'string' && (b.base === 'none' || this.tileSources[b.base])) c.base = b.base;
    if ('dim' in b && Number.isFinite(Number(b.dim))) c.dim = Math.min(1, Math.max(0.2, Number(b.dim)));
    if (!('missions' in b || 'pushed' in b || 'profile' in b || b.mission)) { this.data().maps = c; this.save(); return c; } // only the picture changed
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

  setLayer(s, key, name, feats, rasters = []) {
    if ((feats && feats.length) || (rasters && rasters.length)) s.layers.set(key, { name, feats: feats || [], rasters: rasters || [] }); else s.layers.delete(key);
    s.mapVer = (s.mapVer || 0) + 1;
  }

  async loadPackage(s, hash, name, key, viaServer = false) {
    let got = this.cache.get(hash);
    if (!got) {
      let c;
      if (viaServer) {
        const buf = await this.packageData(hash);
        if (buf && buf.length > MAX_PACKAGE_BYTES) throw new Error(`too large for the watch map (${Math.round(buf.length / 1048576)} MB)`);
        c = this.tak.extractContent(name, buf);
      } else c = await this.tak.marti(this.conn(s), 'package', { hash, name });
      await new Promise(r => setImmediate(r)); // let the watches' requests in between
      got = { feats: watchmap.contentFeatures(c).slice(0, MAX_LAYER_FEATURES), rasters: watchimage.groundOverlays(c) };
      this.cache.set(hash, got);
      if (this.cache.size > 30) this.cache.delete(this.cache.keys().next().value);
      await new Promise(r => setImmediate(r));
    }
    this.setLayer(s, key, name, got.feats, got.rasters);
  }

  async loadMission(s, name) {
    const c = await this.tak.marti(this.conn(s), 'mission', { name, uid: s.uid });
    await new Promise(r => setImmediate(r));
    // items taken out of the mission (no deletion is sent for that): off this watch too
    const now = new Set((c.cot || []).map(x => unesc(attr(tag(x, 'event'), 'uid'))).filter(Boolean));
    s.missionUids = s.missionUids || {};
    for (const uid of s.missionUids[name] || []) if (!now.has(uid)) this.remove(uid, { forget: false, only: s });
    s.missionUids[name] = [...now];
    this.setLayer(s, 'mission:' + name, name, watchmap.contentFeatures(c).slice(0, MAX_LAYER_FEATURES), watchimage.groundOverlays(c));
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
    this.loadPackage(s, hash, name, 'push:' + hash).catch(e => this.mapError(s, name, e));
  }

  mapError(s, what, e) {
    this.log('Watch map', s.user.username, what, '–', e.message);
    s.mapErrors = [`${what}: ${e.message}`, ...(s.mapErrors || []).filter(x => !x.startsWith(what + ':'))].slice(0, 6);
  }

  // what the admin sees in the watch dialog: which map layers this watch has, and what went wrong
  async mapStatus(u) {
    const s = await this.session(u);
    if (s.mapsLoading) await Promise.race([s.mapsLoading, new Promise(r => setTimeout(r, 8000))]);
    return { link: s.state, message: s.message, contacts: s.contacts.size, drawings: s.live.size,
      layers: [...s.layers.values()].map(l => ({ name: l.name, n: l.feats.length, images: l.rasters.length })), picture: s.picture || null, errors: s.mapErrors || [], loading: !!s.mapsLoading };
  }

  // all sources of the map at once (session start, every MAP_EVERY_MS, admin change)
  loadMaps(s) {
    if (s.mapsLoading || !this.tak.marti || !this.conn(s)) return s.mapsLoading;
    s.mapsAt = Date.now();
    s.mapsLoading = (async () => {
      const cfg = this.mapsConfig();
      const keep = new Set();
      s.mapErrors = [];
      if (cfg.missions) {
        try {
          const r = await this.tak.marti(this.conn(s), 'missions');
          for (const m of (r.missions || []).filter(x => !x.password && !cfg.off[x.name]).slice(0, MAX_MISSIONS)) {
            keep.add('mission:' + m.name);
            await this.loadMission(s, m.name).catch(e => this.mapError(s, 'mission ' + m.name, e));
          }
        } catch (e) { this.mapError(s, 'missions', e); }
      }
      if (cfg.pushed) {
        const list = ((this.data().pushed || {})[s.user.username] || []).filter(x => Date.now() - x.t < PUSHED_DAYS * 864e5);
        for (const x of list) {
          keep.add('push:' + x.hash);
          if (!s.layers.has('push:' + x.hash)) await this.loadPackage(s, x.hash, x.name, 'push:' + x.hash).catch(e => this.mapError(s, x.name, e));
        }
      }
      // the data packages every device gets (install on enrollment / on connection, Admin → Data packages)
      if (cfg.profile && this.serverPackages && this.packageData) {
        try {
          for (const x of (await this.serverPackages()).slice(0, 30)) {
            keep.add('pkg:' + x.hash);
            if (!s.layers.has('pkg:' + x.hash)) await this.loadPackage(s, x.hash, x.name, 'pkg:' + x.hash, true).catch(e => this.mapError(s, x.name, e));
          }
        } catch (e) { this.mapError(s, 'data packages', e); }
      }
      for (const k of [...s.layers.keys()]) if (!keep.has(k)) this.setLayer(s, k, '', null);
    })().finally(() => { s.mapsLoading = null; });
    return s.mapsLoading;
  }

  // the map around the watch: lite = integer metres for Garmin, else lat/lon for the browser
  async map(u, { lite = false, radius = 15000, max = 400, points = false } = {}) {
    const s = await this.session(u);
    const own = this.own(s);
    let feats = this.features(s);
    if (points) feats = feats.filter(f => f.t === 'p'); // the map picture has the lines and areas, the watch draws the points
    const layers = [...s.layers.values()].map(l => ({ name: l.name, n: l.feats.length, images: l.rasters.length }));
    if (lite) return { v: s.mapVer || 0, ...watchmap.forWatch(feats, own, { radius: Math.min(100000, Math.max(500, radius)), max: Math.min(1500, Math.max(20, max)) }) };
    return { v: s.mapVer || 0, loading: !!s.mapsLoading, layers, features: feats.slice(0, 3000).map(f => ({ n: f.n, t: f.t, c: f.c, k: f.k, pts: f.pts })) };
  }

  features(s) {
    const feats = [];
    for (const l of s.layers.values()) for (const f of l.feats) if (!(f.u && this.gone.has(f.u))) feats.push(f);
    for (const f of s.live.values()) feats.push(f);
    return feats;
  }

  // the map picture around the watch (Garmin): base map, map images, lines and areas as PNG, north up.
  // Centre: lat/lon from the watch (its GPS) or the own position known here; size × size pixels, mpp metres per pixel.
  async mapImage(u, { size = 240, mpp = 5, lat, lon } = {}) {
    const s = await this.session(u);
    let c = Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 85 && Math.abs(lon) <= 180 ? { lat, lon } : this.own(s);
    if (!c) throw Object.assign(new Error('No own position yet (GPS of the watch or the phone with the same callsign).'), { status: 409 });
    if (s.mapsLoading) await Promise.race([s.mapsLoading, new Promise(r => setTimeout(r, 15000))]);
    const cfg = this.mapsConfig();
    const src = cfg.base !== 'none' && this.tiles ? this.tileSources[cfg.base] : null;
    const base = src && { src: cfg.base, maxZoom: src.maxZoom, get: async (z, x, y) => (await this.tiles.get({ src: cfg.base, z, x, y })).data };
    const rasters = [];
    for (const l of s.layers.values()) for (const r of l.rasters) rasters.push(r);
    const t = Date.now();
    const r = await watchimage.render({ lat: c.lat, lon: c.lon, size, mpp: Math.min(500, Math.max(0.5, mpp)), base, rasters, features: this.features(s), dim: cfg.dim, ffmpeg: this.ffmpeg });
    s.picture = { at: Date.now(), ms: Date.now() - t, size, mpp, images: r.rasters, problems: r.problems.slice(0, 4) };
    if (r.problems.length) this.log('Watch map picture', u.username, r.problems.slice(0, 3).join('; '));
    return { png: r.png, lat: c.lat, lon: c.lon };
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
      status: s.status || '', statuses: STATUSES.filter(Boolean), sent: s.sent, mapVer: s.mapVer || 0,
      contacts: list.slice(0, 150),
    };
  }

  // compact answer for watches with little memory (Garmin): short keys, only what radar and list need
  //   { cs, ln: link state, lm: link message unless connected, me: 'w'|'p'|'', st: status, sts: [...], c: [{ n: name, k: 'f'|'h'|'n'|'u', d: m, b: deg }] }
  lite(st, max = 20) {
    const k = { friend: 'f', hostile: 'h', neutral: 'n', unknown: 'u' };
    return {
      cs: st.callsign, ln: st.link.state, lm: st.link.state === 'connected' ? '' : String(st.link.message || '').slice(0, 60), me: st.me ? (st.me.src === 'watch' ? 'w' : 'p') : '', st: st.status, sts: st.statuses, mv: st.mapVer || 0,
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
