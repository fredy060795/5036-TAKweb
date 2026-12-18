// Privacy policy of THIS TAKweb server. TAKweb is open-source software that anyone runs next to their own TAK server, so
// the policy is written by whoever operates the server (Admin → Privacy policy) – the software brings no text of its own
// that would apply to every server, only an optional template with [PLACEHOLDERS] that the operator has to fill in.
//
// Switched on, every user accepts it once before this server processes their data: on the registration form, on the
// access page (users that existed before), in TAKweb (browser, Android app) before the relay connects to the TAK server,
// on the camera sign-up – and a watch link only works for a user who accepted. A changed text gets a new version and is
// asked again (unless the admin marks the change as a minor correction).

const MAX_TEXT = 60000;
const MAX_DEVICES = 2000;
// "[OPERATOR NAME]", "[CONTACT E-MAIL]" … left over from the template: the policy cannot be switched on like that
const PLACEHOLDER = /\[[A-Z][A-Z0-9 _/.,&-]{2,}\]/;

const TEMPLATE = `Privacy policy – [NAME OF THIS SERVICE]

Template from the TAKweb software. TAKweb is open-source software; whoever runs this server is responsible for this policy. Adapt every part to how you run your server, replace all [PLACEHOLDERS] and have it checked where your law requires it. This template is not legal advice.

1. Who is responsible
[OPERATOR NAME / ORGANISATION]
[POSTAL ADDRESS]
[CONTACT E-MAIL]
[DATA PROTECTION OFFICER, IF ANY]

2. What this service is
This server runs TAKweb next to a TAK server (Team Awareness Kit). It connects devices – browsers, the TAKweb Android app, ATAK/iTAK/WinTAK, watches – to the TAK server so that a team shares one map: positions, markers, drawings, chat, video and data packages. Purpose: [PURPOSE, E.G. TRAINING, EXERCISES, EVENTS OF YOUR ORGANISATION].

3. What is processed
- Registration: name, unit/organisation, e-mail address, phone number (optional), requested callsign.
- Access: the TAK login (user name, password) and the callsign, team and role set by the administrator.
- While connected: your position, speed, heading and status (e.g. battery) and what you send into TAK (markers, drawings, chat, voice messages, pictures, video). These are passed on to the TAK server and to the other users of your team according to the visibility the administrator set.
- Watch app: the position of the watch, the requested map section and the token of the watch link.
- Technical data: IP address, time and the device's TAK identifier (UID), written to the server log.
- Your acceptance of this policy (version, time).

4. Legal basis
[LEGAL BASIS, E.G. ART. 6(1)(B) / (F) GDPR, CONSENT, EMPLOYMENT CONTRACT]

5. How long it is kept
- Registration and access data: as long as your access exists, [RETENTION PERIOD] after it is removed.
- Chat voice messages: 3 days. Positions and markers are kept by the TAK server: [RETENTION OF THE TAK SERVER].
- Recordings of missions (tracks), if the administrator records one: [RETENTION PERIOD].
- Server logs: [RETENTION PERIOD].

6. Who receives the data
- The other users of the TAK server, according to team and visibility.
- [HOSTING PROVIDER], [E-MAIL PROVIDER, IF E-MAILS ARE SENT].
- Map tiles come from [MAP PROVIDERS, E.G. OPENSTREETMAP, OPENTOPOMAP, ESRI]. TAKweb loads them through this server, so the providers do not see your device; only TAKweb opened from a Meshtastic radio without this server loads them directly from the providers.
- [FEDERATED TAK SERVERS, IF FEDERATION IS USED]

7. Your rights
You can ask for access to, correction or deletion of your data, restriction of processing and data portability, and you can object to the processing or withdraw a consent at any time: [CONTACT E-MAIL]. You can lodge a complaint with a supervisory authority: [SUPERVISORY AUTHORITY].

Status: [DATE]`;

function clean(s, max) { return String(s == null ? '' : s).replace(/\r\n?/g, '\n').slice(0, max); }
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

class Privacy {
  constructor(store, { log = () => {} } = {}) {
    this.store = store;
    this.log = log;
    const d = store.data;
    d.privacy = d.privacy || {};
    const p = d.privacy;
    if (p.enabled === undefined) p.enabled = false;
    p.title = p.title || '';
    p.text = p.text || '';
    p.version = Number(p.version) || 0;
    p.updated = p.updated || '';
    p.devices = Array.isArray(p.devices) ? p.devices : [];
  }

  get p() { return this.store.data.privacy; }

  // switched on and written: from here on every user has to accept it
  active() { return !!(this.p.enabled && this.p.text.trim() && this.p.version > 0); }

