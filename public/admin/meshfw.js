// Admin → Meshtastic: flash Meshtastic firmware (also the TAKweb firmware) from the server's library (lib/firmware.js)
// over USB – Web Serial + esptool-js (Espressif, Apache-2.0), like flasher.meshtastic.org. ESP32 radios only;
// nRF52/RP2040 radios get their .uf2 file to download.
import { ESPLoader, Transport } from '/eud/vendor/esptool.js';

let logTo = 'fwLog'; // the log of the card in use (setup or advanced)
const log = t => { const l = $(logTo); l.classList.remove('hidden'); l.textContent += t; l.scrollTop = l.scrollHeight; };
const bar = p => { $('fwBar').classList.remove('hidden'); $('fwFill').style.width = Math.round(p) + '%'; };
const mb = n => (n / 1048576).toFixed(1) + ' MB';
const hex = n => '0x' + n.toString(16);
let versions = [];
const LITE_TARGET = /^(heltec-wireless-tracker|heltec-v3|heltec-wsl-v3|heltec-v2|tlora-v2|tbeam$)/i; // like lib/meshsite.js
// how the phone opens TAKweb on this radio: weak radios (lite) only over plain http
const openText = d => LITE_TARGET.test((d && d.target) || '')
  ? 'http://192.168.4.1 (this radio offers TAKweb only over http – no camera, voice or QR scan; the position comes from its GPS)'
  : 'https://takweb.local – accept the certificate once';
let busy = false;

const curVersion = () => versions.find(v => v.key === $('fwVer').value);
const curDevice = () => { const v = curVersion(); return v && v.devices.find(d => d.id === $('fwDev').value); };

function fillVersions(keep) {
  fillSetup();
  const sel = $('fwVer');
  sel.textContent = '';
  if (!versions.length) sel.append(new Option('– library empty: load firmware below –', ''));
  for (const v of versions) sel.append(new Option(`${v.version}${v.channel ? ' (' + v.channel + ')' : ''} – ${v.devices.length} devices`, v.key));
  // TAKweb firmware first
  const tw = versions.find(v => /takweb/i.test(v.key));
  sel.value = keep && versions.some(v => v.key === keep) ? keep : (tw ? tw.key : (versions[0] || {}).key || '');
  fillDevices();
}
function fillDevices() {
  const v = curVersion(), sel = $('fwDev'), q = $('fwFind').value.trim().toLowerCase(), keep = sel.value;
  sel.textContent = '';
  for (const d of (v ? v.devices : []).filter(d => !q || (d.name + ' ' + d.target + ' ' + d.chip).toLowerCase().includes(q))) {
    sel.append(new Option(`${d.name} – ${d.chip}${d.esp ? '' : ' (download only)'}`, d.id));
  }
  if ([...sel.options].some(o => o.value === keep)) sel.value = keep;
  showDevice();
}
function showDevice() {
  const v = curVersion(), d = curDevice(), info = $('fwInfo');
  info.textContent = '';
  if (!d) return;
  info.append(`${d.target} · ${d.chip} · ${mb(d.size)} · files: `);
  d.files.forEach((f, i) => {
    const a = document.createElement('a');
    a.href = `/api/admin/firmware/file/${encodeURIComponent(v.key)}/${encodeURIComponent(f.name)}`;
    a.textContent = f.name;
    a.download = f.name;
    info.append(i ? ', ' : '', a);
  });
  $('fwGo').disabled = !d.esp;
  if (!d.esp) info.append(' – not an ESP32: download the .uf2 and copy it onto the radio (double-tap reset → USB drive).');
}
let loading = null;
async function load(keep) {
  loading = (async () => {
    try { versions = (await api('firmware')).versions; } catch (e) { versions = []; setMsg($('fwMsg'), e.message); }
    fillVersions(keep);
  })();
  return loading;
}
const afterLoad = fn => setTimeout(() => Promise.resolve(loading).then(fn), 0);
document.addEventListener('admin-view', e => { if (e.detail === 'mesh') load($('fwVer').value); });
$('fwVer').addEventListener('change', fillDevices);
$('fwDev').addEventListener('change', showDevice);
$('fwFind').addEventListener('input', fillDevices);

// write files onto an ESP32 over USB (esptool-js); -> chip name. progress(0..100)
async function espFlash({ port, files, eraseAll, baud, chip, name = '', progress = () => {}, say = () => {} }) {
  const transport = new Transport(port, false);
  try {
    const terminal = { clean() {}, writeLine: t => log(t + '\n'), write: t => log(t) };
    const loader = new ESPLoader({ transport, baudrate: baud, terminal, debugLogging: false });
    say('Connecting to the radio … (if nothing happens: hold BOOT, tap RESET, release BOOT)');
    const chipText = await loader.main();
    const found = String(loader.chip.CHIP_NAME || '').replace(/-/g, '').toLowerCase();
    log(`\nChip: ${chipText}\n`);
    if (found && chip && found !== chip) throw Object.assign(new Error(`This radio has an ${loader.chip.CHIP_NAME} chip, but ${name ? '"' + name + '" (' + chip + ')' : 'the firmware for ' + chip} is chosen – choose the matching radio in the list and press the button again.`), { chip: true });
    const total = files.reduce((n, x) => n + x.data.length, 0);
    const before = files.map((x, i) => files.slice(0, i).reduce((n, y) => n + y.data.length, 0));
    for (const x of files) log(`${hex(x.address)}: ${x.data.length} bytes\n`);
    say(eraseAll ? 'Erasing and writing …' : 'Writing …');
    await loader.writeFlash({
      fileArray: files, flashSize: 'keep', flashMode: 'keep', flashFreq: 'keep', eraseAll, compress: true,
      reportProgress: (i, written, size) => progress(100 * (before[i] + written * files[i].data.length / size) / total),
    });
    await loader.after('hard_reset');
    return found;
  } finally {
    try { await transport.disconnect(); } catch (e) { /* gone */ }
  }
}

