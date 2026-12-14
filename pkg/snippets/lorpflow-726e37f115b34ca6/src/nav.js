// "Navigate" button: hands a destination to the phone's own navigation app. Never a web page.
//   Android: Google Maps turn-by-turn (google.navigation:), sent as a Chrome intent: link so that Chrome never shows an error page if it cannot open it;
//            if Google Maps does not take it, any maps app via a geo: intent (Android asks which one).
//   iPhone / iPad: Google Maps if it is installed (comgooglemaps://); if nothing opens, Apple Maps (maps://).
// A phone cannot be asked whether an app is installed, so "nothing opened" is detected by the page still being on screen a moment later.

export function _platform(ua = (typeof navigator !== 'undefined' ? navigator.userAgent : ''), touch = (typeof navigator !== 'undefined' ? navigator.maxTouchPoints : 0), plat = (typeof navigator !== 'undefined' ? navigator.platform : '')) {
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/.test(ua) || (plat === 'MacIntel' && touch > 1)) return 'ios';
  return null;
}

const c = n => Number(n).toFixed(6);

/** The two links to try, in order, for a destination; null where there is no native navigation app to open (computers). */
export function _targets(lat, lon, label, platform) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const p = `${c(lat)},${c(lon)}`, name = encodeURIComponent(String(label || '').replace(/[()]/g, ' ').trim());
  if (platform === 'android') {
    // Chrome's intent: format is  intent:<the rest of the link after "scheme:">#Intent;scheme=<scheme>;package=<app>;end
    // (there is no "data=" key: a link written that way is not understood and Chrome silently does nothing)
    return {
      primary: `intent:q=${p}&mode=d#Intent;scheme=google.navigation;package=com.google.android.apps.maps;end`,
      fallback: `intent:${p}?q=${p}${name ? `(${name})` : ''}#Intent;scheme=geo;end`,
    };
  }
  if (platform === 'ios') return { primary: `comgooglemaps://?daddr=${p}&directionsmode=driving`, fallback: `maps://?daddr=${p}&dirflg=d` };
  return null;
}

/** Opens the navigation app for a destination. Returns false if this device has none to open. */
export function navigate(lat, lon, label) {
  const t = _targets(lat, lon, label, _platform());
  if (!t) return false;
  let left = false;
  const gone = () => { if (document.hidden) left = true; };
  document.addEventListener('visibilitychange', gone);
  addEventListener('pagehide', gone);
  location.href = t.primary;
  setTimeout(() => { // an app that took over hides this page; if we are still here, try the next choice
    document.removeEventListener('visibilitychange', gone); removeEventListener('pagehide', gone);
    if (!left && !document.hidden) location.href = t.fallback;
  }, 1600);
  return true;
}
