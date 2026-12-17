// "Who is using this device?": asked after every sign-in, so the device can be told apart in devices.json (and switched off from kill.json).
// Resolves to the trimmed name. It cannot be dismissed empty: it keeps asking.
export function ask_username(prefill) {
  return new Promise(resolve => {
    const $ = id => document.getElementById(id);
    const box = $('who'), input = $('who-name'), ok = $('who-ok'), err = $('who-err');
    const ac = new AbortController(), on = (el, type, fn) => el.addEventListener(type, fn, { signal: ac.signal });
    input.value = prefill || ''; err.hidden = true; box.hidden = false;
    setTimeout(() => input.focus(), 50);
    const done = () => {
      const name = input.value.trim().replace(/\s+/g, ' ');
      if (!name) { err.hidden = false; input.focus(); return; }
      ac.abort(); box.hidden = true; resolve(name);
    };
    on(ok, 'click', done);
    on(input, 'keydown', e => { if (e.key === 'Enter') { e.preventDefault(); done(); } });
  });
}