// 1200 bps reset (like the Meshtastic web flasher): open at 1200 baud and drop DTR – many radios go into boot mode
async function touch1200(port) {
  try {
    await port.open({ baudRate: 1200 });
    await port.setSignals({ dataTerminalReady: false, requestToSend: false }).catch(() => {});
    await new Promise(r => setTimeout(r, 300));
  } finally {
    try { await port.close(); } catch (e) { /* gone */ }
  }
}
async function bootMode(say) {
  if (!('serial' in navigator)) return say('This browser cannot reach USB radios – use Chrome or Edge on a PC.', false);
  let port;
  try { port = await navigator.serial.requestPort(); } catch (e) { return; }
  try {
    await touch1200(port);
    say('1200 bps reset sent – the radio should be in boot mode now. Press the flash button again (choose the port again if it changed).', true);
  } catch (e) { say('1200 bps reset not possible: ' + (e.message || e) + '. Hold BOOT / USR while plugging in the USB cable instead.', false); }
}
$('fwBoot').addEventListener('click', () => bootMode((t, ok) => setMsg($('fwMsg'), t, ok)));

// Radio log: the text the firmware writes over USB (start log, web server, WLAN, free memory …) – to find out why
// e.g. the TAKweb page does not come. The radio's USB port goes away on a reset (ESP32-S3) and comes back: we
// reconnect by ourselves as long as the log is on.
let monitor = null;
async function monitorRun(first) {
  const m = { on: true, port: first, reader: null };
  monitor = m;
  const info = first.getInfo ? first.getInfo() : {};
  $('fwMon').textContent = '■ Stop radio log';
  logTo = 'fwLog';
  log('— Radio log: press RST on the radio now to see the start (WLAN, "Web Servers Ready", free memory). —\n');
  const dec = new TextDecoder();
  while (m.on) {
    try {
      await m.port.open({ baudRate: 115200 });
      try { await m.port.setSignals({ dataTerminalReady: true, requestToSend: false }); } catch (e) { /* not supported */ }
      m.reader = m.port.readable.getReader();
      for (;;) {
        const { value, done } = await m.reader.read();
        if (done || !m.on) break;
        log(dec.decode(value, { stream: true }).replace(/\x1b\[[0-9;]*m/g, '').replace(/\r/g, ''));
      }
    } catch (e) { if (m.on) log('\n— (USB gone: ' + (e.message || e) + ' – waiting for the radio …) —\n'); }
    try { if (m.reader) { await m.reader.cancel().catch(() => {}); m.reader.releaseLock(); } } catch (e) { /* closed */ }
    m.reader = null;
    try { await m.port.close(); } catch (e) { /* closed */ }
    if (!m.on) break;
    // the same radio again (after a reset it can come back as a new port)
    let next = null;
    for (let i = 0; i < 60 && m.on && !next; i++) {
      await new Promise(r => setTimeout(r, 500));
      const ports = await navigator.serial.getPorts();
      next = ports.find(p => { const x = p.getInfo ? p.getInfo() : {}; return x.usbVendorId === info.usbVendorId && x.usbProductId === info.usbProductId; }) || null;
    }
    if (!next) { log('\n— Radio not back – log stopped. —\n'); break; }
    m.port = next;
  }
  if (monitor === m) monitor = null;
  $('fwMon').textContent = '📜 Radio log (USB)';
}
// flashing needs the port: the log stops first
async function stopMonitor() {
  const m = monitor;
  if (!m) return;
  m.on = false;
  try { if (m.reader) await m.reader.cancel(); } catch (e) { /* closed */ }
  for (let i = 0; i < 20 && monitor === m; i++) await new Promise(r => setTimeout(r, 100));
}
$('fwMon').addEventListener('click', async () => {
  if (monitor) return stopMonitor();
  if (busy) return;
  if (!('serial' in navigator)) return setMsg($('fwMsg'), 'This browser cannot reach USB radios – use Chrome or Edge on a PC.');
  let port;
  try { port = await navigator.serial.requestPort(); } catch (e) { return; } // list closed
  $('fwLog').textContent = '';
  monitorRun(port);
});

async function fileOf(key, name) {
  const r = await fetch(`/api/admin/firmware/file/${encodeURIComponent(key)}/${encodeURIComponent(name)}`, { credentials: 'same-origin' });
  if (!r.ok) throw new Error(name + ': ' + r.status);
  return new Uint8Array(await r.arrayBuffer());
}

$('fwGo').addEventListener('click', async () => {
  await stopMonitor();
  const v = curVersion(), d = curDevice();
  if (busy || !d || !d.esp) return;
  if (!('serial' in navigator)) return setMsg($('fwMsg'), 'This browser cannot reach USB devices – use Chrome or Edge on a PC.');
  const full = document.querySelector('input[name="fwMode"]:checked').value === 'full';
  if (full && !d.flash.factory) return setMsg($('fwMsg'), 'This device has no factory image for a full install – use Update.');
  // a full install of the TAKweb firmware takes the settings of "Set up a radio with TAKweb" (TAK user, WLAN, channel,
  // MQTT, role) – like the one-step setup
  const job = full && /takweb/i.test(v.key) && d.flash.littlefs && $('fwUseSetup').checked ? setupJob(d) : null;
  if (job) { const bad = setupError(); if (bad) return setMsg($('fwMsg'), bad); }
  if (!confirm(`${d.name}\nFirmware ${v.version}\n\n${full ? 'FULL INSTALL – the flash is erased (settings, nodes and keys are lost).' : 'Update – settings stay.'}${job ? '\nWith the settings above: TAK user, WLAN "' + (job.ap.ssid || 'TAKweb-xxxx') + '", mesh channel, role' + (job.wantMqtt ? ', MQTT' : '') + '.' : ''}\n\nFlash now?`)) return;
  let port;
  try { port = await navigator.serial.requestPort(); } catch (e) { return; } // dialog closed
  busy = true;
  logTo = 'fwLog';
  $('fwGo').disabled = true;
  $('fwLog').textContent = '';
  bar(0);
  try {
    setMsg($('fwMsg'), 'Loading the firmware …', true);
    const f = d.flash, files = [];
    if (full) {
      files.push({ address: 0, data: await fileOf(v.key, f.factory) });
      if (f.ota && f.otaOff != null) files.push({ address: f.otaOff, data: await fileOf(v.key, f.ota) });
      if (f.littlefs && f.fsOff != null) {
        if (job) {
          setMsg($('fwMsg'), 'Preparing the radio\'s file system with the settings above …', true);
          files.push({ address: f.fsOff, data: await radioFs(job, v, d) });
        } else files.push({ address: f.fsOff, data: await fileOf(v.key, f.littlefs) });
      }
    } else if (f.app) {
      files.push({ address: f.appOff, data: await fileOf(v.key, f.app) });
    } else { // only the factory image: its app part
      files.push({ address: f.appOff, data: (await fileOf(v.key, f.factory)).slice(f.appOff) });
    }
    await espFlash({ port, files, eraseAll: full, baud: Number($('fwBaud').value), chip: d.chip, name: d.name, progress: bar, say: t => setMsg($('fwMsg'), t, true) });
    bar(100);
    if (job && job.filesInImage) {
      if (job.login && job.login.who) loadSetupUsers();
      return setMsg($('fwMsg'), doneText(job), true);
    }
    setMsg($('fwMsg'), /takweb/i.test(v.key)
      ? 'Done. The radio restarts and opens the WLAN "TAKweb" (password 12345678): connect the phone and open ' + (LITE_TARGET.test(d.target || '') ? 'http://192.168.4.1 (only http on this radio).' : 'https://takweb.local (or https://192.168.4.1), accept the certificate once.')
      : `Done – ${d.name} runs Meshtastic ${v.version}.${full ? ' After a full install set the LoRa region (TAKweb: Meshtastic panel → SET REGION).' : ''}`, true);
  } catch (e) {
    setMsg($('fwMsg'), 'Not flashed: ' + (e.message || e));
    log('\nError: ' + (e.message || e) + '\n');
  } finally {
    busy = false;
    $('fwGo').disabled = false;
  }
});

// ---- library
$('fwRelList').addEventListener('click', async () => {
  setMsg($('fwLibMsg'), 'Asking GitHub …', true);
  try {
    const { releases } = await api('firmware/releases');
    const sel = $('fwRel');
    sel.textContent = '';
    releases.sort((a, b) => (b.takweb - a.takweb) || String(b.published).localeCompare(String(a.published)));
    for (const r of releases) sel.append(new Option(`${r.name} – ${r.assets.map(a => a.chip).join(', ')}`, r.tag));
    setMsg($('fwLibMsg'), releases.length + ' releases.', true);
  } catch (e) { setMsg($('fwLibMsg'), e.message); }
});
$('fwRelGet').addEventListener('click', async () => {
  const tag = $('fwRel').value;
  if (!tag) return setMsg($('fwLibMsg'), 'Load the list and choose a release first.');
  setMsg($('fwLibMsg'), 'Downloading into the library … (can take a minute)', true);
  try {
    const r = await api('firmware/fetch', { method: 'POST', body: { tag, chips: $('fwChips').value ? $('fwChips').value.split(',') : [] } });
    versions = r.versions;
    fillVersions(r.imported[0] && r.imported[0].key);
    setMsg($('fwLibMsg'), 'In the library: ' + r.imported.map(x => x.version).join(', '), true);
  } catch (e) { setMsg($('fwLibMsg'), e.message); }
});
$('fwZipBtn').addEventListener('click', () => $('fwZip').click());
$('fwZip').addEventListener('change', async () => {
  const file = $('fwZip').files[0];
  $('fwZip').value = '';
  if (!file) return;
  setMsg($('fwLibMsg'), `Uploading ${file.name} (${mb(file.size)}) …`, true);
  try {
    const res = await fetch('/api/admin/firmware', { method: 'POST', credentials: 'same-origin', headers: { 'X-Requested-With': 'helm', 'Content-Type': 'application/zip' }, body: file });
    const r = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(r.error || 'Error ' + res.status);
    versions = r.versions;
    fillVersions(r.imported[0].key);
    setMsg($('fwLibMsg'), `Imported: ${r.imported[0].version} (${r.imported[0].files} files)`, true);
  } catch (e) { setMsg($('fwLibMsg'), e.message); }
});
$('fwDel').addEventListener('click', async () => {
  const v = curVersion();
  if (!v || !confirm(`Delete firmware ${v.version} from the library?`)) return;
  try { versions = (await api('firmware/' + encodeURIComponent(v.key), { method: 'DELETE' })).versions; fillVersions(); setMsg($('fwLibMsg'), 'Deleted.', true); } catch (e) { setMsg($('fwLibMsg'), e.message); }
});

// ---------------- Set up a radio with TAKweb – one step ----------------
// TAKweb firmware (factory image + file system with TAKweb) over USB, then the mesh channel of the OTS over the
// radio's serial API – everything a new radio needs. Afterwards: phone → WLAN "TAKweb" → https://takweb.local
const P = window.meshProto, MI = window.MeshInstall;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const suBar = p => { $('suBar').classList.remove('hidden'); $('suFill').style.width = Math.round(p) + '%'; };
const suSay = (t, ok = true) => setMsg($('suMsg'), t, ok);
const takwebVersion = () => versions.find(v => /takweb/i.test(v.key) && v.devices.some(d => d.esp && d.flash.factory));
const radioName = d => d.name.replace(/\s*[–-]\s*TAKweb-WLAN$/i, '');

function fillSetup() {
  const v = takwebVersion(), sel = $('suDev');
  let keep = sel.value;
  try { keep = keep || localStorage.getItem('takweb.suDev') || ''; } catch (e) { /* none */ }
  sel.textContent = '';
  $('suLoad').classList.toggle('hidden', !!v);
  $('suGo').disabled = !v;
  if (!v) {
    sel.append(new Option('– load the TAKweb firmware first (below) –', ''));
    $('suNote').textContent = 'This server has no TAKweb firmware yet: load it once from GitHub (the server needs internet for that) or import the firmware file.';
    return;
  }
  const devs = v.devices.filter(d => d.esp && d.flash.factory).sort((a, b) => radioName(a).localeCompare(radioName(b)));
  for (const d of devs) sel.append(new Option(radioName(d), d.target));
  if ([...sel.options].some(o => o.value === keep)) sel.value = keep;
  $('suNote').textContent = `TAKweb firmware ${v.version} · Seeed XIAO ESP32-S3, Heltec, T-Beam, LilyGo …`;
}
$('suDev').addEventListener('change', () => {
  try { localStorage.setItem('takweb.suDev', $('suDev').value); } catch (e) { /* none */ }
  // a flash waiting for the boot-mode port belongs to the radio chosen before – start new with this one
  if (pendingFlash) { pendingFlash = null; showStep(null); suSay(''); }
});

let setupChans = []; // mesh channels of the TAK server (OTS / WebTAK server)
async function loadSetupChannels() {
  const sel = $('suChan'), keep = sel.value;
  let chans = [];
  try { chans = ((await api('ots/mesh')).channels || []).filter(c => c.url); } catch (e) { /* no OTS */ }
  setupChans = chans;
  sel.replaceChildren(...(chans.length > 1 ? [new Option(`all ${chans.length} channels of the server (${chans[0].name || 'first'} primary)`, '*')] : []),
    ...chans.map(c => new Option(`${c.name || '(no name)'}${c.modem_preset ? ' · ' + c.modem_preset : ''}`, c.url)),
    new Option('public default channel (LongFast)', ''));
  if (keep && [...sel.options].some(o => o.value === keep)) sel.value = keep;
}
// the TAK user that goes onto the radio: its user then only types a name – login and certificate come by themselves
async function loadSetupUsers() {
  const sel = $('suUser'), keep = sel.value;
  let r = { ots: false, users: [] };
  try { r = await api('mesh-users'); } catch (e) { /* none */ }
  sel.replaceChildren(...(r.ots ? [new Option('new user for this radio (automatic)', 'new')] : []),
    ...r.users.map(u => new Option(`${u.callsign} (${u.username})`, u.id)), new Option('none – the user logs in himself', ''));
  if (keep && [...sel.options].some(o => o.value === keep)) sel.value = keep;
}
// MQTT of the OTS for the radios (address editable; the login is a TAKweb-made OTS user, not the admin's)
let mqttInfo = { address: '' };
async function loadSetupMqtt() {
  try { mqttInfo = await api('mesh-mqtt'); } catch (e) { mqttInfo = { ots: false, error: e.message }; }
  $('suMqtt').disabled = !mqttInfo.ots;
  if (!mqttInfo.ots) $('suMqtt').checked = false;
  if (mqttInfo.address && !$('suMqttAddr').value) $('suMqttAddr').value = mqttInfo.address;
  $('suMqttAddr').classList.toggle('hidden', !$('suMqtt').checked);
}
$('suMqtt').addEventListener('change', () => $('suMqttAddr').classList.toggle('hidden', !$('suMqtt').checked));
$('suRole').addEventListener('change', () => $('suGwRow').classList.toggle('hidden', $('suRole').value !== 'gateway'));
document.addEventListener('admin-view', e => { if (e.detail === 'mesh') { loadSetupChannels(); loadSetupUsers(); loadSetupMqtt(); afterLoad(autoFirmware); } });

// the newest TAKweb firmware from GitHub into the library – by itself when the library has none or an older build
const CHIPS = ['esp32s3', 'esp32'];
let autoTried = false;
async function fetchTakweb(auto) {
  const { releases } = await api('firmware/releases');
  const rel = releases.filter(r => r.takweb).sort((a, b) => String(b.published).localeCompare(String(a.published)))[0];
  if (!rel) throw new Error('No TAKweb firmware on GitHub yet – import the firmware file instead.');
  const have = takwebVersion();
  const fresh = have && have.release && have.release.tag === rel.tag &&
    rel.assets.filter(a => CHIPS.includes(a.chip)).every(a => have.release.assets && have.release.assets[a.chip] === a.updated);
  if (auto && fresh) return false;
  suSay(have ? 'Loading the newer TAKweb firmware … (about a minute)' : 'Loading the TAKweb firmware once … (about a minute)');
  $('suGo').disabled = true;
  const r = await api('firmware/fetch', { method: 'POST', body: { tag: rel.tag, chips: CHIPS } });
  versions = r.versions;
  fillVersions();
  suSay('TAKweb firmware ready. Choose the radio and press the button.');
  return true;
}
async function autoFirmware() {
  if (autoTried || busy) return;
  autoTried = true;
  try { await fetchTakweb(true); } catch (e) { if (!takwebVersion()) suSay(e.message + ' – or import the firmware file.', false); }
  fillSetup();
}
$('suFetch').addEventListener('click', async () => {
  $('suFetch').disabled = true;
  try { await fetchTakweb(false); } catch (e) { suSay(e.message, false); }
  $('suFetch').disabled = false;
});
$('suImport').addEventListener('click', () => $('fwZip').click());
$('suBoot').addEventListener('click', () => bootMode(suSay));

// the same radio again after its restart (USB radios with their own USB, e.g. XIAO ESP32-S3, reconnect as a new port)
async function radioPortAgain(old, info, ms = 40000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const ports = [old, ...(await navigator.serial.getPorts()).filter(p => p !== old)];
    for (const p of ports) {
      const i = p.getInfo();
      if (p !== old && (i.usbVendorId !== info.usbVendorId || i.usbProductId !== info.usbProductId)) continue;
      try { await p.open({ baudRate: 115200 }); await p.close(); return p; } catch (e) { /* not there yet */ }
    }
    await sleep(1500);
  }
  throw new Error('The radio did not come back on USB.');
}

