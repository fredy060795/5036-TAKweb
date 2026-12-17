// Admin: data packages on the TAK server (like the OTS page) and a map editor for own overlays – points with military
// symbols (MIL-STD-2525), lines, areas, rectangles, circles – saved as KMZ/KML, as a data package on the TAK server
// (install on enrollment/connection) and/or into a Data Sync mission. Lines and areas go as KML, symbols as CoT (ATAK and
// TAKweb show the right symbol); the package carries takweb-map.json so it opens here again exactly as it was.
'use strict';

(() => {
  const oapi = (path, opts) => api('ots/' + path, opts);
  const g = id => document.getElementById(id);
  const enc = s => encodeURIComponent(s);
  const fmt = iso => (iso ? new Date(iso).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' }) : '–');
  const size = n => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n > 1024 ? Math.round(n / 1024) + ' KB' : (n || 0) + ' B');
  const btn = (text, cls, onclick, title) => el('button', { class: 'sm ' + (cls || ''), type: 'button', text, onclick, ...(title ? { title } : {}) });
  const td = (label, ...kids) => el('td', { 'data-label': label }, ...kids);
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
  const fileB64 = file => new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(new Error('File could not be read.'));
    r.readAsDataURL(file);
  });
  async function guard(msgEl, fn, okText) {
    try { const r = await fn(); if (okText) setMsg(msgEl, okText, true); return r; } catch (e) { setMsg(msgEl, e.message); return null; }
  }

  // ---------------- missions for the selects ----------------
  async function loadMissionNames() {
    const r = await oapi('missions').catch(() => null);
    const names = r ? r.missions.filter(m => !m.password).map(m => m.name) : [];
    for (const sel of document.querySelectorAll('.pkMissions')) {
      const keep = sel.value;
      sel.replaceChildren(el('option', { value: '', text: '– no mission –' }), ...names.map(n => el('option', { value: n, text: '→ mission ' + n })));
      if (names.includes(keep)) sel.value = keep;
    }
    return names;
  }

  // ---------------- data packages ----------------
  async function loadPackages() {
    const r = await guard(g('pkMsg'), () => oapi('packages'));
    if (!r) return;
    const tb = g('pkTable').querySelector('tbody');
    tb.replaceChildren();
    if (!r.packages.length) tb.append(el('tr', {}, el('td', { colspan: '7', class: 'mut', text: 'No data packages.' })));
    for (const p of r.packages) {
      const flag = key => el('input', { type: 'checkbox', ...(p[key] ? { checked: '' } : {}), onchange: e => guard(g('pkMsg'),
        () => oapi('packages/' + p.hash, { method: 'PATCH', body: { [key]: e.target.checked } }), 'Saved.') });
      tb.append(el('tr', {},
        td('File', el('b', { text: p.name })), td('Size', el('span', { class: 'small', text: size(p.size) })),
        td('Uploaded by', el('span', { class: 'small', text: [p.user, p.callsign].filter(Boolean).join(' · ') || '–' })),
        td('Uploaded', el('span', { class: 'small', text: fmt(p.time) })),
        td('On enrollment', flag('enrollment')), td('On connection', flag('connection')),
        td('', el('div', { class: 'row' },
          el('a', { class: 'sm btn-like', href: `/api/admin/ots/packages/${p.hash}/download?name=${enc(p.name)}`, text: '⬇', title: 'Download' }),
          btn('✎ Map', '', () => openPackage(p), 'Open in the map editor (lines, areas, points)'),
          btn('→ Mission', '', () => toMission(p)),
          btn('Delete', 'danger', async () => {
            if (!confirm(`Delete the data package "${p.name}" from the TAK server?`)) return;
            if (await guard(g('pkMsg'), () => oapi('packages/' + p.hash, { method: 'DELETE' }), 'Deleted.')) loadPackages();
          })))));
    }
  }
  async function toMission(p) {
    const names = await loadMissionNames();
    if (!names.length) return setMsg(g('pkMsg'), 'No mission without password on the TAK server.');
    const sel = el('select', {}, ...names.map(n => el('option', { value: n, text: n })));
    const out = el('p', { class: 'msg' });
    openModal('Add to a mission: ' + p.name,
      el('p', { class: 'mut small', text: 'The package becomes content of the mission – its members get it in ATAK/TAKweb (Data Sync) and on their watches.' }),
      sel, el('div', { class: 'row', style: 'margin-top:10px' }, el('button', { class: 'pri', type: 'button', text: 'Add', onclick: async () => {
        if (await guard(out, () => oapi('packages/' + p.hash + '/mission', { method: 'POST', body: { mission: sel.value } }), 'Added.')) setTimeout(closeModal, 700);
      } })), out);
  }
  g('pkForm').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target, file = f.elements.namedItem('file').files[0];
    if (!file) return;
    setMsg(g('pkMsg'), 'Uploading …', true);
    const body = { name: file.name, data: await fileB64(file), enrollment: f.enrollment.checked, connection: f.connection.checked, mission: f.mission.value };
    const r = await guard(g('pkMsg'), () => oapi('packages', { method: 'POST', body }));
    if (r) { setMsg(g('pkMsg'), `Uploaded as ${r.name}${r.mission ? ' and added to mission ' + r.mission : ''}.`, true); f.reset(); loadPackages(); }
  });
  g('pkReload').addEventListener('click', () => { loadPackages(); loadMissionNames(); });

  // ---------------- map editor ----------------
  const DRAFT = 'takweb.mapDraft';
  const AFF_NAME = { f: 'Friendly', h: 'Hostile', n: 'Neutral', u: 'Unknown' };
  let doc = { name: '', features: [] };
  try { const d = JSON.parse(localStorage.getItem(DRAFT) || 'null'); if (d && Array.isArray(d.features)) doc = d; } catch (e) { /* none */ }
  let map = null, layers = null, temp = null, mode = 'select', sel = null, draw = [];
  const symCache = new Map();

  function symIcon(aff) {
    if (!symCache.has(aff)) {
      let icon = null;
      try {
        const s = new ms.Symbol('S' + aff.toUpperCase() + 'GP-----------', { size: 24 });
        const a = s.getAnchor(), z = s.getSize();
        icon = L.divIcon({ className: '', html: s.asSVG(), iconSize: [z.width, z.height], iconAnchor: [a.x, a.y] });
      } catch (e) { icon = null; }
      symCache.set(aff, icon || L.divIcon({ className: '', html: '<b>?</b>' }));
    }
    return symCache.get(aff);
  }
  const dotIcon = color => L.divIcon({ className: '', html: `<div style="width:14px;height:14px;border-radius:50%;background:${color};border:2px solid #000"></div>`, iconSize: [14, 14], iconAnchor: [7, 7] });

  function save() {
    doc.name = g('meName').value;
    try { localStorage.setItem(DRAFT, JSON.stringify(doc)); } catch (e) { /* full or private */ }
  }
  function changed() { save(); render(); }

  function setMode(m) {
    cancelDraw();
    mode = m;
    for (const b of g('meModes').querySelectorAll('button')) b.classList.toggle('on', b.dataset.mode === m);
    g('meHint').textContent = {
      select: 'Click an object to select it (list on the right: name, colour, symbol). Points can be dragged. Del removes the selected object.',
      point: 'Click on the map to set a point with the chosen symbol.',
      line: 'Click the points of the line, double-click (or ✓ Finish) to end, Esc to cancel.',
      area: 'Click the corners of the area, double-click (or ✓ Finish) to end, Esc to cancel.',
      rect: 'Click one corner, then the opposite corner.',
      circle: 'Click the centre, then a point on the edge.',
    }[m];
    if (map) { map.getContainer().style.cursor = m === 'select' ? '' : 'crosshair'; render(); }
  }

  function initMap() {
    if (map) { map.invalidateSize(); return; }
    map = L.map('meMap', { doubleClickZoom: false });
    const base = {
      'OpenStreetMap': L.tileLayer('/eud/tiles/osm/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }),
      'Topo': L.tileLayer('/eud/tiles/topo/{z}/{x}/{y}.png', { maxZoom: 17, attribution: '© OpenTopoMap, © OpenStreetMap' }),
      'Satellite': L.tileLayer('/eud/tiles/sat/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© Esri' }),
    };
    base.OpenStreetMap.addTo(map);
    L.control.layers(base).addTo(map);
    layers = L.featureGroup().addTo(map);
    map.setView([48, 11], 5);
    map.on('click', e => onClick(e.latlng));
    map.on('dblclick', () => { if (draw.length) finish(); });
    map.on('mousemove', e => preview(e.latlng));
    g('meName').value = doc.name || '';
    setMode('select');
    render();
    fit();
  }
  function fit() {
    if (map && layers.getLayers().length) map.fitBounds(layers.getBounds(), { padding: [30, 30], maxZoom: 16 });
  }

  function addFeature(f) {
    doc.features.push({ id: uid(), name: '', color: g('meColor').value, aff: '', note: '', ...f });
    sel = doc.features[doc.features.length - 1].id;
    changed();
    const inp = document.querySelector(`.me-item[data-id="${sel}"] input[type=text]`);
    if (inp) inp.focus();
  }

  function onClick(ll) {
    const p = [+ll.lat.toFixed(7), +ll.lng.toFixed(7)];
    if (mode === 'point') addFeature({ kind: 'point', aff: g('meAff').value, pts: [p] });
    else if (mode === 'line' || mode === 'area') {
      const last = draw[draw.length - 1];
      if (!last || last[0] !== p[0] || last[1] !== p[1]) draw.push(p);
      g('meFinish').classList.remove('hidden');
      preview(ll);
    } else if (mode === 'rect' || mode === 'circle') {
      if (!draw.length) { draw.push(p); return; }
      if (mode === 'rect') addFeature({ kind: 'rect', pts: [draw[0], p] });
      else addFeature({ kind: 'circle', pts: [draw[0]], radius: Math.max(1, Math.round(map.distance(draw[0], p))) });
      cancelDraw();
    } else if (mode === 'select') { sel = null; render(); }
  }
  function preview(ll) {
    if (!draw.length || !map) return;
    if (temp) temp.remove();
    const p = [ll.lat, ll.lng], col = g('meColor').value, o = { color: col, weight: 2, dashArray: '6 4', interactive: false };
    temp = mode === 'rect' ? L.rectangle([draw[0], p], o) : mode === 'circle' ? L.circle(draw[0], { ...o, radius: map.distance(draw[0], p) })
      : mode === 'area' ? L.polygon([...draw, p], o) : L.polyline([...draw, p], o);
    temp.addTo(map);
  }
  function finish() {
    const pts = draw.slice();
    const kind = mode;
    cancelDraw();
    if (kind === 'line' && pts.length >= 2) addFeature({ kind: 'line', pts });
    else if (kind === 'area' && pts.length >= 3) addFeature({ kind: 'area', pts });
  }
  function cancelDraw() {
    draw = [];
    if (temp) { temp.remove(); temp = null; }
    g('meFinish').classList.add('hidden');
  }

  function render() {
    if (!map) { renderList(); return; }
    layers.clearLayers();
    for (const f of doc.features) {
      const isSel = f.id === sel, o = { color: f.color, weight: isSel ? 5 : 3, fillOpacity: 0.15, dashArray: isSel ? '8 4' : null };
      let l;
      if (f.kind === 'point') {
        l = L.marker(f.pts[0], { icon: f.aff ? symIcon(f.aff) : dotIcon(f.color), draggable: mode === 'select' });
        l.on('dragend', () => { const ll = l.getLatLng(); f.pts = [[+ll.lat.toFixed(7), +ll.lng.toFixed(7)]]; save(); });
        if (isSel) l.setZIndexOffset(1000);
      } else if (f.kind === 'line') l = L.polyline(f.pts, o);
      else if (f.kind === 'area') l = L.polygon(f.pts, o);
      else if (f.kind === 'rect') l = L.rectangle(f.pts, o);
      else l = L.circle(f.pts[0], { ...o, radius: f.radius || 100 });
      if (f.name) l.bindTooltip(f.name, { permanent: f.kind === 'point', direction: 'bottom', offset: [0, 12], className: 'me-tip' });
      l.on('click', e => { if (mode !== 'select') return; L.DomEvent.stopPropagation(e); sel = f.id; render(); });
      layers.addLayer(l);
    }
    renderList();
  }

  function renderList() {
    const box = g('meList');
    box.replaceChildren();
    if (!doc.features.length) box.append(el('p', { class: 'mut small', text: 'No objects yet – choose a tool above and click on the map.' }));
    for (const f of doc.features) {
      const item = el('div', { class: 'me-item' + (f.id === sel ? ' sel' : ''), 'data-id': f.id, onclick: () => { if (sel !== f.id) { sel = f.id; render(); } } });
      const name = el('input', { type: 'text', placeholder: { point: 'Name / callsign', line: 'Name of the line', area: 'Name of the area', rect: 'Name', circle: 'Name' }[f.kind], maxlength: '80' });
      name.value = f.name || '';
      name.addEventListener('input', () => { f.name = name.value; save(); });
      name.addEventListener('change', render);
      const row = el('div', { class: 'row' }, el('span', { class: 'small mut', text: { point: '● point', line: '╱ line', area: '⬠ area', rect: '▭ rectangle', circle: '◯ circle' }[f.kind] }));
      if (f.kind === 'point') {
        const a = el('select', {}, ...['h', 'f', 'n', 'u', ''].map(v => el('option', { value: v, text: AFF_NAME[v] || 'Plain dot' })));
        a.value = f.aff || '';
        a.addEventListener('change', () => { f.aff = a.value; changed(); });
        row.append(a);
      }
      if (!(f.kind === 'point' && f.aff)) {
        const c = el('input', { type: 'color', value: f.color, title: 'Colour' });
        c.addEventListener('change', () => { f.color = c.value; changed(); });
        row.append(c);
      }
      if (f.kind === 'circle') {
        const r = el('input', { type: 'number', min: '1', step: '1', value: String(f.radius || 100), style: 'width:80px', title: 'Radius in metres' });
        r.addEventListener('change', () => { f.radius = Math.max(1, Number(r.value) || 100); changed(); });
        row.append(r, el('span', { class: 'small', text: 'm' }));
      }
      row.append(btn('⌖', '', e => { e.stopPropagation(); zoomTo(f); }, 'Show on the map'),
        btn('✕', 'danger', e => { e.stopPropagation(); remove(f.id); }, 'Remove'));
      const note = el('input', { type: 'text', placeholder: 'Note (optional)', maxlength: '500' });
      note.value = f.note || '';
      note.addEventListener('input', () => { f.note = note.value; save(); });
      item.append(name, row, note);
      box.append(item);
    }
  }
  function zoomTo(f) {
    if (!map) return;
    if (f.kind === 'point') map.setView(f.pts[0], Math.max(map.getZoom(), 16));
    else map.fitBounds(f.kind === 'circle' ? L.latLng(f.pts[0]).toBounds(f.radius * 2) : f.pts, { padding: [30, 30], maxZoom: 17 });
  }
  function remove(id) { doc.features = doc.features.filter(f => f.id !== id); if (sel === id) sel = null; changed(); }

  function setDoc(m) {
    doc = { name: m.name || '', features: (m.features || []).map(f => ({ ...f, id: f.id || uid() })) };
    sel = null;
    g('meName').value = doc.name;
    save();
    render();
    fit();
  }
  async function openPackage(p) {
    if (doc.features.length && !confirm('Replace the map in the editor with this package?')) return;
    showView('mapeditor');
    const r = await guard(g('meMsg'), () => oapi(`packages/${p.hash}/map?name=${enc(p.name)}`));
    if (r) { setDoc(r.map); setMsg(g('meMsg'), `${p.name}: ${r.map.features.length} objects. Save it under the same or a new name.`, true); }
  }

  async function download(format) {
    save();
    if (!doc.features.length) return setMsg(g('meMsg'), 'The map is empty.');
    try {
      const res = await fetch('/api/admin/ots/mapexport', { method: 'POST', credentials: 'same-origin',
        headers: { 'X-Requested-With': 'helm', 'Content-Type': 'application/json' }, body: JSON.stringify({ map: doc, format }) });
      if (!res.ok) { let m = 'Error ' + res.status; try { m = (await res.json()).error || m; } catch (e) { /* no JSON */ } throw new Error(m); }
      const name = (/filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '') || [])[1] || 'map.' + format;
      const a = el('a', { href: URL.createObjectURL(await res.blob()), download: name });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      setMsg(g('meMsg'), name + ' downloaded.', true);
    } catch (e) { setMsg(g('meMsg'), e.message); }
  }

  g('meModes').addEventListener('click', e => { const b = e.target.closest('button[data-mode]'); if (b) setMode(b.dataset.mode); });
  g('meFinish').addEventListener('click', finish);
  g('meName').addEventListener('input', save);
  g('meKmz').addEventListener('click', () => download('kmz'));
  g('meKml').addEventListener('click', () => download('kml'));
  g('meZip').addEventListener('click', () => download('zip'));
  g('meNew').addEventListener('click', () => {
    if (doc.features.length && !confirm('Start a new, empty map? (Download or save the current one first.)')) return;
    setDoc({ name: '', features: [] });
  });
  g('meOpen').addEventListener('change', async e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (doc.features.length && !confirm('Replace the map in the editor with ' + file.name + '?')) return;
    const r = await guard(g('meMsg'), async () => oapi('mapfile', { method: 'POST', body: { name: file.name, data: await fileB64(file) } }));
    if (r) { setDoc(r.map); setMsg(g('meMsg'), `${file.name}: ${r.map.features.length} objects (images in the file are left out).`, true); }
  });
  g('meSave').addEventListener('click', async () => {
    save();
    if (!doc.name.trim()) { g('meName').focus(); return setMsg(g('meMsg'), 'Please give the map a name.'); }
    if (!doc.features.length) return setMsg(g('meMsg'), 'The map is empty.');
    setMsg(g('meMsg'), 'Saving …', true);
    const r = await guard(g('meMsg'), () => oapi('packages', { method: 'POST',
      body: { map: doc, enrollment: g('meEnroll').checked, connection: g('meConn').checked, mission: g('meMission').value } }));
    if (r) setMsg(g('meMsg'), `Saved on the TAK server as ${r.name}${r.mission ? ' and added to mission ' + r.mission : ''}. (Saving again makes a new package – delete the old one under Data packages.)`, true);
  });
  document.addEventListener('keydown', e => {
    if (g('meMap').closest('.hidden') || /INPUT|SELECT|TEXTAREA/.test((e.target.tagName || ''))) return;
    if (e.key === 'Escape') cancelDraw();
    if (e.key === 'Enter' && draw.length) finish();
    if ((e.key === 'Delete' || e.key === 'Backspace') && sel) { e.preventDefault(); remove(sel); }
  });
  document.addEventListener('admin-view', e => {
    if (e.detail === 'packages') { loadPackages(); loadMissionNames(); }
    if (e.detail === 'mapeditor') { setTimeout(initMap, 0); loadMissionNames(); }
  });
  renderList();
})();