  // what users are shown (null = no policy on this server)
  policy() {
    if (!this.active()) return null;
    const { title, text, version, updated } = this.p;
    return { title: title || 'Privacy policy', text, version, updated, url: '/privacy' };
  }

  // a user record ({ version, at }) that is missing or older than the current policy
  needs(rec) { return this.active() && !(rec && rec.version === this.p.version); }

  // the version a user sent with the form / the dialog: the current one, otherwise the policy changed in between
  check(version) {
    if (!this.active()) return null;
    if (Number(version) !== this.p.version) {
      throw Object.assign(new Error('Please read and accept the privacy policy of this server.'), { status: 409, privacy: this.policy() });
    }
    return { version: this.p.version, at: new Date().toISOString() };
  }

  // acceptance of a managed TAK user (access page, registration, TAKweb with the user's certificate)
  acceptUser(u, version, via) {
    const rec = this.check(version);
    if (!rec || !u) return false;
    if (u.privacy && u.privacy.version === rec.version) return false;
    u.privacy = { ...rec, via };
    this.store.save();
    this.log('Privacy policy v' + rec.version, 'accepted by', u.callsign || u.name || u.username, '(' + via + ')');
    return true;
  }

  // acceptance of a device that is not a managed user (TAKweb with its own TAK login, camera sign-up): kept as a record
  acceptDevice({ uid, callsign, via, ip }, version) {
    const rec = this.check(version);
    if (!rec) return false;
    const id = String(uid || '').slice(0, 80);
    const list = this.p.devices;
    const known = list.find(x => x.uid === id && x.via === via);
    if (known && known.version === rec.version) {
      if (callsign && known.callsign !== String(callsign).slice(0, 60)) { known.callsign = String(callsign).slice(0, 60); this.store.save(); }
      return false;
    }
    const entry = { uid: id, callsign: String(callsign || '').slice(0, 60), via, ip: String(ip || '').slice(0, 64), ...rec };
    if (known) Object.assign(known, entry); else list.push(entry);
    if (list.length > MAX_DEVICES) list.splice(0, list.length - MAX_DEVICES);
    this.store.save();
    this.log('Privacy policy v' + rec.version, 'accepted by device', entry.callsign || id, '(' + via + ')');
    return true;
  }

  // ---------- admin ----------
  adminView() {
    const { enabled, title, text, version, updated, devices } = this.p;
    return {
      enabled, title, text, version, updated, active: this.active(), template: TEMPLATE,
      devices: devices.slice().sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 500), deviceCount: devices.length,
    };
  }

  // reask: a changed text is accepted again by everyone (default); false = minor correction, the version stays
  set(input) {
    const p = this.p;
    const title = clean(input.title, 120).trim();
    const text = clean(input.text, MAX_TEXT).replace(/\s+$/, '');
    const enabled = !!input.enabled;
    if (enabled && !text.trim()) throw new Error('Write the privacy policy of your server first.');
    if (enabled && (PLACEHOLDER.test(text) || PLACEHOLDER.test(title))) {
      throw new Error('The text still contains [PLACEHOLDERS] of the template – replace them with the details of your server first.');
    }
    const changed = text !== p.text || title !== p.title;
    p.title = title;
    p.text = text;
    if (text.trim() && (p.version === 0 || (changed && input.reask !== false))) {
      p.version += 1;
      p.updated = new Date().toISOString();
    } else if (changed) p.updated = new Date().toISOString();
    const was = this.active();
    p.enabled = enabled;
    this.store.save();
    if (changed || was !== this.active()) this.log('Privacy policy', this.active() ? 'on, version ' + p.version : 'off');
    return this.adminView();
  }

  // ---------- public page /privacy ----------
  page(version) {
    const pol = this.policy();
    const title = pol ? pol.title : 'Privacy policy';
    const body = pol
      ? `<p class="mut small">Version ${pol.version}${pol.updated ? ' · ' + esc(new Date(pol.updated).toISOString().slice(0, 10)) : ''}</p>`
        + `<div class="policy">${esc(pol.text)}</div>`
      : '<p class="mut">The operator of this TAKweb server has not published a privacy policy here. Please contact the operator of this server.</p>';
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><meta name="referrer" content="no-referrer"><link rel="icon" href="/assets/brand/favicon.ico" sizes="any">
<link rel="stylesheet" href="/assets/tak.css?v=${esc(version || '')}"><style>.policy{white-space:pre-wrap;overflow-wrap:anywhere}</style></head>
<body><header class="top"><img src="/assets/brand/takweb-logo-160.png" alt=""><h1>TAKweb <span class="mut">${esc(title)}</span></h1></header>
<main class="wrap"><section class="card">${body}</section></main></body></html>`;
  }
}

module.exports = { Privacy, TEMPLATE, PLACEHOLDER };