// after the flash, over the radio's serial API (Meshtastic runs now; waits for its first start): the address of this
// TAKweb server (the radio page offers "TAKweb online" with it) and the mesh channel
async function syncPages(inst, chip, lite) {
  const mapQ = lite ? '?lite=1' : chip === 'esp32s3' ? '?map=full' : '';
  const want = await (await fetch('/api/eud/meshsite' + mapQ, { cache: 'no-store' })).json();
  const n = await inst.syncPages(want, async name => new Uint8Array(await (await fetch('/api/eud/meshsite/' + encodeURIComponent(name) + mapQ, { cache: 'no-store' })).arrayBuffer()),
    { onProgress: (done, total) => suSay(`Updating the radio's pages: ${Math.round(done * 100 / total)} %`), log: t => log(t + '\n') });
  log(n ? `TAKweb pages updated to ${want.version}\n` : `TAKweb pages on the radio are current (${want.version})\n`);
}

async function finishRadio(port, url, server, invite, ap, net = {}) {
  let inst = null, link = null;
  const info = net.info || port.getInfo();
  // what Meshtastic prints on USB (its log) – shown when something fails, it says why
  const radioLog = [];
  let partial = '';
  const onText = t => {
    const lines = (partial + t).split(/\r?\n/);
    partial = lines.pop();
    for (const l of lines) if (l.trim()) { radioLog.push(l.trim().slice(0, 200)); if (radioLog.length > 30) radioLog.shift(); }
  };
  const showRadioLog = () => { if (radioLog.length) log('The radio says:\n  ' + radioLog.slice(-12).join('\n  ') + '\n'); };
  const connect = async p => {
    const l = new MI.SerialLink(p, frame => { try { inst.feed(P.parseFromRadio(frame)); } catch (e) { /* not for us */ } }, onText);
    inst = new MI.RadioInstaller({ P, send: b => l.send(b), log: t => log(t + '\n') });
    await l.open();
    link = l;
  };
  try {
    // the first start after a flash takes a while, and radios with USB in the chip (ESP32-S3: XIAO, T3S3, Heltec V3 …)
    // come back on USB as a new port – maybe twice. So: a fresh connection on each try, up to 2.5 minutes.
    let st = null, why = '';
    const end = Date.now() + (net.quick ? 40000 : 150000);
    for (let t = 0; !st && Date.now() < end; t++) {
      try {
        if (!link) {
          if (t) port = await radioPortAgain(port, info, 20000);
          await connect(port);
        }
        st = await inst.readState(t ? 20000 : 30000);
      } catch (e) {
        why = e.message || String(e);
        log(`Radio still starting … (${why})\n`);
        suSay(`The radio is starting – waiting for it (${Math.max(0, Math.round((end - Date.now()) / 1000))} s) …`);
        if (link) { await link.close().catch(() => {}); link = null; }
        await sleep(3000);
      }
    }
    if (!st) throw Object.assign(new Error(`The radio does not answer (${why}). The firmware is on it: press "3. Finish the setup" and choose the radio's port in the list – no new flash needed.`), { finish: true });
    // a file step that fails: show what the radio said, connect again (the radio may have restarted) and try once more
    const again = async (label, fn) => {
      for (let t = 0; ; t++) {
        try { return await fn(); } catch (e) {
          log(`${label}: ${e.message || e}\n`);
          showRadioLog();
          if (t >= 2) throw e;
          log('Connecting to the radio again …\n');
          if (link) { await link.close().catch(() => {}); link = null; }
          await sleep(3000);
          port = await radioPortAgain(port, info, 30000);
          await connect(port);
          st = await inst.readState(30000);
        }
      }
    };
    // first what the radio needs (server, TAK user, WLAN name) – small files – then the pages; all of it is in the
    // flashed file system already when it was made for this radio
    if (net.filesInImage) log('Pages, server address, TAK user and WLAN name came with the flash.\n');
    if (server && !net.filesInImage) {
      await again('Server file', () => inst.put('/static/takweb-server.json', new TextEncoder().encode(JSON.stringify(invite ? { server, invite } : { server }))));
      log(`TAKweb server on the radio: ${server}${invite ? ' (with the TAK user)' : ''}\n`);
    }
    // the radio's own WLAN: the name the admin chose, otherwise TAKweb-<last 4 of the MAC> (= of the node number)
    const ssid = ap.ssid || 'TAKweb-' + (st.node & 0xffff).toString(16).toUpperCase().padStart(4, '0');
    if (!net.filesInImage) await again('WLAN file', () => inst.put('/prefs/takweb-ap.txt', new TextEncoder().encode(`${ssid}\n${ap.psk}\n`)));
    log(`WLAN of the radio: ${ssid}${ap.psk ? '' : ' (open)'}\n`);
    // the pages in the firmware's file system are as old as that firmware build – bring them to this server's version
    // (only what differs; same gzip = same size), otherwise the radio keeps old pages that ignore the server address
    if (!net.filesInImage) try { await again('Pages', () => syncPages(inst, net.chip, net.lite)); } catch (e) { log('Pages not updated – the radio keeps its pages from the firmware.\n'); }
    let names = [];
    if (!url && inst.lora) { // crisis radios always send (a channel link sets it with its LoRa settings)
      await link.send(P.adminSetLora(st.node, inst.lora, inst.region));
      log('Duty-cycle override on (the radio always sends)\n');
      await sleep(300);
    }
    if (url) {
      const r = P.applyChannelUrl(st.node, url, { region: inst.region > 0 ? inst.region : P.REGIONS.EU_868 });
      for (const pkt of r.packets) { await link.send(pkt); await sleep(300); }
      log(`Channel set: ${r.names.join(', ')}\n`);
      names = r.names;
    }
    // GPS on, position every 2 min (moving: sooner) – the radio reports itself, also without a phone
    await link.send(P.adminSetPosition(st.node, inst.position, { secs: net.gateway ? 900 : 120 }));
    log('GPS on, position every ' + (net.gateway ? '15 min' : '2 min') + ' (board pins)\n');
    await sleep(300);
    if (net.mqtt) { // the mesh to the server: every radio that has internet passes positions and messages on
      await link.send(P.adminSetMqtt(st.node, net.mqtt));
      log(`MQTT to the server: ${net.mqtt.address} (${net.mqtt.username})\n`);
      await sleep(300);
    }
    if (net.gateway) { // HQ gateway: internet over the HQ WLAN (its own WLAN stays)
      await link.send(P.adminSetWifi(st.node, inst.network, { ssid: net.gateway.ssid, psk: net.gateway.psk }));
      log(`Internet WLAN of the gateway: ${net.gateway.ssid}\n`);
      await sleep(300);
    }
    await sleep(800);
    await link.send(P.adminReboot(st.node, 2)); // the new WLAN name/password take effect after the restart
    return { names, ssid, node: st.node };
  } finally { if (link) await link.close().catch(() => {}); }
}

