// The Forms button blinks until a Health & Safety (Field) form has been finished today near where this phone is.
import { geo_start, geo_last } from './geo.js';
import { _jobPlaces } from './map.js';
import { stick_watch } from './stickman.js';

const BASE = [-36.586813, 174.694688]; // CM7V+7V Orewa: no reminder here
const NEAR_FORM = 2500, NEAR_BASE = 200; // metres
const KEY = 'lorpflow-hs'; // { day, own: [{ job, at }], team: [{ job, at }] }: today's forms

const metres = ([a, b], [c, d]) => {
  const r = Math.PI / 180, h = Math.sin((c - a) * r / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin((d - b) * r / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
};
const today = () => new Date().toDateString();
const kept = () => { try { const v = JSON.parse(localStorage.getItem(KEY)); if (v.day === today()) return v; } catch (e) { /* none yet */ } return { day: today(), own: [], team: [] }; };
const keep = change => { try { localStorage.setItem(KEY, JSON.stringify({ ...kept(), ...change })); } catch (e) { /* it keeps blinking */ } update(); };
const here = () => { const f = geo_last(); return f ? [f.lat, f.lon] : null; };

/** Where each form counts: where it was filled in, and its job's place (a job form holds no location of its own). */
export const _places = (forms, jobs) => forms.flatMap(f => [f.at, jobs.get(String(f.job))]);
/** `me` = [lat, lon] or null (no fix yet: then any form today will do). `forms` = places of today's forms. */
export function _needsForm(me, forms) {
  if (!me) return !forms.length;
  if (metres(me, BASE) <= NEAR_BASE) return false;
  return !forms.some(p => p && metres(me, p) <= NEAR_FORM);
}
function update() {
  const { own, team } = kept(), forms = [...own, ...team], places = _places(forms, _jobPlaces());
  const me = here();
  document.getElementById('nav-form')?.classList.toggle('blink', me ? _needsForm(me, places) : !forms.length);
}

/** A Field form was finished on this phone, at the location it gives (NaN: where the phone is now). `job` 0 = no job number. */
export function hs_filled(lat, lon, job) {
  const at = Number.isFinite(lat) && Number.isFinite(lon) ? [lat, lon] : here();
  keep({ own: [...kept().own, { job, at }] });
}
/** Today's Field forms of everyone, as found in Dropbox: JSON [{ job, at }]. */
export function hs_team(json) { keep({ team: JSON.parse(json) }); }
export function hs_clear() { try { localStorage.removeItem(KEY); } catch (e) { /* nothing kept */ } }
let watching = false;
export function hs_watch() {
  if (watching) return;
  watching = true;
  geo_start();
  window.addEventListener('geo-fix', update);
  document.addEventListener('visibilitychange', update);
  setInterval(update, 60000); // (a new day starts it blinking again)
  update();
  stick_watch(); // a stick figure may climb up and point at the flashing button
}
