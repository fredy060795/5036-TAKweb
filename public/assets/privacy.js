// Privacy policy of the TAKweb server (written by its operator, lib/privacy.js): a dialog the user accepts once.
// window.takPrivacy.ask(policy, { decline }) → Promise<boolean> – true when accepted.
// Used by the access page, the registration form, the camera sign-up and TAKweb itself (loaded from its relay server).
'use strict';
(() => {
  if (window.takPrivacy) return;
  let open = null; // one dialog at a time (several servers ask the same thing)

  function ask(policy, opts = {}) {
    if (!policy) return Promise.resolve(true);
    if (open) return open;
    open = new Promise(resolve => {
      const h = (tag, style, text) => { const e = document.createElement(tag); if (style) e.style.cssText = style; if (text != null) e.textContent = text; return e; };
      const shade = h('div', 'position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.72);display:flex;align-items:center;justify-content:center;padding:12px;'
        + 'font:15px/1.5 Roboto,system-ui,-apple-system,"Segoe UI",sans-serif;color:#fff');
      shade.setAttribute('role', 'dialog');
      shade.setAttribute('aria-modal', 'true');
      const box = h('div', 'background:#1d2128;border:1px solid #3a404a;border-radius:6px;max-width:680px;width:100%;max-height:100%;display:flex;flex-direction:column;box-sizing:border-box;padding:16px;gap:10px');
      const title = h('h2', 'margin:0;font-size:19px', policy.title || 'Privacy policy');
      const intro = h('p', 'margin:0;color:#9aa3ad;font-size:13px', opts.intro
        || 'The operator of this TAKweb server asks you to read and accept its privacy policy before your data is processed.');
      const text = h('div', 'flex:1 1 auto;min-height:120px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;background:#11151b;border:1px solid #3a404a;border-radius:4px;padding:10px;font-size:14px', policy.text || '');
      const meta = h('p', 'margin:0;color:#9aa3ad;font-size:12px', `Version ${policy.version}${policy.updated ? ' · ' + String(policy.updated).slice(0, 10) : ''}`);
      const lab = h('label', 'display:flex;gap:10px;align-items:flex-start;cursor:pointer');
      const chk = h('input', 'width:22px;height:22px;flex:none;margin:1px 0 0');
      chk.type = 'checkbox';
      lab.append(chk, h('span', '', 'I have read the privacy policy and agree to it.'));
      const row = h('div', 'display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap');
      const btn = 'min-height:44px;padding:10px 16px;border-radius:3px;border:1px solid #454c57;background:#2a2f38;color:#fff;font:inherit;cursor:pointer';
      const no = h('button', btn, opts.decline || 'Decline');
      const yes = h('button', btn + ';background:#1f6f3a;border-color:#2e8b4a', 'Accept');
      no.type = yes.type = 'button';
      yes.disabled = true;
      yes.style.opacity = '.5';
      chk.addEventListener('change', () => { yes.disabled = !chk.checked; yes.style.opacity = chk.checked ? '1' : '.5'; });
      const done = ok => { shade.remove(); open = null; resolve(ok); };
      yes.addEventListener('click', () => { if (chk.checked) done(true); });
      no.addEventListener('click', () => done(false));
      row.append(no, yes);
      box.append(title, intro, text, meta, lab, row);
      shade.append(box);
      document.body.append(shade);
      chk.focus();
    });
    return open;
  }

  window.takPrivacy = { ask };
})();