// the part after the flash (server, TAK user, WLAN, channel, pages) – also again on its own, when the radio was slow
let pendingFinish = null;
async function finishSetup(f) {
  const { names, ssid, node } = await finishRadio(f.port, f.chan, f.server, f.invite, f.ap, f.net);
  // known in admin → Network (role, WLAN name) by its node id
  api('mesh-radios', { method: 'POST', body: { node: P.nodeId(node), name: radioName(f.d), ssid, role: f.net.gateway ? 'gateway' : 'field', mqtt: !!f.net.mqtt } }).catch(() => {});
  if (f.who) loadSetupUsers();
  pendingFinish = null;
  $('suFinish').classList.add('hidden');
  suBar(100);
  suSay(`Done! ${radioName(f.d)} has TAKweb${names.length ? ', the mesh channel ' + names.join(', ') : ''}${f.who ? ' and the TAK user ' + f.who.callsign : ''}. On the phone: WLAN "${ssid}"${f.ap.psk ? ` (password ${f.ap.psk})` : ' (open)'} → ${openText(f.d)}${f.who ? '; with internet it logs in to the TAK server by itself' : ''}.`);
}
$('suFinish').addEventListener('click', async () => {
  await stopMonitor();
  if (busy || !pendingFinish) return;
  // after the flash the radio is often a new USB device (the old port is gone): always let the user choose it – on
  // the click itself (browser rule)
  let p;
  try { p = await navigator.serial.requestPort(); } catch (e) { return; } // list closed
  await guarded(async () => {
    const again = await radioPortAgain(p, p.getInfo(), 15000).catch(() => null);
    if (!again) throw new Error('This port does not open – wait until the radio has started (its display / LED), then press "3. Finish the setup" again.');
    pendingFinish.port = again;
    pendingFinish.info = again.getInfo();
    pendingFinish.net.info = pendingFinish.info;
    suSay('Finishing the setup …');
    await finishSetup(pendingFinish);
  });
});

