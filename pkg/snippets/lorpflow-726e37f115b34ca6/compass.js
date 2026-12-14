// North arrow data for a photo: the phone's compass at the moment the photo was taken, turned into true north.
//
// The photo is taken with the app's own camera (not the phone's camera app, which would hide this page and its sensors), so the
// compass is read at the instant of the shutter tap: compass_start logs the sensor, compass_now looks at the last second of readings.
// If anything is doubtful (no readings, phone not flat, phone moving, compass uncalibrated, picture not matching the screen) the
// answer is {ok:false, reason} and NO arrow is drawn, so a wrong arrow is never presented as a right one.
//
// Geometry: for a photo of something below the phone (phone roughly flat, back camera down), "up" in the saved picture is the top of
// the screen, i.e. one of the phone's edges depending on how the screen is turned. The compass heading of that edge, plus the magnetic declination, is the true
// heading of the top of the picture; the north arrow is that angle turned the other way.
import { declination } from './wmm.js';

const LOG_MAX = 4800, LOG_TRIM = 800, MIN_GAP_MS = 40; // about 25 readings per second, the last ~3 minutes
const MAX_TILT = 45;      // degrees away from flat that are still accepted
const MIN_HORIZ = 0.6;    // how much of the "up" edge must lie in the horizontal plane
const MAX_SPREAD = 20;    // degrees the heading may wander during the shutter window
const MAX_ACCURACY = 30;  // iOS compass accuracy (degrees) worse than this is rejected

const log = [];
let running = false;

// The device edge that is "up" in the saved picture for each EXIF orientation (x = right edge, y = top edge of the phone).
// 6 = phone held upright, 8 = upside down, 1 / 3 = landscape either way. Mirrored orientations (front camera) are refused.
export const UP_EDGE = { 6: [0, 1], 8: [0, -1], 1: [1, 0], 3: [-1, 0] };

const norm = d => ((d % 360) + 360) % 360;
const deg = r => r * 180 / Math.PI, rad = d => d * Math.PI / 180;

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

/** Starts logging the compass. Call straight from a tap (iOS asks permission once). Resolves 'ok', 'denied' or 'unavailable'. */
export function compass_start() {
  if (running) return Promise.resolve('ok');
  if (typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) return Promise.resolve('unavailable');
  const attach = () => {
    window.addEventListener('deviceorientationabsolute', onOrientation, true);
    window.addEventListener('deviceorientation', onOrientation, true);
    running = true; log.length = 0;
    return 'ok';
  };
  const ask = window.DeviceOrientationEvent.requestPermission;
  if (typeof ask === 'function') { // iOS: must be requested inside the tap handler, so this is called before anything is awaited
    return ask.call(window.DeviceOrientationEvent).then(r => (r === 'granted' ? attach() : 'denied'), () => 'denied');
  }
  return Promise.resolve(attach());
}

export function compass_stop() {
  window.removeEventListener('deviceorientationabsolute', onOrientation, true);
  window.removeEventListener('deviceorientation', onOrientation, true);
  running = false; log.length = 0;
}

/** Magnetic heading (degrees clockwise from magnetic north) of the picture's "up" direction for one reading, plus how flat the phone was.
 *  Uses the W3C device-orientation rotation Rz(alpha) Rx(beta) Ry(gamma) applied to the picture's up edge, projected on the ground. */
export function upHeading(s, orientation) {
  const edge = UP_EDGE[orientation];
  if (!edge) return null;
  const [ux, uy] = edge, a = rad(s.a), b = rad(s.b), g = rad(s.g);
  const y2 = uy * Math.cos(b) + ux * Math.sin(g) * Math.sin(b);
  const east = ux * Math.cos(g) * Math.cos(a) - y2 * Math.sin(a);
  const north = ux * Math.cos(g) * Math.sin(a) + y2 * Math.cos(a);
  const faceUp = Math.cos(b) * Math.cos(g); // 1 = flat with the screen up (back camera looking down)
  return { heading: norm(deg(Math.atan2(east, north))), horiz: Math.hypot(east, north), tilt: deg(Math.acos(Math.max(-1, Math.min(1, faceUp)))) };
}

const fail = reason => ({ ok: false, reason });

/** Picks the readings around time `t` (ms) and works out the north arrow. Pure: all inputs are arguments. */
export function solve(samples, t, win, orientation, lat, lon) {
  if (!UP_EDGE[orientation]) return fail('the photo orientation is not supported');
  const near = samples.filter(s => Math.abs(s.t - t) <= win);
  if (!near.length) return fail('there was no compass reading at the time of the photo');
  const good = near.filter(s => s.acc <= MAX_ACCURACY);
  if (!good.length) return fail('the compass needs calibrating (move the phone in a figure of eight)');
  const ups = good.map(s => upHeading(s, orientation)).filter(u => u.tilt <= MAX_TILT && u.horiz >= MIN_HORIZ);
  if (ups.length < good.length / 2) return fail('the phone was not held flat');
  const sx = ups.reduce((n, u) => n + Math.cos(rad(u.heading)), 0), sy = ups.reduce((n, u) => n + Math.sin(rad(u.heading)), 0);
  const mean = norm(deg(Math.atan2(sy, sx)));
  const spread = Math.max(...ups.map(u => Math.abs(((u.heading - mean + 540) % 360) - 180)));
  if (spread > MAX_SPREAD) return fail('the phone was moving');
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return fail('there was no location to correct the compass to true north');
  const decl = declination(lat, lon, new Date(t));
  const upTrue = norm(mean + decl);
  return { ok: true, arrowDeg: norm(360 - upTrue), upTrue, decl, tilt: Math.max(...ups.map(u => u.tilt)), spread, n: ups.length };
}

/** The picture's "up" as an EXIF-style orientation code, from how the screen is turned (the camera picture follows the screen). */
function screenOrientation() {
  let a = typeof screen !== 'undefined' && screen.orientation ? screen.orientation.angle : (typeof window !== 'undefined' ? window.orientation : undefined);
  if (typeof a !== 'number') return { code: null, landscape: false };
  a = ((a % 360) + 360) % 360;
  return { code: { 0: 6, 90: 1, 180: 8, 270: 3 }[a] ?? null, landscape: a === 90 || a === 270 };
}

/** North arrow for the picture taken RIGHT NOW with the in-app camera: call it in the same tap as the shutter, before anything else happens.
 *  Returns {ok:true, arrowDeg, ...} or {ok:false, reason}; never throws. `video` is the camera's <video> (its size shows how the picture is turned). */
export function compass_now(lat, lon, video) {
  try {
    if (!running) return fail('the compass was not running');
    const o = screenOrientation();
    if (!o.code) return fail('the screen orientation is unknown');
    if (video && video.videoWidth && (video.videoWidth > video.videoHeight) !== o.landscape) return fail('the camera picture is not turned to match the screen');
    return solve(log, Date.now(), 1200, o.code, lat, lon);
  } catch (e) {
    return fail('the compass could not be read');
  }
}
