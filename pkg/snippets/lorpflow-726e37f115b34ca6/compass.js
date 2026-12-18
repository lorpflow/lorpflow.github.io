// Compass sensor for the north arrow on a photo. This file only LOGS the phone's compass and hands the readings around the shutter tap
// to Rust as JSON (`compass_sample`); the heading maths, the refusal rules and the declination model (WMM2025) are in src/compass.rs and src/wmm.rs.
//
// The photo is taken with the app's own camera (not the phone's camera app, which would hide this page and its sensors), so the
// compass is read at the instant of the shutter tap: compass_start logs the sensor, compass_sample copies out the last second of readings.

const LOG_MAX = 4800, LOG_TRIM = 800, MIN_GAP_MS = 40; // about 25 readings per second, the last ~3 minutes
const WINDOW_MS = 1200;                                  // readings this close to the shutter tap are handed to Rust

const log = [];
let running = false, wanted = false, granted = false; // wanted: logging was asked for; granted: the phone has allowed it (iOS asks once)

const norm = d => ((d % 360) + 360) % 360;

function onOrientation(e) {
  const t = Date.now();
  if (log.length && t - log[log.length - 1].t < MIN_GAP_MS) return;
  let s;
  if (typeof e.webkitCompassHeading === 'number') {          // iPhone / iPad: heading of the top edge, clockwise from magnetic north
    if (e.webkitCompassAccuracy != null && e.webkitCompassAccuracy < 0) return; // -1 = no valid reading
    s = { t, a: norm(360 - e.webkitCompassHeading), b: e.beta, g: e.gamma, acc: e.webkitCompassAccuracy ?? 0 };
  } else if (e.absolute && e.alpha != null && e.beta != null && e.gamma != null) { // Android: absolute orientation
    s = { t, a: e.alpha, b: e.beta, g: e.gamma, acc: 0 };
  } else return;
  if (s.b == null || s.g == null) return;
  log.push(s);
  if (log.length > LOG_MAX) log.splice(0, LOG_TRIM);
}

const away = () => typeof document !== 'undefined' && document.hidden;
const attach = () => {
  window.addEventListener('deviceorientationabsolute', onOrientation, true);
  window.addEventListener('deviceorientation', onOrientation, true);
  running = true; log.length = 0;
  return 'ok';
};
const detach = () => {
  window.removeEventListener('deviceorientationabsolute', onOrientation, true);
  window.removeEventListener('deviceorientation', onOrientation, true);
  running = false; log.length = 0;
};

/** Starts logging the compass. Call straight from a tap (iOS asks permission once). Resolves 'ok', 'denied' or 'unavailable'.
 *  Logging stops while the app is away (minimised, or the phone's camera app is in front) and starts again when it is back. */
export function compass_start() {
  if (running) return Promise.resolve('ok');
  if (typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) return Promise.resolve('unavailable');
  wanted = true;
  const ask = window.DeviceOrientationEvent.requestPermission;
  if (typeof ask === 'function') { // iOS: must be requested inside the tap handler, so this is called before anything is awaited
    return ask.call(window.DeviceOrientationEvent).then(r => { if (r === 'granted') { granted = true; return away() ? 'ok' : attach(); } wanted = false; return 'denied'; }, () => { wanted = false; return 'denied'; });
  }
  granted = true;
  return Promise.resolve(away() ? 'ok' : attach());
}

export function compass_stop() { wanted = false; detach(); }

if (typeof document !== 'undefined' && document.addEventListener) {
  document.addEventListener('visibilitychange', () => { if (document.hidden) detach(); else if (wanted && granted && !running) attach(); });
  if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('pagehide', detach);
}

const fail = reason => JSON.stringify({ ok: false, reason });

/** The picture's "up" as an EXIF-style orientation code, from how the screen is turned (the camera picture follows the screen). */
function screenOrientation() {
  let a = typeof screen !== 'undefined' && screen.orientation ? screen.orientation.angle : (typeof window !== 'undefined' ? window.orientation : undefined);
  if (typeof a !== 'number') return { code: null, landscape: false };
  a = ((a % 360) + 360) % 360;
  return { code: { 0: 6, 90: 1, 180: 8, 270: 3 }[a] ?? null, landscape: a === 90 || a === 270 };
}

/** The readings for the picture taken RIGHT NOW with the in-app camera: call it in the same tap as the shutter, before anything else happens.
 *  Returns JSON: {ok:false, reason} for what only the page can know (compass not running, screen turn unknown, picture not matching the screen),
 *  else {ok:true, now, code, win, samples:[[t, alpha, beta, gamma, accuracy], ...]} for Rust (compass.rs `from_json`) to solve. Never throws.
 *  `video` is the camera's <video> (its size shows how the picture is turned). */
export function compass_sample(video) {
  try {
    if (!running) return fail('the compass was not running');
    const o = screenOrientation();
    if (!o.code) return fail('the screen orientation is unknown');
    if (video && video.videoWidth && (video.videoWidth > video.videoHeight) !== o.landscape) return fail('the camera picture is not turned to match the screen');
    const now = Date.now();
    const samples = log.filter(s => Math.abs(s.t - now) <= WINDOW_MS).map(s => [s.t, s.a, s.b, s.g, s.acc]);
    return JSON.stringify({ ok: true, now, code: o.code, win: WINDOW_MS, samples });
  } catch (e) {
    return fail('the compass could not be read');
  }
}