// One button. Radios with USB in the chip (XIAO S3, T3S3, Heltec V3 …) run Meshtastic as one USB device and the boot
// mode as ANOTHER one (Espressif 0x303A): after the 1200 bps reset the boot mode is a new port the browser may only use
// once the user chose it – then the same button asks for it (browser rule: only on a click).
// Everything else is in the flashed file system (pages, server, TAK user, WLAN name and the setup: channel, GPS, MQTT,
// gateway WLAN – put onto the radio by its own page): nothing has to be done over USB after the flash.
const ESPRESSIF = 0x303a;
const GO_TEXT = $('suGo').textContent;
let pendingFlash = null;
const showStep = id => {
  $('suGo').textContent = id === 'boot' ? '2. Choose the radio in boot mode (new USB port)' : GO_TEXT;
  $('suFinish').classList.toggle('hidden', id !== 'suFinish');
};

// a port the browser already may use that fits
async function allowedPort(fits, ms) {
  const end = Date.now() + ms;
  do {
    for (const p of await navigator.serial.getPorts()) {
      if (!fits(p.getInfo(), p)) continue;
      try { await p.open({ baudRate: 115200 }); await p.close(); return p; } catch (e) { /* not there yet */ }
    }
    await sleep(1500);
  } while (Date.now() < end);
  return null;
}

