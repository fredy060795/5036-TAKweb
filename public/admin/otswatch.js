// Admin → OpenTAKServer & registration → OTS watchdog (lib/otswatch.js): state, settings, restart by hand, events.
(() => {
  const when = iso => iso ? new Date(iso).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'medium' }) : '–';
  let busy = false;
  function show(s) {
    $('owOn').checked = !!s.cfg.on;
    $('owDailyOn').checked = !!s.cfg.dailyOn;
    if (document.activeElement !== $('owDaily')) $('owDaily').value = s.cfg.daily;
    const l = s.last;
    let st;
    if (!l) st = ['', 'No check yet (OTS address set? first check about 20 s after the start).'];
    else if (l.api.ok === false || l.eud.ok === false) st = ['err', `OTS does not answer – API: ${l.api.info}, devices: ${l.eud.info} (${Math.max(s.fails.api, s.fails.eud)}× in a row, ${when(l.at)})`];
    else st = ['ok', `OTS answers – API: ${l.api.info}, devices: ${l.eud.ok === null ? l.eud.info : l.eud.info} (${when(l.at)})`];
    if (s.gaveUp) st = ['err', 'OTS does not come back after several restarts – please check the server. ' + st[1]];
    if (s.busy) st = ['', 'Restart running …'];
    else if (s.pausedFor) st[1] += ` – waiting ${s.pausedFor} s after the restart.`;
    const m = $('owState'); m.textContent = st[1]; m.className = 'msg' + (st[0] ? ' ' + st[0] : '');
    if (s.lastRestart) $('owState').textContent += ` Last restart: ${when(s.lastRestart.at)} (${s.lastRestart.why}${s.lastRestart.ok ? '' : ' – FAILED'}).`;
    $('owSetup').classList.toggle('hidden', s.helper !== false);
    $('owCmd').textContent = `cd ${s.dir}\nsudo bash deploy/install-ots-watchdog.sh ${s.user}`;
    const cron = s.services['restart-cron'] === 'present';
    $('owCron').classList.toggle('hidden', !cron);
    const svc = Object.fromEntries(Object.entries(s.services).filter(([k]) => k !== 'restart-cron'));
    $('owSvc').textContent = Object.keys(svc).length
      ? 'Services: ' + Object.entries(svc).map(([k, v]) => `${k} ${v === 'active' ? '✓' : '✗ ' + v}`).join(' · ')
      : (s.helper ? '' : 'Service state needs the one-time setup above.');
    $('owLog').replaceChildren(...(s.log.length ? s.log : [{ text: 'No events yet.' }]).map(e => el('tr', {},
      el('td', { class: 'small', text: e.at ? when(e.at) : '' }),
      el('td', { class: 'small ' + (e.kind === 'alarm' || e.kind === 'error' ? 'warn' : ''), text: e.text }))));
  }
  async function load() {
    try { show(await api('otswatch')); } catch (e) { setMsg($('owMsg'), e.message); }
  }
  async function restart(action) {
    if (busy) return;
    if (!confirm(action === 'eud' ? 'Restart the OTS device connections (eud_handler)? Connected devices reconnect by themselves.'
      : 'Restart all OpenTAKServer services now? Devices are disconnected for about a minute and reconnect by themselves. Nothing else is restarted.')) return;
    busy = true;
    setMsg($('owMsg'), 'Restarting …', true);
    try { show(await api('otswatch/restart', { method: 'POST', body: { action } })); setMsg($('owMsg'), 'Restarted.', true); } catch (e) { setMsg($('owMsg'), e.message); load(); }
    busy = false;
  }
  $('owSave').addEventListener('click', async () => {
    try {
      show(await api('otswatch', { method: 'POST', body: { on: $('owOn').checked, dailyOn: $('owDailyOn').checked, daily: $('owDaily').value } }));
      setMsg($('owMsg'), 'Saved.', true);
    } catch (e) { setMsg($('owMsg'), e.message); }
  });
  $('owNow').addEventListener('click', () => restart('restart'));
  $('owEud').addEventListener('click', () => restart('eud'));
  $('owReload').addEventListener('click', load);
  // load when the OTS settings are opened, then every 30 s while they are visible
  setInterval(() => { if ($('owBox').offsetParent) load(); }, 30000);
  document.addEventListener('click', e => { if (e.target.closest('[data-takt="settings"], [data-nav="ots"]')) setTimeout(load, 100); });
  if ($('owBox').offsetParent) load();
})();
