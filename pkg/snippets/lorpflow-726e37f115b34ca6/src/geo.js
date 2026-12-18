// One shared LIVE position for the whole app: the map dot, the stamp on every photo/video, form "record my location", the compass (true north).
// A single watchPosition runs while the app is on screen (it is stopped when the page is hidden, minimised or closed, so nothing keeps running in the background, and restarted on return).
// Everything else asks for `geo_current`, which answers from the live fix when it is fresh and otherwise takes a new reading.
// Events on window: 'geo-fix' (detail {lat, lon, alt, acc, t}) on every update, 'geo-lost' (detail {message}) when permission is refused.
let watchId = null, wanted = false, last = null;

const hasGeo = () => typeof navigator !== 'undefined' && !!navigator.geolocation;
const emit = (name, detail) => { if (typeof window !== 'undefined' && window.dispatchEvent && typeof CustomEvent !== 'undefined') window.dispatchEvent(new CustomEvent(name, { detail })); };
const asArray = f => [f.lat, f.lon, f.alt, f.acc];

function onPos(p) {
  last = { lat: p.coords.latitude, lon: p.coords.longitude, alt: p.coords.altitude ?? NaN, acc: p.coords.accuracy, t: Date.now() };
  emit('geo-fix', last);
}
function onErr(e) {
  // Only a refusal is final. Timeouts and "position unavailable" are normal under cover: the last fix is kept and geo_current decides if it is still fresh enough.
  if (e && e.code === 1) { last = null; emit('geo-lost', { message: e.message || 'Location permission denied' }); }
}
function stopWatch() { if (watchId != null && hasGeo()) navigator.geolocation.clearWatch(watchId); watchId = null; }

/** Starts the live position (safe to call again and again). */
export function geo_start() {
  wanted = true;
  if (typeof document !== 'undefined' && document.hidden) return; // away from the screen: it is started again when the app comes back
  if (watchId != null || !hasGeo() || typeof navigator.geolocation.watchPosition !== 'function') return;
  watchId = navigator.geolocation.watchPosition(onPos, onErr, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
}
export function geo_stop() { wanted = false; stopWatch(); }
if (typeof document !== 'undefined' && document.addEventListener) {
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopWatch(); else if (wanted) geo_start(); });
  // iPhones do not always send visibilitychange when the app is swiped away, so every other way of leaving is covered too
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('pagehide', stopWatch);
    window.addEventListener('pageshow', () => { if (!document.hidden && wanted) geo_start(); });
  }
  document.addEventListener('freeze', stopWatch);
}

/** The latest live fix, or null. */
export function geo_last() { return last; }

/** [lat, lon, altitude|NaN, accuracy m] now: the live fix if it is at most `maxAgeMs` old, else a fresh reading (waits up to `timeout` ms). */
export function geo_current(timeout, maxAgeMs = 30000) {
  return new Promise((resolve, reject) => {
    if (!hasGeo()) return reject('Location is not available in this browser');
    geo_start();
    if (last && Date.now() - last.t <= maxAgeMs) return resolve(asArray(last));
    navigator.geolocation.getCurrentPosition(
      p => { onPos(p); resolve(asArray(last)); },
      e => reject((e && e.message) || 'Location permission denied'),
      { enableHighAccuracy: true, timeout, maximumAge: 0 });
  });
}