// server address, the radio's TAK user, MQTT login and the setup – once per setup (a second try makes no new user)
async function radioLogin(job) {
  if (job.login) return job.login;
  let server = '', invite = '', who = null, mqtt = null;
  try { server = (await (await fetch('/api/eud/meshsite')).json()).server || ''; } catch (e) { /* without */ }
  if (job.user) { // the radio's own TAK user (new or chosen)
    const r = await api('mesh-invite', { method: 'POST', body: job.user === 'new' ? {} : { id: job.user } });
    invite = r.invite;
    who = r.user;
    log(`TAK user for the radio: ${who.callsign} (${who.username})\n`);
  }
  if (job.wantMqtt) {
    if (job.mqttAddr !== mqttInfo.address) await api('mesh-mqtt', { method: 'POST', body: { address: job.mqttAddr, tls: true } });
    const m = await api('mesh-mqtt/login', { method: 'POST', body: {} });
    mqtt = { address: m.address, username: m.username, password: m.password, root: m.root, tls: m.tls };
  }
  // field radios: Meshtastic role TAK (made for TAK/ATAK); the HQ gateway stays CLIENT (passes everything on)
  const setup = { channel: job.chan || '', gpsSecs: job.gateway ? 900 : 120, role: job.gateway ? 'client' : 'tak', mqtt, gateway: job.gateway };
  job.login = { server, invite, who, mqtt, setup };
  return job.login;
}


