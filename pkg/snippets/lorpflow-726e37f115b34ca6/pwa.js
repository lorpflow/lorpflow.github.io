// Install-to-home-screen support. On phones/tablets the app only runs once installed (see the install screen).
let deferred = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferred = e; document.dispatchEvent(new Event('pwa-installable')); });
window.addEventListener('appinstalled', () => { deferred = null; document.dispatchEvent(new Event('pwa-installable')); });

export function is_standalone() {
  const m = q => window.matchMedia && window.matchMedia(q).matches;
  return m('(display-mode: standalone)') || m('(display-mode: fullscreen)') || m('(display-mode: minimal-ui)') || navigator.standalone === true;
}
export function is_ios() { return /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
export function can_prompt() { return deferred !== null; }
export async function install_prompt() {
  if (!deferred) return 'unavailable';
  deferred.prompt();
  const r = await deferred.userChoice;
  deferred = null;
  return r.outcome;
}
// ---------- the offline app cache (web/sw.js) ----------
// The worker keeps the whole app in the phone and starts it from there. A new deploy is downloaded in the background (only the files that changed) and then
// waits: this offers "Update", and the app only switches when it is tapped, so a form that is half filled in is never reloaded under the person.
const CHECK_MS = 60 * 60 * 1000; // look for a new deploy when the app comes back to the screen, at most this often
let lastCheck = Date.now();

function offer_update(apply) {
  if (document.getElementById('app-update')) return;
  const bar = document.createElement('div'); bar.id = 'app-update'; bar.setAttribute('role', 'status');
  bar.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:10000;display:flex;gap:12px;align-items:center;justify-content:center;padding:10px 14px calc(10px + env(safe-area-inset-bottom,0px));background:#0b5fff;color:#fff;font:600 15px system-ui,sans-serif';
  const text = document.createElement('span'); text.textContent = 'A new version is ready.';
  const btn = document.createElement('button'); btn.type = 'button'; btn.textContent = 'Update';
  btn.style.cssText = 'font:inherit;padding:6px 14px;border:0;border-radius:6px;background:#fff;color:#0b5fff';
  btn.onclick = () => { btn.disabled = true; text.textContent = 'Updating…'; apply(); };
  bar.append(text, btn); document.body.append(bar);
}

export function register_sw() {
  if (!('serviceWorker' in navigator)) return;
  let applying = false;
  // the new worker took over because Update was tapped: reload into it (not on the very first install, which also "takes over")
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (applying) location.reload(); });
  navigator.serviceWorker.register('sw.js').then(reg => {
    const offer = w => offer_update(() => { applying = true; w.postMessage('skip-waiting'); });
    if (reg.waiting && navigator.serviceWorker.controller) offer(reg.waiting);
    const watch = w => w?.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) offer(w); });
    watch(reg.installing); // a download that started before we were listening
    reg.addEventListener('updatefound', () => watch(reg.installing));
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && Date.now() - lastCheck > CHECK_MS) { lastCheck = Date.now(); reg.update().catch(() => {}); }
    });
  }).catch(() => {});
}

// lets CSS hide help text that only makes sense in a browser tab
document.documentElement.classList.toggle('standalone', is_standalone());

// No pinch zoom anywhere in the app except the map (which does its own pinch with touch events). The viewport tag and `touch-action` in index.html do this
// on Android; iPhones also send "gesture" events for a pinch, which are cancelled here.
if (typeof document !== 'undefined') {
  for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
    document.addEventListener(type, e => { if (!e.target?.closest?.('#tab-maps')) e.preventDefault(); }, { passive: false });
  }
}
