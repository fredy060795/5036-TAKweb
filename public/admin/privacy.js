// Admin: privacy policy of this server (lib/privacy.js) – written by the operator, accepted once by every user
'use strict';

(() => {
  const f = $('pvForm');
  let template = '';
  const fmtT = iso => iso ? new Date(iso).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' }) : '';

  function show(p) {
    template = p.template || '';
    f.enabled.checked = !!p.enabled;
    f.title.value = p.title || '';
    f.text.value = p.text || '';
    f.reask.checked = true;
    $('pvState').textContent = p.active
      ? `On – version ${p.version}${p.updated ? ' of ' + fmtT(p.updated) : ''}. Users who have not accepted this version are asked.`
      : p.text ? `Off – saved as version ${p.version}, nobody is asked.` : 'Off – no privacy policy written yet.';
    const list = p.devices || [];
    $('pvDevices').replaceChildren(list.length
      ? el('div', {}, el('p', { text: `${p.deviceCount} acceptance(s)${p.deviceCount > list.length ? ', the latest ' + list.length + ' shown' : ''}:` }),
        ...list.map(d => el('div', { text: `${fmtT(d.at)} · v${d.version} · ${d.callsign || d.uid} · ${d.via}${d.ip ? ' · ' + d.ip : ''}` })))
      : el('p', { text: 'None yet. Acceptances of managed users are shown with each user (Users & requests).' }));
  }

  async function load() {
    try { show(await api('privacy')); } catch (e) { setMsg($('pvMsg'), e.message); }
  }

  f.addEventListener('submit', async e => {
    e.preventDefault();
    const body = { enabled: f.enabled.checked, title: f.title.value, text: f.text.value, reask: f.reask.checked };
    if (body.enabled && !f.reask.checked && !confirm('Save as a minor correction? Users who accepted the current version are not asked again.')) return;
    try {
      show(await api('privacy', { method: 'PUT', body }));
      setMsg($('pvMsg'), 'Saved.', true);
    } catch (err) { setMsg($('pvMsg'), err.message); }
  });

  $('pvTemplate').addEventListener('click', () => {
    if (f.text.value.trim() && !confirm('Replace the current text with the template?')) return;
    f.text.value = template;
    setMsg($('pvMsg'), 'Template inserted – replace every [PLACEHOLDER] and adapt the text to your server, then save.', true);
  });

  document.addEventListener('admin-view', e => { if (e.detail === 'privacy') load(); });
  if (location.hash === '#privacy') load();
})();