// the settings of "Set up a radio with TAKweb" – also used by the advanced flash of a TAKweb firmware
function setupError() {
  const ssid = $('suSsid').value.trim();
  if ($('suRole').value === 'gateway' && !$('suGwSsid').value.trim()) return 'The HQ gateway needs the HQ WLAN (internet) name.';
  if ($('suMqtt').checked && !$('suMqtt').disabled && !$('suChan').value) return 'For MQTT choose the mesh channel of the OTS (its link has the uplink to the server).';
  if ($('suPsk').value && $('suPsk').value.length < 8) return 'The WLAN password needs at least 8 characters (or leave it empty for an open WLAN).';
  if (new TextEncoder().encode(ssid).length > 32) return 'The WLAN name may have at most 32 characters.';
  if (/:\/\/|\s{2,}|^\s|\.local\b/i.test(ssid)) return `"${ssid}" is not a WLAN name (it looks like an address) – enter only the name, e.g. MESH-10, or leave it empty.`;
  return '';
}
function setupJob(d, info = {}) {
  return {
    // "all channels of the server": one link with all of them (the first one primary, at most 8)
    d, chan: $('suChan').value === '*' ? P.mergeChannelUrls(setupChans.map(c => c.url)) : $('suChan').value, user: $('suUser').value, wantMqtt: $('suMqtt').checked && !$('suMqtt').disabled, mqttAddr: $('suMqttAddr').value.trim(),
    ap: { ssid: $('suSsid').value.trim(), psk: $('suPsk').value },
    gateway: $('suRole').value === 'gateway' ? { ssid: $('suGwSsid').value.trim(), psk: $('suGwPsk').value } : null,
    appInfo: info.usbVendorId === ESPRESSIF ? null : info, // chosen already in boot mode: Meshtastic comes as another device
  };
}
// the radio's own file system: pages, server, TAK user, WLAN name and the setup – all in the flash
async function radioFs(job, v, d) {
  const f = d.flash;
  const { invite, setup } = await radioLogin(job);
  const r = await fetch(`/api/admin/firmware/fsimage/${encodeURIComponent(v.key)}/${encodeURIComponent(f.littlefs)}`, {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'helm' },
    // radios without PSRAM (Heltec Wireless Tracker): the one-file page, the rest comes from the TAKweb server
    body: JSON.stringify({ map: d.chip === 'esp32s3' ? 'full' : 'small', lite: LITE_TARGET.test(d.target || d.id || ''), invite, ap: job.ap, setup }),
  });
  if (r.ok) {
    job.filesInImage = true;
    log('File system with TAKweb, server address, TAK user, WLAN name and the setup prepared.\n');
    return new Uint8Array(await r.arrayBuffer());
  }
  log('Own file system not possible (' + ((await r.json().catch(() => ({}))).error || r.status) + ') – the files follow over USB.\n');
  return fileOf(v.key, f.littlefs);
}

async function flashJob(job, port, baud = 460800) {
  await espFlash({ port, files: job.files, eraseAll: false, baud, chip: job.d.chip, name: radioName(job.d), progress: p => suBar(3 + p * 0.8), say: t => suSay(t) });
  job.flashed = port;
}

function doneText(job, ssid) {
  const who = job.login && job.login.who;
  const name = ssid || job.ap.ssid || 'TAKweb-xxxx';
  return `Done! ${radioName(job.d)} has TAKweb${who ? ' and the TAK user ' + who.callsign : ''}. Phone: WLAN "${name}"`
    + `${job.ap.psk ? ` (password ${job.ap.psk})` : ' (open)'} → ${openText(job.d)}.`
    + (job.chan || job.wantMqtt || job.gateway ? ' Opening the page sets the radio up as chosen here (channel, role ' + (job.gateway ? 'CLIENT' : 'TAK') + ', full power, GPS' + (job.wantMqtt ? ', MQTT' : '') + (job.gateway ? ', internet WLAN' : '') + ') – it restarts once.' : '')
    + (who ? ' With internet it logs in to the TAK server by itself.' : '');
}

