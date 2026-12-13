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
export function register_sw() { if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {}); }

// lets CSS hide help text that only makes sense in a browser tab
document.documentElement.classList.toggle('standalone', is_standalone());