// after the flash
async function afterFlash(job) {
  suBar(85);
  const { server, invite, who, mqtt } = await radioLogin(job);
  const app = job.appInfo;
  if (job.filesInImage) {
    // all is on the radio. If its Meshtastic port is known: set it up right now as well (saves the restart later) –
    // quietly, without asking; otherwise its page does it
    let node = 0, ssid = '';
    if (app) {
      suSay('Flashed – setting up the radio …');
      await sleep(6000);
      const p2 = await allowedPort(i => i.usbVendorId === app.usbVendorId && i.usbProductId === app.usbProductId, 20000);
      if (p2) {
        try {
          ({ node, ssid } = await finishRadio(p2, job.chan, server, invite, job.ap, { mqtt, gateway: job.gateway, chip: job.d.chip, lite: LITE_TARGET.test(job.d.target || ''), info: app, filesInImage: true, quick: true }));
        } catch (e) { log('Settings over USB not possible (' + (e.message || e) + ') – the radio\'s page does it.\n'); }
      }
    }
    if (node) api('mesh-radios', { method: 'POST', body: { node: P.nodeId(node), name: radioName(job.d), ssid, role: job.gateway ? 'gateway' : 'field', mqtt: !!mqtt } }).catch(() => {});
    if (who) loadSetupUsers();
    suBar(100);
    suSay(doneText(job, ssid));
    return;
  }
  // without an own file system: the files over USB (the old way)
  suSay('The radio starts Meshtastic … then it gets its WLAN name, the server address' + (job.chan ? ' and the mesh channel' : '') + ' (up to a few minutes).');
  await sleep(6000);
  const replug = 'Flashed. Unplug the USB cable and plug it in again – the radio starts Meshtastic (about 10 s). Then press ' +
    '"3. Finish the setup" and choose the radio in the list (no new flash).';
  const fits = (i, p) => (app ? i.usbVendorId === app.usbVendorId && i.usbProductId === app.usbProductId : i.usbVendorId !== ESPRESSIF || p === job.flashed);
  const p2 = (app || !job.flashed || job.flashed.getInfo().usbVendorId !== ESPRESSIF) ? await allowedPort(fits, 45000) : null;
  pendingFinish = { port: p2, info: app || (p2 && p2.getInfo()), chan: job.chan, server, invite, ap: job.ap, net: { mqtt, gateway: job.gateway, chip: job.d.chip, lite: LITE_TARGET.test(job.d.target || ''), info: app }, d: job.d, who };
  if (!p2) { showStep('suFinish'); throw new Error(replug); }
  suBar(90);
  await finishSetup(pendingFinish);
}

async function runJob(job, port) {
  try {
    await flashJob(job, port);
  } catch (e) {
    if (e.chip) throw e;
    log('\nNo answer – 1200 bps reset (boot mode) …\n');
    suSay('The radio did not answer – switching it to boot mode (1200 bps reset) …');
    try { await touch1200(port); } catch (x) { /* the port may already be gone */ }
    await sleep(2500);
    // radios with a USB chip on the board keep their port; ESP32-S3 radios come back as a new one
    const again = await allowedPort((i, p) => p === port || i.usbVendorId === ESPRESSIF, 6000);
    let ok = false;
    if (again) { try { await flashJob(job, again, 115200); ok = true; } catch (x) { log('Boot mode port: ' + (x.message || x) + '\n'); } }
    if (!ok) {
      pendingFlash = job;
      showStep('boot');
      throw new Error('The radio is in boot mode now with a NEW USB port: press the button again and choose it ' +
        '(often "USB JTAG/serial debug unit" or a new COM port). If there is none: hold BOOT while plugging in the USB cable.');
    }
  }
  pendingFlash = null;
  showStep(null);
  await afterFlash(job);
}

async function guarded(fn) {
  busy = true;
  $('suGo').disabled = $('suFinish').disabled = true;
  try { await fn(); } catch (e) {
    suSay((pendingFlash ? '' : 'Not finished: ') + (e.message || e), !!pendingFlash);
    log('\n' + (pendingFlash ? '' : 'Error: ') + (e.message || e) + '\n');
    if (pendingFinish && !pendingFlash) showStep('suFinish'); // flashed (old way): only the rest is missing
  } finally {
    busy = false;
    $('suGo').disabled = !takwebVersion();
    $('suFinish').disabled = false;
  }
}

$('suGo').addEventListener('click', async () => {
  await stopMonitor();
  if (busy) return;
  const chosen = $('suDev').value;
  if (pendingFlash && pendingFlash.d.target !== chosen) { pendingFlash = null; showStep(null); } // another radio chosen meanwhile
  if (pendingFlash) { // the radio is in boot mode with a new port: choose it, then flash
    let port;
    try { port = await navigator.serial.requestPort(); } catch (e) { return; }
    const job = pendingFlash;
    await guarded(async () => {
      try { await flashJob(job, port, 115200); } catch (e) {
        if (e.chip) { pendingFlash = null; showStep(null); throw e; }
        throw new Error((e.message || e) + ' – hold BOOT / USR while plugging in the USB cable, then press the button again and choose the radio.');
      }
      pendingFlash = null;
      showStep(null);
      await afterFlash(job);
    });
    return;
  }
  const v = takwebVersion();
  const d = v && v.devices.find(x => x.target === chosen);
  if (!d) return;
  if (!('serial' in navigator)) return suSay('This browser cannot reach USB radios – use Chrome or Edge on a PC.', false);
  const bad = setupError();
  if (bad) return suSay(bad, false);
  if (!confirm(`${radioName(d)} is set up new: Meshtastic, TAKweb and the mesh channel. Its old settings and nodes are replaced.\n\nConnect the radio with a USB data cable, then press OK and choose it in the list.`)) return;
  let port;
  try { port = await navigator.serial.requestPort(); } catch (e) { return; } // list closed
  const info = port.getInfo();
  const job = setupJob(d, info);
  pendingFlash = pendingFinish = null;
  showStep(null);
  logTo = 'suLog';
  $('suLog').textContent = '';
  suBar(0);
  await guarded(async () => {
    suSay('Loading the firmware …');
    const f = d.flash;
    job.files = [{ address: 0, data: await fileOf(v.key, f.factory) }];
    if (f.ota && f.otaOff != null) job.files.push({ address: f.otaOff, data: await fileOf(v.key, f.ota) });
    if (f.littlefs && f.fsOff != null) {
      suSay('Preparing the radio\'s file system …');
      job.files.push({ address: f.fsOff, data: await radioFs(job, v, d) });
    }
    suBar(3);
    await runJob(job, port);
  });
});

// page opened right on the Meshtastic view (the view event came before this module)
if (document.querySelector('[data-nav="mesh"].on')) { load(); loadSetupChannels(); loadSetupUsers(); loadSetupMqtt(); afterLoad(autoFirmware); }
